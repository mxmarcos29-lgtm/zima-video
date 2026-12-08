# Proposta de Melhorias Estruturais — Zima Video

> **Objetivo deste documento:** Consolidar todas as melhorias **estruturais, de segurança, desempenho, confiabilidade, arquitetura e do Ajudante Windows** identificadas na auditoria completa do repositório, **sem aplicá-las ainda**, para revisão prévia (inclusive em outra IA) antes da execução.
>
> As melhorias visuais e de UI/UX em `public/` já foram aplicadas separadamente.

---

## Sumário Executivo

| Categoria | Prioridade | Escopo Principal |
|---|---|---|
| **1. Segurança (Backend & Worker)** | **Crítica** | Bypass de HTTP Basic Auth, escape via Symlink, XSS em SVG inline, container root, tokens SHA-1 / CLI args, cabeçalhos HTTP e limites de upload |
| **2. Confiabilidade & Recuperação** | **Alta** | Streams/`ffmpeg` sem `.on('error')`, shutdown incompleto (`SIGTERM`), timeout de 10 min ao pausar/enviar compressão, corrida em JSONs, ordem segura em `finishCompress()`, separação `DATA_DIR` × `CACHE_DIR` |
| **3. Desempenho & Memória** | **Alta** | `gzipSync` e leituras síncronas no event loop, agrupamento facial em `worker_threads`, limite de transcodificações simultâneas, streaming de `.ts`, throttle de scroll/`localStorage` e escopo do `MutationObserver` |
| **4. Ajudante Windows (`worker/`)** | **Média-Alta** | Desbloquear thread da GUI (`check_connection`, PowerShell, `SysMon`), `requests.Session` thread-safe, rotação de logs, barra de VRAM real, fallback GPU por vídeo e Named Mutex |
| **5. Arquitetura, PWA & Testes** | **Média** | Modularização do `server.js` (3.410 linhas) mantendo zero dependências npm, Service Worker (`sw.js`), e suíte nativa com `node --test` |

---

## 1. Segurança (Backend, Docker e Worker)

### 1.1 [CRÍTICO] Bypass completo do HTTP Basic Auth via `..` em `req.url`
- **Local:** `server.js:3046-3050`
- **Causa raiz:** A verificação `if (!req.url.startsWith('/api/worker/') && !checkAuth(req, res)) return;` roda **antes** de `new URL(req.url, 'http://x')` normalizar segmentos `..`. Assim, `GET /api/worker/../api/list`, `GET /api/worker/../api/file?path=...` ou `POST /api/worker/../api/admin/setup` satisfazem `startsWith('/api/worker/')`, pulam `checkAuth()`, e são roteados normalmente após normalização.
- **Mudança proposta:**
  1. Fazer o parse de `u = new URL(req.url, 'http://x')` **antes** da verificação de autenticação (em bloco `try/catch` retornando `400` em URL inválida).
  2. Rejeitar requisições cuja `req.url` bruta contenha `..` ou `%2e` antes de rotear, e checar `u.pathname.startsWith('/api/worker/')` apenas sobre o `pathname` normalizado.

### 1.2 [CRÍTICO] Escape de diretório via Symlink em `resolveSafe()`
- **Local:** `server.js:90-95`
- **Causa raiz:** `resolveSafe(rel)` aplica apenas `path.posix.normalize` e `path.resolve`, sem resolver links simbólicos (`fs.realpath`). Um symlink dentro de `/media` apontando para `/etc`, `/cache/admin.json` ou `/cache/worker.json` pode ser lido por `/api/file`, `/api/worker/file`, `/api/subtitle?file=` ou manipulado por `/api/fs`.
- **Mudança proposta:**
  - Calcular `ROOT_REAL = fs.realpathSync(ROOT)` na inicialização.
  - Criar `resolveSafeReal(rel)` (assíncrono com `fsp.realpath`) para validar que o caminho real do arquivo (ou do diretório pai, no caso de criação/destino de `move`) continua estritamente dentro de `ROOT_REAL + path.sep` (ou igual a `ROOT_REAL`).
  - Aplicar em todos os handlers de leitura, streaming, legendas, miniaturas e `/api/fs`.

### 1.3 [CRÍTICO] XSS Armazenado via SVG servido inline
- **Local:** `server.js:38, 46, 365, 3065`
- **Causa raiz:** Arquivos `.svg` dentro da biblioteca são servidos com `Content-Type: image/svg+xml` na mesma origem do aplicativo, sem sandbox. Um SVG malicioso executa JavaScript no contexto da origem e pode chamar endpoints de admin com o cookie `zv_admin` + cabeçalho `X-ZV: 1`.
- **Mudança proposta:**
  - Para `.svg` (e qualquer tipo potencialmente executável servido por `/api/file`): enviar `Content-Security-Policy: sandbox` e `X-Content-Type-Options: nosniff` (ou forçar `Content-Disposition: attachment` quando não for `download=1`).

### 1.4 [ALTO] Container Docker executa como `root`
- **Local:** `Dockerfile:1-20`
- **Causa raiz:** Não há diretiva `USER`, e os volumes `/DATA` e `/media` são montados com escrita.
- **Mudança proposta:**
  - Criar usuário não-root (ou suportar `PUID`/`PGID` padrão de NAS/ZimaOS) e garantir permissões corretas em `/cache`.

### 1.5 [ALTO] Hardening dos tokens do Worker (`worker.json` e `ffmpeg`)
- **Local:** `server.js:2838, 2852`, `worker/zima_worker.py:88-93, 395`, `worker/compressor.py:331`
- **Causa raiz:**
  1. Tokens são armazenados em `worker.json` com **SHA-1 sem salt** (`sha1('zv-worker|' + token)`).
  2. O token é passado na linha de comando do `ffmpeg` via `-headers "Authorization: Bearer <token>\r\n"`, ficando visível na lista de processos do SO.
- **Mudança proposta:**
  - Migrar hash de token para `HMAC-SHA256` (com chave em `DATA_DIR/admin.key`, mantendo migração transparente dos hashes legados).
  - Emitir URL assinada de curta duração (ex.: 15 min, restrita ao `path` daquele único vídeo) no payload de `/api/worker/next` e `/api/worker/compress-job`, ou usar arquivo de configuração/proxy local no worker para evitar expor o token mestre nos argumentos do `ffmpeg`.

### 1.6 [MÉDIO] Endpoints sem autenticação/CSRF, Cabeçalhos HTTP e Limite de Upload
- **Locais:**
  - `POST /api/favorites` (`server.js:3382-3385`): exigir pelo menos cabeçalho `X-ZV: 1` (e opcionalmente autenticação).
  - `GET /api/reindex` (`server.js:3059`): alterar para `POST` com `X-ZV: 1`, exigir admin (quando admin estiver habilitado) e aplicar cooldown mínimo (ex.: 60s) para impedir DoS por varredura de até 1 milhão de arquivos.
  - `compressUpload()` (`server.js:2124-2141`): impor limite máximo de tamanho proporcional ao arquivo original (ex.: `Math.max(origSize * 1.15, origSize + 100MB)`), abortando imediatamente se exceder.
  - `loginFails` (`server.js:1273-1289`): resetar contador `n` após expirar o bloqueio e limpar entradas antigas periodicamente (evitar vazamento de memória).
  - Cookie `zv_admin` (`server.js:1222`): acrescentar `Secure` quando `req.socket.encrypted` ou `X-Forwarded-Proto: https`; elevar tamanho mínimo de senha no setup de 4 para 8 caracteres.
  - Adicionar cabeçalhos padrão em todas as respostas: `X-Content-Type-Options: nosniff`, `Referrer-Policy: same-origin`, `X-Frame-Options: SAMEORIGIN`.
  - Proteger `decodeURIComponent` em `cookies()` (`server.js:1244`) e `serveStatic()` (`server.js:3002`) com `try/catch` para retornar `400` em vez de `500 URIError`.
  - **Supply chain no worker:** verificar hash SHA-256 ao baixar `buffalo_l.zip` (`worker/zima_worker.py:165-186`), usar `tempfile.NamedTemporaryFile` em vez de caminho fixo em `%TEMP%`, e fixar versões em `worker/requirements.txt`.

---

## 2. Confiabilidade, Integridade de Dados & Recuperação

### 2.1 Handlers `.on('error')` em streams e `child_process` (Previne crash do servidor)
- **Locais:**
  - `serveFile()` (`server.js:387-388`) e `serveStatic()` (`server.js:3026`): `fs.createReadStream().pipe(res)` sem `.on('error')` derruba o processo Node se o arquivo sumir ou houver erro de disco durante a leitura. Substituir por `stream.pipeline(...)`.
  - `serveProgressive()` (`server.js:479`), `hlsStartJob()` (`server.js:573`) e `compressTick()` (`server.js:2086`): adicionar `proc.on('error', ...)` em todo `spawn('ffmpeg', ...)`.

### 2.2 Shutdown gracioso completo (`SIGTERM` e `SIGINT`)
- **Local:** `server.js:3407-3410`
- **Problema:** O `SIGTERM` atual mata apenas `hlsJobs` e chama `process.exit(0)` imediatamente — abandonando `compressLocal.proc` (órfão + `.zima-comprimindo-*`), descartando escritas com debounce (`probeDirty`, `viewSaveTimer`, `compressSaveT`, fila `jsonWrites`) e ignorando `SIGINT`.
- **Mudança proposta:**
  - Tratar `SIGTERM` e `SIGINT`: encerrar servidor HTTP, finalizar `hlsJobs` e `compressLocal.proc` (limpando seu `.zima-comprimindo-*`), descarregar imediatamente todos os JSONs pendentes e só então sair com código `0`.

### 2.3 Bug do Timeout de 10 min na Pausa e Upload Longo do Compressor
- **Locais:** `worker/compressor.py:518-527, 559` e `server.js:2111, 2069-2104`
- **Problema:**
  1. Quando o usuário volta a usar o PC, o ajudante suspende o `ffmpeg` via `psutil.Process.suspend()`. Isso trava `p.stdout.readline()` e interrompe os heartbeats `/api/worker/compress-progress`. Após 10 min, o NAS recoloca o vídeo na fila e o upload posterior falha com `409`.
  2. O mesmo ocorre se o upload final do vídeo comprimido (`SESSION.post`) levar mais de 10 minutos em rede lenta.
  3. Se um PC cair sem voltar, `compressTick()` no NAS não verifica jobs `working` expirados (a verificação só existe em `compressJobForWorker()`).
- **Mudança proposta:**
  - No `worker/compressor.py`: criar uma thread dedicada de heartbeat (a cada 60s) ativa durante toda a execução de um job — inclusive enquanto o `ffmpeg` está pausado (enviando `stage: 'pausado'`) e durante o upload (enviando `stage: 'enviando'`).
  - No `server.js`: mover a verificação de timeout de jobs `working` também para `compressTick()` e estender a tolerância quando `stage === 'pausado'`.
  - Em `compressUpload()` (`server.js:2131-2134`): adicionar cleanup em `req.on('aborted')` / `res.on('close')` para remover `.zima-comprimindo-*` se o upload cair no meio.

### 2.4 Ordem segura de substituição em `finishCompress()` e escritas atômicas
- **Locais:** `server.js:1998-2008`, `server.js:835, 851-861, 888-898, 2977`, `server.js:1487-1546, 2835-2859`
- **Problema:**
  - `finishCompress()` move/exclui o original **antes** de renomear `tmpAbs` para `finalAbs`. Se ocorrer falha entre as duas operações, o vídeo some e fica preso como `.zima-comprimindo-*`.
  - `worker.json` e `trash.json` sofrem read-modify-write concorrente sem fila/lock.
  - `saveJSON()` engole erros de escrita silenciosamente.
- **Mudança proposta:**
  - Em `finishCompress()`: ao substituir no mesmo nome, mover o original para um nome temporário de rollback (`orig.zima-bak`), renomear `tmpAbs -> finalAbs`, e só então enviar `orig.zima-bak` para a Lixeira (restaurando o original em caso de falha).
  - Unificar persistência em um helper atômico com fila por arquivo (evitando corridas em `worker.json` e `trash.json`) e propagar falhas críticas de escrita.
  - Na inicialização do servidor e do worker, varrer arquivos temporários órfãos (`.zima-comprimindo-*`, `.tmp.jpg`, `.tmp.mp4`, `zima-comprimir-*` em `%TEMP%`).

### 2.5 Separação entre `DATA_DIR` (metadados permanentes) e `CACHE_DIR` (cache descartável)
- **Locais:** `server.js:842`, `docker-compose.yml:26-27`
- **Problema:** Por padrão `DATA_DIR = CACHE_DIR`, misturando metadados insubstituíveis (`tags.json`, `labels.json`, `people.json`, `favorites.json`, `views.json`, `admin.json`, `faces/`) com miniaturas e HLS descartáveis. Limpar o cache apaga toda a organização do usuário.
- **Mudança proposta:**
  - Documentar e suportar `/data` como volume padrão separado (mantendo fallback automático para `/cache` em instalações existentes para não quebrar quem já usa).

---

## 3. Desempenho & Uso de Memória

### 3.1 Remover I/O e compressão síncronos do Event Loop (`server.js`)
- **Locais:**
  - `zlib.gzipSync` em `server.js:102` (JSONs > 1,4 KB) e `server.js:3018` (arquivos estáticos, nível 9) → trocar por `zlib.gzip` assíncrono e cachear estáticos comprimidos em memória na inicialização.
  - `fs.readFileSync('/proc/mounts')` (`server.js:1214, 1380`) e `/proc/meminfo` (`server.js:1944`) → usar `fsp.readFile` com cache curto (ex.: 10s para `/proc/mounts`).
  - `hlsLatest()` (`server.js:591-595`) e `hlsSegment()` (`server.js:614-619`): evitar loop `fs.existsSync` e substituir `fsp.readFile()` do `.ts` inteiro por streaming (`fs.createReadStream`) + notificação baseada em `fs.watch` ou polling leve.
  - `loadFaces()` (`server.js:1626-1639`): carregar embeddings de forma assíncrona em lotes na inicialização em vez de bloquear o startup com `readFileSync`.

### 3.2 Tirar o cruzamento facial $O(N^2)$ da thread principal (Worker Threads)
- **Locais:** `server.js:2166-2323, 2579-2758`
- **Problema:** `buildClusterBase()` (até 1,125M produtos escalares de 512 dimensões), `supportFor()`, `learnFromTags()`, `autoMarkPass()`, `warmPeople()` (disparado 4s após cada vídeo recebido do worker) e `nameSuggestions()` (Levenshtein sobre até 1M entradas) bloqueiam a thread principal do Node, causando engasgos na reprodução de vídeo enquanto o PC analisa a biblioteca.
- **Mudança proposta:**
  - Mover o pipeline de agrupamento/sugestões para um `worker_threads` nativo do Node.js recebendo o snapshot compacto dos vetores `Int8Array` (zero dependências externas).
  - Evitar invalidar `protoCache` duas vezes dentro do loop de `learnFromTags()` (`server.js:2683`).
  - Aplicar políticas de evicção (LRU / limpeza em remoção de arquivos) em `simCol`, `protoCache` e `supportCache`.

### 3.3 Limite de concorrência em Transcodificação & I/O Paralelo Controlado
- **Locais:** `server.js:438-492, 556-586, 1115-1127, 2015-2053`
- **Mudança proposta:**
  - Limitar transcodificações simultâneas (`MAX_TRANSCODES`, padrão 2–3) em `serveProgressive()` e `hlsStartJob()` para evitar OOM em NAS com pouca RAM.
  - Paralelizar com concorrência limitada (ex.: 4–8) as chamadas seriais de `statSafe` em `itemsWithTag()` e `ffprobe` em `compressEstimate()`/`compressAdd()`.

### 3.4 Otimizações Estruturais no Frontend (`public/`)
- **Throttle no salvamento de rolagem (`public/app.js`):** O listener `scroll` atual chama `localStorage.setItem` a cada evento de scroll e acumula chaves `zv:scroll:*` indefinidamente. Aplicar debounce de 250ms e limitar a 100 pastas recentes (LRU).
- **Escopar o `MutationObserver` de `people.js:55`:** Atualmente observa `document.body` (`subtree: true`) o tempo todo mesmo sem abrir Pessoas. Observar apenas containers relevantes ou usar `IntersectionObserver` sobre imagens `.pp-crop`.
- **Lazy-loading real e virtualização em pastas grandes:** Usar `IntersectionObserver` em `loadThumb()` para disparar `img.src` apenas próximo ao viewport (hoje `img.src = base` dispara todos os itens da pasta de uma vez), e considerar renderização incremental/virtualizada para pastas com > 300 arquivos.
- **Cancelar streams pendentes em `Split` (`split.js:10-15`):** Verificar `this.seq` após `await api('info')` em `SourceCtl.open()` para não iniciar `<video>` em tile já removido.

---

## 4. Ajudante Windows (`worker/`)

### 4.1 Eliminar travamentos da interface (`worker/ajudante.pyw`)
- **Locais:** `ajudante.pyw:1322-1328` (`check_connection`), `ajudante.pyw:211-224, 838-843` (`powershell.exe`), `ajudante.pyw:1145-1157` (`SysMon.read`), `ajudante.pyw:1214-1223` (`add_history`).
- **Mudança proposta:**
  - Executar `check_connection()`, criação de atalho via PowerShell e coleta `SysMon.read()` em threads worker, postando apenas os resultados via `after(0, ...)` para a thread Tk.
  - Debounce (300ms) na busca do Histórico e gravar `history.json` em background com debounce em vez de dumpar 3.000 registros a cada item concluído.
  - Atualizar tema/cor sem destruir e reconstruir todo `self.shell` (`ajudante.pyw:846-870`) ou preservar aba, filtro e rolagem durante a troca.

### 4.2 Thread-Safety, Logs, GPU e Instância Única
- **Thread-safety de HTTP (`worker/zima_worker.py:124`, `worker/compressor.py:32`):** `requests.Session` não é thread-safe entre a thread de rostos e a de compressão — usar `threading.local()` com uma `Session` por thread. Proteger leitura/escrita de `cfg` com `threading.Lock`.
- **Rotação de log (`worker/ajudante.pyw:31-33`):** Trocar `open(..., 'a')` infinito por `logging.handlers.RotatingFileHandler` (ex.: 5 MB × 3 arquivos).
- **Barra de VRAM real (`worker/ajudante.pyw:1174`):** Hoje a barra fica fixa em `0%` porque o total de VRAM do adaptador não é consultado. Ler `AdapterRAM` / DXGI uma vez no startup para exibir `%` real.
- **Fallback de GPU por vídeo, não permanente (`worker/compressor.py:451, 540`):** Não marcar `self.ok_enc[(enc, codec)] = None` permanentemente após 1 único vídeo incompatível; fazer fallback para CPU naquele vídeo e só desabilitar a GPU após 3 falhas consecutivas em vídeos distintos.
- **Startup mais rápido no Compressor (`worker/compressor.py:261-291`):** Cachear capacidades testadas por versão do `ffmpeg` + driver de GPU em disco para não gastar dezenas de segundos retestando 6×2 encoders a cada abertura.
- **Upload cancelável ao fechar (`worker/compressor.py:559`):** Enviar o arquivo via gerador em chunks checando `stop_event` para que fechar o app interrompa uploads imediatamente.
- **Instância única com Named Mutex (`worker/ajudante.pyw:38, 1414-1436`):** Substituir/complementar a porta fixa `127.0.0.1:47913` por `CreateMutexW` no Windows para evitar conflito silencioso com outros apps.
- **Menor overhead de extração de quadros (`worker/zima_worker.py:391-419`):** Em vez de abrir um novo processo `ffmpeg` + conexão HTTP com BMPs de ~13 MB para cada um dos 64–128 pontos do vídeo, usar extração em lotes por faixas ou pipes JPEG/BGR compactos, e reutilizar um único `ThreadPoolExecutor` com cancelamento cooperativo.

---

## 5. Arquitetura, Modularização, PWA e Testes

### 5.1 Modularização do `server.js` (Mantendo Zero Dependências npm)
Dividir o monólito de 3.410 linhas em módulos pequenos e testáveis (CommonJS ou ESM nativo do Node 22):
```text
src/
  config.js          # Variáveis de ambiente, caminhos ROOT/CACHE/DATA_DIR
  security.js        # checkAuth normalizado, resolveSafeReal, headers, rate limit
  storage.js         # Escrita atômica com fila por arquivo, caches LRU
  media/
    probe.js         # ffprobe + probe-cache
    stream.js        # serveFile, serveProgressive, HLS (com limite de concorrência)
    thumbs.js        # miniaturas, prévias, storyboards, pregen
    subtitles.js     # sidecar e extração embutida
  library/
    index.js         # DFS, busca, reindexação protegida
    fs-admin.js      # rename, move, mkdir, trash, purge
    tags.js          # Pessoas, Tags, favoritos, views
  people/
    store.js         # faces/v, Int8Array, crops
    matcher.worker.js# Worker Thread para clustering/sugestões/autoMark
  compress/
    queue.js         # fila, estimativa, heartbeat, finishCompress atômico
  routes/            # roteador HTTP fino conectando tudo
server.js            # entrypoint + graceful shutdown
```

### 5.2 Frontend Modular & PWA Completo
- Migrar gradualmente os 7 `<script>` globais de `public/index.html` para `<script type="module">` com estado explícito (eliminando poluição global e dependências circulares).
- Adicionar `public/sw.js` (Service Worker com cache *Stale-While-Revalidate* apenas para o shell estático — nunca interceptando streams `/api/file` ou `/api/hls`) e completar `manifest.webmanifest` (`id`, `scope`, `description`, `shortcuts`), além de indicador visual quando o NAS estiver offline.

### 5.3 Suíte de Testes Automatizados (Zero Dependências com `node --test`)
Adicionar pasta `test/` executável via `npm test` (`node --test`) e no GitHub Actions:
1. **Segurança:** tentativa de bypass `/api/worker/../api/list`, symlinks escapando de `MEDIA_ROOT`, cabeçalhos de sandbox em `.svg`, rejeição de `URIError`.
2. **Arquivos & Lixeira:** `rename`, `move`, conflito de nomes, `delete` → `restore` preservando tags/favoritos/views.
3. **Compressor:** `compressPlan()`, limites de `minSave`, `finishCompress()` com simulação de erro garantindo preservação do original.
4. **Frontend helpers:** `parseVTT()`, `highlightTerms()` com caracteres `& < > ' "`, `renameMany` conflito de nomes.

---

## Ordem Recomendada de Execução (Após Sua Revisão)

1. **Pacote A — Segurança Crítica & Estabilidade Imediata** (Seções `1.1–1.3`, `1.6`, `2.1–2.4`): impacto imediato sem quebrar compatibilidade nem exigir refatoração grande.
2. **Pacote B — Performance Backend & Ajudante Windows** (Seções `3.1–3.4` e `4.1–4.2`): elimina travamentos no NAS durante análise facial e na GUI do `ajudante.pyw`.
3. **Pacote C — Modularização, `DATA_DIR`, PWA e Testes** (Seções `1.4–1.5`, `2.5` e `5.1–5.3`): solidifica a base para futuras evoluções.
