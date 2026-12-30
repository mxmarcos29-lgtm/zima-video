'use strict';
/*
 * Zima Video — explorador de arquivos + player de vídeo para ZimaOS.
 * Servidor HTTP sem dependências externas (apenas Node.js + ffmpeg/ffprobe).
 */
const http = require('http');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { spawn } = require('child_process');
const os = require('os');
const { Worker } = require('worker_threads');
const {
  norm, sha1, HttpError, pathHelpers, saveJSON, loadJSON, TAG_COLORS, ptSort, cleanTagName, tagKey, findTag,
  normName, NAME_STOP, typoOf, rpc,
} = require('./common');

// ---------------------------------------------------------------- config
const ROOT = path.resolve(process.env.MEDIA_ROOT || '/media');
const PORT = parseInt(process.env.PORT || '8080', 10);
const CACHE = path.resolve(process.env.CACHE_DIR || path.join(__dirname, 'cache'));
const FFMPEG = process.env.FFMPEG_PATH || 'ffmpeg';
const FFPROBE = process.env.FFPROBE_PATH || 'ffprobe';
const HWACCEL = (process.env.HWACCEL || 'none').toLowerCase(); // none | vaapi
const VAAPI_DEVICE = process.env.VAAPI_DEVICE || '/dev/dri/renderD128';
const X264_PRESET = process.env.X264_PRESET || 'veryfast';
const AUTH_USER = process.env.AUTH_USER || '';
const AUTH_PASS = process.env.AUTH_PASS || '';
const SHOW_HIDDEN = process.env.SHOW_HIDDEN === '1';
const THUMBNAILS = process.env.THUMBNAILS !== '0';
const PREVIEWS = process.env.PREVIEWS !== '0';
// pré-geração em segundo plano: all = miniaturas + prévias + storyboards | thumbs = só miniaturas | off
const PREGEN = (process.env.PREGEN || 'all').toLowerCase();
const findBin = (...cands) => cands.find((f) => { try { fs.accessSync(f, fs.constants.X_OK); return true; } catch { return false; } });
const NICE = findBin('/usr/bin/nice', '/bin/nice');
// prioridade de disco "ociosa" para tarefas de fundo: só lêem o HD quando ninguém mais está usando
const IONICE = findBin('/usr/bin/ionice', '/bin/ionice');
// núcleos de CPU que o contêiner pode usar: limita conversões e deixa sempre um núcleo para o sistema (ZimaOS) e o app
const CORES = Math.max(1, (os.availableParallelism ? os.availableParallelism() : os.cpus().length) || 1);
// reconstrução completa do índice (rede de segurança): as mudanças do dia a dia entram pela atualização por pasta
const INDEX_TTL = parseInt(process.env.SEARCH_INDEX_TTL || '3600', 10) * 1000;
const SEG = 4; // duração dos segmentos HLS (s): menor = conversão começa a tocar mais cedo
const PUBLIC = path.join(__dirname, 'public');
const { resolveSafe, relOf } = pathHelpers(ROOT);

const EXT = {
  video: 'mp4 m4v mkv webm mov avi wmv flv mpg mpeg mpe m2ts mts ts m2v vob 3gp 3g2 ogv asf rm rmvb divx xvid f4v mxf dv qt nut y4m'.split(' '),
  audio: 'mp3 m4a m4b aac flac wav ogg oga opus wma alac aif aiff ape mka ac3 dts wv amr'.split(' '),
  image: 'jpg jpeg png gif webp bmp avif heic svg'.split(' '),
  subtitle: 'srt vtt ass ssa'.split(' '),
};
const TYPE_BY_EXT = {};
for (const [t, list] of Object.entries(EXT)) for (const e of list) TYPE_BY_EXT[e] = t;

const MIME = {
  html: 'text/html; charset=utf-8', js: 'text/javascript; charset=utf-8', css: 'text/css; charset=utf-8',
  json: 'application/json', svg: 'image/svg+xml', png: 'image/png', ico: 'image/x-icon', webmanifest: 'application/manifest+json', apk: 'application/vnd.android.package-archive',
  mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/quicktime', webm: 'video/webm', ogv: 'video/ogg', mkv: 'video/x-matroska',
  avi: 'video/x-msvideo', ts: 'video/mp2t', m2ts: 'video/mp2t', mts: 'video/mp2t', mpg: 'video/mpeg', mpeg: 'video/mpeg',
  wmv: 'video/x-ms-wmv', flv: 'video/x-flv', '3gp': 'video/3gpp',
  mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav',
  ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg', mka: 'audio/x-matroska',
  jpg: 'image/jpeg', jpeg: 'image/jpeg', gif: 'image/gif', webp: 'image/webp', bmp: 'image/bmp', avif: 'image/avif',
  srt: 'text/plain; charset=utf-8', vtt: 'text/vtt; charset=utf-8', ass: 'text/plain; charset=utf-8', ssa: 'text/plain; charset=utf-8',
};

const extOf = (n) => path.extname(n).slice(1).toLowerCase();
const typeOf = (n) => TYPE_BY_EXT[extOf(n)] || 'file';
const isHidden = (n) => !SHOW_HIDDEN && (n.startsWith('.') || n.startsWith('@') || n === '$RECYCLE.BIN' || n === 'System Volume Information' || n === 'lost+found');

fs.mkdirSync(path.join(CACHE, 'thumbs'), { recursive: true });
fs.mkdirSync(path.join(CACHE, 'subs'), { recursive: true });
fs.mkdirSync(path.join(CACHE, 'previews'), { recursive: true });
// A pasta de cache do app pode estar DENTRO da biblioteca (ex.: /DATA/AppData/zima-video/cache, com /DATA como
// mídia). Ela é marcada e reconhecida (pelo arquivo-marca ou por ser a mesma pasta) para nunca aparecer como
// mídia: nem na lista, na busca, nas tags, nas sugestões ou na análise de rosto.
const CACHE_MARK = '.zima-video-cache';
let cacheId = null;
try {
  fs.writeFileSync(path.join(CACHE, CACHE_MARK), 'Cache do Zima Video (miniaturas e prévias) — não é mídia.\n');
  const cst = fs.statSync(CACHE); cacheId = `${cst.dev}:${cst.ino}`;
} catch { /* cache só leitura */ }
const cacheRels = new Set(); // caminhos (relativos à mídia) onde a pasta de cache foi encontrada
const inCacheRel = (rel) => { for (const c of cacheRels) if (rel === c || rel.startsWith(c + '/')) return true; return false; };
async function isCacheDir(abs, st) {
  if (!st) st = await statSafe(abs);
  if (!st || !st.isDirectory()) return false;
  if (cacheId && `${st.dev}:${st.ino}` === cacheId) return true;
  return !!(await statSafe(path.join(abs, CACHE_MARK)));
}
fs.mkdirSync(path.join(CACHE, 'storyboards'), { recursive: true });
fs.rmSync(path.join(CACHE, 'hls'), { recursive: true, force: true });
fs.mkdirSync(path.join(CACHE, 'hls'), { recursive: true });

// ---------------------------------------------------------------- helpers


const acceptsGzip = (req) => !!req && /\bgzip\b/.test(req.headers['accept-encoding'] || '');
function sendJSON(res, obj, code = 200) {
  const body = Buffer.from(JSON.stringify(obj));
  const headers = { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store', Vary: 'Accept-Encoding' };
  const send = (b) => {
    if (res.destroyed || res.headersSent) return;
    headers['Content-Length'] = b.length;
    res.writeHead(code, headers);
    res.end(b);
  };
  if (body.length <= 1400 || !acceptsGzip(res.req)) return send(body);
  headers['Content-Encoding'] = 'gzip';
  // pequenas: na hora. Grandes (a tela de Reconhecimento facial passa de 1 MB): compressão rápida fora da linha
  // principal, para o servidor continuar atendendo os outros pedidos enquanto comprime
  if (body.length < 64 * 1024) return send(zlib.gzipSync(body, { level: 6 }));
  zlib.gzip(body, { level: 1 }, (e, gz) => { if (e) { delete headers['Content-Encoding']; send(body); } else send(gz); });
}

// ---------------------------------------------------------------- processos (prioridades e tarefas de fundo)
// Comando com prioridade: fundo = CPU mínima (nice 19) + disco ocioso (ionice classe 3); conversão para quem assiste
// = nice 5 (abaixo do próprio app, que precisa continuar respondendo). nice/ionice trocam de programa sem mudar o
// número do processo, então os sinais (pausar/continuar/encerrar) chegam direto ao ffmpeg.
function prio(cmd, args, level) {
  let a = [cmd, ...args];
  if (level === 'bg') { if (NICE) a = [NICE, '-n', '19', ...a]; if (IONICE) a = [IONICE, '-c', '3', ...a]; }
  else if (level === 'play' && NICE) a = [NICE, '-n', '5', ...a];
  return spawn(a[0], a.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] });
}

// Tarefas de fundo (miniaturas, prévias e storyboards da pré-geração, compressão no NAS) PAUSAM de verdade
// (SIGSTOP) enquanto alguém assiste ou navega, e continuam (SIGCONT) quando o NAS fica livre: não disputam
// disco nem CPU com o vídeo. O tempo limite só conta enquanto a tarefa está rodando.
// Se o usuário pedir exatamente o item que uma tarefa de fundo está fazendo, ela deixa de ser pausada (promoteBg).
const bgProcs = new Set();
const promoted = new Map(); // etiqueta → quando foi pedida por um usuário
let bgPaused = false;
function promoteBg(tag) {
  promoted.set(tag, Date.now());
  for (const b of bgProcs) if (b.tag === tag && !b.fg) { b.fg = true; if (b.paused) { try { b.proc.kill('SIGCONT'); } catch { /* já saiu */ } b.paused = false; } }
}
function trackBg(proc, { tag = '', timeout = 0, onTimeout } = {}) {
  const b = { proc, tag, timeout, active: 0, paused: false, fg: !!(tag && promoted.has(tag)), onTimeout };
  bgProcs.add(b);
  proc.once('close', () => bgProcs.delete(b));
  bgTick(true);
  return b;
}
let bgLast = Date.now();
function bgTick(onlyPause = false) {
  const now = Date.now(); const dt = onlyPause ? 0 : now - bgLast; if (!onlyPause) bgLast = now;
  const busy = isBusy();
  bgPaused = busy && bgProcs.size > 0;
  for (const b of bgProcs) {
    const want = busy && !b.fg;
    if (want !== b.paused) { try { b.proc.kill(want ? 'SIGSTOP' : 'SIGCONT'); b.paused = want; } catch { /* já saiu */ } }
    if (!b.paused && b.timeout) { b.active += dt; if (b.active > b.timeout) { try { b.proc.kill('SIGKILL'); } catch { /* ignore */ } if (b.onTimeout) b.onTimeout(); } }
  }
}
setInterval(() => bgTick(), 1000).unref();
setInterval(() => { const now = Date.now(); for (const [k, t] of promoted) if (now - t > 30 * 60000) promoted.delete(k); }, 60000).unref();

function run(cmd, args, { timeout = 120000, maxBuffer = 64 * 1024 * 1024, bg = false, tag = '' } = {}) {
  return new Promise((resolve, reject) => {
    const p = prio(cmd, args, bg ? 'bg' : '');
    const out = []; let size = 0; let err = '';
    // fundo: o relógio do tempo limite para quando a tarefa é pausada; primeiro plano: relógio comum
    let timer = null;
    if (bg) trackBg(p, { tag, timeout });
    else timer = setTimeout(() => p.kill('SIGKILL'), timeout);
    p.stdout.on('data', (d) => { size += d.length; if (size <= maxBuffer) out.push(d); });
    p.stderr.on('data', (d) => { if (err.length < 8000) err += d; });
    p.on('error', (e) => { clearTimeout(timer); reject(e); });
    p.on('close', (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(Buffer.concat(out));
      else reject(new Error(`${cmd} saiu com código ${code}: ${err.trim().split('\n').slice(-3).join(' | ')}`));
    });
  });
}

/** Fila simples para limitar processos ffmpeg simultâneos (miniaturas, legendas). */
// fifo: ordem de chegada (o navegador pede de cima para baixo). bump(key) passa um pedido que já está
// esperando para a frente da fila: o app repete o pedido só das miniaturas visíveis na tela, então elas
// furam a fila de pedidos antigos (de pastas que o usuário já deixou ou bem abaixo na rolagem).
function makeQueue(concurrency, maxWaiting = Infinity, { lifo = false } = {}) {
  let active = 0; const waiting = [];
  const next = () => {
    if (active >= concurrency || !waiting.length) return;
    active++;
    const { fn, resolve, reject } = lifo ? waiting.pop() : waiting.shift();
    fn().then(resolve, reject).finally(() => { active--; next(); });
  };
  const q = (fn, key) => new Promise((resolve, reject) => {
    waiting.push({ fn, resolve, reject, key });
    // fila cheia: descarta os pedidos mais antigos (o usuário já rolou a tela para outro lugar)
    while (waiting.length > maxWaiting) waiting.shift().reject(new HttpError(503, 'Fila cheia'));
    next();
  });
  q.bump = (key) => {
    const i = waiting.findIndex((w) => w.key === key);
    if (i <= 0) return;
    const [w] = waiting.splice(i, 1);
    if (lifo) waiting.push(w); else waiting.unshift(w);
  };
  return q;
}
const thumbQueue = makeQueue(parseInt(process.env.THUMB_CONCURRENCY || '2', 10), 400);
const previewQueue = makeQueue(2, 60);
const subQueue = makeQueue(1);
const clipQueue = makeQueue(parseInt(process.env.PREVIEW_CONCURRENCY || '1', 10), 3);
// ffprobe: rápido, mas abrir uma pasta grande ou vários pedidos juntos disparavam dezenas ao mesmo tempo
const probeQueue = makeQueue(Math.max(2, Math.min(6, CORES)));

/** Evita trabalho duplicado para a mesma chave. */
const inflight = new Map();
function once(key, fn) {
  if (inflight.has(key)) return inflight.get(key);
  const p = fn().finally(() => inflight.delete(key));
  inflight.set(key, p);
  return p;
}

const exists = (p) => fsp.access(p).then(() => true, () => false);

// ---------------------------------------------------------------- atalhos
// Um atalho é um link simbólico para um arquivo da biblioteca (o "Organizar pastas" cria um na pasta de cada outra
// pessoa do vídeo). Para o app ele É o vídeo de verdade: mesmas tags, visualizações, miniaturas e prévias. No índice
// ele tem tipo próprio ('link'), então não é analisado, comprimido nem contado duas vezes.
const linkMap = new Map();   // caminho do atalho -> caminho do arquivo de verdade
const movedFrom = new Map(); // arquivo movido -> lugar novo (quem já estava assistindo, analisando ou comprimindo continua)
const canon = (rel) => linkMap.get(rel) || rel;
// para onde o atalho aponta (só arquivos dentro da biblioteca); null = link comum, tratado como antes
async function readLink(abs) {
  let to; try { to = path.resolve(path.dirname(abs), await fsp.readlink(abs)); } catch { return null; }
  if (!to.startsWith(ROOT + path.sep)) return null;
  const rel = relOf(to);
  return linkMap.get(rel) || rel;
}
const isLink = (abs) => fsp.lstat(abs).then((s) => s.isSymbolicLink(), () => false);
// cria (ou troca) um atalho, com caminho relativo: funciona também fora do app, na mesma pasta compartilhada.
// Nunca passa por cima de um arquivo de verdade
async function writeLink(targetAbs, linkAbs) {
  const cur = await fsp.lstat(linkAbs).catch(() => null);
  if (cur && !cur.isSymbolicLink()) throw new HttpError(409, 'Já existe um item com esse nome');
  const tmp = path.join(path.dirname(linkAbs), `.zv-lnk-${crypto.randomBytes(5).toString('hex')}`);
  await fsp.symlink(path.relative(path.dirname(linkAbs), targetAbs), tmp);
  try { await fsp.rename(tmp, linkAbs); } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  linkMap.set(relOf(linkAbs), relOf(targetAbs));
}
// caminho pedido pelo app -> arquivo a ler (segue o atalho; e o arquivo que acabou de mudar de pasta)
async function mediaAbs(p) {
  const abs = resolveSafe(p); const rel = relOf(abs);
  if (linkMap.has(rel)) return path.join(ROOT, linkMap.get(rel));
  if (movedFrom.has(rel) && !(await exists(abs))) return path.join(ROOT, movedFrom.get(rel));
  return abs;
}

// ---------------------------------------------------------------- listing
async function statSafe(p) { try { return await fsp.stat(p); } catch { return null; } }

// cache das listagens: reler e dar stat em centenas de arquivos num HD (disputando com o ffmpeg) é lento.
// Vale enquanto a pasta não mudar (mtime) e por no máximo 30s (tamanho/data de arquivos podem mudar).
const listCache = new Map();
const PENDING_GIF = Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7', 'base64');
async function listDir(rel) {
  const abs = resolveSafe(rel);
  const st = await statSafe(abs);
  if (!st) throw new HttpError(404, 'Pasta não encontrada');
  if (!st.isDirectory()) throw new HttpError(400, 'Não é uma pasta');
  const c = listCache.get(abs);
  let entries;
  if (c && c.mtime === st.mtimeMs && Date.now() - c.at < 30000) entries = c.entries;
  else {
    entries = await readEntries(abs, st);
    listCache.set(abs, { mtime: st.mtimeMs, at: Date.now(), entries });
    if (listCache.size > 300) listCache.delete(listCache.keys().next().value);
  }
  // tags e visualizações mudam sem mexer na pasta: sempre atuais
  return { path: relOf(abs), entries: entries.map((e) => { const r = relOf(path.join(abs, e.name)); return { ...e, tags: tagsOf(r), labels: labelsOf(r), views: viewsOf(r) }; }) };
}
async function readEntries(abs, st) {
  // pasta alterada depois da última indexação → atualiza só ela no índice, em segundo plano
  if (index && !indexBuilding && dirMtimes.get(abs) !== st.mtimeMs) indexBuilding = refreshDirs([abs]).catch((e) => console.warn('[busca]', e.message)).finally(() => { indexBuilding = null; });
  const dirents = await fsp.readdir(abs, { withFileTypes: true });
  const entries = [];
  const items = dirents.filter((d) => !isHidden(d.name));
  // stat em lotes para não estourar descritores em pastas enormes
  for (let i = 0; i < items.length; i += 64) {
    const chunk = items.slice(i, i + 64);
    const stats = await Promise.all(chunk.map((d) => statSafe(path.join(abs, d.name))));
    chunk.forEach((d, k) => {
      const s = stats[k];
      if (!s) return;
      const dir = s.isDirectory();
      entries.push({ name: d.name, type: dir ? 'dir' : typeOf(d.name), size: dir ? 0 : s.size, mtime: s.mtimeMs, _s: s, ...(!dir && d.isSymbolicLink() ? { link: '?' } : {}) });
    });
  }
  // a pasta de cache do app não aparece
  const out = [];
  for (const e of entries) {
    const s = e._s; delete e._s;
    if (e.link) {
      const to = await readLink(path.join(abs, e.name));
      if (to) { e.link = to; linkMap.set(relOf(path.join(abs, e.name)), to); } else delete e.link;
    }
    if (e.type === 'dir' && await isCacheDir(path.join(abs, e.name), s)) { cacheRels.add(relOf(path.join(abs, e.name))); continue; }
    out.push(e);
  }
  return out;
}

// ---------------------------------------------------------------- search index
let index = null; let indexBuiltAt = 0; let indexBuilding = null;
const dirMtimes = new Map(); // pasta -> data de alteração na última indexação (arquivo novo/apagado muda a data da pasta)

async function buildIndex() {
  const t0 = Date.now();
  const out = []; const foundCache = new Set(); const mt = new Map(); const links = new Map();
  const stack = [ROOT];
  const MAX = 1000000;
  while (stack.length && out.length < MAX) {
    const dir = stack.pop();
    const dst = await statSafe(dir); if (dst) mt.set(dir, dst.mtimeMs);
    let dirents;
    try { dirents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (isHidden(d.name)) continue;
      const abs = path.join(dir, d.name);
      let isDir = d.isDirectory(); let link = null;
      if (d.isSymbolicLink()) { const s = await statSafe(abs); if (!s) continue; isDir = s.isDirectory(); if (!isDir) link = await readLink(abs); }
      const rel = relOf(abs);
      if (link) { links.set(rel, link); out.push({ p: rel, n: norm(d.name), d: false, t: 'link', l: link }); continue; }
      if (isDir && await isCacheDir(abs)) { foundCache.add(rel); continue; } // cache do próprio app
      out.push({ p: rel, n: norm(d.name), d: isDir, t: isDir ? 'dir' : typeOf(d.name) });
      if (isDir) stack.push(abs);
    }
  }
  const oldVideos = index ? new Set(index.filter((it) => it.t === 'video').map((it) => it.p)) : null;
  index = out; indexBuiltAt = Date.now();
  // atalho criado enquanto a biblioteca era lida: continua conhecido se ainda existir
  for (const [k, v] of linkMap) if (!links.has(k) && await isLink(path.join(ROOT, k)) && await exists(path.join(ROOT, k))) links.set(k, v);
  linkMap.clear(); for (const [k, v] of links) linkMap.set(k, v);
  dirMtimes.clear(); for (const [k, v] of mt) dirMtimes.set(k, v);
  // vídeo novo na pasta: o ajudante do PC (esperando trabalho) é avisado na hora
  if (oldVideos && out.some((it) => it.t === 'video' && !oldVideos.has(it.p))) wakeWorkers();
  if ([...foundCache].join('\n') !== [...cacheRels].join('\n')) { cacheRels.clear(); for (const c of foundCache) cacheRels.add(c); if (engine) engine.emit('cacheRels', [...cacheRels]); }
  if (cacheRels.size) purgeCacheItems().catch((e) => console.error('cache purge', e));
  console.log(`[busca] índice com ${out.length} itens em ${Date.now() - t0}ms`);
  return out;
}

const parentRel = (p) => { const i = p.lastIndexOf('/'); return i < 0 ? '' : p.slice(0, i); };
const underRel = (p, pre) => pre === '' || p === pre || p.startsWith(pre + '/');

/**
 * Atualiza no índice só as pastas que mudaram (em vez de reler a biblioteca inteira): relê cada uma, entra nas
 * subpastas novas (ou renomeadas) e tira do índice o que sumiu, inclusive o conteúdo de subpastas apagadas.
 * Copiar uma pasta grande para o NAS deixava o servidor relendo tudo a cada 30 s; agora são só algumas pastas.
 */
async function refreshDirs(dirs) {
  if (!index) return getIndex();
  const t0 = Date.now();
  const scanned = new Set(); const gone = []; const added = []; const newCache = [];
  const stack = [...new Set(dirs)];
  while (stack.length) {
    const dir = stack.pop();
    if (scanned.has(dir)) continue;
    const st = await statSafe(dir);
    if (!st || !st.isDirectory()) { gone.push(relOf(dir)); continue; }
    scanned.add(dir);
    dirMtimes.set(dir, st.mtimeMs);
    let dirents;
    try { dirents = await fsp.readdir(dir, { withFileTypes: true }); } catch { continue; }
    for (const d of dirents) {
      if (isHidden(d.name)) continue;
      const abs = path.join(dir, d.name);
      let isDir = d.isDirectory(); let link = null;
      if (d.isSymbolicLink()) { const s2 = await statSafe(abs); if (!s2) continue; isDir = s2.isDirectory(); if (!isDir) link = await readLink(abs); }
      const rel = relOf(abs);
      if (link) { linkMap.set(rel, link); added.push({ p: rel, n: norm(d.name), d: false, t: 'link', l: link }); continue; }
      if (isDir && await isCacheDir(abs)) { if (!cacheRels.has(rel)) newCache.push(rel); continue; }
      added.push({ p: rel, n: norm(d.name), d: isDir, t: isDir ? 'dir' : typeOf(d.name) });
      if (isDir && !dirMtimes.has(abs)) stack.push(abs); // subpasta nova: o conteúdo dela também entra
    }
  }
  const scannedRel = new Set([...scanned].map(relOf));
  const keep = new Set(added.map((it) => it.p));
  // subpastas que existiam nas pastas relidas e não existem mais (apagadas/renomeadas): sai tudo o que havia dentro
  for (const it of index) if (it.d && scannedRel.has(parentRel(it.p)) && !keep.has(it.p)) gone.push(it.p);
  const oldVideos = new Set();
  const next = [];
  for (const it of index) {
    const replaced = scannedRel.has(parentRel(it.p));
    if (replaced || gone.some((g) => underRel(it.p, g))) { if (it.t === 'video') oldVideos.add(it.p); continue; }
    next.push(it);
  }
  for (const it of added) next.push(it);
  const linked = new Set(added.filter((it) => it.l).map((it) => it.p));
  for (const k of [...linkMap.keys()]) if ((scannedRel.has(parentRel(k)) && !linked.has(k)) || gone.some((g) => underRel(k, g))) linkMap.delete(k);
  for (const g of gone) for (const k of [...dirMtimes.keys()]) if (underRel(relOf(k), g)) dirMtimes.delete(k);
  index = next;
  if (added.some((it) => it.t === 'video' && !oldVideos.has(it.p))) wakeWorkers();
  if (newCache.length) { for (const c of newCache) cacheRels.add(c); if (engine) engine.emit('cacheRels', [...cacheRels]); purgeCacheItems().catch(() => {}); }
  for (const d of scanned) listCache.delete(d);
  console.log(`[busca] ${scanned.size} pasta(s) atualizada(s) no índice em ${Date.now() - t0}ms (${index.length} itens)`);
  return index;
}

// A cada 30 s confere só a data das pastas (rápido, não lê os arquivos): as que mudaram (arquivo novo, apagado
// ou renomeado) são relidas. Assim um vídeo novo entra na fila de reconhecimento em até ~30 s. Funciona também
// com arquivos copiados pela rede. Muitas pastas mudadas de uma vez → reconstrução completa (mais simples).
async function watchDirs() {
  if (!index || indexBuilding || !dirMtimes.size) return;
  const changed = [];
  const all = [...dirMtimes];
  for (let i = 0; i < all.length; i += 32) {
    const chunk = all.slice(i, i + 32);
    const sts = await Promise.all(chunk.map(([dir]) => statSafe(dir)));
    chunk.forEach(([dir, m], k) => { if (!sts[k] || sts[k].mtimeMs !== m) changed.push(dir); });
  }
  if (!changed.length || indexBuilding) return;
  indexBuilding = (changed.length > 300 ? buildIndex() : refreshDirs(changed))
    .catch((e) => console.warn('[busca]', e.message)).finally(() => { indexBuilding = null; });
}
setInterval(() => watchDirs().catch(() => {}), parseInt(process.env.WATCH_SECONDS || '30', 10) * 1000).unref();
// ajudantes esperando trabalho (o pedido fica aberto até ~40 s e responde assim que aparece algo)
let workerWaiters = [];
function wakeWorkers() { const w = workerWaiters; workerWaiters = []; for (const f of w) f(); }
function waitForWork(ms) {
  return new Promise((resolve) => {
    const done = () => { clearTimeout(t); resolve(); };
    const t = setTimeout(() => { workerWaiters = workerWaiters.filter((x) => x !== done); resolve(); }, ms);
    workerWaiters.push(done);
  });
}

async function getIndex() {
  const stale = Date.now() - indexBuiltAt > INDEX_TTL;
  if (!index || stale) {
    if (!indexBuilding) indexBuilding = buildIndex().finally(() => { indexBuilding = null; });
    if (!index) await indexBuilding; // primeira vez: espera; depois: usa o antigo enquanto reconstrói
  }
  return index;
}

// índice já com as últimas mudanças (espera a releitura, se houver uma pendente)
async function freshIndex() {
  for (let i = 0; i < 4; i++) {
    await getIndex();
    if (indexBuilding) await indexBuilding;
    if (indexBuiltAt) break;
  }
  return index;
}

async function search(q, scope, mediaOnly) {
  const terms = norm(q).split(/\s+/).filter(Boolean);
  if (!terms.length) return { results: [], total: 0 };
  const idx = await getIndex();
  let prefix = '';
  if (scope) { prefix = relOf(resolveSafe(scope)); if (prefix) prefix += '/'; }
  const results = [];
  let total = 0;
  for (const it of idx) {
    if (prefix && !it.p.startsWith(prefix)) continue;
    if (it.l) continue; // atalho: o vídeo de verdade já aparece
    if (mediaOnly && !(it.d || it.t === 'video' || it.t === 'audio')) continue;
    if (!terms.every((t) => it.n.includes(t))) continue;
    total++;
    if (results.length < 2000) results.push(it);
  }
  const qn = terms.join(' ');
  const score = (it) => (it.n === qn ? 0 : it.n.startsWith(terms[0]) ? 1 : 2) + (it.d ? 0 : 0.5);
  results.sort((a, b) => score(a) - score(b) || a.p.length - b.p.length);
  const top = results.slice(0, 300);
  const withStat = await Promise.all(top.map(async (it) => {
    const s = await statSafe(path.join(ROOT, it.p));
    return { path: it.p, name: path.posix.basename(it.p), type: it.t, size: s && !it.d ? s.size : 0, mtime: s ? s.mtimeMs : 0, tags: tagsOf(it.p), labels: labelsOf(it.p), views: viewsOf(it.p) };
  }));
  return { results: withStat, total, indexedAt: indexBuiltAt };
}

// ---------------------------------------------------------------- probe
const probeCache = new Map();
// cache de informações dos vídeos salvo em disco: depois de reiniciar não precisa rodar ffprobe de novo
const PROBE_FILE = path.join(CACHE, 'probe-cache.json');
let probeDirty = false;
try { for (const [k, v] of Object.entries(JSON.parse(fs.readFileSync(PROBE_FILE, 'utf8')))) probeCache.set(k, v); } catch { /* sem cache */ }
setInterval(() => {
  if (!probeDirty) return;
  probeDirty = false;
  const obj = Object.fromEntries([...probeCache.entries()].slice(-20000));
  fs.writeFile(PROBE_FILE + '.tmp', JSON.stringify(obj), (e) => { if (!e) fs.rename(PROBE_FILE + '.tmp', PROBE_FILE, () => {}); });
}, 30000).unref();

async function probe(abs) {
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Arquivo não encontrado');
  const key = `${abs}|${st.size}|${st.mtimeMs}`;
  if (probeCache.has(key)) return probeCache.get(key);
  return once('probe:' + key, async () => {
    const buf = await probeQueue(() => run(FFPROBE, ['-v', 'error', '-print_format', 'json', '-show_format', '-show_streams', abs], { timeout: 30000 }));
    const j = JSON.parse(buf.toString());
    const streams = j.streams || [];
    const tag = (s, k) => (s.tags && (s.tags[k] || s.tags[k.toUpperCase()])) || '';
    const v = streams.find((s) => s.codec_type === 'video' && !(s.disposition && s.disposition.attached_pic));
    let fps = 0;
    if (v && v.avg_frame_rate && v.avg_frame_rate.includes('/')) {
      const [a, b] = v.avg_frame_rate.split('/').map(Number); if (b) fps = a / b;
    }
    const audio = streams.filter((s) => s.codec_type === 'audio').map((s, i) => ({
      index: i, codec: s.codec_name, profile: s.profile || '', channels: s.channels || 0, bitrate: parseInt(s.bit_rate || (s.tags && (s.tags.BPS || s.tags['BPS-eng'])) || 0, 10) || 0,
      lang: tag(s, 'language'), title: tag(s, 'title'), default: !!(s.disposition && s.disposition.default),
    }));
    const TEXT_SUBS = ['subrip', 'ass', 'ssa', 'webvtt', 'mov_text', 'text', 'srt'];
    const subs = streams.filter((s) => s.codec_type === 'subtitle').map((s, i) => ({
      index: i, codec: s.codec_name, lang: tag(s, 'language'), title: tag(s, 'title'),
      default: !!(s.disposition && s.disposition.default), forced: !!(s.disposition && s.disposition.forced),
      text: TEXT_SUBS.includes(s.codec_name),
    }));
    let rot = 0;
    if (v) {
      const sd = (v.side_data_list || []).find((d) => d.rotation != null);
      rot = Math.round(parseFloat(sd ? sd.rotation : (v.tags && v.tags.rotate) || 0) || 0);
    }
    const info = {
      duration: parseFloat((j.format && j.format.duration) || (v && v.duration) || 0) || 0,
      format: (j.format && j.format.format_name) || '',
      bitrate: parseInt((j.format && j.format.bit_rate) || 0, 10),
      title: (j.format && j.format.tags && (j.format.tags.title || j.format.tags.TITLE)) || '',
      start: parseFloat((j.format && j.format.start_time) || 0) || 0,
      // vídeos de celular costumam ser gravados deitados com marcação de rotação (90°/270°):
      // largura/altura informadas já são as de exibição (como o navegador e o ffmpeg mostram)
      video: v ? { codec: v.codec_name, profile: v.profile || '', level: v.level || 0, rotation: rot,
        width: Math.abs(rot) % 180 === 90 ? v.height : v.width, height: Math.abs(rot) % 180 === 90 ? v.width : v.height, pix_fmt: v.pix_fmt || '', fps,
        start: parseFloat(v.start_time || (j.format && j.format.start_time) || 0) || 0 } : null,
      audio, subs,
    };
    probeCache.set(key, info); probeDirty = true;
    if (probeCache.size > 20000) probeCache.delete(probeCache.keys().next().value);
    return info;
  });
}

/** Legendas externas (.srt/.vtt/.ass) na mesma pasta com o mesmo nome base. */
async function sidecarSubs(abs) {
  const dir = path.dirname(abs);
  const base = norm(path.basename(abs, path.extname(abs)));
  let names = [];
  try { names = await fsp.readdir(dir); } catch { return []; }
  const subs = names.filter((n) => typeOf(n) === 'subtitle');
  const videosInDir = names.filter((n) => typeOf(n) === 'video').length;
  return subs
    .filter((n) => norm(n).startsWith(base) || videosInDir === 1)
    .map((n) => {
      const stem = path.basename(n, path.extname(n));
      const rest = stem.length > base.length && norm(stem).startsWith(base) ? stem.slice(base.length).replace(/^[ ._-]+/, '') : '';
      return { path: relOf(path.join(dir, n)), name: n, label: rest || path.extname(n).slice(1).toUpperCase() };
    });
}

// ---------------------------------------------------------------- streaming (arquivo original)
async function serveFile(req, res, abs, { download = false, cache = false, immutable = false } = {}) {
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Arquivo não encontrado');
  const type = MIME[extOf(abs)] || 'application/octet-stream';
  const headers = {
    'Content-Type': type, 'Accept-Ranges': 'bytes',
    'Last-Modified': new Date(st.mtimeMs).toUTCString(),
    // imutável: a URL traz a data do arquivo (v=…), então o navegador nunca precisa perguntar de novo
    'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : cache ? 'public, max-age=86400' : 'private, max-age=0, must-revalidate',
  };
  if (download) headers['Content-Disposition'] = `attachment; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`;
  // arquivos da biblioteca nunca rodam como página do app: um SVG com <script> aberto direto
  // fica numa origem isolada (sandbox) e o navegador não "adivinha" outro tipo
  headers['X-Content-Type-Options'] = 'nosniff';
  if (!/^(video|audio)\//.test(type)) headers['Content-Security-Policy'] = "sandbox; default-src 'none'; img-src 'self' data:; style-src 'unsafe-inline'";
  const range = req.headers.range;
  let start = 0; let end = st.size - 1; let code = 200;
  if (range && /^bytes=/.test(range)) {
    const m = range.replace(/^bytes=/, '').split(',')[0].split('-');
    if (m[0] === '') { start = Math.max(0, st.size - parseInt(m[1], 10)); }
    else { start = parseInt(m[0], 10); if (m[1]) end = Math.min(parseInt(m[1], 10), st.size - 1); }
    if (isNaN(start) || isNaN(end) || start > end || start >= st.size) {
      res.writeHead(416, { 'Content-Range': `bytes */${st.size}` }); return res.end();
    }
    code = 206; headers['Content-Range'] = `bytes ${start}-${end}/${st.size}`;
  }
  headers['Content-Length'] = end - start + 1;
  res.writeHead(code, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(abs, { start, end, highWaterMark: 256 * 1024 });
  stream.on('error', (e) => { console.warn('[arquivo]', e.message); res.destroy(); });
  stream.pipe(res);
  const media = /^(video|audio)\//.test(type) && end - start > 4 * 1024 * 1024;
  if (media) activeStreams++;
  res.on('close', () => { stream.destroy(); if (media) activeStreams--; });
}

// ---------------------------------------------------------------- transcodificação
function targetSize(info, h) {
  const v = info.video;
  if (!v || !v.width || !v.height) return null;
  // a qualidade (720p, 1080p…) vale para o lado menor, assim um vídeo vertical "720p" fica 720×1280
  const short = Math.min(v.width, v.height);
  const k = h ? Math.min(1, h / short) : 1;
  const ev = (x) => Math.max(2, Math.round(x / 2) * 2);
  return { w: ev(v.width * k), h: ev(v.height * k) };
}

function videoEncodeArgs(info, h, hw, keyint) {
  const size = targetSize(info, h);
  // limite de bitrate pelo lado menor (do maior para o menor: chaves numéricas em objeto ficam em ordem crescente)
  const tiers = [[2160, 16000], [1440, 10000], [1080, 6000], [720, 3500], [480, 1600], [0, 900]];
  const short = size ? Math.min(size.w, size.h) : 720;
  const maxrate = tiers.find(([k]) => short >= k)[1];
  const args = [];
  if (hw === 'vaapi') {
    args.push('-vf', `format=nv12|vaapi,hwupload,scale_vaapi=w=${size ? size.w : -2}:h=${size ? size.h : -2}`);
    args.push('-c:v', 'h264_vaapi', '-qp', '23', '-b:v', `${maxrate}k`, '-maxrate', `${maxrate}k`);
  } else {
    args.push('-vf', size ? `scale=${size.w}:${size.h},format=yuv420p` : 'format=yuv420p');
    args.push('-c:v', 'libx264', '-preset', X264_PRESET, '-crf', '23', '-profile:v', 'high', '-level', '4.1',
      '-maxrate', `${maxrate}k`, '-bufsize', `${maxrate * 2}k`, '-threads', String(X264_THREADS));
  }
  if (keyint) args.push('-force_key_frames', `expr:gte(t,n_forced*${keyint})`);
  return args;
}

function hwInputArgs(hw) {
  if (hw === 'vaapi') {
    return ['-init_hw_device', `vaapi=va:${VAAPI_DEVICE}`, '-filter_hw_device', 'va',
      '-hwaccel', 'vaapi', '-hwaccel_device', 'va', '-hwaccel_output_format', 'vaapi'];
  }
  return [];
}

const AUDIO_ARGS = ['-c:a', 'aac', '-ac', '2', '-b:a', '192k'];

// Conversões ao vivo ao mesmo tempo (cada uma usa vários núcleos): acima disso o NAS inteiro trava.
// Por padrão, metade dos núcleos (mín. 1, máx. 4); com GPU (VA-API) a CPU quase não trabalha, então até 4.
// Cada conversão usa no máximo (núcleos − 1) threads: sobra sempre um núcleo para o sistema e para o app.
const TRANSCODE_MAX = Math.max(1, parseInt(process.env.TRANSCODE_MAX || '0', 10) || (HWACCEL === 'vaapi' ? 4 : Math.min(4, Math.floor(CORES / 2)) || 1));
const X264_THREADS = Math.max(1, CORES - 1);
let liveTranscodes = 0; // conversões progressivas em andamento (as do HLS são contadas pelos processos ativos)
const activeTranscodes = () => liveTranscodes + [...hlsJobs.values()].filter((j) => j.proc).length;
const transcodeBusyMsg = 'O NAS já está convertendo outros vídeos agora. Tente de novo em instantes ou escolha a qualidade Original.';
// Espera uma vaga por alguns segundos (ao pular no vídeo, a conversão antiga demora um instante para fechar).
// Antes de desistir, encerra conversões do HLS que ninguém está mais pedindo.
async function waitTranscodeSlot(res, ownJob = null) {
  const deadline = Date.now() + 5000;
  while (activeTranscodes() >= TRANSCODE_MAX) {
    const now = Date.now();
    for (const j of hlsJobs.values()) if (j.proc && j !== ownJob && now - j.lastReq > 15000) { j.proc.removeAllListeners('close'); j.proc.kill('SIGKILL'); j.proc = null; }
    if (activeTranscodes() < TRANSCODE_MAX) break;
    if (now > deadline) throw new HttpError(503, transcodeBusyMsg);
    if (res && res.destroyed) return false;
    await new Promise((r) => setTimeout(r, 200));
  }
  return true;
}

/**
 * Stream MP4 fragmentado progressivo (remux ou transcode) a partir do tempo t.
 * Usado por navegadores com suporte a vídeo progressivo sem Content-Length (Chrome, Firefox, Android).
 */
async function serveProgressive(req, res, abs, q) {
  const info = await probe(abs);
  const t = Math.max(0, parseFloat(q.get('t') || '0') || 0);
  const mode = q.get('mode') === 'transcode' ? 'transcode' : 'remux';
  const audioIdx = parseInt(q.get('audio') || '0', 10) || 0;
  const h = parseInt(q.get('h') || '0', 10) || 0;
  const audioOnly = !info.video;
  // exact=1 (navegadores baseados no Chrome): a linha do tempo começa no ponto pedido; os quadros desde o
  // quadro-chave anterior vão junto com tempo negativo e o navegador os decodifica sem mostrar. Sem isso,
  // o vídeo começa no quadro-chave — às vezes vários segundos antes do ponto pedido (o "avançar" parecia voltar).
  const exact = mode === 'remux' && !audioOnly && q.get('exact') === '1';
  const L = mode === 'remux' && !audioOnly && !exact ? await landing(abs, t) : t;

  const build = (hw) => {
    const a = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    if (mode === 'transcode' && !audioOnly) a.push(...hwInputArgs(hw));
    const remuxVideo = mode === 'remux' && !audioOnly;
    // Remux (vídeo copiado): o navegador ignora deslocamentos iniciais entre faixas no MP4 fragmentado,
    // então áudio e vídeo precisam começar exatamente no mesmo instante: o áudio é cortado/preenchido
    // com silêncio para começar no keyframe L, a linha do tempo é zerada em L (o cliente usa L como
    // deslocamento) e o delay_moov grava edit lists que compensam o atraso dos B-frames.
    if (remuxVideo) {
      if (t > 0) a.push('-noaccurate_seek', '-ss', t.toFixed(3));
    } else if (t > 0) a.push('-ss', t.toFixed(3));
    a.push('-i', abs);
    if (audioOnly) a.push('-vn'); else a.push('-map', '0:v:0');
    if (info.audio.length) a.push('-map', `0:a:${Math.min(audioIdx, info.audio.length - 1)}`);
    if (!audioOnly) {
      if (mode === 'remux') a.push('-c:v', 'copy');
      else a.push(...videoEncodeArgs(info, h, hw, 2));
    }
    if (remuxVideo && info.audio.length) a.push('-af', exact ? 'aresample=48000:async=1' : `aresample=48000:async=1:first_pts=${Math.round((L - t) * 48000)}`);
    a.push(...AUDIO_ARGS, '-sn', '-dn', '-map_metadata', '-1', '-max_muxing_queue_size', '4096');
    if (remuxVideo && !exact) a.push('-output_ts_offset', (t - L).toFixed(4));
    a.push('-movflags', `frag_keyframe+empty_moov+${remuxVideo ? 'delay_moov+' : ''}default_base_moof`,
      '-frag_duration', '1000000', '-f', 'mp4', 'pipe:1');
    return a;
  };

  const heavy = mode === 'transcode' && !audioOnly && req.method !== 'HEAD';
  if (heavy && !(await waitTranscodeSlot(res))) return;
  res.writeHead(200, { 'Content-Type': audioOnly ? 'audio/mp4' : 'video/mp4', 'Cache-Control': 'no-store', 'X-Start-Time': String(L) });
  if (req.method === 'HEAD') return res.end();

  let proc = null; let closed = false;
  if (heavy) liveTranscodes++;
  const start = (hw) => {
    let sent = 0; let err = '';
    // conversão: prioridade um pouco abaixo do app (nice 5); cópia simples (remux) quase não usa CPU
    proc = heavy ? prio(FFMPEG, build(hw), 'play') : spawn(FFMPEG, build(hw), { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout.on('data', (d) => { sent += d.length; if (!res.write(d)) { proc.stdout.pause(); res.once('drain', () => proc && proc.stdout.resume()); } });
    proc.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
    proc.on('error', (e) => { console.warn('[transcode]', e.message); if (!closed) res.destroy(); });
    proc.on('close', (code) => {
      if (closed) return;
      if (code !== 0 && sent === 0 && hw !== 'none') { console.warn('[transcode] hw falhou, usando software:', err.trim()); return start('none'); }
      if (code !== 0 && err) console.warn('[transcode]', err.trim().split('\n').slice(-2).join(' | '));
      res.end();
    });
  };
  start(mode === 'transcode' ? HWACCEL : 'none');
  activeStreams++;
  res.on('close', () => { closed = true; activeStreams--; if (heavy) liveTranscodes--; if (proc) proc.kill('SIGKILL'); });
}

/** Tempo do keyframe imediatamente anterior a t (onde um remux com -c:v copy realmente começa). */
/**
 * Primeiro keyframe que o ffmpeg vai emitir ao copiar o vídeo a partir de s (tempos relativos ao
 * início do arquivo). Usa o mesmo mecanismo de busca do ffmpeg (ffprobe -read_intervals).
 */
const landingCache = new Map();
async function landing(abs, s) {
  const info = await probe(abs);
  const fs0 = info.start || 0;
  const key = `${abs}|${info.duration}|${s.toFixed(3)}`;
  if (landingCache.has(key)) return landingCache.get(key);
  let L = s;
  try {
    const ri = s > 0 ? `${(s + fs0).toFixed(3)}%+#300` : '%+#300';
    const out = await probeQueue(() => run(FFPROBE, ['-v', 'error', '-read_intervals', ri, '-select_streams', 'v:0',
      '-show_entries', 'packet=pts_time,flags', '-of', 'csv=p=0', abs], { timeout: 15000 }));
    for (const line of out.toString().split('\n')) {
      const [pts, flags] = line.split(',');
      const v = parseFloat(pts);
      if (flags && flags.includes('K') && isFinite(v)) { L = v - fs0; break; }
    }
  } catch { /* usa s */ }
  landingCache.set(key, L);
  if (landingCache.size > 500) landingCache.delete(landingCache.keys().next().value);
  return L;
}

/**
 * Plano de remux para o tempo t: s = onde buscar, l = onde o vídeo realmente começa (linha do tempo zero).
 * O ffmpeg recua 3/23s ao buscar em vídeos com B-frames; buscar 0,16s depois de um keyframe faz
 * ffmpeg e ffprobe caírem sempre no mesmo keyframe.
 */
async function remuxPlan(abs, t) {
  if (t <= 0.2) return { s: 0, l: await landing(abs, 0) };
  let k0 = await landing(abs, t);
  // ponto pedido logo antes de um quadro-chave (ex.: 30 s com o quadro-chave em 30,02 s): começa nele, em vez de
  // voltar um GOP inteiro (que podem ser vários segundos a carregar antes de chegar no ponto)
  if (k0 < t - 0.5) { const k1 = await landing(abs, t + 0.5); if (k1 > t - 0.05 && k1 <= t + 0.5) k0 = k1; }
  const s = Math.max(0, (k0 <= t + 0.55 ? k0 : t) + 0.16);
  return { s, l: await landing(abs, s) };
}

// ---------------------------------------------------------------- HLS sob demanda (iPhone/Safari)
const hlsJobs = new Map(); // sid -> job

function hlsSid(abs, h, audio) { return sha1(`${abs}|${h}|${audio}`).slice(0, 16); }

async function hlsPlaylist(abs, q) {
  const info = await probe(abs);
  const h = parseInt(q.get('h') || '0', 10) || 0;
  const audio = parseInt(q.get('audio') || '0', 10) || 0;
  const sid = hlsSid(abs, h, audio);
  if (!hlsJobs.has(sid)) {
    hlsJobs.set(sid, { sid, abs, h, audio, info, dir: path.join(CACHE, 'hls', sid), proc: null, start: -1, lastReq: Date.now() });
  }
  const dur = info.duration || 0;
  const n = Math.max(1, Math.ceil(dur / SEG));
  let m = `#EXTM3U\n#EXT-X-VERSION:3\n#EXT-X-TARGETDURATION:${SEG}\n#EXT-X-MEDIA-SEQUENCE:0\n#EXT-X-PLAYLIST-TYPE:VOD\n`;
  for (let i = 0; i < n; i++) {
    const d = i === n - 1 ? Math.max(0.1, dur - SEG * i) : SEG;
    m += `#EXTINF:${d.toFixed(3)},\nseg.ts?sid=${sid}&n=${i}\n`;
  }
  return m + '#EXT-X-ENDLIST\n';
}

function hlsStartJob(job, n, hw = HWACCEL) {
  if (job.proc) { job.proc.removeAllListeners('close'); job.proc.kill('SIGKILL'); }
  fs.mkdirSync(job.dir, { recursive: true });
  const info = job.info;
  const audioOnly = !info.video;
  const t = n * SEG;
  const a = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
  if (!audioOnly) a.push(...hwInputArgs(hw));
  if (t > 0) a.push('-ss', String(t));
  a.push('-i', job.abs);
  if (audioOnly) a.push('-vn'); else a.push('-map', '0:v:0');
  if (info.audio.length) a.push('-map', `0:a:${Math.min(job.audio, info.audio.length - 1)}`);
  if (!audioOnly) a.push(...videoEncodeArgs(info, job.h, hw, SEG));
  a.push(...AUDIO_ARGS, '-sn', '-dn', '-map_metadata', '-1', '-max_muxing_queue_size', '4096',
    '-output_ts_offset', String(t), '-f', 'hls', '-hls_time', String(SEG), '-start_number', String(n),
    '-hls_list_size', '0', '-hls_flags', 'temp_file+independent_segments', '-hls_segment_type', 'mpegts',
    '-hls_segment_filename', path.join(job.dir, 's%05d.ts'), path.join(job.dir, 'ffmpeg.m3u8'));
  const proc = audioOnly ? spawn(FFMPEG, a, { stdio: ['ignore', 'ignore', 'pipe'] }) : prio(FFMPEG, a, 'play');
  if (proc.stdout) proc.stdout.resume(); // saída vai para arquivos; nada a ler aqui
  let err = '';
  proc.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
  proc.on('error', (e) => { err += e.message; }); // ex.: ffmpeg sumiu; o 'close' em seguida marca o erro
  proc.on('close', (code) => {
    if (job.proc !== proc) return;
    job.proc = null; job.done = code === 0;
    if (code !== 0 && hw !== 'none' && !fs.existsSync(segPath(job, n))) {
      console.warn('[hls] hw falhou, usando software:', err.trim());
      return hlsStartJob(job, n, 'none');
    }
    if (code !== 0 && code !== null) { job.error = err.trim(); console.warn('[hls]', job.error.split('\n').slice(-2).join(' | ')); }
  });
  job.proc = proc; job.start = n; job.done = false; job.error = null;
}

const segPath = (job, n) => path.join(job.dir, `s${String(n).padStart(5, '0')}.ts`);

/** Segmento mais alto já gerado pela tarefa atual. */
function hlsLatest(job) {
  let k = job.start;
  while (fs.existsSync(segPath(job, k))) k++;
  return k - 1;
}

async function hlsSegment(req, res, q) {
  const job = hlsJobs.get(q.get('sid') || '');
  if (!job) throw new HttpError(404, 'Sessão expirada');
  const n = parseInt(q.get('n') || '0', 10);
  job.lastReq = Date.now();
  const file = segPath(job, n);
  if (!(await exists(file))) {
    const running = job.proc && n >= job.start && n <= hlsLatest(job) + 4;
    if (!running) {
      if (!job.proc && job.info.video && !(await waitTranscodeSlot(res, job))) return;
      hlsStartJob(job, n);
    }
    const deadline = Date.now() + 60000;
    while (!(await exists(file))) {
      if (Date.now() > deadline) throw new HttpError(504, 'Tempo esgotado gerando segmento');
      if (!job.proc && !(await exists(file))) {
        if (job.error) throw new HttpError(500, 'Falha na conversão');
        if (job.info.video && !(await waitTranscodeSlot(res, job))) return;
        hlsStartJob(job, n);
      }
      if (res.destroyed) return;
      await new Promise((r) => setTimeout(r, 150));
    }
  }
  const data = await fsp.readFile(file);
  res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Content-Length': data.length, 'Cache-Control': 'no-store' });
  res.end(data);
}

// limpeza de sessões HLS ociosas
setInterval(() => {
  const now = Date.now();
  for (const [sid, job] of hlsJobs) {
    if (job.proc && now - job.lastReq > 90000) { job.proc.kill('SIGKILL'); job.proc = null; }
    if (now - job.lastReq > 30 * 60000) { fs.rm(job.dir, { recursive: true, force: true }, () => {}); hlsJobs.delete(sid); }
  }
}, 30000).unref();

// ---------------------------------------------------------------- miniaturas
async function thumbnail(abs, t, width, { bg = false, hq = false } = {}) {
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Arquivo não encontrado');
  const key = sha1(`${abs}|${st.size}|${st.mtimeMs}|${t}|${width}${hq ? '|hq' : ''}`);
  const out = path.join(CACHE, 'thumbs', key.slice(0, 2), key + '.jpg');
  if (await exists(out)) return out;
  const failMark = out + '.fail';
  if (await exists(failMark)) throw new HttpError(404, 'Sem miniatura');
  const queue = t === 'auto' ? thumbQueue : previewQueue;
  if (!bg) { queue.bump(key); if (inflight.has('thumb:' + key)) promoteBg('thumb:' + key); } // pedido repetido da tela: passa na frente (e não pausa)
  return once('thumb:' + key, () => queue(async () => {
    await fsp.mkdir(path.dirname(out), { recursive: true });
    let at = 0; let info = null;
    try { info = await probe(abs); } catch { /* ignore */ }
    if (t === 'auto' && typeOf(abs) === 'image') at = 0;
    else if (t === 'auto') {
      const d = info ? info.duration : 0;
      at = d > 0 ? Math.min(d * 0.15, Math.max(0, d - 1)) : 5;
    } else at = Math.max(0, parseFloat(t) || 0);
    const tmp = out + '.' + process.pid + '.tmp.jpg';
    // sem -ss quando é 0: o leitor de JPEG do ffmpeg não gera nada com -ss (nem -ss 0)
    const isImg = typeOf(abs) === 'image';
    // vídeo: decodifica só o quadro-chave mais próximo (~40% mais rápido; para miniatura não precisa ser exato)
    const fast = isImg ? [] : ['-skip_frame', 'nokey', '-noaccurate_seek'];
    let useFast = true;
    const attempt = (ss) => run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', ...(useFast ? fast : []), ...(ss > 0 ? ['-ss', ss.toFixed(2)] : []), '-i', abs,
      '-map', '0:v:0', '-frames:v', '1', '-vf', `scale=${width}:-2:flags=bilinear`, '-q:v', hq ? '3' : t === 'auto' ? '4' : '7', '-y', tmp], { timeout: 30000, bg, tag: 'thumb:' + key });
    try {
      await attempt(at).catch(() => {});
      if (!(await exists(tmp))) { useFast = false; await attempt(at).catch(() => {}); } // sem quadro-chave útil: modo exato
      if (!(await exists(tmp))) await attempt(0);
      if (!(await exists(tmp))) throw new Error('sem frame');
      await fsp.rename(tmp, out);
      return out;
    } catch (e) {
      fsp.rm(tmp, { force: true }).catch(() => {});
      if (t === 'auto') await fsp.writeFile(failMark, String(e.message)).catch(() => {});
      throw new HttpError(404, 'Sem miniatura');
    }
  }, key));
}

// ---------------------------------------------------------------- prévia em vídeo (estilo YouTube)
/**
 * Clipe curto e mudo (≈10s) com trechos de vários pontos do vídeo, em 16:9 pequeno.
 * Gerado uma vez e guardado no cache.
 */
async function previewClip(abs, { bg = false } = {}) {
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Arquivo não encontrado');
  const key = sha1(`${abs}|${st.size}|${st.mtimeMs}|pv1`);
  const out = path.join(CACHE, 'previews', key.slice(0, 2), key + '.mp4');
  if (await exists(out)) return out;
  if (await exists(out + '.fail')) throw new HttpError(404, 'Sem prévia');
  if (!bg && inflight.has('clip:' + key)) promoteBg('clip:' + key);
  return once('clip:' + key, () => clipQueue(async () => {
    const info = await probe(abs);
    if (!info.video) throw new HttpError(404, 'Sem vídeo');
    const d = info.duration || 0;
    const LEN = 2;
    let parts;
    if (d <= 0) parts = [[0, 8]];
    else if (d < 14) parts = [[0, Math.min(d, 10)]];
    else {
      const n = d < 60 ? 3 : 5;
      parts = Array.from({ length: n }, (_, i) => [Math.min(d * (0.1 + (0.75 * i) / (n - 1)), d - LEN - 0.5), LEN]);
    }
    const args = ['-hide_banner', '-loglevel', 'error', '-nostdin'];
    for (const [ss, t] of parts) args.push('-ss', ss.toFixed(2), '-t', String(t), '-i', abs);
    const W = 384; const H = 216;
    const chains = parts.map((_, i) => `[${i}:v:0]scale=${W}:${H}:force_original_aspect_ratio=increase,crop=${W}:${H},fps=24,setsar=1,format=yuv420p[v${i}]`);
    const filter = chains.join(';') + ';' + parts.map((_, i) => `[v${i}]`).join('') + `concat=n=${parts.length}:v=1:a=0[out]`;
    await fsp.mkdir(path.dirname(out), { recursive: true });
    const tmp = out + '.' + process.pid + '.tmp.mp4';
    args.push('-filter_complex', filter, '-map', '[out]', '-an', '-c:v', 'libx264', '-preset', 'veryfast', '-crf', '30',
      '-profile:v', 'main', '-level', '3.1', '-movflags', '+faststart', '-y', tmp);
    try {
      await run(FFMPEG, args, { timeout: 120000, bg, tag: 'clip:' + key });
      await fsp.rename(tmp, out);
      return out;
    } catch (e) {
      fsp.rm(tmp, { force: true }).catch(() => {});
      await fsp.writeFile(out + '.fail', String(e.message)).catch(() => {});
      console.warn('[prévia]', path.basename(abs), e.message);
      throw new HttpError(404, 'Sem prévia');
    }
  }));
}

// ---------------------------------------------------------------- storyboard (prévia da barra de progresso)
// Folhas de 10×10 miniaturas (160×90) cobrindo o vídeo todo, geradas de uma vez lendo só os quadros-chave.
// Com elas a prévia ao arrastar a barra é instantânea (antes: um ffmpeg por posição).
const sbQueue = makeQueue(1, 6);
const SB = { cols: 10, rows: 10, w: 160, h: 90 };
async function storyboardInfo(abs) {
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Arquivo não encontrado');
  const key = sha1(`${abs}|${st.size}|${st.mtimeMs}|sb1`);
  return { key, dir: path.join(CACHE, 'storyboards', key.slice(0, 2), key) };
}
async function storyboard(abs, { bg = false, wait = true } = {}) {
  const { key, dir } = await storyboardInfo(abs);
  const meta = path.join(dir, 'meta.json');
  const done = await loadJSON(meta, null);
  if (done) return done;
  if (await exists(dir + '.fail')) return { ready: false, failed: true };
  if (!bg && inflight.has('sb:' + key)) promoteBg('sb:' + key);
  const job = once('sb:' + key, () => sbQueue(async () => {
    const info = await probe(abs);
    if (!info.video || !info.duration) throw new HttpError(404, 'Sem vídeo');
    const interval = Math.max(2, info.duration / 240); // até 240 quadros (3 folhas)
    const tmp = dir + '.tmp' + process.pid;
    await fsp.rm(tmp, { recursive: true, force: true });
    await fsp.mkdir(tmp, { recursive: true });
    try {
      await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-skip_frame', 'nokey', '-i', abs, '-map', '0:v:0', '-an', '-sn',
        '-vf', `fps=1/${interval.toFixed(3)},scale=${SB.w}:${SB.h}:force_original_aspect_ratio=decrease:flags=fast_bilinear,pad=${SB.w}:${SB.h}:(ow-iw)/2:(oh-ih)/2,tpad=stop_mode=clone:stop=240,tile=${SB.cols}x${SB.rows}`,
        // o trecho depois do último quadro-chave repete o último quadro (antes a prévia do fim do vídeo ficava preta)
        '-frames:v', String(Math.ceil(Math.ceil(info.duration / interval) / (SB.cols * SB.rows))), '-q:v', '5', '-y', path.join(tmp, 'sb_%d.jpg')], { timeout: 15 * 60000, bg, tag: 'sb:' + key });
      const sheets = (await fsp.readdir(tmp)).filter((n) => /^sb_\d+\.jpg$/.test(n)).length;
      if (!sheets) throw new Error('sem quadros');
      const m = { ready: true, interval, count: Math.ceil(info.duration / interval), sheets, ...SB, v: key.slice(0, 12) };
      await fsp.writeFile(path.join(tmp, 'meta.json'), JSON.stringify(m));
      await fsp.rm(dir, { recursive: true, force: true });
      await fsp.mkdir(path.dirname(dir), { recursive: true });
      await fsp.rename(tmp, dir);
      return m;
    } catch (e) {
      await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
      if (!(e instanceof HttpError && e.code === 503)) await fsp.writeFile(dir + '.fail', String(e.message)).catch(() => {});
      throw e;
    }
  }));
  if (!wait) { job.catch(() => {}); return { ready: false }; }
  return job;
}

// ---------------------------------------------------------------- pré-geração em segundo plano
// Percorre a biblioteca e deixa miniaturas, prévias e storyboards prontos, com prioridade mínima de CPU.
// Pausa enquanto alguém assiste ou navega (pedidos recentes), para não disputar disco/CPU.
let activeStreams = 0;          // vídeos sendo transmitidos agora
let lastUserActivity = 0;       // último pedido de miniatura/prévia/storyboard vindo de um usuário
const pregen = { enabled: PREGEN !== 'off', running: false, total: 0, done: 0, current: '', last: 0 };
const isBusy = () => activeStreams > 0 || [...hlsJobs.values()].some((j) => j.proc) || Date.now() - lastUserActivity < 8000;
async function pregenPass() {
  if (!pregen.enabled || pregen.running) return;
  pregen.running = true;
  try {
    const idx = await getIndex();
    const vids = idx.filter((it) => it.t === 'video' || (it.t === 'image' && THUMBNAILS));
    pregen.total = vids.length; pregen.done = 0;
    for (const it of vids) {
      while (isBusy()) await new Promise((r) => setTimeout(r, 5000));
      const abs = path.join(ROOT, it.p);
      pregen.current = it.p;
      try {
        if (THUMBNAILS) await thumbnail(abs, 'auto', 320, { bg: true });
        if (it.t === 'video' && PREGEN === 'all') {
          if (PREVIEWS) await previewClip(abs, { bg: true }).catch(() => {});
          await storyboard(abs, { bg: true }).catch(() => {});
        }
      } catch { /* arquivo problemático: segue */ }
      pregen.done++;
    }
  } finally {
    pregen.running = false; pregen.current = ''; pregen.last = Date.now();
  }
}
if (pregen.enabled) {
  setTimeout(() => pregenPass().catch(() => {}), 45000).unref();
  setInterval(() => pregenPass().catch(() => {}), 30 * 60000).unref(); // pega arquivos novos
}

// ---------------------------------------------------------------- legendas
function srtToVtt(text) {
  text = text.replace(/^﻿/, '').replace(/\r/g, '');
  return 'WEBVTT\n\n' + text.replace(/(\d{1,2}:\d{2}:\d{2}),(\d{1,3})/g, '$1.$2').replace(/^\d+\n(?=\d{1,2}:\d{2})/gm, '');
}

function decodeText(buf) {
  const utf8 = buf.toString('utf8');
  if (!utf8.includes('�')) return utf8;
  return buf.toString('latin1'); // legendas antigas em Windows-1252/ISO-8859-1
}

async function subtitle(q) {
  const file = q.get('file');
  if (file) {
    const abs = resolveSafe(file);
    const ext = extOf(abs);
    const buf = await fsp.readFile(abs);
    if (ext === 'vtt') return decodeText(buf);
    if (ext === 'srt') return srtToVtt(decodeText(buf));
    // ass/ssa → ffmpeg
    const out = await subQueue(() => run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-sub_charenc', 'UTF-8', '-i', abs, '-f', 'webvtt', 'pipe:1'], { timeout: 60000 }));
    return out.toString('utf8');
  }
  const abs = await mediaAbs(q.get('path'));
  const track = parseInt(q.get('track') || '0', 10) || 0;
  const st = await statSafe(abs);
  if (!st) throw new HttpError(404, 'Arquivo não encontrado');
  const key = sha1(`${abs}|${st.size}|${st.mtimeMs}|${track}`);
  const out = path.join(CACHE, 'subs', key + '.vtt');
  if (await exists(out)) return fsp.readFile(out, 'utf8');
  return once('sub:' + key, () => subQueue(async () => {
    const buf = await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', abs, '-map', `0:s:${track}`, '-f', 'webvtt', 'pipe:1'], { timeout: 600000 });
    await fsp.writeFile(out, buf);
    return buf.toString('utf8');
  }));
}

// ---------------------------------------------------------------- favoritos
// Guardados no servidor (mesma lista no celular e no computador).
const DATA_DIR = path.resolve(process.env.DATA_DIR || CACHE);
const FAV_FILE = path.join(DATA_DIR, 'favorites.json');
let favorites = null;
async function loadFavorites() {
  if (favorites) return favorites;
  try { favorites = JSON.parse(await fsp.readFile(FAV_FILE, 'utf8')); if (!Array.isArray(favorites)) favorites = []; }
  catch { favorites = []; }
  return favorites;
}
let favWrite = Promise.resolve();
function saveFavorites() {
  const data = JSON.stringify(favorites, null, 1);
  favWrite = favWrite.then(async () => {
    await fsp.mkdir(DATA_DIR, { recursive: true });
    const tmp = FAV_FILE + '.tmp';
    await fsp.writeFile(tmp, data);
    await fsp.rename(tmp, FAV_FILE);
  }).catch((e) => console.warn('[favoritos]', e.message));
  return favWrite;
}
async function listFavorites() {
  const favs = await loadFavorites();
  const items = await Promise.all(favs.map(async (f) => {
    const st = await statSafe(path.join(ROOT, f.path));
    const dir = st ? st.isDirectory() : f.type === 'dir';
    return { path: f.path, name: path.posix.basename(f.path) || 'Início', type: dir ? 'dir' : typeOf(f.path),
      size: st && !dir ? st.size : 0, mtime: st ? st.mtimeMs : 0, added: f.added, missing: !st, tags: tagsOf(f.path), labels: labelsOf(f.path), views: viewsOf(f.path) };
  }));
  return { items };
}
async function setFavorite(rel, on) {
  const abs = resolveSafe(rel);
  const p = relOf(abs);
  const favs = await loadFavorites();
  const i = favs.findIndex((f) => f.path === p);
  if (on && i < 0) {
    const st = await statSafe(abs);
    if (!st) throw new HttpError(404, 'Arquivo não encontrado');
    favs.unshift({ path: p, type: st.isDirectory() ? 'dir' : typeOf(p), added: Date.now() });
  } else if (!on && i >= 0) favs.splice(i, 1);
  await saveFavorites();
  return listFavorites();
}

// ---------------------------------------------------------------- JSON persistente (escrita atômica e em fila)

// ---------------------------------------------------------------- tags
const TAG_FILE = path.join(DATA_DIR, 'tags.json');
let tagDb = null;
let tagVer = 0; // muda a cada gravação das tags
async function loadTags() {
  if (!tagDb) {
    tagDb = await loadJSON(TAG_FILE, null);
    if (!tagDb || typeof tagDb !== 'object') tagDb = {};
    tagDb.tags = tagDb.tags || {}; tagDb.items = tagDb.items || {};
    sendTagsToEngine();
  }
  return tagDb;
}
const saveTags = () => { tagVer++; sendTagsToEngine(); return saveJSON(TAG_FILE, tagDb); };
const tagsOf = (rel) => (tagDb && tagDb.items[canon(rel)]) || undefined;
// Dois sistemas com o mesmo formato: "Pessoas" (tags.json — o sistema original, usado pelo reconhecimento de
// rostos e pelos nomes dos arquivos) e "Tags" (labels.json — assuntos livres: viagem, show, aniversário...)
const LABEL_FILE = path.join(DATA_DIR, 'labels.json');
let labelDb = null;
async function loadLabels() {
  if (!labelDb) {
    labelDb = await loadJSON(LABEL_FILE, null);
    if (!labelDb || typeof labelDb !== 'object') labelDb = {};
    labelDb.tags = labelDb.tags || {}; labelDb.items = labelDb.items || {};
  }
  return labelDb;
}
const saveLabels = () => saveJSON(LABEL_FILE, labelDb);
const labelsOf = (rel) => (labelDb && labelDb.items[canon(rel)]) || undefined;
const setKind = (k) => (k === 'labels' ? 'labels' : 'people');
const tagSet = (kind) => (kind === 'labels' ? loadLabels() : loadTags());
const saveSet = (kind) => (kind === 'labels' ? saveLabels() : saveTags());
function lev1(a, b) { // distância de edição <= 1?
  if (a === b) return true;
  if (Math.abs(a.length - b.length) > 1) return false;
  let i = 0; while (i < a.length && a[i] === b[i]) i++;
  if (a.length === b.length) return a.slice(i + 1) === b.slice(i + 1);
  return a.length > b.length ? a.slice(i + 1) === b.slice(i) : a.slice(i) === b.slice(i + 1);
}
// grupos de tags que parecem ser a mesma: nome igual sem acento/pontuação, palavras trocadas de ordem,
// apelido de outra tag, ou um erro de digitação (1 letra) em nomes longos
async function similarTags(kind = 'people') {
  const db = await tagSet(kind);
  const names = Object.keys(db.tags);
  const count = {};
  for (const list of Object.values(db.items)) for (const t of list) count[t] = (count[t] || 0) + 1;
  const parent = Object.fromEntries(names.map((n) => [n, n]));
  const find = (x) => (parent[x] === x ? x : (parent[x] = find(parent[x])));
  const join = (a, b) => { parent[find(a)] = find(b); };
  const info = names.map((n) => {
    const k = tagKey(n);
    return { n, k, w: k.split(' ').sort().join(' '), al: (db.tags[n].aliases || []).map(tagKey) };
  });
  for (let i = 0; i < info.length; i++) {
    for (let j = i + 1; j < info.length; j++) {
      const a = info[i]; const b = info[j];
      if (!a.k || !b.k) continue;
      if (a.k === b.k || a.w === b.w || a.al.includes(b.k) || b.al.includes(a.k) || (a.k.length >= 6 && b.k.length >= 6 && lev1(a.k, b.k))) join(a.n, b.n);
    }
  }
  const groups = {};
  for (const n of names) (groups[find(n)] = groups[find(n)] || []).push(n);
  return {
    groups: Object.values(groups).filter((g) => g.length > 1)
      .map((g) => g.map((n) => ({ name: n, count: count[n] || 0, person: !!db.tags[n].person })).sort((a, b) => b.count - a.count || ptSort(a.name, b.name)))
      .sort((a, b) => ptSort(a[0].name, b[0].name)),
  };
}
// juntar tags: os itens de "from" passam a ter "into"; os nomes antigos viram apelidos de "into"
async function mergeTags({ from, into }, kind = 'people') {
  const db = await tagSet(kind);
  into = cleanTagName(into);
  if (!db.tags[into]) throw new HttpError(404, 'Tag de destino não encontrada');
  const src = [...new Set((from || []).map(cleanTagName))].filter((f) => f !== into && db.tags[f]);
  if (!src.length) throw new HttpError(400, 'Escolha as tags para juntar');
  const dst = db.tags[into];
  const aliases = new Set(dst.aliases || []);
  for (const f of src) {
    const v = db.tags[f];
    if (v.person) dst.person = true;
    for (const a of [f, ...(v.aliases || [])]) if (tagKey(a) !== tagKey(into)) aliases.add(a);
    for (const [k, list] of Object.entries(db.items)) {
      if (!list.includes(f)) continue;
      db.items[k] = [...new Set(list.map((t) => (t === f ? into : t)))].sort(ptSort);
    }
    if (v.fav) dst.fav = true;
    delete db.tags[f];
    if (kind === 'people') await peopleCall('tagRenamed', f, into);
  }
  if (aliases.size) dst.aliases = [...aliases].slice(0, 30);
  await saveSet(kind);
  return { ok: true, merged: src.length, into, ...(await listTags(kind)) };
}
async function listTags(kind = 'people') {
  const db = await tagSet(kind);
  const count = {};
  for (const list of Object.values(db.items)) for (const t of list) count[t] = (count[t] || 0) + 1;
  const faces = kind === 'people' ? personFaces(db) : {};
  const tags = Object.entries(db.tags).map(([name, v]) => ({ name, color: v.color, count: count[name] || 0, person: !!v.person, aliases: v.aliases || [],
    ...(v.fav ? { fav: true } : {}), ...(faces[name] ? { face: faces[name] } : {}) }))
    .sort((a, b) => ptSort(a.name, b.name));
  return { kind, tags };
}
// foto de cada pessoa: a escolhida pelo usuário, senão o rosto de referência de melhor qualidade,
// senão o melhor rosto que o reconhecimento já ligou a ela
// (os melhores de cada pessoa vêm prontos da thread de Pessoas)
function personFaces(db) {
  const { refs, auto, gone = [] } = pstate.avatars;
  const out = {};
  for (const [t, v] of Object.entries(db.tags)) {
    if (v.avatar && !gone.includes(v.avatar)) { out[t] = v.avatar; continue; }
    if (refs[t] || auto[t]) out[t] = refs[t] || auto[t];
  }
  return out;
}
async function assignTags({ paths, add = [], remove = [] }, kind = 'people') {
  const db = await tagSet(kind);
  if (!Array.isArray(paths) || !paths.length) throw new HttpError(400, 'Nenhum item selecionado');
  add = add.map((t) => findTag(db, cleanTagName(t)) || cleanTagName(t)); remove = remove.map(cleanTagName);
  for (const t of add) if (!db.tags[t]) db.tags[t] = { color: TAG_COLORS[Object.keys(db.tags).length % TAG_COLORS.length] };
  for (const raw of paths) {
    const rel = canon(relOf(resolveSafe(raw)));
    if (!(await statSafe(path.join(ROOT, rel)))) continue;
    const set = new Set(db.items[rel] || []);
    add.forEach((t) => set.add(t)); remove.forEach((t) => set.delete(t));
    if (set.size) db.items[rel] = [...set].sort(ptSort); else delete db.items[rel];
  }
  await saveSet(kind);
  return listTags(kind);
}
async function editTag({ name, newName, color, remove, person, aliases, fav, avatar }, kind = 'people') {
  const db = await tagSet(kind);
  name = cleanTagName(name);
  if (!db.tags[name]) throw new HttpError(404, 'Tag não encontrada');
  if (remove) {
    delete db.tags[name];
    for (const [k, list] of Object.entries(db.items)) { const l = list.filter((t) => t !== name); if (l.length) db.items[k] = l; else delete db.items[k]; }
    if (kind === 'people') await peopleCall('tagRenamed', name, null);
  } else {
    if (fav != null) { if (fav) db.tags[name].fav = true; else delete db.tags[name].fav; }
    if (avatar !== undefined) { if (avatar && await peopleCall('faceExists', String(avatar))) db.tags[name].avatar = String(avatar); else delete db.tags[name].avatar; }
    if (color && /^#[0-9a-f]{6}$/i.test(color)) db.tags[name].color = color;
    // pessoa: usada na detecção pelo nome dos arquivos e pelo rosto; apelidos = outras formas do nome
    if (person != null) db.tags[name].person = !!person;
    if (Array.isArray(aliases)) db.tags[name].aliases = [...new Set(aliases.map((a) => String(a).replace(/\s+/g, ' ').trim().slice(0, 60)).filter(Boolean))].slice(0, 20);
    if (newName && cleanTagName(newName) !== name) {
      const nn = cleanTagName(newName);
      if (db.tags[nn]) throw new HttpError(409, `Já existe a tag “${nn}”: use “Juntar com outra tag”`);
      db.tags[nn] = db.tags[name]; delete db.tags[name];
      for (const [k, list] of Object.entries(db.items)) db.items[k] = [...new Set(list.map((t) => (t === name ? nn : t)))].sort(ptSort);
      if (kind === 'people') await peopleCall('tagRenamed', name, nn);
    }
  }
  await saveSet(kind);
  return listTags(kind);
}
// passa um nome de Pessoas para Tags (ou o contrário), com todos os arquivos marcados.
// Se já existe um com o mesmo nome do outro lado, junta os dois.
async function moveTagKind({ names, to }) {
  to = setKind(to); const from = to === 'labels' ? 'people' : 'labels';
  const src = await tagSet(from); const dst = await tagSet(to);
  let n = 0;
  for (const raw of names || []) {
    const name = cleanTagName(raw); if (!src.tags[name]) continue;
    const target = findTag(dst, name) || name;
    const v = { ...src.tags[name] }; delete v.avatar;
    if (to === 'labels') delete v.person;
    if (!dst.tags[target]) dst.tags[target] = v;
    for (const [k, list] of Object.entries(src.items)) {
      if (!list.includes(name)) continue;
      dst.items[k] = [...new Set([...(dst.items[k] || []), target])].sort(ptSort);
      const l = list.filter((t) => t !== name); if (l.length) src.items[k] = l; else delete src.items[k];
    }
    delete src.tags[name];
    if (from === 'people') await peopleCall('tagRenamed', name, null);
    n++;
  }
  await saveSet(from); await saveSet(to);
  return { ok: true, moved: n, people: await listTags('people'), labels: await listTags('labels') };
}
// tira tags, rostos e visualizações que tenham ido parar em arquivos do cache (versões antigas não escondiam)
let purgedKey = '';
async function purgeCacheItems() {
  const key = [...cacheRels].join('\n'); if (key === purgedKey) return; purgedKey = key;
  const db = await loadTags(); let n = 0;
  for (const rel of Object.keys(db.items)) if (inCacheRel(rel)) { delete db.items[rel]; n++; }
  if (n) await saveTags();
  const ldb = await loadLabels(); let nl = 0;
  for (const rel of Object.keys(ldb.items)) if (inCacheRel(rel)) { delete ldb.items[rel]; nl++; }
  if (nl) await saveLabels();
  const f = await peopleCall('purgeCache', [...cacheRels]);
  if (n || f) console.log(`[cache] pasta de cache dentro da biblioteca escondida (${[...cacheRels].join(', ')}): ${n} tag(s) e ${f} análise(s) de rosto removidas`);
}
async function itemsWithTag(tag, kind = 'people') {
  const db = await tagSet(kind);
  const out = [];
  for (const [rel, list] of Object.entries(db.items)) {
    if (!list.includes(tag) || inCacheRel(rel)) continue;
    const st = await statSafe(path.join(ROOT, rel));
    if (!st) continue;
    const dir = st.isDirectory();
    out.push({ path: rel, name: path.posix.basename(rel), type: dir ? 'dir' : typeOf(rel), size: dir ? 0 : st.size, mtime: st.mtimeMs, tags: tagsOf(rel), labels: labelsOf(rel), views: viewsOf(rel) });
  }
  out.sort((a, b) => ((b.type === 'dir') - (a.type === 'dir')) || a.name.localeCompare(b.name, 'pt-BR', { numeric: true }));
  return { items: out };
}

// ---------------------------------------------------------------- visualizações
// Quantas vezes cada vídeo foi assistido (contado pelo player depois de ~30s assistidos) e quando.
// Guardado no servidor: igual em todos os aparelhos.
const VIEWS_FILE = path.join(DATA_DIR, 'views.json');
let viewDb = null; // { path: { n, last, first } }
async function loadViews() {
  if (!viewDb) { viewDb = await loadJSON(VIEWS_FILE, null); if (!viewDb || typeof viewDb !== 'object' || Array.isArray(viewDb)) viewDb = {}; }
  return viewDb;
}
let viewSaveTimer = null;
const saveViews = (now = false) => {
  clearTimeout(viewSaveTimer);
  if (now) return saveJSON(VIEWS_FILE, viewDb);
  viewSaveTimer = setTimeout(() => saveJSON(VIEWS_FILE, viewDb), 2000); // agrupa várias contagens seguidas
  return Promise.resolve();
};
const viewsOf = (rel) => (viewDb && viewDb[canon(rel)]) || undefined;
const viewLimiter = new Map(); // evita contar o mesmo vídeo várias vezes seguidas (ex.: recarregar a página)
async function addView(req, rel) {
  if (req.method !== 'POST' || req.headers['x-zv'] !== '1') throw new HttpError(403, 'Requisição inválida');
  const abs = await mediaAbs(rel); const r = relOf(abs);
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Arquivo não encontrado');
  const db = await loadViews();
  const key = `${req.socket.remoteAddress}|${r}`;
  if (Date.now() - (viewLimiter.get(key) || 0) < 60000) return { ok: true, views: db[r], counted: false };
  viewLimiter.set(key, Date.now());
  if (viewLimiter.size > 5000) viewLimiter.delete(viewLimiter.keys().next().value);
  const now = Date.now();
  const v = db[r] || { n: 0, first: now };
  v.n += 1; v.last = now; db[r] = v;
  await saveViews();
  return { ok: true, views: v, counted: true };
}
async function clearViews(rel) {
  const db = await loadViews(); const r = canon(relOf(resolveSafe(rel)));
  delete db[r]; await saveViews(true);
  return { ok: true };
}

// ---------------------------------------------------------------- administração (gerenciar arquivos)
// PIN do administrador (4 a 8 dígitos): variável ADMIN_PIN (tem prioridade) ou criado pelo próprio app,
// guardado como hash scrypt em DATA_DIR/admin.json ({ kind: 'pin' }). Instalações antigas tinham uma senha
// (ADMIN_PASSWORD ou admin.json sem "kind"): ela continua entrando até você trocar por um PIN.
const ADMIN_PIN = /^\d{4,8}$/.test(process.env.ADMIN_PIN || '') ? process.env.ADMIN_PIN : '';
if (process.env.ADMIN_PIN && !ADMIN_PIN) console.warn('[admin] ADMIN_PIN ignorado: use de 4 a 8 dígitos');
const ADMIN_PASSWORD = ADMIN_PIN || process.env.ADMIN_PASSWORD || '';
const ADMIN_FILE = path.join(DATA_DIR, 'admin.json');
const PIN_RE = /^\d{4,8}$/;
let adminStored; // { salt, hash, kind?, len? } | null
async function storedAdmin() {
  if (adminStored === undefined) {
    const j = await loadJSON(ADMIN_FILE, null);
    adminStored = j && j.salt && j.hash ? j : null;
  }
  return adminStored;
}
async function adminEnabled() { return !!(ADMIN_PASSWORD || (await storedAdmin())); }
// o que a tela de entrada pede: PIN (com quantos dígitos, para entrar sozinho ao completar) ou a senha antiga
async function adminCredential() {
  if (ADMIN_PASSWORD) return PIN_RE.test(ADMIN_PASSWORD) ? { pin: true, len: ADMIN_PASSWORD.length } : { pin: false };
  const st = await storedAdmin();
  return st && st.kind === 'pin' ? { pin: true, len: st.len || null } : { pin: false };
}
const scrypt = (pw, salt) => new Promise((res, rej) => crypto.scrypt(String(pw), salt, 32, (e, k) => (e ? rej(e) : res(k))));
async function checkPassword(pw) {
  if (ADMIN_PASSWORD) {
    const a = crypto.createHash('sha256').update(String(pw || '')).digest();
    return crypto.timingSafeEqual(a, crypto.createHash('sha256').update(ADMIN_PASSWORD).digest());
  }
  const st = await storedAdmin(); if (!st) return false;
  const k = await scrypt(pw || '', Buffer.from(st.salt, 'hex'));
  return crypto.timingSafeEqual(k, Buffer.from(st.hash, 'hex'));
}
async function setStoredPin(pin) {
  pin = String(pin || '').trim();
  if (!PIN_RE.test(pin)) throw new HttpError(400, 'O PIN precisa ter de 4 a 8 números');
  if (/^(\d)\1+$/.test(pin) || '0123456789'.includes(pin) || '9876543210'.includes(pin)) throw new HttpError(400, 'PIN fácil demais (números repetidos ou em sequência). Escolha outro');
  const salt = crypto.randomBytes(16);
  adminStored = { kind: 'pin', len: pin.length, salt: salt.toString('hex'), hash: (await scrypt(pin, salt)).toString('hex'), created: Date.now() };
  await saveJSON(ADMIN_FILE, adminStored);
  adminSecret = null; // trocar o PIN encerra as outras sessões
}
let adminSecret = null;
async function getAdminSecret() {
  if (adminSecret) return adminSecret;
  const f = path.join(DATA_DIR, 'admin.key');
  let salt = (await loadJSON(f, null)) || null;
  if (!salt) { salt = crypto.randomBytes(32).toString('hex'); await saveJSON(f, salt); }
  const st = await storedAdmin();
  adminSecret = crypto.createHash('sha256').update(`${salt}|${ADMIN_PASSWORD || (st ? st.hash : '')}`).digest();
  return adminSecret;
}
// pastas montadas como somente leitura (":ro" no docker-compose) — o app avisa no menu
function readonlyMounts() {
  try {
    return fs.readFileSync('/proc/mounts', 'utf8').split('\n').map((l) => l.split(' '))
      .filter((f) => f.length > 3 && (f[1] === ROOT || f[1].startsWith(ROOT + '/')) && f[3].split(',').includes('ro'))
      .map((f) => relOf(f[1].replace(/\\040/g, ' ')) || '/');
  } catch { return []; }
}
async function sessionCookie(res) {
  const exp = String(Date.now() + 30 * 86400000);
  const sig = crypto.createHmac('sha256', await getAdminSecret()).update(exp).digest('hex');
  res.setHeader('Set-Cookie', `zv_admin=${exp}.${sig}; Path=/; HttpOnly; SameSite=Strict; Max-Age=${30 * 86400}`);
}
async function adminSetup(req, res) {
  // criar o PIN pelo app: só enquanto nenhum PIN/senha existir
  if (req.method !== 'POST' || req.headers['x-zv'] !== '1') throw new HttpError(403, 'Requisição inválida');
  if (await adminEnabled()) throw new HttpError(409, 'Já existe um PIN de administrador');
  const b = await readBody(req);
  await setStoredPin(b.pin);
  await sessionCookie(res);
  console.log('[admin] PIN de administrador criado pelo app');
  return { ok: true };
}
async function adminChangePassword(req, res) {
  // trocar o PIN (ou trocar a senha antiga por um PIN): pede o atual (PIN ou senha antiga)
  await requireAdmin(req);
  if (ADMIN_PASSWORD) throw new HttpError(409, `O acesso está definido pela variável ${ADMIN_PIN ? 'ADMIN_PIN' : 'ADMIN_PASSWORD'}; altere-a nas configurações do app no ZimaOS`);
  const b = await readBody(req);
  await loginGate(req);
  if (!(await checkPassword(b.current))) { await loginFailed(req); throw new HttpError(401, 'PIN ou senha atual incorreto'); }
  loginOk(req);
  await setStoredPin(b.pin);
  await sessionCookie(res); // esta sessão continua (as outras saem)
  return { ok: true };
}
function cookies(req) {
  const out = {};
  for (const part of String(req.headers.cookie || '').split(';')) { const i = part.indexOf('='); if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim()); }
  return out;
}
async function isAdmin(req) {
  if (!(await adminEnabled())) return false;
  const c = cookies(req).zv_admin; if (!c) return false;
  const [exp, sig] = c.split('.');
  if (!exp || !sig || !(+exp > Date.now())) return false;
  const good = crypto.createHmac('sha256', await getAdminSecret()).update(exp).digest('hex');
  return sig.length === good.length && crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(good));
}
function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0; const chunks = [];
    req.on('data', (d) => { size += d.length; if (size > limit) { reject(new HttpError(413, 'Requisição grande demais')); req.destroy(); } else chunks.push(d); });
    req.on('end', () => { try { resolve(chunks.length ? JSON.parse(Buffer.concat(chunks).toString()) : {}); } catch { reject(new HttpError(400, 'JSON inválido')); } });
    req.on('error', reject);
  });
}
// toda alteração: POST + cabeçalho próprio (bloqueia formulários de outros sites) + sessão de administrador
async function requireAdmin(req) {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST');
  if (req.headers['x-zv'] !== '1') throw new HttpError(403, 'Requisição inválida');
  if (!(await adminEnabled())) throw new HttpError(403, 'Crie o PIN de administrador primeiro (menu ⋮)');
  if (!(await isAdmin(req))) throw new HttpError(401, 'Entre no modo administrador');
}
async function requireAdminGet(req) {
  if (!(await isAdmin(req))) throw new HttpError(401, 'Entre no modo administrador');
}
// Tentativas erradas: um PIN tem poucas combinações, então o bloqueio cresce a cada erro.
//  - por aparelho (IP): 5 erros → 5 min; cada erro seguinte dobra (10, 20, 40 min… até 24 h);
//  - no total (vários aparelhos): 30 erros em 1 hora → entrada bloqueada para todos por 30 min.
const loginFails = new Map(); // ip -> { n, until, last }
let loginFailsAll = []; let loginLockAll = 0;
const clientIp = (req) => req.socket.remoteAddress || '?';
async function loginGate(req) {
  const now = Date.now();
  if (loginLockAll > now) throw new HttpError(429, `Muitas tentativas erradas. A entrada está bloqueada por ${Math.ceil((loginLockAll - now) / 60000)} min`);
  const f = loginFails.get(clientIp(req));
  if (f && f.until > now) throw new HttpError(429, `Muitas tentativas erradas. Tente de novo em ${Math.ceil((f.until - now) / 60000)} min`);
}
async function loginFailed(req) {
  const now = Date.now(); const ip = clientIp(req);
  const f = loginFails.get(ip);
  // 24 h sem errar: zera a contagem deste aparelho
  const n = (f && now - f.last < 86400000 ? f.n : 0) + 1;
  const until = n >= 5 ? now + Math.min(86400000, 5 * 60000 * 2 ** (n - 5)) : 0;
  loginFails.set(ip, { n, until, last: now });
  if (loginFails.size > 1000) loginFails.delete(loginFails.keys().next().value);
  loginFailsAll = loginFailsAll.filter((t) => now - t < 3600000); loginFailsAll.push(now);
  if (loginFailsAll.length >= 30) { loginLockAll = now + 30 * 60000; loginFailsAll = []; console.warn('[admin] muitas tentativas erradas: entrada bloqueada por 30 min'); }
  await new Promise((r) => setTimeout(r, 800));
}
const loginOk = (req) => loginFails.delete(clientIp(req));
async function adminLogin(req, res) {
  if (req.method !== 'POST' || req.headers['x-zv'] !== '1') throw new HttpError(403, 'Requisição inválida');
  if (!(await adminEnabled())) throw new HttpError(403, 'Crie o PIN de administrador primeiro');
  await loginGate(req);
  const b = await readBody(req);
  const cred = await adminCredential();
  if (!(await checkPassword(b.pin != null ? b.pin : b.password))) {
    await loginFailed(req);
    const f = loginFails.get(clientIp(req));
    const left = f && f.n < 5 ? 5 - f.n : 0;
    throw new HttpError(401, `${cred.pin ? 'PIN' : 'Senha'} incorreto${cred.pin ? '' : 'a'}${left && left <= 3 ? ` · mais ${left} tentativa(s) antes de bloquear` : ''}`);
  }
  loginOk(req);
  await sessionCookie(res);
  return { ok: true, ...cred };
}

function validName(n) {
  n = String(n || '').trim();
  if (!n || n === '.' || n === '..' || /[\/\\\0]/.test(n) || n.length > 255) throw new HttpError(400, 'Nome inválido');
  return n;
}
function fsError(e) {
  if (e instanceof HttpError) return e;
  if (e.code === 'EROFS' || e.code === 'EACCES' || e.code === 'EPERM') {
    return new HttpError(403, 'Pasta somente leitura: nas configurações do app no ZimaOS, troque o volume para leitura e gravação (tire o ":ro")');
  }
  if (e.code === 'EEXIST' || e.code === 'ENOTEMPTY') return new HttpError(409, 'Já existe um item com esse nome');
  if (e.code === 'ENOENT') return new HttpError(404, 'Item não encontrado');
  if (e.code === 'EBUSY') return new HttpError(409, 'Item em uso');
  return new HttpError(500, e.message);
}
/** Item que pode ser alterado: dentro de ROOT e abaixo das pastas de volume (DATA, Discos…). */
function editablePath(rel) {
  const abs = resolveSafe(rel);
  const r = relOf(abs);
  if (!r || !r.includes('/')) throw new HttpError(403, 'Pastas de volume não podem ser alteradas');
  return abs;
}
async function freeName(dir, name) {
  const ext = path.extname(name); const base = ext && ext.length < name.length ? name.slice(0, -ext.length) : name;
  let cand = name; let i = 2;
  while (await exists(path.join(dir, cand))) cand = `${base} (${i++})${ext && ext.length < name.length ? ext : ''}`;
  return cand;
}
async function moveFs(from, to) {
  // a origem precisa aceitar gravação (senão sobraria uma cópia no destino)
  await fsp.access(path.dirname(from), fs.constants.W_OK);
  try { await fsp.rename(from, to); }
  catch (e) {
    if (e.code !== 'EXDEV') throw e;
    // discos/volumes diferentes: copia e só então apaga a origem; se a cópia falhar, desfaz
    try { await fsp.cp(from, to, { recursive: true, errorOnExist: true, force: false, preserveTimestamps: true }); }
    catch (err) { await fsp.rm(to, { recursive: true, force: true }).catch(() => {}); throw err; }
    await fsp.rm(from, { recursive: true, force: true });
  }
}
// [de, para] → função que diz o caminho novo (ou null). Procura o item e as pastas acima dele num mapa: arrumar
// milhares de vídeos de uma vez não compara cada item da biblioteca com cada vídeo movido
function pairMapper(pairs) {
  const m = new Map(pairs);
  return (p) => {
    if (m.has(p)) return m.get(p);
    for (let i = p.lastIndexOf('/'); i > 0; i = p.lastIndexOf('/', i - 1)) { const a = p.slice(0, i); if (m.has(a)) return m.get(a) + p.slice(i); }
    return null;
  };
}
// atalhos acompanham: o atalho que mudou de pasta ou cujo vídeo mudou de lugar é refeito; se o atalho tinha o
// mesmo nome do vídeo e o vídeo foi renomeado (ou virou .mkv ao comprimir), o atalho ganha o nome novo
async function fixLinks(map) {
  const next = [];
  for (const [l, t] of [...linkMap]) {
    const nl = map(l); const nt = map(t);
    if (nl === null && nt === null) continue;
    linkMap.delete(l);
    let L = nl ?? l; const T = nt ?? t; const abs = path.join(ROOT, L);
    if (!(await isLink(abs))) continue;
    try {
      const nameT = path.posix.basename(T);
      if (path.posix.basename(L) === path.posix.basename(t) && nameT !== path.posix.basename(t) && !(await fsp.lstat(path.join(path.dirname(abs), nameT)).catch(() => null))) {
        L = relOf(path.join(path.dirname(abs), nameT));
        await fsp.rename(abs, path.join(ROOT, L));
      }
      await writeLink(path.join(ROOT, T), path.join(ROOT, L));
    } catch (e) { console.warn('[atalhos]', L, e.message); }
    next.push([L, T]);
  }
  for (const [L, T] of next) linkMap.set(L, T);
}
// o arquivo mudou de lugar, mas é o mesmo: miniaturas, prévias e storyboards já prontos vão junto (senão o NAS
// passaria horas refazendo tudo depois de arrumar as pastas). Em segundo plano, um pedido de cada vez
let carryQueue = Promise.resolve();
function carryCache(pairs, idx) {
  const list = [];
  for (const [a, b] of pairs) {
    if (typeOf(a) !== 'file') { list.push([a, b]); continue; }
    if (idx) for (const it of idx) if (!it.d && !it.l && it.p.startsWith(a + '/')) list.push([it.p, b + it.p.slice(a.length)]);
  }
  carryQueue = carryQueue.then(async () => {
    const mv = async (from, to) => { await fsp.mkdir(path.dirname(to), { recursive: true }); await fsp.rename(from, to); };
    for (let i = 0; i < list.length; i += 8) {
      await Promise.all(list.slice(i, i + 8).map(async ([a, b]) => {
        const A = path.join(ROOT, a); const B = path.join(ROOT, b);
        const st = await statSafe(B); if (!st || !st.isFile()) return;
        const id = (abs) => `${abs}|${st.size}|${st.mtimeMs}`;
        if (probeCache.has(id(A))) { probeCache.set(id(B), probeCache.get(id(A))); probeCache.delete(id(A)); probeDirty = true; }
        const file = (dir, abs, suf, ext) => { const k = sha1(`${id(abs)}|${suf}`); return path.join(CACHE, dir, k.slice(0, 2), k + ext); };
        const jobs = [];
        for (const w of [240, 320]) for (const e of ['.jpg', '.jpg.fail']) jobs.push(['thumbs', `auto|${w}`, e]);
        for (const e of ['.mp4', '.mp4.fail']) jobs.push(['previews', 'pv1', e]);
        for (const e of ['', '.fail']) jobs.push(['storyboards', 'sb1', e]);
        for (const [dir, suf, e] of jobs) { const from = file(dir, A, suf, e); if (await exists(from)) await mv(from, file(dir, B, suf, e)).catch(() => {}); }
      }));
    }
  }).catch((e) => console.warn('[cache]', e.message));
  return carryQueue;
}
/** Atualiza favoritos, tags e índice quando algo muda de caminho (inclui o conteúdo de pastas). */
async function relocate(pairs) {
  const favs = await loadFavorites(); const db = await loadTags();
  let favChanged = false; let tagChanged = false;
  const map = pairMapper(pairs);
  carryCache(pairs, index);
  for (const [a, b] of pairs) {
    movedFrom.delete(b); movedFrom.set(a, b);
    for (const [k, v] of movedFrom) if (v === a) movedFrom.set(k, b);
  }
  while (movedFrom.size > 2000) movedFrom.delete(movedFrom.keys().next().value);
  await fixLinks(map);
  // vídeos na fila (ou no meio) da compressão que mudaram de pasta
  const cdb = await loadCompress(); let cChanged = false;
  for (const it of cdb.items) if (['queued', 'working'].includes(it.status)) { const n = map(it.path); if (n !== null) { it.path = n; cChanged = true; } }
  if (cChanged) saveCompress();
  if (manager) manager.relocated(map);
  for (const f of favs) { const n = map(f.path); if (n !== null) { f.path = n; favChanged = true; } }
  // monta um objeto novo (renomear "no lugar" estragaria trocas como A↔B)
  const items = {};
  for (const [k, v] of Object.entries(db.items)) { const n = map(k); if (n !== null) tagChanged = true; items[n !== null ? n : k] = v; }
  db.items = items;
  const ldb = await loadLabels(); const litems = {}; let labelChanged = false;
  for (const [k, v] of Object.entries(ldb.items)) { const n = map(k); if (n !== null) labelChanged = true; litems[n !== null ? n : k] = v; }
  ldb.items = litems; if (labelChanged) await saveLabels();
  const vdb = await loadViews(); const nv = {}; let viewChanged = false;
  for (const [k, v] of Object.entries(vdb)) { const n = map(k); if (n !== null) viewChanged = true; nv[n !== null ? n : k] = v; }
  if (viewChanged) { viewDb = nv; await saveViews(true); }
  await peopleCall('relocate', pairs, []);
  if (favChanged) await saveFavorites();
  if (tagChanged) await saveTags();
  indexBuiltAt = 0; // a pesquisa reindexa na próxima consulta
}
async function forget(rels) {
  // remove favoritos/tags de itens apagados; devolve o que foi removido (para restaurar da lixeira)
  const favs = await loadFavorites(); const db = await loadTags();
  const under = (p, a) => p === a || p.startsWith(a + '/');
  const vdb = await loadViews();
  const ldb = await loadLabels();
  const saved = { favs: [], tags: {}, labels: {}, views: {} };
  for (const a of rels) {
    for (let i = favs.length - 1; i >= 0; i--) if (under(favs[i].path, a)) { saved.favs.push(favs[i]); favs.splice(i, 1); }
    for (const k of Object.keys(db.items)) if (under(k, a)) { saved.tags[k] = db.items[k]; delete db.items[k]; }
    for (const k of Object.keys(ldb.items)) if (under(k, a)) { saved.labels[k] = ldb.items[k]; delete ldb.items[k]; }
    for (const k of Object.keys(vdb)) if (under(k, a)) { saved.views[k] = vdb[k]; delete vdb[k]; }
  }
  await saveFavorites(); await saveTags(); await saveLabels(); await saveViews(true);
  await peopleCall('relocate', [], rels); // rostos de itens apagados saem da análise (refazem se restaurados)
  indexBuiltAt = 0;
  return saved;
}

// lixeira: fica no mesmo disco do item (mover é instantâneo), registrada em trash.json
const TRASH_FILE = path.join(DATA_DIR, 'trash.json');
const TRASH_DIR = '.zima-lixeira';
// Pasta raiz da montagem onde o item está (a lixeira fica nela: mover dentro da mesma montagem é
// instantâneo). Usa a tabela de montagens — volumes do Docker do mesmo disco ainda são montagens
// diferentes e não permitem mover entre si (EXDEV).
function mountPoints() {
  try {
    return fs.readFileSync('/proc/mounts', 'utf8').split('\n').map((l) => l.split(' ')[1]).filter(Boolean)
      .map((m) => m.replace(/\\040/g, ' ').replace(/\\011/g, '\t').replace(/\\134/g, '\\'));
  } catch { return null; }
}
async function mountRoot(abs) {
  const mps = mountPoints();
  if (mps) {
    let best = null;
    for (const m of mps) if ((abs === m || abs.startsWith(m === '/' ? '/' : m + '/')) && (!best || m.length > best.length)) best = m;
    if (best && (best === ROOT || best.startsWith(ROOT + '/'))) return best;
    return ROOT; // item no próprio sistema de arquivos do contêiner, abaixo de ROOT
  }
  // sem /proc/mounts: sobe enquanto o dispositivo (st.dev) for o mesmo
  const dev = (await fsp.stat(abs)).dev;
  let cur = path.dirname(abs);
  while (cur !== ROOT) {
    const parent = path.dirname(cur);
    const ps = await statSafe(parent);
    if (!ps || ps.dev !== dev) break;
    cur = parent;
  }
  return cur;
}
async function loadTrash() { const t = await loadJSON(TRASH_FILE, []); return Array.isArray(t) ? t : []; }

async function fsAction(action, body) {
  // os atalhos precisam ser conhecidos antes de mexer nos arquivos (logo depois de ligar, a lista ainda está sendo montada)
  if (['rename', 'rename-many', 'move', 'delete'].includes(action) && !index) await getIndex();
  try {
    switch (action) {
      case 'mkdir': {
        const dir = resolveSafe(body.path || '');
        if (dir === ROOT) throw new HttpError(400, 'Crie a pasta dentro de um volume (DATA, Discos…)');
        const name = validName(body.name);
        await fsp.mkdir(path.join(dir, name));
        return { ok: true, path: relOf(path.join(dir, name)) };
      }
      case 'rename': {
        const abs = editablePath(body.path);
        const name = validName(body.name);
        const to = path.join(path.dirname(abs), name);
        if (to === abs) return { ok: true, moved: [] };
        if (await exists(to) && to.toLowerCase() !== abs.toLowerCase()) throw new HttpError(409, 'Já existe um item com esse nome');
        await fsp.rename(abs, to);
        const pair = [relOf(abs), relOf(to)];
        await relocate([pair]);
        return { ok: true, moved: [pair] };
      }
      case 'rename-many': {
        // renomear em lote: valida tudo antes, depois renomeia em duas fases (via nomes temporários),
        // o que permite trocas como A→B e B→A; se algo falhar no meio, desfaz.
        const list = [];
        for (const it of body.items || []) {
          const abs = editablePath(it.path);
          const name = validName(it.name);
          const to = path.join(path.dirname(abs), name);
          if (to !== abs) list.push({ abs, to });
        }
        if (!list.length) return { ok: true, moved: [] };
        const sources = new Set(list.map((x) => x.abs));
        const targets = new Set();
        for (const x of list) {
          if (targets.has(x.to)) throw new HttpError(409, `Nome repetido no lote: ${path.basename(x.to)}`);
          targets.add(x.to);
          if (!sources.has(x.to) && (await exists(x.to)) && x.to.toLowerCase() !== x.abs.toLowerCase()) {
            throw new HttpError(409, `Já existe: ${path.basename(x.to)}`);
          }
          await fsp.access(path.dirname(x.abs), fs.constants.W_OK);
        }
        const tag = crypto.randomBytes(4).toString('hex');
        const staged = []; // { abs, tmp, to }
        try {
          for (let i = 0; i < list.length; i++) {
            const tmp = path.join(path.dirname(list[i].abs), `.zv-ren-${tag}-${i}`);
            await fsp.rename(list[i].abs, tmp);
            staged.push({ ...list[i], tmp, done: false });
          }
          for (const st of staged) { await fsp.rename(st.tmp, st.to); st.done = true; }
        } catch (e) {
          for (const st of staged.reverse()) {
            try { await fsp.rename(st.done ? st.to : st.tmp, st.abs); } catch { /* melhor esforço */ }
          }
          throw e;
        }
        const pairs = list.map((x) => [relOf(x.abs), relOf(x.to)]);
        await relocate(pairs);
        return { ok: true, moved: pairs };
      }
      case 'move': {
        const dest = resolveSafe(body.dest || '');
        const ds = await statSafe(dest);
        if (!ds || !ds.isDirectory()) throw new HttpError(400, 'Pasta de destino inválida');
        // ROOT só contém os volumes (DATA, Discos…): algo movido para lá ficaria no contêiner e se perderia
        if (dest === ROOT) throw new HttpError(400, 'Escolha uma pasta dentro de um volume (DATA, Discos…)');
        const moved = []; const errors = [];
        for (const rel of body.paths || []) {
          try {
            const abs = editablePath(rel);
            if (dest === abs || dest.startsWith(abs + path.sep)) throw new HttpError(400, 'Não dá para mover uma pasta para dentro dela mesma');
            if (path.dirname(abs) === dest) continue;
            const to = path.join(dest, await freeName(dest, path.basename(abs)));
            await moveFs(abs, to);
            moved.push([relOf(abs), relOf(to)]);
          } catch (e) { errors.push(`${path.posix.basename(String(rel))}: ${fsError(e).message}`); }
        }
        if (moved.length) await relocate(moved);
        return { ok: !errors.length, moved, errors };
      }
      case 'delete': {
        const trash = await loadTrash(); const done = []; const errors = [];
        for (const rel of body.paths || []) {
          try {
            const abs = editablePath(rel);
            const st = await fsp.lstat(abs);
            if (st.isSymbolicLink()) { // atalho: sai só ele, o vídeo continua no lugar
              await fsp.unlink(abs); linkMap.delete(relOf(abs)); await forget([relOf(abs)]); done.push(relOf(abs));
              continue;
            }
            await fsp.access(path.dirname(abs), fs.constants.W_OK); // pasta somente leitura → erro claro (EROFS)
            const tdir = path.join(await mountRoot(abs), TRASH_DIR);
            await fsp.mkdir(tdir, { recursive: true });
            const id = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
            const stored = path.join(tdir, `${id}-${path.basename(abs)}`);
            await fsp.rename(abs, stored);
            const r = relOf(abs);
            const saved = await forget([r]);
            // atalhos para o que foi excluído saem junto (e voltam se for restaurado)
            saved.links = [];
            for (const [l, to] of [...linkMap]) {
              if (!underRel(to, r) || underRel(l, r)) continue;
              if (await isLink(path.join(ROOT, l))) await fsp.unlink(path.join(ROOT, l)).catch(() => {});
              linkMap.delete(l); saved.links.push([l, to]);
            }
            trash.push({ id, original: r, stored: relOf(stored), name: path.basename(abs), dir: st.isDirectory(), size: st.isDirectory() ? 0 : st.size, deletedAt: Date.now(), saved });
            manager.removed(r); done.push(r);
          } catch (e) { errors.push(`${path.posix.basename(String(rel))}: ${fsError(e).message}`); }
        }
        await saveJSON(TRASH_FILE, trash);
        return { ok: !errors.length, deleted: done, errors };
      }
      case 'trash': return { items: (await loadTrash()).map(({ saved, ...t }) => t).reverse() };
      case 'restore': {
        const trash = await loadTrash(); const restored = []; const errors = [];
        for (const id of body.ids || []) {
          const i = trash.findIndex((t) => t.id === id); if (i < 0) continue;
          const t = trash[i];
          try {
            const target = resolveSafe(t.original);
            await fsp.mkdir(path.dirname(target), { recursive: true });
            const to = path.join(path.dirname(target), await freeName(path.dirname(target), path.basename(target)));
            await fsp.rename(resolveSafe(t.stored), to);
            const newRel = relOf(to);
            // devolve favoritos e tags (ajustando o caminho se precisou de outro nome)
            const favs = await loadFavorites(); const db = await loadTags();
            const fix = (p) => (p === t.original ? newRel : p.startsWith(t.original + '/') ? newRel + p.slice(t.original.length) : p);
            for (const f of (t.saved && t.saved.favs) || []) favs.push({ ...f, path: fix(f.path) });
            for (const [k, v] of Object.entries((t.saved && t.saved.tags) || {})) db.items[fix(k)] = v;
            const ldb = await loadLabels();
            for (const [k, v] of Object.entries((t.saved && t.saved.labels) || {})) ldb.items[fix(k)] = v;
            await saveLabels();
            const vdb = await loadViews();
            for (const [k, v] of Object.entries((t.saved && t.saved.views) || {})) vdb[fix(k)] = v;
            await saveViews(true);
            await saveFavorites(); await saveTags();
            for (const [l, tgt] of (t.saved && t.saved.links) || []) await writeLink(path.join(ROOT, fix(tgt)), path.join(ROOT, l)).catch(() => {});
            trash.splice(i, 1); restored.push(newRel);
          } catch (e) { errors.push(`${t.name}: ${fsError(e).message}`); }
        }
        await saveJSON(TRASH_FILE, trash); indexBuiltAt = 0;
        return { ok: !errors.length, restored, errors };
      }
      case 'purge': {
        const trash = await loadTrash();
        const ids = body.all ? trash.map((t) => t.id) : (body.ids || []);
        const keep = [];
        for (const t of trash) {
          if (!ids.includes(t.id)) { keep.push(t); continue; }
          try { await fsp.rm(resolveSafe(t.stored), { recursive: true, force: true }); } catch (e) { keep.push(t); }
        }
        await saveJSON(TRASH_FILE, keep);
        return { ok: true, remaining: keep.length };
      }
      default: throw new HttpError(404, 'Ação desconhecida');
    }
  } catch (e) { throw fsError(e); }
}

// ---------------------------------------------------------------- pessoas (reconhecimento facial)
// Os rostos e as contas de Pessoas ficam numa thread separada (people.js): as contas pesadas não travam mais
// o servidor (listar pastas, tocar vídeos) enquanto rodam. Aqui fica só o que o servidor precisa na hora,
// que a thread manda sempre que muda: listas de pastas excluídas, fotos das pessoas e a situação de cada
// vídeo (analisado, com erro, versão da análise).
const PEOPLE_DIR = path.join(DATA_DIR, 'faces');
const PEOPLE_FILE = path.join(DATA_DIR, 'people.json');
const WORKER_FILE = path.join(DATA_DIR, 'worker.json');
fs.mkdirSync(path.join(PEOPLE_DIR, 'c'), { recursive: true });
const cropFile = (id) => path.join(PEOPLE_DIR, 'c', id.slice(0, 2), id + '.jpg');
// quadro inteiro (pequeno) do momento do rosto, mandado pelo ajudante: ampliar abre na hora, sem ffmpeg no NAS
const frameFile = (id) => path.join(PEOPLE_DIR, 'f', id.slice(0, 2), id + '.jpg');
const cleanBox = (b) => (Array.isArray(b) && b.length === 4 && b.every((x) => Number.isFinite(+x)) ? b.map((x) => Math.max(0, Math.min(1, +(+x).toFixed(4)))) : null);
async function writeFrame(id, b64) {
  const ff = frameFile(id);
  await fsp.mkdir(path.dirname(ff), { recursive: true });
  await fsp.writeFile(ff, Buffer.from(b64, 'base64'));
}
const b64ToEmb = (b) => { const buf = Buffer.from(b, 'base64'); return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)); };
// listas já disponíveis antes de a thread terminar de carregar (lidas direto do people.json)
const pstate = { excluded: [], nameExcluded: [], compressExcluded: [], nameIgnored: {}, nameRejected: {}, people: 0, avatars: { refs: {}, auto: {} } };
try {
  const j = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8'));
  for (const k of ['excluded', 'nameExcluded', 'compressExcluded']) pstate[k] = j[k] || [];
  for (const k of ['nameIgnored', 'nameRejected']) pstate[k] = j[k] || {};
  pstate.people = Object.keys(j.refs || {}).length;
} catch { /* vazio */ }
// pastas excluídas mudam aqui na hora (a resposta não espera a thread, que pode estar ocupada calculando);
// até a thread confirmar, as mudanças pendentes são reaplicadas sobre o estado que ela manda
const exclOverlay = [];
function applyExclOverlay() {
  for (const { list, rel, on } of exclOverlay) {
    const set = new Set(pstate[list]); if (on) set.add(rel); else set.delete(rel);
    pstate[list] = [...set].sort(ptSort);
  }
}
const underAny = (list, rel) => list.some((x) => rel === x || rel.startsWith(x + '/'));
const faceExcluded = (rel) => underAny(pstate.excluded, rel);
const nameExcluded = (rel) => underAny(pstate.nameExcluded, rel);
const compressExcluded = (rel) => underAny(pstate.compressExcluded, rel); // pastas que o compressor nunca mexe
const faceMeta = new Map(); // caminho -> { v, status, at, n } (vídeos já analisados)
let engine = null; let engineReady = null; let engineReadyResolve = null;
function startEngine() {
  engineReady = new Promise((r) => { engineReadyResolve = r; });
  const w = new Worker(path.join(__dirname, 'people.js'), { workerData: { root: ROOT, dataDir: DATA_DIR } });
  const link = rpc(w, {
    handlers: { tagOps: applyTagOps },
    onEvent(name, data) {
      if (name === 'ready') { faceMeta.clear(); for (const [k, v] of Object.entries(data)) faceMeta.set(k, v); engineReadyResolve(); }
      else if (name === 'meta') { for (const [k, v] of Object.entries(data)) { if (v) faceMeta.set(k, v); else faceMeta.delete(k); } }
      else if (name === 'state') { Object.assign(pstate, data); applyExclOverlay(); }
    },
  });
  engine = link;
  w.on('error', (e) => console.error('[pessoas] a thread de reconhecimento facial caiu:', e));
  w.on('exit', (code) => {
    if (engine === link) engine = null;
    link.failAll(new HttpError(503, 'O reconhecimento facial está reiniciando; tente de novo em alguns segundos'));
    console.warn(`[pessoas] thread encerrada (código ${code}); reiniciando em 3 s`);
    setTimeout(() => { startEngine(); sendTagsToEngine(); }, 3000).unref();
  });
  // pendurada no processo, mas não o segura aberto
  w.unref();
}
// chamada à thread de Pessoas (espera ela ficar pronta)
async function peopleCall(name, ...args) {
  await engineReady;
  if (!engine) throw new HttpError(503, 'O reconhecimento facial está reiniciando; tente de novo em alguns segundos');
  return engine.call(name, ...args);
}
// as tags vão para a thread a cada gravação (ela precisa delas para as contas)
function sendTagsToEngine() { if (engine && tagDb) engine.emit('tags', { db: tagDb, ver: tagVer }); }
// mudanças nas tags pedidas pela thread: aplica sobre as tags atuais e grava. Se a lista do vídeo não mudou
// aqui nesse meio-tempo, fica exatamente como a thread deixou; se mudou, junta as duas mudanças.
async function applyTagOps({ items = [], tags = [] }) {
  const db = await loadTags();
  const same = (a, b) => JSON.stringify(a || null) === JSON.stringify(b || null);
  for (const { rel, base, next } of items) {
    const cur = db.items[rel] || null;
    let out;
    if (same(cur, base)) out = next;
    else {
      const add = (next || []).filter((t) => !(base || []).includes(t)); const rem = (base || []).filter((t) => !(next || []).includes(t));
      out = [...new Set([...(cur || []).filter((t) => !rem.includes(t)), ...add])].sort(ptSort);
    }
    if (out && out.length) db.items[rel] = out; else delete db.items[rel];
  }
  for (const { name, base, next } of tags) {
    const cur = db.tags[name] || null;
    if (same(cur, base) || !cur || !next) { if (next) db.tags[name] = next; else delete db.tags[name]; }
    else db.tags[name] = { ...cur, ...next };
  }
  await saveTags();
  return { ok: true };
}

// ===================================================================== compressor
// Deixa os vídeos menores SEM bagunçar a organização: a versão comprimida fica no mesmo lugar, com o mesmo
// nome e a mesma data; tags, rostos, visualizações e favoritos continuam valendo. O original vai para a
// Lixeira (dá para restaurar) — o espaço é liberado ao esvaziar a lixeira.
// O trabalho pesado pode ser feito pelo ajudante no PC (bem mais rápido) ou pelo próprio NAS (devagar).
let lastWorkerSeen = 0; let lastCompressWorker = 0;
const COMPRESS_FILE = path.join(DATA_DIR, 'compress.json');
let compressDb = null;
async function loadCompress() {
  if (!compressDb) {
    compressDb = await loadJSON(COMPRESS_FILE, { items: [] });
    if (!Array.isArray(compressDb.items)) compressDb.items = [];
    for (const it of compressDb.items) if (it.status === 'working') { it.status = 'queued'; it.pct = 0; it.by = null; }
    // os que já estavam na fila pelo modo rápido passam a medir a qualidade antes (qualidade em primeiro lugar)
    if (!compressDb.q2) { compressDb.q2 = 1; for (const it of compressDb.items) if (it.status === 'queued') it.measure = true; }
  }
  return compressDb;
}
let compressSaveT = null;
function saveCompress(now = false) {
  clearTimeout(compressSaveT);
  if (now) return saveJSON(COMPRESS_FILE, compressDb);
  compressSaveT = setTimeout(() => saveJSON(COMPRESS_FILE, compressDb).catch(() => {}), 2000);
  return Promise.resolve();
}
// alvo de taxa (bits/s) por altura do vídeo, só para estimar a economia antes de comprimir
const COMPRESS_PRESETS = {
  h264: { nome: 'Compatível (H.264)', codec: 'h264', crf: 23, rate: [[2160, 14e6], [1440, 8e6], [1080, 4.5e6], [720, 2.3e6], [480, 1.2e6], [0, 0.8e6]] },
  h265: { nome: 'Economia (H.265)', codec: 'hevc', crf: 26, rate: [[2160, 7e6], [1440, 4.5e6], [1080, 2.5e6], [720, 1.3e6], [480, 0.75e6], [0, 0.5e6]] },
  av1: { nome: 'Máxima economia (AV1)', codec: 'av1', crf: 32, rate: [[2160, 5e6], [1440, 3.2e6], [1080, 1.8e6], [720, 1e6], [480, 0.55e6], [0, 0.4e6]] },
};
// codificadores que o ffmpeg do NAS tem (AV1 no NAS só se tiver o SVT-AV1; e é bem lento)
let nasEncoders = new Set();
run(FFMPEG, ['-hide_banner', '-encoders'], { timeout: 15000 }).then((b) => {
  nasEncoders = new Set(String(b).split('\n').map((l) => (l.trim().split(/\s+/)[1] || '')).filter(Boolean));
}).catch(() => {});
// níveis de qualidade: nota VMAF alvo (o ajudante do PC mede de verdade em trechos do vídeo e escolhe o ajuste
// mais econômico que atinge a nota; o NAS usa o ajuste típico do nível). 95 ≈ visualmente igual ao original.
const COMPRESS_QUALITY = {
  alta: { nome: 'Visualmente igual', vmaf: 95, crf: { h264: 19, hevc: 22, av1: 27 }, rate: 1.25 },
  equilibrada: { nome: 'Equilibrada', vmaf: 93, crf: { h264: 21, hevc: 24, av1: 31 }, rate: 1 },
  economica: { nome: 'Econômica', vmaf: 90, crf: { h264: 23, hevc: 27, av1: 35 }, rate: 0.75 },
};
const qualityOf = (q) => COMPRESS_QUALITY[q] || COMPRESS_QUALITY.alta;
// economia mínima (%): abaixo disso o vídeo é pulado e o original fica (escolhida no app; padrão 10%)
const minSaveOf = (x) => { const n = Number(x); return Number.isFinite(n) ? Math.max(0, Math.min(50, Math.round(n))) : 10; };
const targetRate = (preset, h) => (COMPRESS_PRESETS[preset].rate.find(([k]) => h >= k * 0.9) || [0, 0.5e6])[1];
const MP4_AUDIO = ['aac', 'mp3', 'ac3', 'eac3'];
const MKV_AUDIO = ['aac', 'mp3', 'ac3', 'eac3', 'opus', 'flac', 'vorbis', 'dts', 'truehd'];

async function compressPlan(rel, preset, maxh, quality = 'alta', force = false, minSave = 10) {
  const abs = resolveSafe(rel); const st = await statSafe(abs);
  const name = path.posix.basename(rel);
  if (!st || !st.isFile() || typeOf(abs) !== 'video') return null;
  let info; try { info = await probe(abs); } catch { return { path: rel, name, size: st.size, skip: 'não consegui ler o vídeo' }; }
  if (!info.video || !info.duration) return { path: rel, name, size: st.size, skip: 'sem vídeo para comprimir' };
  // "altura" para estimar = o lado menor (vídeo deitado ou em pé, 1080p é 1080p)
  const h = Math.min(info.video.width, info.video.height);
  const outH = maxh && h > maxh ? maxh : h;
  const aTracks = Math.min(2, info.audio.length);
  const est = Math.round((targetRate(preset, outH) * qualityOf(quality).rate + aTracks * 0.13e6) * info.duration / 8 * 1.03);
  const plan = { path: rel, name, size: st.size, mtime: st.mtimeMs, duration: Math.round(info.duration), codec: info.video.codec, width: info.video.width, height: info.video.height,
    bitrate: Math.round(info.bitrate || st.size * 8 / info.duration), est: Math.min(est, st.size), outH };
  if (preset === 'h264' && ['hevc', 'av1', 'vp9'].includes(info.video.codec)) plan.skip = 'já usa um formato mais eficiente';
  else if (preset === 'h265' && info.video.codec === 'av1') plan.skip = 'já está em AV1';
  // pela estimativa (aproximada) só pula o que claramente não chega na economia mínima; quem decide é a medição
  else if (preset === 'av1' && info.video.codec === 'av1' && plan.est >= st.size * Math.min(0.95, 1 - minSave / 100 + 0.1)) plan.skip = 'já está em AV1';
  else if (plan.est >= st.size * Math.min(0.95, 1 - minSave / 100 + 0.1)) plan.skip = 'já está compacto';
  // "comprimir mesmo se não atingir o padrão": não pula por estimativa (só a troca final exige ficar menor)
  if (force && plan.skip) { plan.note = plan.skip; delete plan.skip; }
  return plan;
}
// receita do ffmpeg (a mesma para o NAS e para o ajudante; o ajudante pode trocar só o codificador de vídeo)
// áudio: copia o que já é eficiente; o que é pesado (sem perda, PCM, DTS, TrueHD…) ou não cabe no MP4 vira Opus
// (eficiente e transparente por volta de 128 kb/s em estéreo)
const HEAVY_AUDIO = /^(pcm_|flac|alac|truehd|mlp|dts|wmav|wmapro|ape|tta|wavpack)/;
function audioArgs(info, mkv) {
  const out = [];
  info.audio.forEach((a, i) => {
    const okBox = (mkv ? MKV_AUDIO : MP4_AUDIO).includes(a.codec);
    const heavy = HEAVY_AUDIO.test(a.codec || '') || (a.bitrate && a.bitrate > Math.max(2, a.channels || 2) * 170000);
    if (okBox && !heavy) { out.push(`-c:a:${i}`, 'copy'); return; }
    const ch = a.channels || 2;
    const br = ch <= 2 ? '128k' : ch <= 6 ? '256k' : '384k';
    out.push(`-c:a:${i}`, 'libopus', `-b:a:${i}`, br);
    if (ch > 2) out.push(`-filter:a:${i}`, 'aformat=channel_layouts=7.1|5.1|stereo', `-mapping_family:a:${i}`, '1');
  });
  return out;
}
function compressSpec(info, rel, preset, maxh, quality = 'alta', measure = false, force = false, minSave = 10) {
  const ext = path.extname(rel).toLowerCase();
  const mkv = ext === '.mkv';
  const outExt = mkv ? '.mkv' : '.mp4';
  const maps = ['-map', '0:v:0', '-map', '0:a?'];
  const post = [...audioArgs(info, mkv)];
  if (mkv) { maps.push('-map', '0:s?', '-map', '0:t?'); post.push('-c:s', 'copy', '-c:t', 'copy'); }
  else {
    const textSubs = info.subs.filter((sb) => sb.text);
    for (const sb of textSubs) maps.push('-map', `0:s:${sb.index}`);
    if (textSubs.length) post.push('-c:s', 'mov_text');
    post.push('-movflags', '+faststart');
  }
  post.push('-map_metadata', '0', '-map_chapters', '0');
  // limite de resolução vale para o lado menor (vídeo em pé continua em pé)
  const portrait = info.video.height > info.video.width;
  const h = Math.min(info.video.width, info.video.height); const scale = maxh && h > maxh ? maxh : 0;
  const codec = COMPRESS_PRESETS[preset].codec; const Q = qualityOf(quality);
  // quadro-chave a cada ~10 s (busca rápida no player sem desperdiçar bits)
  const gop = Math.max(24, Math.min(600, Math.round((info.video.fps || 30) * 10)));
  return { outExt, maps, post, v: { codec, crf: Q.crf[codec], vmaf: Q.vmaf, measure: !!measure, force: !!force, minSave: minSaveOf(minSave) / 100, gop, scale, portrait, tenbit: /10/.test(info.video.pix_fmt || ''),
    width: info.video.width, height: info.video.height } };
}
// memória realmente disponível (MemAvailable do Linux; os.freemem() não conta o cache que pode ser liberado)
function memAvailable() {
  try { const m = /MemAvailable:\s+(\d+)/.exec(fs.readFileSync('/proc/meminfo', 'utf8')); if (m) return +m[1] * 1024; } catch {}
  return require('os').freemem();
}
// 0 = folgada, 1 = apertada, 2 = muito apertada para comprimir este tamanho (medido: AV1 caprichado ~1,5 GB em 1080p, ~4 GB em 4K)
function memLevel(w, h) {
  const px = Math.max(1, (w || 1920) * (h || 1080));
  const need = 1.5 * 1024 ** 3 * Math.max(1, px / (1920 * 1080)) ** 0.75;
  const avail = memAvailable();
  return avail < need ? 2 : avail < need * 1.6 ? 1 : 0;
}
function ffArgsFor(spec, input, output) {
  const v = spec.v;
  const vf = []; if (v.scale) vf.push(v.portrait ? `scale=${v.scale}:-2` : `scale=-2:${v.scale}`);
  // qualidade em primeiro lugar (mais lento): parâmetros dos guias da comunidade (SVT-AV1, x265, x264);
  // sempre 10 bits em AV1/H.265 (menos faixas/degraus nas sombras e no céu, mesmo vindo de 8 bits)
  const g = String(v.gop || 240);
  // memória do NAS apertada para este tamanho de vídeo: menos paralelismo no codificador (mesma qualidade, mais lento)
  const low = memLevel(v.width, v.height);
  const venc = v.codec === 'av1'
    ? ['-c:v', 'libsvtav1', '-crf', String(v.crf), '-preset', '6', '-g', g, '-pix_fmt', 'yuv420p10le',
      '-svtav1-params', 'tune=0:enable-variance-boost=1:enable-overlays=1:scd=1' + (low ? `:lp=${low >= 2 ? 1 : 2}` : '')]
    : v.codec === 'hevc'
      ? ['-c:v', 'libx265', '-crf', String(v.crf), '-preset', 'slow', '-tag:v', 'hvc1', '-pix_fmt', 'yuv420p10le',
        '-x265-params', `log-level=error:aq-mode=3:no-sao=1:keyint=${g}` + (low ? ':frame-threads=1' : '')]
      : ['-c:v', 'libx264', '-crf', String(v.crf), '-preset', 'slow', '-g', g, '-pix_fmt', 'yuv420p', '-profile:v', 'high', '-aq-mode', '3'];
  // leitura com 2 threads: cada thread de leitura guarda quadros inteiros (em 4K, centenas de MB a mais) sem ganhar velocidade
  return ['-hide_banner', '-nostdin', '-loglevel', 'error', '-y', '-threads', '2', '-i', input, ...spec.maps, ...(vf.length ? ['-vf', vf.join(',')] : []), ...venc, ...spec.post,
    '-progress', 'pipe:1', '-nostats', output];
}
const compressTmp = (abs, id, outExt) => path.join(path.dirname(abs), `.zima-comprimindo-${id}${outExt}`);

// troca segura: confere o arquivo novo, guarda o original na lixeira e põe o novo no mesmo lugar
async function finishCompress(it, tmpAbs) {
  const abs = resolveSafe(it.path);
  const st0 = await statSafe(abs);
  if (!st0) throw new Error('o original não existe mais');
  if (st0.size !== it.origSize) throw new Error('o original mudou durante a compressão');
  const st1 = await statSafe(tmpAbs);
  if (!st1 || !st1.size) throw new Error('o arquivo comprimido não chegou');
  let i0; let i1;
  try { i0 = await probe(abs); i1 = await probe(tmpAbs); } catch { throw new Error('o arquivo comprimido está com defeito'); }
  if (!i1.video || Math.abs(i1.duration - i0.duration) > Math.max(2, i0.duration * 0.01)) throw new Error('o arquivo comprimido ficou incompleto');
  const keepAt = it.force ? 1 : 1 - minSaveOf(it.minSave ?? 8) / 100; // forçado: basta ficar menor que o original
  if (st1.size >= st0.size * keepAt) {
    await fsp.rm(tmpAbs, { force: true });
    const pct = Math.round((1 - st1.size / st0.size) * 100);
    it.status = 'skipped'; it.note = st1.size >= st0.size ? 'não ficou menor — mantive o original' : `ficou só ${pct}% menor (mínimo escolhido: ${minSaveOf(it.minSave ?? 8)}%) — mantive o original`; it.newSize = st1.size; return;
  }
  const outExt = path.extname(tmpAbs);
  let finalAbs = abs;
  if (outExt.toLowerCase() !== path.extname(abs).toLowerCase()) {
    const want = abs.slice(0, -path.extname(abs).length) + outExt;
    finalAbs = (await statSafe(want)) ? path.join(path.dirname(abs), await freeName(path.dirname(abs), path.basename(want))) : want;
  }
  // o original só é apagado DEPOIS que o comprimido está no lugar: primeiro ele vai para a
  // lixeira (ou para uma cópia de segurança escondida), e volta sozinho se a troca falhar
  const id = `${Date.now().toString(36)}${crypto.randomBytes(3).toString('hex')}`;
  let aside;
  if (it.trash !== false) {
    const tdir = path.join(await mountRoot(abs), TRASH_DIR);
    await fsp.mkdir(tdir, { recursive: true });
    aside = path.join(tdir, `${id}-${path.basename(abs)}`);
  } else aside = path.join(path.dirname(abs), `.zv-bak-${id}-${path.basename(abs)}`);
  await fsp.rename(abs, aside);
  try { await fsp.rename(tmpAbs, finalAbs); } catch (e) {
    await fsp.rename(aside, abs).catch((e2) => console.warn('[compress] não consegui devolver o original:', aside, e2.message));
    throw new Error(`não consegui colocar o arquivo comprimido no lugar: ${e.message}`);
  }
  if (it.trash !== false) {
    const trash = await loadTrash();
    trash.push({ id, original: relOf(abs), stored: relOf(aside), name: path.basename(abs), dir: false, size: st0.size, deletedAt: Date.now(), saved: {}, note: 'original antes de comprimir' });
    await saveJSON(TRASH_FILE, trash);
  } else await fsp.rm(aside, { force: true }).catch(() => {});
  await fsp.utimes(finalAbs, st0.atime, st0.mtime).catch(() => {}); // mesma data: a ordem por data não muda
  if (finalAbs !== abs) await relocate([[relOf(abs), relOf(finalAbs)]]);
  listCache.clear(); indexBuiltAt = 0;
  it.status = 'done'; it.newSize = st1.size; it.finalPath = relOf(finalAbs); it.pct = 100;
}

async function compressAdd({ paths = [], preset = 'h265', maxh = 0, where = 'auto', trash = true, quality = 'alta', measure = false, force = false, minSave = 10 }) {
  if (!COMPRESS_PRESETS[preset]) throw new HttpError(400, 'Formato inválido');
  const db = await loadCompress();
  const queued = new Set(db.items.filter((i) => ['queued', 'working'].includes(i.status)).map((i) => i.path));
  let n = 0;
  for (const rel0 of await expandVideos(paths)) {
    if (queued.has(rel0)) continue;
    const plan = await compressPlan(rel0, preset, +maxh || 0, quality, !!force, minSaveOf(minSave));
    if (!plan || plan.skip) continue;
    db.items.push({ id: crypto.randomBytes(5).toString('hex'), path: rel0, name: plan.name, preset, quality: COMPRESS_QUALITY[quality] ? quality : 'alta', measure: !!measure, force: !!force, minSave: minSaveOf(minSave), maxh: +maxh || 0, where, trash: trash !== false,
      status: 'queued', pct: 0, origSize: plan.size, est: plan.est, duration: plan.duration, added: Date.now() });
    n++;
  }
  await saveCompress(true);
  setTimeout(compressTick, 500);
  return { ok: true, added: n };
}
// pastas viram a lista dos vídeos dentro delas (e das subpastas)
async function expandVideos(paths, stats = {}) {
  const out = new Set(); const idx = await getIndex(); const skipped = new Set();
  const take = (p) => { if (compressExcluded(p)) skipped.add(p); else out.add(p); };
  for (const p of paths) {
    const rel = canon(relOf(resolveSafe(p))); const st = await statSafe(path.join(ROOT, rel));
    if (!st) continue;
    if (st.isDirectory()) { for (const it of idx) if (it.t === 'video' && (rel === '' || it.p.startsWith(rel + '/')) && !inCacheRel(it.p)) take(it.p); }
    else if (typeOf(rel) === 'video') take(rel);
  }
  stats.excluded = skipped.size; // vídeos em pastas excluídas da compressão (ficam de fora)
  return [...out].slice(0, 5000);
}
async function compressEstimate({ paths = [], preset = 'h265', maxh = 0, quality = 'alta', force = false, minSave = 10 }) {
  const stats = {};
  const list = (await expandVideos(paths, stats)).slice(0, 2000);
  const items = [];
  for (const rel of list) { const pl = await compressPlan(rel, preset, +maxh || 0, quality, !!force, minSaveOf(minSave)); if (pl) items.push(pl); }
  const go = items.filter((x) => !x.skip);
  return { items: items.slice(0, 500), count: items.length, todo: go.length, size: go.reduce((a, x) => a + x.size, 0), est: go.reduce((a, x) => a + x.est, 0), skipped: items.length - go.length,
    excluded: stats.excluded || 0 };
}
async function compressStatus() {
  const db = await loadCompress();
  const done = db.items.filter((i) => i.status === 'done');
  return {
    items: db.items.slice(-400).reverse(),
    saved: done.reduce((a, i) => a + (i.origSize - i.newSize), 0),
    queued: db.items.filter((i) => i.status === 'queued').length,
    working: db.items.filter((i) => i.status === 'working').length,
    pc: Date.now() - lastCompressWorker < 3 * 60000, nas: !!compressLocal, nasAv1: nasEncoders.has('libsvtav1'),
    pcs: ((await loadJSON(WORKER_FILE, { tokens: [] })).tokens || []).filter((x) => x.caps).map((x) => ({ name: x.name, online: Date.now() - (x.lastSeen || 0) < 3 * 60000, caps: x.caps })),
  };
}

// ---- no próprio NAS (quando escolhido, ou quando o ajudante do PC não está ligado)
let compressLocal = null;
async function compressTick() {
  if (compressLocal) return;
  const db = await loadCompress();
  // "Automático": o PC (com bastante memória) faz a compressão; o NAS só comprime sozinho se nenhum PC com o
  // ajudante aparecer por 3 dias (comprimir no NAS usa vários GB de memória e deixa o NAS lento)
  const w = await loadJSON(WORKER_FILE, { tokens: [] });
  const pcRecent = (w.tokens || []).some((t) => t.compressSeen && Date.now() - t.compressSeen < 3 * 86400000);
  const pcOn = pcRecent || Date.now() - lastCompressWorker < 3 * 60000;
  const canNas = (i) => i.preset !== 'av1' || nasEncoders.has('libsvtav1');
  const it = db.items.find((i) => i.status === 'queued' && canNas(i) && !compressExcluded(i.path) && (i.where === 'nas' || (i.where === 'auto' && !pcOn)));
  if (!it) return;
  const abs = resolveSafe(it.path);
  let info; try { info = await probe(abs); } catch (e) { it.status = 'failed'; it.error = 'não consegui ler o vídeo'; return saveCompress(); }
  const spec = compressSpec(info, it.path, it.preset, it.maxh, it.quality, it.measure, it.force, it.minSave ?? 10);
  const tmp = compressTmp(abs, it.id, spec.outExt);
  it.status = 'working'; it.by = 'NAS'; it.started = Date.now(); it.pct = 0; saveCompress();
  const args = ffArgsFor(spec, abs, tmp);
  // fundo: pausa enquanto alguém assiste (comprimir no NAS ocupa CPU e disco por horas)
  const proc = prio(FFMPEG, args, 'bg');
  trackBg(proc);
  compressLocal = { it, proc };
  let err = '';
  proc.stdout.on('data', (d) => { const m = /out_time_(?:us|ms)=(\d+)/.exec(String(d)); if (m && it.duration) it.pct = Math.min(99, Math.round(+m[1] / 1e6 / it.duration * 100)); });
  proc.stderr.on('data', (d) => { if (err.length < 4000) err += d; });
  proc.on('close', async (code) => {
    compressLocal = null;
    try {
      if (it.status === 'cancelled') throw new Error('cancelado');
      if (code !== 0) throw new Error(`ffmpeg: ${err.trim().split('\n').slice(-2).join(' | ') || code}`);
      await finishCompress(it, tmp);
    } catch (e) {
      fsp.rm(tmp, { force: true }).catch(() => {});
      if (it.status !== 'cancelled') { it.status = 'failed'; it.error = String(e.message || e).slice(0, 300); }
    }
    it.finished = Date.now(); await saveCompress(true);
    setTimeout(compressTick, 1000);
  });
}
setInterval(() => compressTick().catch(() => {}), 20000).unref();

// ---- ajudante no PC
async function compressJobForWorker(t) {
  const db = await loadCompress(); const now = Date.now();
  // trabalho que ficou parado (ajudante fechado no meio) volta para a fila
  for (const i of db.items) if (i.status === 'working' && i.by !== 'NAS' && now - (i.beat || 0) > 10 * 60000) { i.status = 'queued'; i.pct = 0; }
  const w = await loadJSON(WORKER_FILE, { tokens: [] });
  const rec = (w.tokens || []).find((x) => x.hash === t.hash);
  const caps = rec && rec.caps;
  const can = (i) => !caps || !caps[COMPRESS_PRESETS[i.preset].codec] || !!caps[COMPRESS_PRESETS[i.preset].codec].enc;
  const it = db.items.find((i) => i.status === 'queued' && !compressExcluded(i.path) && can(i) && (i.where === 'pc' || i.where === 'auto'));
  if (!it) return { none: true };
  const abs = resolveSafe(it.path);
  let info; try { info = await probe(abs); } catch { it.status = 'failed'; it.error = 'não consegui ler o vídeo'; saveCompress(); return { none: true }; }
  const spec = compressSpec(info, it.path, it.preset, it.maxh, it.quality, it.measure, it.force, it.minSave ?? 10);
  it.status = 'working'; it.by = t.name; it.started = now; it.beat = now; it.pct = 0; await saveCompress(true);
  return { id: it.id, name: it.name, duration: info.duration, size: it.origSize, spec, url: `/api/worker/file?${new URLSearchParams({ path: it.path })}` };
}
async function compressUpload(req, id) {
  const db = await loadCompress();
  const it = db.items.find((i) => i.id === id && i.status === 'working');
  if (!it) { req.resume(); throw new HttpError(409, 'Este trabalho não está mais ativo'); }
  const abs = resolveSafe(it.path);
  const ext = String(req.headers['x-out-ext'] || '.mp4').toLowerCase() === '.mkv' ? '.mkv' : '.mp4';
  const tmp = compressTmp(abs, it.id, ext);
  // enviar um vídeo grande leva tempo: enquanto chegam bytes o trabalho continua "vivo",
  // senão a checagem de 10 min o devolveria para a fila no meio do envio
  it.beat = Date.now();
  req.on('data', () => { it.beat = Date.now(); });
  try {
    await new Promise((resolve, reject) => {
      const ws = fs.createWriteStream(tmp);
      req.pipe(ws); ws.on('finish', resolve); ws.on('error', reject); req.on('error', reject);
      req.on('aborted', () => reject(new Error('envio interrompido')));
    });
  } catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); throw e; }
  if (req.headers['x-vmaf']) it.vmaf = +(+req.headers['x-vmaf']).toFixed(1);
  if (req.headers['x-enc']) it.enc = String(req.headers['x-enc']).slice(0, 60);
  try { await finishCompress(it, tmp); }
  catch (e) { await fsp.rm(tmp, { force: true }).catch(() => {}); it.status = 'failed'; it.error = String(e.message || e).slice(0, 300); }
  it.finished = Date.now(); await saveCompress(true);
  return { ok: it.status === 'done' || it.status === 'skipped', status: it.status, error: it.error, newSize: it.newSize };
}

// ---- pelo nome do arquivo
// conferir um nome digitado/ajustado: em quantos arquivos aparece, grafias parecidas e pessoa já cadastrada
async function checkName(raw) {
  const name = String(raw || '').replace(/\s+/g, ' ').trim().slice(0, 60);
  const key = normName(name).trim();
  if (key.length < 3) throw new HttpError(400, 'Nome muito curto');
  const db = await loadTags();
  const nw = key.split(' ').length;
  const idx = await getIndex();
  const exact = new Set(); const vars = new Map(); // grafia -> Set(arquivos)
  for (const it of idx) {
    if (it.d || it.t !== 'video' || nameExcluded(it.p)) continue;
    const words = normName(path.posix.basename(it.p)).trim().split(' ');
    const n = ` ${words.join(' ')} `;
    if (n.includes(` ${key} `)) exact.add(it.p);
    for (let i = 0; i + nw <= words.length; i++) {
      const g = words.slice(i, i + nw).join(' ');
      if (g !== key && typoOf(g, key)) { if (!vars.has(g)) vars.set(g, new Set()); vars.get(g).add(it.p); }
    }
  }
  // pessoa já cadastrada com este nome (ou apelido) ou com grafia quase igual
  let same = findTag(db, name); let like = null;
  if (!same) {
    for (const [t, v] of Object.entries(db.tags)) {
      if (!v.person) continue;
      if ([t, ...(v.aliases || [])].some((x) => typoOf(normName(x).trim(), key))) { like = t; break; }
    }
  }
  // grafias que já são o nome/apelido de alguma tag não precisam ser oferecidas
  const knownKeys = new Set(Object.entries(db.tags).flatMap(([t, v]) => [t, ...(v.aliases || [])].map((x) => normName(x).trim())));
  const titled = (k) => k.split(' ').map((w) => w[0].toUpperCase() + w.slice(1)).join(' ');
  return {
    name, files: exact.size, sample: [...exact].slice(0, 4).map((p) => path.posix.basename(p)),
    variants: [...vars.entries()].filter(([g]) => !pstate.nameIgnored[g] && !knownKeys.has(g)).map(([g, set]) => ({ name: titled(g), files: set.size, sample: path.posix.basename([...set][0]) })).sort((a, b) => b.files - a.files).slice(0, 20),
    same, like,
  };
}
async function nameSuggestions(scope) {
  const db = await loadTags();
  // pessoas e também tags com outros nomes ligados a elas (ex.: um nome que o usuário indicou ser de uma tag)
  const people = Object.entries(db.tags).filter(([, v]) => v.person || (v.aliases || []).length)
    .map(([tag, v]) => ({ tag, pats: [tag, ...(v.aliases || [])].map((x) => normName(x)).filter((x) => x.trim().length >= 3) }));
  const idx = await getIndex();
  let prefix = ''; if (scope) { prefix = relOf(resolveSafe(scope)); if (prefix) prefix += '/'; }
  const sugg = []; const cand = new Map(); // nome possível -> Set(arquivos)
  const known = new Set(Object.keys(db.tags).map((t) => normName(t)));
  const personInside = people.flatMap((pp) => pp.pats).filter((x) => x.trim().includes(' '));
  const knownSeqs = [...known].map((k) => k.trim().split(' ')).filter((ws) => ws[0] && ws.join('').length >= 3);
  for (const [, v] of Object.entries(db.tags)) for (const a of v.aliases || []) known.add(normName(a));
  let skipped = 0;
  for (const it of idx) {
    if (it.d || it.t !== 'video' || (prefix && !it.p.startsWith(prefix))) continue;
    if (nameExcluded(it.p)) { skipped++; continue; }
    const name = path.posix.basename(it.p);
    const n = normName(name);
    const has = new Set(db.items[it.p] || []);
    for (const pp of people) {
      if (has.has(pp.tag)) continue;
      const hit = pp.pats.find((x) => n.includes(x));
      // a recusa só é consultada quando o nome aparece (montar a chave para todo arquivo × pessoa era o mais lento)
      if (hit && !pstate.nameRejected[`${it.p}|${pp.tag}`]) sugg.push({ path: it.p, name, tag: pp.tag, match: hit.trim(), via: 'nome' });
    }
    // nomes possíveis: 2–3 palavras seguidas com inicial maiúscula (ex.: "Maria Souza"), repetidas em vários arquivos
    const words = name.replace(/\.[A-Za-z0-9]{2,4}$/, '').split(/[\s._\-[\](){},+&@#!]+/).filter(Boolean);
    const isCap = (w) => /^[A-ZÀ-Þ][a-zà-ÿ]{1,}$/.test(w) && !NAME_STOP.has(norm(w));
    // palavras que já fazem parte do nome de uma tag/apelido neste arquivo não formam nomes novos
    // (ex.: com "Bruno Alves" cadastrado, "Bruno Alves Show" não vira a sugestão "Alves Show")
    const wn = words.map((w) => norm(w).replace(/[^a-z0-9]/g, ''));
    const covered = new Set();
    for (const ks of knownSeqs) {
      for (let i = 0; i + ks.length <= wn.length; i++) {
        if (ks.every((w, j) => wn[i + j] === w)) for (let j = 0; j < ks.length; j++) covered.add(i + j);
      }
    }
    for (let i = 0; i < words.length; i++) {
      for (const len of [2, 3]) {
        const seq = words.slice(i, i + len);
        if (seq.length < len || !seq.every(isCap)) continue;
        if (seq.some((_, j) => covered.has(i + j))) continue;
        const k = seq.join(' ');
        const nk = normName(k);
        if (known.has(nk) || pstate.nameIgnored[nk.trim()]) continue;
        // já contém o nome de uma pessoa cadastrada (ex.: "Carlos Pereira Show" quando "Carlos Pereira" existe)
        if (personInside.some((x) => nk.includes(x))) continue;
        if (!cand.has(k)) cand.set(k, new Set());
        cand.get(k).add(it.p);
      }
    }
  }
  const all = [...cand.entries()].map(([nameStr, set]) => ({ name: nameStr, key: normName(nameStr).trim(), files: set.size, paths: set, sample: [...set].slice(0, 3).map((p) => path.posix.basename(p)) }));
  // 1) erro de digitação de uma pessoa já cadastrada (vale mesmo se aparece em 1 arquivo só)
  const personKeys = people.flatMap((pp) => pp.pats.map((x) => ({ tag: pp.tag, key: x.trim() })));
  const typos = []; const used = new Set();
  for (const c of all) {
    const hit = personKeys.find((pk) => typoOf(c.key, pk.key));
    if (!hit) continue;
    used.add(c.key);
    typos.push({ name: c.name, files: c.files, sample: c.sample, tag: hit.tag });
  }
  typos.sort((a, b) => b.files - a.files);
  // 2) nomes novos repetidos em 2+ arquivos; grafias parecidas entre si viram um item só (com as variantes)
  let names = all.filter((c) => !used.has(c.key) && c.files >= 2).sort((a, b) => b.files - a.files);
  // nomes de 3 palavras que contêm um de 2 com a mesma contagem: fica só o mais completo
  names = names.filter((x) => !names.some((y) => y !== x && y.name.includes(x.name) && y.files === x.files));
  const singles = all.filter((c) => !used.has(c.key) && c.files === 1);
  const final = [];
  for (const c of names) {
    const home = final.find((f) => typoOf(c.key, f.key));
    if (home) { home.variants.push({ name: c.name, files: c.files }); for (const p of c.paths) home.paths.add(p); continue; }
    final.push({ ...c, paths: new Set(c.paths), variants: [] });
  }
  for (const c of singles) { const home = final.find((f) => typoOf(c.key, f.key)); if (home) { home.variants.push({ name: c.name, files: 1 }); for (const p of c.paths) home.paths.add(p); } }
  const out = final.slice(0, 60).map((f) => ({ name: f.name, files: f.paths.size, sample: f.sample, variants: f.variants }));
  // cruzamento com os rostos (thread de Pessoas): o rosto da pessoa aparece no arquivo? qual rosto se repete
  // nos vídeos de cada nome novo? Sem a thread (reiniciando), a lista sai como antes, sem essa informação.
  const list = sugg.slice(0, 2000);
  try {
    const [chk, ev] = await Promise.all([
      peopleCall('route', 'nameFaceCheck', { pairs: list.map((x) => ({ path: x.path, tag: x.tag })) }),
      peopleCall('route', 'nameEvidence', { names: out.map((f) => [f.name, ...f.variants.map((v) => v.name)]) }),
    ]);
    list.forEach((x, i) => { x.face = chk.checks[i] || null; });
    const rank = { sim: 0, null: 1, sem: 2, nao: 3 };
    list.sort((a, b) => rank[a.face] - rank[b.face]);
    out.forEach((f, i) => { const e = ev.names[i]; if (e && e.faces) f.face = e; else if (e) f.face = { files: e.files, seen: e.seen }; });
  } catch { /* sem o cruzamento com rostos */ }
  return { suggestions: list, names: out, typos: typos.slice(0, 60), skipped, ignored: Object.keys(pstate.nameIgnored).length };
}

async function peopleStatus() {
  const idx = await getIndex();
  const all = idx.filter((it) => it.t === 'video');
  const vids = all.filter((it) => !faceExcluded(it.p));
  let done = 0; let failed = 0; let faces = 0;
  let old = 0;
  await engineReady;
  for (const it of vids) { const r = faceMeta.get(it.p); if (r) { if (r.status === 'failed') failed++; else { done++; if ((r.v || 1) < 2) old++; } faces += r.n; } }
  const w = await loadJSON(WORKER_FILE, { tokens: [] });
  return {
    videos: vids.length, old, skipped: all.length - vids.length, excluded: pstate.excluded, analyzed: done, failed, faces, people: pstate.people,
    workers: (w.tokens || []).map((t) => ({ name: t.name, created: t.created, lastSeen: t.lastSeen || 0, info: t.info || '' })),
  };
}

// ---- download do ajudante: a pasta worker/ compactada num .zip (sem dependências)
async function workerPackage() {
  const dir = path.join(__dirname, 'worker');
  const names = (await fsp.readdir(dir)).filter((n) => /^[A-Za-z0-9-][A-Za-z0-9_-]*\.(py|pyw|txt|bat|md)$/.test(n)).sort();
  return Promise.all(names.map(async (n) => {
    let data = await fsp.readFile(path.join(dir, n));
    if (n.endsWith('.bat')) data = Buffer.from(data.toString('utf8').replace(/\r?\n/g, '\r\n')); // .bat precisa de CRLF no Windows
    return { name: n, data };
  }));
}
// o ajudante compara com os arquivos dele para saber se há atualização (worker/atualizador.py)
async function workerManifest() {
  const files = {};
  for (const f of await workerPackage()) files[f.name] = crypto.createHash('sha256').update(f.data).digest('hex');
  return { version: crypto.createHash('sha256').update(JSON.stringify(files)).digest('hex').slice(0, 12), files };
}
async function sendWorkerZip(res) {
  const pkg = await workerPackage();
  const parts = []; const central = []; let offset = 0;
  const dosTime = (() => { const d = new Date(); return { t: (d.getHours() << 11) | (d.getMinutes() << 5) | (d.getSeconds() >> 1), d: ((d.getFullYear() - 1980) << 9) | ((d.getMonth() + 1) << 5) | d.getDate() }; })();
  for (const { name: n, data } of pkg) {
    const crc = zlib.crc32(data); const comp = zlib.deflateRawSync(data);
    const name = Buffer.from('ZimaVideo-Ajudante/' + n);
    const h = Buffer.alloc(30);
    h.writeUInt32LE(0x04034b50, 0); h.writeUInt16LE(20, 4); h.writeUInt16LE(0x0800, 6); h.writeUInt16LE(8, 8);
    h.writeUInt16LE(dosTime.t, 10); h.writeUInt16LE(dosTime.d, 12); h.writeUInt32LE(crc >>> 0, 14);
    h.writeUInt32LE(comp.length, 18); h.writeUInt32LE(data.length, 22); h.writeUInt16LE(name.length, 26); h.writeUInt16LE(0, 28);
    parts.push(h, name, comp);
    const c = Buffer.alloc(46);
    c.writeUInt32LE(0x02014b50, 0); c.writeUInt16LE(20, 4); c.writeUInt16LE(20, 6); c.writeUInt16LE(0x0800, 8); c.writeUInt16LE(8, 10);
    c.writeUInt16LE(dosTime.t, 12); c.writeUInt16LE(dosTime.d, 14); c.writeUInt32LE(crc >>> 0, 16);
    c.writeUInt32LE(comp.length, 20); c.writeUInt32LE(data.length, 24); c.writeUInt16LE(name.length, 28);
    c.writeUInt32LE(offset, 42);
    central.push(c, name);
    offset += h.length + name.length + comp.length;
  }
  const cd = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(pkg.length, 8); end.writeUInt16LE(pkg.length, 10);
  end.writeUInt32LE(cd.length, 12); end.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...parts, cd, end]);
  res.writeHead(200, { 'Content-Type': 'application/zip', 'Content-Length': zip.length, 'Content-Disposition': 'attachment; filename="ZimaVideo-Ajudante.zip"', 'Cache-Control': 'no-store' });
  res.end(zip);
}

// ---- ajudante (PC): autenticado por código próprio (Bearer), não pela senha de administrador
const workerJobs = new Map(); // path -> até quando está reservado para um ajudante
const workerFails = new Map();
async function createWorkerToken(name) {
  const w = await loadJSON(WORKER_FILE, { tokens: [] });
  const token = crypto.randomBytes(24).toString('base64url');
  w.tokens = (w.tokens || []).filter((t) => t.name !== name);
  w.tokens.push({ name: String(name || 'PC').slice(0, 40), hash: sha1('zv-worker|' + token), created: Date.now() });
  await saveJSON(WORKER_FILE, w);
  return { token };
}
async function revokeWorker(name) {
  const w = await loadJSON(WORKER_FILE, { tokens: [] });
  w.tokens = (w.tokens || []).filter((t) => t.name !== name);
  await saveJSON(WORKER_FILE, w);
  return { ok: true };
}
let workerSeenSave = 0;
async function requireWorker(req) {
  const h = req.headers.authorization || '';
  if (!h.startsWith('Bearer ')) throw new HttpError(401, 'Código do ajudante ausente');
  const hash = sha1('zv-worker|' + h.slice(7).trim());
  const w = await loadJSON(WORKER_FILE, { tokens: [] });
  const t = (w.tokens || []).find((x) => x.hash.length === hash.length && crypto.timingSafeEqual(Buffer.from(x.hash), Buffer.from(hash)));
  if (!t) throw new HttpError(401, 'Código do ajudante inválido (gere outro no app)');
  t.lastSeen = Date.now(); lastWorkerSeen = Date.now();
  if (req.headers['x-worker-compress']) { lastCompressWorker = Date.now(); if (!t.compressSeen || Date.now() - t.compressSeen > 3600000) { t.compressSeen = Date.now(); workerSeenSave = 0; } }
  if (req.headers['x-worker-info']) t.info = String(req.headers['x-worker-info']).slice(0, 120);
  if (Date.now() - workerSeenSave > 30000) { workerSeenSave = Date.now(); await saveJSON(WORKER_FILE, w); }
  return t;
}
let workerInfoV = 0;
let workerProgress = null;
// o ajudante espera a resposta por tempo limitado: se o disco estiver lento (HD acordando, NAS comprimindo),
// o servidor para de examinar arquivos depois de ~15 s e pede para ele tentar de novo daqui a pouco.
// O exame que estava em andamento continua e fica guardado, então a próxima tentativa é rápida.
const WORKER_JOB_BUDGET = 15000;
class ProbeSlow extends Error {}
function probeWithin(abs, deadline) { return withinDeadline(probe(abs), deadline); }
async function withinDeadline(p, deadline) {
  p.catch(() => {});
  const left = deadline - Date.now();
  if (left <= 0) throw new ProbeSlow();
  let timer;
  try {
    return await Promise.race([p, new Promise((_, rej) => { timer = setTimeout(() => rej(new ProbeSlow()), left); })]);
  } finally { clearTimeout(timer); }
}
const YOUNG_MS = 60000;
let youngTimer = null;
function scheduleYoungWake(ms) {
  if (youngTimer) return;
  youngTimer = setTimeout(() => { youngTimer = null; wakeWorkers(); }, Math.max(1000, ms + 500));
  youngTimer.unref();
}
async function nextWorkerJob() {
  try { return await nextWorkerJobInner(Date.now() + WORKER_JOB_BUDGET); } catch (e) {
    if (e instanceof ProbeSlow) return { none: true, wait: 15, busy: true };
    throw e;
  }
}
async function nextWorkerJobInner(deadline) {
  await withinDeadline(engineReady, deadline); // sem a lista de vídeos já analisados, mandaria refazer tudo
  const idx = await withinDeadline(getIndex(), deadline + 15000); // lista de arquivos sendo montada (logo após ligar)
  const now = Date.now();
  for (const it of idx) {
    if (it.t !== 'video') continue;
    if (faceMeta.has(it.p) || faceExcluded(it.p)) continue;
    if ((workerJobs.get(it.p) || 0) > now) continue;
    if ((workerFails.get(it.p) || 0) >= 3) continue;
    const abs = path.join(ROOT, it.p);
    const st = await statSafe(abs); if (!st) continue;
    // ainda sendo copiado (mudou há menos de 1 min): espera terminar — ler um vídeo pela metade dava erro
    // e, depois de 3 erros, ele ficava de fora até o servidor reiniciar
    if (now - st.mtimeMs < YOUNG_MS) { scheduleYoungWake(st.mtimeMs + YOUNG_MS - now); continue; }
    let duration = 0; try { duration = (await probeWithin(abs, deadline)).duration; } catch (e) { if (e instanceof ProbeSlow) throw e; workerFails.set(it.p, (workerFails.get(it.p) || 0) + 1); continue; }
    workerJobs.set(it.p, now + 15 * 60000);
    return { path: it.p, key: `${st.size}|${st.mtimeMs}`, duration, url: `/api/worker/file?${new URLSearchParams({ path: it.p })}` };
  }
  // tudo analisado: refaz com a análise nova (mais precisa) os vídeos analisados pela versão antiga do ajudante,
  // começando pelos que têm tag de pessoa (são os que mais ajudam o reconhecimento)
  const wantV = +(workerInfoV || 0);
  if (wantV >= 2) {
    const db = await loadTags();
    const personTags = new Set(Object.entries(db.tags).filter(([, v]) => v.person).map(([t]) => t));
    const old = idx.filter((it) => it.t === 'video' && !faceExcluded(it.p) && faceMeta.has(it.p) && (faceMeta.get(it.p).v || 1) < wantV
      && faceMeta.get(it.p).status !== 'failed' && !((workerJobs.get(it.p) || 0) > now) && (workerFails.get(it.p) || 0) < 3);
    old.sort((a, b) => ((db.items[b.p] || []).some((t) => personTags.has(t)) ? 1 : 0) - ((db.items[a.p] || []).some((t) => personTags.has(t)) ? 1 : 0));
    for (const it of old.slice(0, 20)) {
      const abs = path.join(ROOT, it.p);
      const st = await statSafe(abs); if (!st) continue;
      let duration = 0; try { duration = (await probeWithin(abs, deadline)).duration; } catch (e) { if (e instanceof ProbeSlow) throw e; workerFails.set(it.p, (workerFails.get(it.p) || 0) + 1); continue; }
      workerJobs.set(it.p, now + 15 * 60000);
      return { path: it.p, key: `${st.size}|${st.mtimeMs}`, duration, upgrade: true, url: `/api/worker/file?${new URLSearchParams({ path: it.p })}` };
    }
  }
  // vídeos que deram erro (ex.: falha da placa de vídeo no PC, já contornada nas versões novas do ajudante):
  // tenta de novo sozinho, até 2 vezes por vez que o servidor liga, depois de 10 minutos
  for (const it of idx) {
    if (it.t !== 'video' || faceExcluded(it.p)) continue;
    const rec = faceMeta.get(it.p);
    if (!rec || rec.status !== 'failed' || now - (rec.at || 0) < 10 * 60000) continue;
    if ((workerJobs.get(it.p) || 0) > now || (workerRetry.get(it.p) || 0) >= 2) continue;
    const abs = path.join(ROOT, it.p);
    const st = await statSafe(abs); if (!st) continue;
    let duration = 0; try { duration = (await probeWithin(abs, deadline)).duration; } catch (e) { if (e instanceof ProbeSlow) throw e; continue; }
    workerRetry.set(it.p, (workerRetry.get(it.p) || 0) + 1);
    workerJobs.set(it.p, now + 15 * 60000);
    return { path: it.p, key: `${st.size}|${st.mtimeMs}`, duration, retry: true, url: `/api/worker/file?${new URLSearchParams({ path: it.p })}` };
  }
  return { none: true, wait: 60 };
}
const workerRetry = new Map();
// Quadros de rostos analisados antes de o ajudante mandar o quadro junto: quem está ampliando um rosto pede
// (passa na frente); com a fila de vídeos vazia, o ajudante vai preenchendo os outros aos poucos.
const frameWant = new Map(); // id do rosto -> quando foi pedido
let lastFramesWorker = 0;    // último contato de um ajudante que sabe buscar quadros
async function frameJobFor() {
  const now = Date.now();
  for (const [id, at] of frameWant) if (now - at > 3 * 60000) frameWant.delete(id);
  const fj = await peopleCall('frameJob', [...frameWant.keys()]);
  if (!fj) return null;
  for (const f of fj.frames) frameWant.delete(f.id);
  if (!(await statSafe(path.join(ROOT, fj.path)))) { await peopleCall('framesIngest', fj.path, fj.frames.map((f) => ({ id: f.id, ok: false }))); return null; }
  return { frames: fj.frames, path: fj.path, url: `/api/worker/file?${new URLSearchParams({ path: fj.path })}` };
}
async function workerFrames(body) {
  const rel = relOf(resolveSafe(body.path));
  const list = [];
  for (const f of (body.frames || []).slice(0, 50)) {
    const id = String(f.id || '').replace(/[^a-f0-9]/g, ''); if (!id) continue;
    if (f.ok && typeof f.jpg === 'string' && f.jpg.length < 2 * 1024 * 1024) { await writeFrame(id, f.jpg); list.push({ id, ok: true, fb: cleanBox(f.fb) }); }
    else list.push({ id, ok: false });
  }
  return peopleCall('framesIngest', rel, list);
}
// recortes de rosto na memória (os mais usados), para a tela Pessoas abrir rápido
const cropMem = new Map(); let cropMemBytes = 0;
async function cropBytes(id) {
  if (cropMem.has(id)) { const b = cropMem.get(id); cropMem.delete(id); cropMem.set(id, b); return b; }
  let b; try { b = await fsp.readFile(path.join(PEOPLE_DIR, 'c', id.slice(0, 2), id + '.jpg')); } catch { return null; }
  cropMem.set(id, b); cropMemBytes += b.length;
  while (cropMemBytes > 24 * 1024 * 1024 && cropMem.size) { const [k, v] = cropMem.entries().next().value; cropMem.delete(k); cropMemBytes -= v.length; }
  return b;
}
async function workerResult(body) {
  const rel = relOf(await mediaAbs(body.path)); // o vídeo pode ter mudado de pasta durante a análise
  if (!(await statSafe(path.join(ROOT, rel)))) throw new HttpError(404, 'Arquivo não existe mais');
  const faces = [];
  for (const f of (body.faces || []).slice(0, 200)) {
    if (!f.emb) continue;
    const emb = b64ToEmb(f.emb); if (emb.length !== 512) continue;
    const id = crypto.randomBytes(6).toString('hex');
    if (f.crop) {
      const cf = cropFile(id);
      await fsp.mkdir(path.dirname(cf), { recursive: true });
      await fsp.writeFile(cf, Buffer.from(f.crop, 'base64'));
    }
    const fr = typeof f.frame === 'string' && f.frame.length < 2 * 1024 * 1024 ? (await writeFrame(id, f.frame), 1) : 0;
    const fb = fr ? cleanBox(f.fb) : null;
    faces.push({ id, t: +f.t || 0, score: +f.score || 0, n: +f.n || 1, g: f.group != null ? +f.group : null, emb, ...(f.q != null ? { q: +f.q } : {}), ...(fr ? { fr: 1 } : {}), ...(fb ? { fb } : {}) });
  }
  const groups = [];
  for (const g of (body.groups || []).slice(0, 100)) {
    const tpl = g.tpl ? b64ToEmb(g.tpl) : null; if (!tpl || tpl.length !== 512) continue;
    groups.push({ g: +g.g, tpl, q: +g.q || 0, n: +g.n || 1, tracks: +g.tracks || 1, co: (g.co || []).map(Number).slice(0, 50) });
  }
  const rec = { key: body.key, at: Date.now(), frames: +body.frames || 0, status: body.error ? 'failed' : 'ok', v: +body.v || 1, faces, groups };
  const r = await peopleCall('ingest', rel, rec, !!body.error); // a thread de Pessoas guarda e indexa
  workerJobs.delete(rel);
  return r;
}

// ---------------------------------------------------------------- static
const gzipAsync = require('node:util').promisify(zlib.gzip);
const staticGz = new Map();
function compressedAsset(abs, st) {
  const cached = staticGz.get(abs);
  if (cached && cached.mtime === st.mtimeMs && cached.size === st.size) return cached.pending;
  // Compartilha o trabalho entre pedidos simultâneos e retém só a versão atual.
  const pending = fsp.readFile(abs).then(data => gzipAsync(data, { level: 9 })).catch(err => {
    if (staticGz.get(abs)?.pending === pending) staticGz.delete(abs);
    throw err;
  });
  staticGz.set(abs, { mtime: st.mtimeMs, size: st.size, pending });
  return pending;
}

async function serveStatic(req, res, pathname) {
  let rel = decodeURIComponent(pathname);
  if (/^\/tv\/?$/i.test(rel)) rel = '/tv.html'; // interface para TV (controle remoto)
  else if (/^\/tv\.apk$/i.test(rel)) rel = '/zima-video-tv.apk'; // endereço curto para digitar na TV
  else if (rel === '/' || !path.extname(rel)) rel = '/index.html';
  const abs = path.resolve(PUBLIC, '.' + path.posix.normalize(rel));
  if (!abs.startsWith(PUBLIC + path.sep)) throw new HttpError(403, 'Proibido');
  const st = await statSafe(abs);
  if (!st || !st.isFile()) throw new HttpError(404, 'Não encontrado');
  const etag = `"${st.size.toString(16)}-${Math.floor(st.mtimeMs).toString(16)}"`;
  if (req.headers['if-none-match'] === etag) { res.writeHead(304); return res.end(); }
  const headers = {
    'Content-Type': MIME[extOf(abs)] || 'application/octet-stream', ETag: etag, Vary: 'Accept-Encoding',
    'Cache-Control': abs.includes(`${path.sep}vendor${path.sep}`) ? 'public, max-age=604800' : 'no-cache',
  };
  // texto (js, css, html, svg): envia comprimido (gzip) e guarda a versão comprimida em memória
  if (/^(js|css|html|svg|json|webmanifest)$/.test(extOf(abs)) && acceptsGzip(req)) {
    const gz = await compressedAsset(abs, st);
    headers['Content-Encoding'] = 'gzip'; headers['Content-Length'] = gz.length;
    res.writeHead(200, headers);
    return res.end(req.method === 'HEAD' ? undefined : gz);
  }
  headers['Content-Length'] = st.size;
  res.writeHead(200, headers);
  if (req.method === 'HEAD') return res.end();
  const stream = fs.createReadStream(abs);
  stream.on('error', () => res.destroy());
  stream.pipe(res);
  res.on('close', () => stream.destroy());
}

// ---------------------------------------------------------------- auth
function checkAuth(req, res) {
  if (!AUTH_USER) return true;
  const h = req.headers.authorization || '';
  if (h.startsWith('Basic ')) {
    const [u, ...p] = Buffer.from(h.slice(6), 'base64').toString().split(':');
    const a = Buffer.from(`${u}:${p.join(':')}`); const b = Buffer.from(`${AUTH_USER}:${AUTH_PASS}`);
    if (a.length === b.length && crypto.timingSafeEqual(a, b)) return true;
  }
  res.writeHead(401, { 'WWW-Authenticate': 'Basic realm="Zima Video", charset="UTF-8"' });
  res.end('Autenticação necessária');
  return false;
}

// ---------------------------------------------------------------- gerenciador (duplicatas, espaço, organizar pastas)
const manager = require('./manager')({
  ROOT, CACHE, DATA_DIR, TRASH_FILE, resolveSafe, relOf, typeOf, statSafe, exists, isLink, linkMap, writeLink, movedFrom, underRel, parentRel,
  getIndex, freshIndex, probe, storyboard, storyboardInfo, run, FFMPEG, loadTags, loadLabels, loadViews, loadFavorites, saveTags, saveLabels, saveViews, saveFavorites,
  tagsOf, labelsOf, viewsOf, personFaces, relocate, mountRoot, fsAction, fsError, mountPoints, assignTags, editTag,
  watching: () => activeStreams > 0 || [...hlsJobs.values()].some((j) => j.proc),
  refresh: (dirs) => { for (const d of dirs) listCache.delete(d); indexBuiltAt = 0; },
});

// ---------------------------------------------------------------- router
const server = http.createServer(async (req, res) => {
  try {
    // a URL é normalizada ANTES da checagem de senha: "/api/worker/../list" vira "/api/list"
    // e não pode escapar da autenticação só por começar com /api/worker/
    let u;
    try { u = new URL(req.url, 'http://x'); } catch { res.writeHead(400); return res.end(); }
    const q = u.searchParams;
    const p = u.pathname;
    if (!p.startsWith('/api/worker/') && !checkAuth(req, res)) return;
    if (!p.startsWith('/api/')) return await serveStatic(req, res, p);

    switch (p) {
      case '/api/list': lastUserActivity = Date.now(); return sendJSON(res, await listDir(q.get('path') || ''));
      case '/api/views': {
        if (q.get('clear')) { await requireAdmin(req); return sendJSON(res, await clearViews(q.get('path') || '')); }
        return sendJSON(res, await addView(req, q.get('path') || ''));
      }
      case '/api/search': return sendJSON(res, await search(q.get('q') || '', q.get('scope') || '', q.get('media') !== '0'));
      case '/api/reindex': await buildIndex(); return sendJSON(res, { ok: true, count: index.length });
      case '/api/info': {
        const abs = await mediaAbs(q.get('path'));
        const [info, sidecar] = await Promise.all([probe(abs), sidecarSubs(abs)]);
        return sendJSON(res, { ...info, sidecar, hwaccel: HWACCEL });
      }
      case '/api/file': return await serveFile(req, res, await mediaAbs(q.get('path')), { download: q.get('download') === '1' });
      case '/api/remux-plan': {
        const abs = await mediaAbs(q.get('path'));
        return sendJSON(res, await remuxPlan(abs, Math.max(0, parseFloat(q.get('t') || '0') || 0)));
      }
      case '/api/stream': return await serveProgressive(req, res, await mediaAbs(q.get('path')), q);
      case '/api/hls/index.m3u8': {
        const body = await hlsPlaylist(await mediaAbs(q.get('path')), q);
        res.writeHead(200, { 'Content-Type': 'application/vnd.apple.mpegurl', 'Cache-Control': 'no-store' });
        return res.end(body);
      }
      case '/api/hls/seg.ts': return await hlsSegment(req, res, q);
      case '/api/preview': {
        if (!PREVIEWS) throw new HttpError(404, 'Prévias desativadas');
        lastUserActivity = Date.now();
        const file = await previewClip(await mediaAbs(q.get('path')));
        return await serveFile(req, res, file, { cache: true, immutable: !!q.get('v') });
      }
      case '/api/storyboard': {
        lastUserActivity = Date.now();
        const abs = await mediaAbs(q.get('path'));
        if (q.get('n')) {
          const { dir } = await storyboardInfo(abs);
          const n = Math.max(1, parseInt(q.get('n'), 10) || 1);
          return await serveFile(req, res, path.join(dir, `sb_${n}.jpg`), { cache: true, immutable: !!q.get('v') });
        }
        // primeira consulta: começa a gerar e responde na hora (o player pergunta de novo depois)
        return sendJSON(res, await storyboard(abs, { wait: false }).catch(() => ({ ready: false, failed: true })));
      }
      case '/api/pregen': return sendJSON(res, { enabled: pregen.enabled, mode: PREGEN, running: pregen.running, total: pregen.total, done: pregen.done, current: pregen.current, paused: pregen.running && isBusy() });
      case '/api/load': {
        const [l1] = os.loadavg();
        return sendJSON(res, { cores: CORES, load: +l1.toFixed(2), transcodes: activeTranscodes(), transcodeMax: TRANSCODE_MAX, background: bgProcs.size, backgroundPaused: bgPaused, memFree: memAvailable() });
      }
      case '/api/thumb': {
        if (!THUMBNAILS && !q.get('t')) throw new HttpError(404, 'Miniaturas desativadas');
        const abs = await mediaAbs(q.get('path'));
        const t = q.get('t');
        // exact=1: quadro grande no momento pedido (ampliar um rosto encontrado pela análise)
        const exact = !!q.get('exact') && t != null;
        const w = Math.min(exact ? 1280 : 640, Math.max(80, parseInt(q.get('w') || '320', 10) || 320));
        lastUserActivity = Date.now();
        const tt = t == null ? 'auto' : exact ? (Math.round(parseFloat(t) * 10) / 10).toFixed(1) : String(Math.round(parseFloat(t) / 5) * 5);
        const job = thumbnail(abs, tt, w, { hq: exact });
        // se não fica pronta logo, responde "tente de novo" em vez de segurar a conexão: o navegador só abre
        // ~6 conexões por servidor, e miniaturas esperando travavam a navegação entre pastas
        const file = await Promise.race([job, new Promise((r) => setTimeout(() => r(null), 400))]);
        if (!file) {
          // imagem de 1×1 = "ainda gerando" (uma <img> não consegue ler o status HTTP); o app tenta de novo
          job.catch(() => {});
          res.writeHead(200, { 'Content-Type': 'image/gif', 'Cache-Control': 'no-store', 'X-Pending': '1', 'Content-Length': PENDING_GIF.length });
          return res.end(PENDING_GIF);
        }
        return await serveFile(req, res, file, { cache: true, immutable: !!q.get('v') });
      }
      case '/api/subtitle': {
        const vtt = await subtitle(q);
        res.writeHead(200, { 'Content-Type': 'text/vtt; charset=utf-8', 'Cache-Control': 'private, max-age=3600' });
        return res.end(vtt);
      }
      case '/api/admin/login': return sendJSON(res, await adminLogin(req, res));
      case '/api/admin/logout':
        res.setHeader('Set-Cookie', 'zv_admin=; Path=/; HttpOnly; SameSite=Strict; Max-Age=0');
        return sendJSON(res, { ok: true });
      case '/api/admin/status': return sendJSON(res, {
        enabled: await adminEnabled(), logged: await isAdmin(req), fromEnv: !!ADMIN_PASSWORD, readonly: readonlyMounts(), ...(await adminCredential()),
      });
      case '/api/admin/setup': return sendJSON(res, await adminSetup(req, res));
      case '/api/admin/pin': case '/api/admin/password': return sendJSON(res, await adminChangePassword(req, res));
      case '/api/fs': { await requireAdmin(req); return sendJSON(res, await fsAction(q.get('action'), await readBody(req))); }
      case '/api/tags': {
        // kind=labels: o sistema de Tags (assuntos); sem kind: Pessoas
        const kind = setKind(q.get('kind'));
        if (req.method === 'POST') {
          await requireAdmin(req); const body = await readBody(req);
          const act = q.get('action');
          if (act === 'move') return sendJSON(res, await moveTagKind(body));
          return sendJSON(res, act === 'edit' ? await editTag(body, kind) : act === 'merge' ? await mergeTags(body, kind) : await assignTags(body, kind));
        }
        if (q.get('similar')) { await requireAdminGet(req); return sendJSON(res, await similarTags(kind)); }
        if (q.get('tag')) return sendJSON(res, await itemsWithTag(q.get('tag'), kind));
        return sendJSON(res, await listTags(kind));
      }
      case '/api/avatar': {
        // foto (rosto) de uma pessoa para listas e menus — só o rosto escolhido como foto de uma pessoa
        const db = await loadTags(); const t = String(q.get('tag') || '');
        if (!db.tags[t]) throw new HttpError(404, 'Pessoa não encontrada');
        const id = personFaces({ tags: { [t]: db.tags[t] } })[t];
        if (!id) throw new HttpError(404, 'Sem foto');
        return await serveFile(req, res, path.join(PEOPLE_DIR, 'c', id.slice(0, 2), id + '.jpg'), { cache: true });
      }
      // ---- pessoas (administrador)
      case '/api/people/status': await requireAdminGet(req); return sendJSON(res, await peopleStatus());
      case '/api/people/name-check': await requireAdmin(req); return sendJSON(res, await checkName((await readBody(req)).name));
      case '/api/people/names': await requireAdmin(req); return sendJSON(res, await nameSuggestions((await readBody(req)).scope || ''));
      case '/api/people/overview': {
        // a tela de Reconhecimento facial inteira num pedido só (situação da análise + o que a thread calcula)
        await requireAdminGet(req);
        const [st, o] = await Promise.all([peopleStatus(), peopleCall('route', 'overview')]);
        return sendJSON(res, { st, ...o });
      }
      case '/api/people/face': {
        // de onde veio um rosto (vídeo, momento) e o quadro guardado; want=1: sem quadro, pede ao ajudante
        await requireAdminGet(req);
        const r = await peopleCall('route', 'face', { id: q.get('id') });
        const helper = Date.now() - lastFramesWorker < 3 * 60000;
        if (!r.frame && q.get('want') && helper) { for (const id of [r.id, ...String(q.get('also') || '').split(',')].slice(0, 6)) if (id) frameWant.set(id.replace(/[^a-f0-9]/g, ''), Date.now()); wakeWorkers(); }
        return sendJSON(res, { ...r, helper });
      }
      case '/api/people/frame': {
        await requireAdminGet(req);
        const id = String(q.get('id') || '').replace(/[^a-f0-9]/g, '');
        return await serveFile(req, res, frameFile(id), { cache: true, immutable: true });
      }
      // rotas atendidas pela thread de Pessoas: aqui só a senha e o corpo do pedido
      case '/api/people/persons': case '/api/people/questions': case '/api/people/clusters': case '/api/people/suggestions':
      case '/api/people/person': {
        await requireAdminGet(req);
        const name = p.slice('/api/people/'.length);
        return sendJSON(res, await peopleCall('route', name, Object.fromEntries(q)));
      }
      case '/api/people/apply': case '/api/people/answer': case '/api/people/name': case '/api/people/ignore':
      case '/api/people/reject': case '/api/people/reset-auto': case '/api/people/unlink': case '/api/people/name-reject': case '/api/people/name-noface': case '/api/people/like': {
        await requireAdmin(req); const b = await readBody(req);
        const name = { 'reset-auto': 'resetAuto', 'name-reject': 'nameReject', 'name-noface': 'nameNoFace' }[p.slice('/api/people/'.length)] || p.slice('/api/people/'.length);
        const r = await peopleCall('route', name, b);
        // a thread mexeu nas tags: a resposta leva a lista atualizada (como antes)
        if (r && r.__tags) { delete r.__tags; return sendJSON(res, { ...r, ...(await listTags()) }); }
        return sendJSON(res, r);
      }
      case '/api/people/automark': {
        // GET: vídeos marcados sozinhos (mais recentes primeiro); POST { enabled } | { undo: [{path, tag}] } | { ok: [{path, tag}] }
        if (req.method === 'GET') { await requireAdminGet(req); return sendJSON(res, await peopleCall('route', 'automarkList')); }
        await requireAdmin(req);
        const r = await peopleCall('route', 'automark', await readBody(req));
        if (r && r.__tags) { delete r.__tags; return sendJSON(res, { ...r, ...(await listTags()) }); }
        return sendJSON(res, r);
      }
      case '/api/people/crops': {
        // vários rostos de uma vez (a tela pede em lotes: bem mais rápido que um pedido por rosto)
        await requireAdminGet(req);
        const ids = String(q.get('ids') || '').split(',').map((x) => x.replace(/[^a-f0-9]/g, '')).filter(Boolean).slice(0, 120);
        const out = {};
        await Promise.all(ids.map(async (id) => { const b = await cropBytes(id); if (b) out[id] = b.toString('base64'); }));
        res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'private, max-age=86400' });
        return res.end(JSON.stringify(out));
      }
      case '/api/people/crop': {
        await requireAdminGet(req);
        const id = String(q.get('id') || '').replace(/[^a-f0-9]/g, '');
        return await serveFile(req, res, path.join(PEOPLE_DIR, 'c', id.slice(0, 2), id + '.jpg'), { cache: true, immutable: true });
      }
      case '/api/people/worker-token': await requireAdmin(req); return sendJSON(res, await createWorkerToken((await readBody(req)).name));
      case '/api/people/worker-revoke': await requireAdmin(req); return sendJSON(res, await revokeWorker((await readBody(req)).name));
      case '/api/people/worker.zip': await requireAdminGet(req); return await sendWorkerZip(res);
      case '/api/people/exclude': {
        // GET: listas; POST { path, on, kind }: tira (on=true) ou devolve (on=false) uma pasta da análise
        // de rosto (kind 'faces'), da busca pelo nome do arquivo (kind 'names') ou da compressão (kind 'compress')
        if (req.method === 'GET') { await requireAdminGet(req); return sendJSON(res, { excluded: pstate.excluded, names: pstate.nameExcluded, compress: pstate.compressExcluded }); }
        await requireAdmin(req); const b = await readBody(req);
        const list = b.kind === 'names' ? 'nameExcluded' : b.kind === 'compress' ? 'compressExcluded' : 'excluded';
        const r = relOf(resolveSafe(b.path || ''));
        const st = await statSafe(path.join(ROOT, r));
        if (b.on && (!r || !st || !st.isDirectory())) throw new HttpError(400, r ? 'Pasta não encontrada' : 'Escolha uma pasta');
        const op = { list, rel: r, on: !!b.on };
        exclOverlay.push(op); applyExclOverlay();
        const done = () => { const i = exclOverlay.indexOf(op); if (i >= 0) exclOverlay.splice(i, 1); };
        peopleCall('setExclude', list, r, !!b.on).then((x) => { done(); Object.assign(pstate, { excluded: x.excluded, nameExcluded: x.names, compressExcluded: x.compress }); applyExclOverlay(); },
          (e) => { console.warn('[pessoas] pastas excluídas não gravadas:', e.message); done(); });
        const lists = { excluded: pstate.excluded, names: pstate.nameExcluded, compress: pstate.compressExcluded };
        let cancelled = 0;
        if (list === 'compressExcluded' && b.on) {
          // o que ainda estava na fila dessa pasta sai da fila
          const db = await loadCompress();
          for (const i of db.items) if (i.status === 'queued' && compressExcluded(i.path)) { i.status = 'cancelled'; i.note = 'pasta excluída da compressão'; cancelled++; }
          if (cancelled) await saveCompress(true);
        }
        return sendJSON(res, { ok: true, ...lists, cancelled });
      }
      case '/api/people/name-ignore': {
        // GET: nomes marcados como "não é nome de pessoa"; POST { names: [...], on }: marca/desmarca
        if (req.method === 'GET') { await requireAdminGet(req); return sendJSON(res, { names: Object.values(pstate.nameIgnored).sort(ptSort) }); }
        await requireAdmin(req);
        return sendJSON(res, await peopleCall('route', 'nameIgnore', await readBody(req)));
      }
      case '/api/people/alias': {
        // { tag, alias }: outra grafia do nome da pessoa (ex.: erro de digitação nos arquivos)
        await requireAdmin(req); const b = await readBody(req);
        const db = await loadTags(); const t = cleanTagName(b.tag);
        if (!db.tags[t]) throw new HttpError(404, 'Tag não encontrada');
        const al = new Set(db.tags[t].aliases || []); al.add(String(b.alias || '').replace(/\s+/g, ' ').trim().slice(0, 60));
        al.delete(''); db.tags[t].aliases = [...al].slice(0, 30);
        if (b.person) db.tags[t].person = true;
        await saveTags(); return sendJSON(res, { ok: true, ...(await listTags()) });
      }
      case '/api/people/reanalyze': {
        await requireAdmin(req); const b = await readBody(req);
        for (const x of b.paths || []) workerFails.delete(relOf(resolveSafe(x)));
        return sendJSON(res, await peopleCall('reanalyze', b));
      }
      // ---- ajudante (PC)
      case '/api/worker/hello': { const t = await requireWorker(req); return sendJSON(res, { ok: true, name: t.name }); }
      case '/api/worker/version': await requireWorker(req); return sendJSON(res, await workerManifest());
      case '/api/worker/update.zip': await requireWorker(req); return await sendWorkerZip(res);
      case '/api/worker/job': {
        await requireWorker(req);
        workerInfoV = +(req.headers['x-worker-v'] || 0); // versão da análise que este ajudante faz
        const frames = !!req.headers['x-worker-frames'];
        if (frames) lastFramesWorker = Date.now();
        // alguém está ampliando um rosto sem quadro: isso passa na frente (é rápido)
        let job = frames && frameWant.size ? await frameJobFor() : null;
        if (!job) job = await nextWorkerJob();
        // nenhum vídeo para analisar: preenche os quadros dos rostos antigos, um vídeo por vez
        if (job.none && !job.busy && frames) job = (await frameJobFor()) || job;
        // nada mesmo: segura o pedido até ~40 s e responde assim que um vídeo novo aparecer na pasta (ou alguém
        // pedir um quadro). Antes o ajudante só perguntava de novo depois de 1 minuto.
        if (job.none && !job.busy) {
          await waitForWork(40000);
          if (!res.destroyed) {
            job = (frames && frameWant.size ? await frameJobFor() : null) || await nextWorkerJob();
            if (job.none && !job.busy) job = { ...job, wait: 3 };
          }
        }
        // para a janela do ajudante mostrar "X de Y vídeos analisados" (guardado por 30 s: não precisa ser exato)
        if (!workerProgress || Date.now() - workerProgress.at > 30000) {
          const st = await peopleStatus(); workerProgress = { at: Date.now(), done: st.analyzed, total: st.videos, failed: st.failed };
        }
        const { at: _at, ...progress } = workerProgress;
        return sendJSON(res, { ...job, progress });
      }
      case '/api/worker/frames': await requireWorker(req); return sendJSON(res, await workerFrames(await readBody(req, 32 * 1024 * 1024)));
      case '/api/worker/result': await requireWorker(req); return sendJSON(res, await workerResult(await readBody(req, 64 * 1024 * 1024)));
      case '/api/worker/compress-job': { const t = await requireWorker(req); return sendJSON(res, await compressJobForWorker(t)); }
      case '/api/worker/compress-caps': {
        // o que este PC consegue comprimir (testado lá): o app mostra, e o servidor não manda o que ele não consegue
        const t = await requireWorker(req); const b = await readBody(req);
        const caps = {};
        for (const c of ['av1', 'hevc', 'h264']) if (b[c]) caps[c] = { enc: b[c].enc ? String(b[c].enc).slice(0, 40) : null, label: b[c].label ? String(b[c].label).slice(0, 60) : null, error: b[c].error ? String(b[c].error).slice(0, 300) : null };
        const w = await loadJSON(WORKER_FILE, { tokens: [] });
        const rec = (w.tokens || []).find((x) => x.hash === t.hash);
        if (rec) { rec.caps = caps; rec.capsAt = Date.now(); await saveJSON(WORKER_FILE, w); }
        return sendJSON(res, { ok: true });
      }
      case '/api/worker/compress-progress': {
        await requireWorker(req); const b = await readBody(req);
        const it = (await loadCompress()).items.find((i) => i.id === b.id);
        if (!it || it.status !== 'working') return sendJSON(res, { cancel: true });
        it.pct = Math.max(0, Math.min(99, +b.pct || 0)); it.beat = Date.now(); if (b.speed) it.speed = String(b.speed).slice(0, 20);
        it.stage = b.stage ? String(b.stage).slice(0, 60) : null; saveCompress();
        return sendJSON(res, { ok: true });
      }
      case '/api/worker/compress-fail': {
        await requireWorker(req); const b = await readBody(req);
        const it = (await loadCompress()).items.find((i) => i.id === b.id);
        if (it && it.status === 'working') {
          if (b.skip) { it.status = 'skipped'; it.note = String(b.note || 'não compensa').slice(0, 200); it.vmaf = b.vmaf || null; it.finished = Date.now(); }
          else { it.status = b.retry ? 'queued' : 'failed'; it.error = String(b.error || '').slice(0, 300); it.pct = 0; }
          await saveCompress(true);
        }
        return sendJSON(res, { ok: true });
      }
      case '/api/worker/compress-upload': { await requireWorker(req); return sendJSON(res, await compressUpload(req, q.get('id') || '')); }
      case '/api/compress': {
        if (req.method === 'GET') { await requireAdminGet(req); return sendJSON(res, await compressStatus()); }
        await requireAdmin(req); const b = await readBody(req);
        const act = q.get('action');
        if (act === 'estimate') return sendJSON(res, await compressEstimate(b));
        if (act === 'add') return sendJSON(res, await compressAdd(b));
        const db = await loadCompress();
        if (act === 'cancel') {
          for (const i of db.items) if ((b.all || (b.ids || []).includes(i.id)) && ['queued', 'working'].includes(i.status)) {
            i.status = 'cancelled';
            if (compressLocal && compressLocal.it === i) compressLocal.proc.kill('SIGKILL');
          }
        } else if (act === 'retry') {
          for (const i of db.items) if ((b.ids || []).includes(i.id) && ['failed', 'cancelled'].includes(i.status) && !compressExcluded(i.path)) { i.status = 'queued'; i.pct = 0; i.error = null; i.note = null; }
          setTimeout(compressTick, 500);
        } else if (act === 'clear') db.items = db.items.filter((i) => ['queued', 'working'].includes(i.status));
        await saveCompress(true);
        return sendJSON(res, await compressStatus());
      }
      case '/api/worker/file': await requireWorker(req); return await serveFile(req, res, await mediaAbs(q.get('path')));
      case '/api/favorites': {
        if (req.method === 'POST') return sendJSON(res, await setFavorite(q.get('path') || '', q.get('on') !== '0'));
        return sendJSON(res, await listFavorites());
      }
      // ---- gerenciador: GET só lê (administrador); POST muda
      case '/api/manager/moves': return sendJSON(res, await manager.moves(+q.get('since') || 0));
      case '/api/manager/space': await requireAdminGet(req); return sendJSON(res, await manager.space(q.get('fresh') === '1'));
      case '/api/manager/folder': await requireAdminGet(req); return sendJSON(res, await manager.folder(relOf(resolveSafe(q.get('path') || ''))));
      case '/api/manager/items': await requireAdminGet(req); return sendJSON(res, await manager.items(q.get('kind') || 'people', q.get('tag')));
      case '/api/manager/dups': {
        if (req.method === 'GET') { await requireAdminGet(req); return sendJSON(res, await manager.dups(q.get('tag') || '')); }
        await requireAdmin(req);
        return sendJSON(res, await manager.dupAction(q.get('action'), await readBody(req, 8 * 1024 * 1024)));
      }
      case '/api/manager/organize': {
        if (req.method === 'GET') { await requireAdminGet(req); return sendJSON(res, await manager.organizeStatus()); }
        await requireAdmin(req);
        return sendJSON(res, await manager.organizeAction(q.get('action'), await readBody(req)));
      }
      case '/api/config': return sendJSON(res, { thumbnails: THUMBNAILS, previews: PREVIEWS, hwaccel: HWACCEL, segment: SEG });
      default: throw new HttpError(404, 'Rota não encontrada');
    }
  } catch (e) {
    const code = e.code && Number.isInteger(e.code) ? e.code : 500;
    if (code === 500) console.error('[erro]', req.url, e.message);
    if (!res.headersSent) sendJSON(res, { error: e.message }, code);
    else res.end();
  }
});

// conexões: cabeçalhos em até 20 s (conexões penduradas não acumulam); sem limite para o corpo, porque vídeos e o
// "esperar trabalho" do ajudante do PC ficam abertos por muito tempo de propósito
server.headersTimeout = 20000;
server.requestTimeout = 0;
server.keepAliveTimeout = 65000;
server.on('clientError', (e, sock) => { if (sock.writable && !sock.destroyed) sock.end('HTTP/1.1 400 Bad Request\r\n\r\n'); else sock.destroy(); });

// um erro inesperado num pedido não pode derrubar o servidor inteiro (cortaria todos os vídeos tocando)
process.on('unhandledRejection', (e) => console.error('[erro não tratado]', e && e.stack ? e.stack : e));
process.on('uncaughtException', (e) => console.error('[exceção não tratada]', e && e.stack ? e.stack : e));

startEngine();
server.listen(PORT, () => {
  console.log(`Zima Video em http://0.0.0.0:${PORT}  (mídia: ${ROOT}, cache: ${CACHE}, hwaccel: ${HWACCEL})`);
  console.log(`Recursos: ${CORES} núcleo(s) · até ${TRANSCODE_MAX} conversão(ões) ao mesmo tempo · ${X264_THREADS} thread(s) por conversão · prioridade de disco de fundo: ${IONICE ? 'ociosa' : 'indisponível'}`);
  getIndex().catch((e) => console.warn('[busca] falha ao indexar:', e.message));
  loadTags().catch(() => {}); loadLabels().catch(() => {});
  loadViews().catch(() => {});
  manager.start().catch((e) => console.warn('[gerenciador]', e.message));
  adminEnabled().then((on) => console.log(on ? 'Modo administrador: ativado' : 'Modo administrador: sem PIN (crie pelo menu ⋮ do app)'));
  const ro = readonlyMounts(); if (ro.length) console.log('Somente leitura:', ro.join(', '));
});

process.on('SIGTERM', () => {
  for (const job of hlsJobs.values()) if (job.proc) job.proc.kill('SIGKILL');
  for (const b of bgProcs) { try { b.proc.kill('SIGKILL'); } catch { /* ignore */ } }
  process.exit(0);
});
