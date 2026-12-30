// Testes do servidor: sobem um server.js de verdade numa pasta temporária e fazem pedidos HTTP.
// Rodar com:  npm test   (ou  node --test test/)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zv-test-'));
const media = path.join(tmp, 'media');
const PORT = 20000 + Math.floor(Math.random() * 20000);
const AUTH = 'Basic ' + Buffer.from('ana:segredo').toString('base64');
let srv;

function req(p, { method = 'GET', headers = {}, auth = true, body } = {}) {
  return new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    if (data) { headers = { 'content-type': 'application/json', 'x-zv': '1', ...headers }; method = method === 'GET' ? 'POST' : method; }
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { ...(auth ? { authorization: AUTH } : {}), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
}

before(async () => {
  fs.mkdirSync(path.join(media, 'Filmes'), { recursive: true });
  fs.writeFileSync(path.join(media, 'Filmes', 'a.mp4'), Buffer.alloc(1000, 7));
  for (const n of ['Carla Dias recital', 'Carla Dias formatura', 'Festa Carla Dias']) fs.writeFileSync(path.join(media, 'Filmes', n + '.mp4'), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(media, 'Filmes', 'x.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(media, 'Filmes', '.zv-bak-123-b.mp4'), 'cópia de segurança');
  fs.writeFileSync(path.join(tmp, 'fora.txt'), 'não pode sair da pasta de mídia');
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), MEDIA_ROOT: media, CACHE_DIR: path.join(tmp, 'cache'), DATA_DIR: path.join(tmp, 'data'),
      AUTH_USER: 'ana', AUTH_PASS: 'segredo', ADMIN_PASSWORD: 'adm', THUMBNAILS: '0', PREVIEWS: '0', PREGEN: 'off', WATCH_SECONDS: '1' },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  for (let i = 0; i < 100; i++) {
    try { await req('/api/list'); return; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  throw new Error('o servidor não subiu');
});

after(() => { if (srv) srv.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); });

test('sem senha: 401 no app e na API', async () => {
  assert.equal((await req('/api/list', { auth: false })).status, 401);
  assert.equal((await req('/', { auth: false })).status, 401);
});

test('"/api/worker/../" não escapa da senha', async () => {
  for (const p of ['/api/worker/../list', '/api/worker/../list?path=Filmes', '/api/worker/%2e%2e/list', '/api/worker/../../index.html']) {
    const r = await req(p, { auth: false });
    assert.equal(r.status, 401, `${p} devolveu ${r.status}`);
  }
});

test('rotas do ajudante continuam pedindo o código do ajudante', async () => {
  const r = await req('/api/worker/hello', { auth: false });
  assert.ok(r.status === 401 || r.status === 403, `devolveu ${r.status}`);
});

test('com senha: lista a pasta e esconde a cópia de segurança da compressão', async () => {
  const r = await req('/api/list?path=Filmes');
  assert.equal(r.status, 200);
  const names = JSON.parse(r.body).entries.map((i) => i.name);
  assert.ok(names.includes('a.mp4'));
  assert.ok(!names.some((n) => n.startsWith('.zv-bak')));
});

test('caminho para fora da pasta de mídia é recusado', async () => {
  for (const p of ['../fora.txt', '../../etc/passwd', 'Filmes/../../fora.txt', '..\\fora.txt']) {
    const r = await req('/api/file?path=' + encodeURIComponent(p));
    assert.notEqual(r.status, 200, `${p} devolveu 200`);
    assert.ok(!String(r.body).includes('não pode sair'));
  }
});

test('SVG da biblioteca abre isolado (sandbox) e sem adivinhar tipo', async () => {
  const r = await req('/api/file?path=Filmes/x.svg');
  assert.equal(r.status, 200);
  assert.equal(r.headers['x-content-type-options'], 'nosniff');
  assert.match(r.headers['content-security-policy'] || '', /\bsandbox\b/);
});

test('vídeo: pedido por pedaço (Range) funciona e não leva o sandbox', async () => {
  const r = await req('/api/file?path=Filmes/a.mp4', { headers: { range: 'bytes=10-19' } });
  assert.equal(r.status, 206);
  assert.equal(r.headers['content-range'], 'bytes 10-19/1000');
  assert.equal(r.body.length, 10);
  assert.equal(r.headers['content-security-policy'], undefined);
  assert.equal((await req('/api/file?path=Filmes/a.mp4', { headers: { range: 'bytes=5000-' } })).status, 416);
});

test('URL malformada não derruba o servidor', async () => {
  const r = await req('//%');
  assert.ok(r.status >= 400 || r.status === 200);
  assert.equal((await req('/api/list')).status, 200);
});

// ---- reconhecimento facial (roda numa thread separada)
test('Pessoas: a thread responde, devolve erros com o código certo e recebe rostos do ajudante', async () => {
  const login = await req('/api/admin/login', { body: { password: 'adm' } });
  assert.equal(login.status, 200);
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const adm = (p, o = {}) => req(p, { ...o, headers: { cookie, ...(o.headers || {}) } });
  assert.equal((await adm('/api/people/suggestions')).status, 200);
  assert.equal((await adm('/api/people/face?id=naoexiste')).status, 404);
  assert.equal((await adm('/api/people/answer', { body: { tag: 'Ninguém', faces: [] } })).status, 404);
  // um "ajudante" manda um rosto do vídeo
  const tok = JSON.parse((await adm('/api/people/worker-token', { body: { name: 'teste' } })).body).token;
  const emb = new Float32Array(512); emb[3] = 1;
  const face = { emb: Buffer.from(emb.buffer).toString('base64'), t: 1, score: 0.9, n: 1, group: 0, q: 0.8 };
  const r = await req('/api/worker/result', { auth: false, headers: { authorization: 'Bearer ' + tok }, body: { path: 'Filmes/a.mp4', key: 'k', frames: 10, v: 2, faces: [face], groups: [{ g: 0, tpl: face.emb, q: 0.8, n: 1 }] } });
  assert.equal(r.status, 200, String(r.body));
  assert.equal(JSON.parse(r.body).faces, 1);
  const st = JSON.parse((await adm('/api/people/status')).body);
  assert.equal(st.analyzed, 1);
  assert.equal(st.faces, 1);
  // o rosto vira pessoa: grupo com nome, a tag vai para o vídeo e a pessoa ganha foto
  const cl = JSON.parse((await adm('/api/people/clusters')).body).clusters;
  assert.equal(cl.length, 1);
  // a tela abre com um pedido só, com o mesmo conteúdo dos pedidos separados
  const ov = JSON.parse((await adm('/api/people/overview')).body);
  assert.equal(ov.st.analyzed, 1);
  assert.deepEqual(ov.cl, cl);
  assert.ok(Array.isArray(ov.sg) && Array.isArray(ov.persons) && Array.isArray(ov.qd.questions));
  // dar nome pelo id do grupo (a tela só recebe os primeiros rostos de cada grupo)
  const named = JSON.parse((await adm('/api/people/name', { body: { faces: [], clusters: [cl[0].id], name: 'Ana Teste' } })).body);
  assert.equal(named.tag, 'Ana Teste');
  assert.equal(named.tags.find((t) => t.name === 'Ana Teste').face, cl[0].faces[0]);
  const list = JSON.parse((await req('/api/list?path=Filmes')).body).entries;
  assert.deepEqual(list.find((e) => e.name === 'a.mp4').tags, ['Ana Teste']);
});

test('Pessoas: quadro do rosto vindo do ajudante e nome repetido nos arquivos vira pergunta', async () => {
  const login = await req('/api/admin/login', { body: { password: 'adm' } });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const adm = (p, o = {}) => req(p, { ...o, headers: { cookie, ...(o.headers || {}) } });
  const tok = JSON.parse((await adm('/api/people/worker-token', { body: { name: 'teste2' } })).body).token;
  const emb = new Float32Array(512); emb[9] = 1;
  const b64 = Buffer.from(emb.buffer).toString('base64');
  const jpg = Buffer.from('ffd8ffe000104a46494600', 'hex').toString('base64'); // só o começo de um JPEG (basta para o teste)
  const files = ['Carla Dias recital', 'Carla Dias formatura', 'Festa Carla Dias'];
  for (const n of files) {
    // o mesmo rosto nos três vídeos; o melhor rosto de cada vídeo vem com o quadro inteiro
    const faces = [{ emb: b64, t: 2, score: 0.9, n: 2, group: 0, q: 0.8, frame: jpg, fb: [0.1, 0.2, 0.3, 0.5] }, { emb: b64, t: 5, score: 0.8, n: 2, group: 0, q: 0.7 }];
    const r = await req('/api/worker/result', { auth: false, headers: { authorization: 'Bearer ' + tok }, body: { path: `Filmes/${n}.mp4`, key: 'k', frames: 10, v: 2, faces, groups: [{ g: 0, tpl: b64, q: 0.8, n: 2 }] } });
    assert.equal(r.status, 200, String(r.body));
  }
  const ov = JSON.parse((await adm('/api/people/overview')).body);
  // ampliar: o segundo rosto (sem quadro) usa o quadro do primeiro, da mesma pessoa no mesmo vídeo
  const q = ov.qd.questions.find((x) => x.kind === 'isname');
  assert.ok(q, JSON.stringify(ov.qd.questions));
  assert.equal(q.tag, 'Carla Dias');
  assert.equal(q.options[0].n, 3);
  const info = JSON.parse((await adm('/api/people/face?id=' + q.options[0].all[1])).body);
  assert.ok(info.frame);
  assert.deepEqual(info.fb, [0.1, 0.2, 0.3, 0.5]);
  const fr = await adm('/api/people/frame?id=' + info.frame);
  assert.equal(fr.status, 200);
  assert.equal(fr.body.toString('base64'), jpg);
  // responder "sim": cria a pessoa e marca os três vídeos
  const named = JSON.parse((await adm('/api/people/name', { body: { faces: q.options[0].all, name: q.tag, apply: true } })).body);
  assert.equal(named.tag, 'Carla Dias');
  const list = JSON.parse((await req('/api/list?path=Filmes')).body).entries;
  for (const n of files) assert.deepEqual(list.find((e) => e.name === n + '.mp4').tags, ['Carla Dias']);
  const ov2 = JSON.parse((await adm('/api/people/overview')).body);
  assert.ok(!ov2.qd.questions.some((x) => x.kind === 'isname' && x.tag === 'Carla Dias'));
});

test('Pessoas: grupo grande nomeado não volta para "Rostos sem nome" e pastas excluídas respondem na hora', async () => {
  const login = await req('/api/admin/login', { body: { password: 'adm' } });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const adm = (p, o = {}) => req(p, { ...o, headers: { cookie, ...(o.headers || {}) } });
  const tok = JSON.parse((await adm('/api/people/worker-token', { body: { name: 'teste3' } })).body).token;
  fs.mkdirSync(path.join(media, 'Grupo'), { recursive: true });
  const emb = new Float32Array(512); emb[20] = 1;
  const b64 = Buffer.from(emb.buffer).toString('base64');
  // 120 vídeos com a mesma pessoa: bem mais rostos do que os 24 que viram referência (e do que o cruzamento com as tags aprende)
  for (let i = 0; i < 120; i++) {
    fs.writeFileSync(path.join(media, 'Grupo', `v${i}.mp4`), Buffer.alloc(1000, 7));
    const r = await req('/api/worker/result', { auth: false, headers: { authorization: 'Bearer ' + tok }, body: { path: `Grupo/v${i}.mp4`, key: 'k', frames: 10, v: 2, faces: [{ emb: b64, t: 1, score: 0.9 - i / 1000, n: 1, group: 0, q: 0.8 }], groups: [{ g: 0, tpl: b64, q: 0.8, n: 1 }] } });
    assert.equal(r.status, 200, String(r.body));
  }
  const ov = JSON.parse((await adm('/api/people/overview')).body);
  const c = ov.cl.find((x) => x.videos >= 100);
  assert.ok(c, JSON.stringify(ov.cl.map((x) => x.videos)));
  const r = await adm('/api/people/name', { body: { faces: c.faces, clusters: [c.id], name: 'Pessoa Grande', apply: true } });
  assert.equal(r.status, 200, String(r.body));
  await adm('/api/people/overview'); // o cruzamento com as tags aprende mais rostos da pessoa (no máximo 80)
  // chega uma sósia (rosto muito parecido) e vira outra pessoa: os vídeos do grupo que não viraram referência
  // passam a empatar entre as duas e deixam de ser reconhecidos sozinhos
  const e2 = new Float32Array(512); e2[20] = 0.96; e2[21] = 0.28;
  fs.writeFileSync(path.join(media, 'Grupo', 'sosia.mp4'), Buffer.alloc(1000, 7));
  const b2 = Buffer.from(e2.buffer).toString('base64');
  await req('/api/worker/result', { auth: false, headers: { authorization: 'Bearer ' + tok }, body: { path: 'Grupo/sosia.mp4', key: 'k', frames: 10, v: 2, faces: [{ emb: b2, t: 1, score: 0.9, n: 1, group: 0, q: 0.8 }], groups: [{ g: 0, tpl: b2, q: 0.8, n: 1 }] } });
  const sg = JSON.parse((await adm('/api/people/overview')).body).sg.find((x) => x.path === 'Grupo/sosia.mp4');
  assert.ok(sg);
  assert.equal((await adm('/api/people/name', { body: { faces: [sg.face], name: 'Sósia', apply: true } })).status, 200);
  const ov2 = JSON.parse((await adm('/api/people/overview')).body);
  // nenhum pedaço do grupo nomeado volta (os outros testes só têm grupos de até 3 vídeos)
  assert.deepEqual(ov2.cl.filter((x) => x.videos > 3).map((x) => x.videos), []);
  // pessoas parecidas com um grupo (a tela de dar nome mostra com foto)
  const like = JSON.parse((await adm('/api/people/like', { body: { faces: c.faces.slice(0, 3) } })).body).like;
  assert.equal(like[0].tag, 'Pessoa Grande');
  assert.ok(like[0].likely);
  // excluir pasta: a lista já volta atualizada
  const ex = JSON.parse((await adm('/api/people/exclude', { body: { path: 'Grupo', on: true, kind: 'faces' } })).body);
  assert.deepEqual(ex.excluded, ['Grupo']);
  const ex2 = JSON.parse((await adm('/api/people/exclude', { body: { path: 'Grupo', on: false, kind: 'faces' } })).body);
  assert.deepEqual(ex2.excluded, []);
});

test('arquivos estáticos preservam conteúdo em pedidos gzip simultâneos e HEAD', async () => {
  const headers = { 'accept-encoding': 'gzip' };
  const results = await Promise.all(Array.from({ length: 8 }, () => req('/app.js', { headers })));
  const source = fs.readFileSync(path.join(__dirname, '../public/app.js'));
  for (const r of results) {
    assert.equal(r.status, 200);
    assert.equal(r.headers['content-encoding'], 'gzip');
    assert.deepEqual(require('node:zlib').gunzipSync(r.body), source);
  }
  const head = await req('/app.js', { method: 'HEAD', headers });
  assert.equal(head.status, 200);
  assert.equal(Number(head.headers['content-length']), results[0].body.length);
  assert.equal(head.body.length, 0);
});

test('Pessoas: confirmar uma vez resolve a pergunta e persiste a resposta', async () => {
  const login = await req('/api/admin/login', { body: { password: 'adm' } });
  const cookie = login.headers['set-cookie'][0].split(';')[0];
  const adm = async (p, body) => {
    const r = await req('/api/people/' + p, { headers: { cookie }, body });
    assert.equal(r.status, 200, r.body.toString());
    return JSON.parse(r.body);
  };
  const { token } = await adm('worker-token', { name: 'revisao' });
  const rel = 'revisao.mp4';
  const tag = 'Teste Revisão';
  fs.writeFileSync(path.join(media, rel), Buffer.alloc(1000, 7));
  const vector = new Float32Array(512);
  vector[81] = 1;
  const emb = Buffer.from(vector.buffer).toString('base64');
  const result = await req('/api/worker/result', { auth: false, headers: { authorization: 'Bearer ' + token },
    body: { path: rel, key: 'rev', frames: 10, v: 2, faces: [{ emb, t: 1, score: 0.9, n: 1, group: 0, q: 0.8 }],
      groups: [{ g: 0, tpl: emb, q: 0.8, n: 1 }] } });
  assert.equal(result.status, 200);
  await adm('name', { name: tag, faces: [], apply: false });
  await adm('apply', { pairs: [{ path: rel, tag }] });
  const match = x => x.path === rel && x.tag === tag;
  const question = (await adm('overview')).qd.questions.find(match);
  assert.ok(question);
  await adm('answer', { path: rel, tag, faces: question.options[0].all });
  for (let i = 0; i < 3; i++) {
    const view = await adm('overview');
    assert.ok(!view.qd.questions.some(match));
    assert.ok(!view.sg.some(match));
  }
  const saved = JSON.parse(fs.readFileSync(path.join(tmp, 'data', 'people.json'), 'utf8'));
  assert.equal(saved.answered[rel + '|' + tag], 'faces');
});

const zlib = require('node:zlib');
const searchNames = async (q) => JSON.parse((await req('/api/search?media=0&q=' + encodeURIComponent(q))).body).results.map((r) => r.path);
async function until(fn, ms = 8000) {
  const t0 = Date.now();
  for (;;) { if (await fn()) return true; if (Date.now() - t0 > ms) return false; await new Promise((r) => setTimeout(r, 250)); }
}

test('busca: pasta nova, renomeada e apagada entram/saem do índice sem reler tudo', async () => {
  await searchNames('a'); // garante o índice pronto
  fs.mkdirSync(path.join(media, 'Novos', 'Sub'), { recursive: true });
  fs.writeFileSync(path.join(media, 'Novos', 'Sub', 'quindim.mp4'), Buffer.alloc(10));
  assert.ok(await until(async () => (await searchNames('quindim')).includes('Novos/Sub/quindim.mp4')), 'arquivo novo não entrou no índice');
  fs.renameSync(path.join(media, 'Novos', 'Sub'), path.join(media, 'Novos', 'Outra'));
  assert.ok(await until(async () => { const r = await searchNames('quindim'); return r.includes('Novos/Outra/quindim.mp4') && !r.includes('Novos/Sub/quindim.mp4'); }), 'pasta renomeada não foi atualizada');
  fs.rmSync(path.join(media, 'Novos'), { recursive: true, force: true });
  assert.ok(await until(async () => (await searchNames('quindim')).length === 0), 'pasta apagada continuou no índice');
});

test('resposta grande vai comprimida (gzip) e chega inteira', async () => {
  const dir = path.join(media, 'Muitos');
  fs.mkdirSync(dir, { recursive: true });
  for (let i = 0; i < 500; i++) fs.writeFileSync(path.join(dir, `video de teste com um nome bem comprido numero ${String(i).padStart(4, '0')}.mp4`), '');
  const r = await req('/api/list?path=Muitos', { headers: { 'accept-encoding': 'gzip' } });
  assert.equal(r.status, 200);
  assert.equal(r.headers['content-encoding'], 'gzip');
  const j = JSON.parse(zlib.gunzipSync(r.body));
  assert.equal(j.entries.length, 500);
});

test('carga do NAS: informa núcleos e limite de conversões', async () => {
  const j = JSON.parse((await req('/api/load')).body);
  assert.ok(j.cores >= 1 && j.transcodeMax >= 1 && j.transcodes === 0);
});

test('atualização do ajudante: pede o código, e o pacote bate com a lista de arquivos', async () => {
  assert.equal((await req('/api/worker/version', { auth: false })).status, 401);
  assert.equal((await req('/api/worker/update.zip', { auth: false })).status, 401);
  const adm = await req('/api/admin/login', { body: { password: 'adm' } });
  const cookie = [].concat(adm.headers['set-cookie'] || []).map((c) => c.split(';')[0]).join('; ');
  const { token } = JSON.parse((await req('/api/people/worker-token', { headers: { cookie }, body: { name: 'atualiza' } })).body);
  const man = JSON.parse((await req('/api/worker/version', { auth: false, headers: { authorization: 'Bearer ' + token } })).body);
  assert.match(man.version, /^[0-9a-f]{12}$/);
  assert.ok(man.files['ajudante.pyw'] && man.files['atualizador.py'] && !Object.keys(man.files).some((n) => n.endsWith('.json')));
  // o atualizador de verdade (Python) baixa, confere, troca e volta atrás numa pasta temporária
  const py = spawnSync('python3', [path.join(__dirname, 'atualizador_teste.py'), `http://127.0.0.1:${PORT}`, token], { encoding: 'utf8' });
  if (py.error) return; // sem Python nesta máquina
  assert.equal(py.status, 0, py.stdout + py.stderr);
});

test('TV: /tv abre a interface de controle remoto, o APK tem o tipo certo e tudo fica atrás da senha', async () => {
  for (const p of ['/tv', '/tv/', '/TV']) {
    const r = await req(p); assert.equal(r.status, 200, p); assert.match(r.headers['content-type'], /text\/html/); assert.match(r.body.toString(), /src="\/tv\.js"/, p);
  }
  assert.doesNotMatch((await req('/outra')).body.toString(), /src="\/tv\.js"/); // as outras páginas continuam no app normal
  const apk = await req('/tv.apk');
  assert.equal(apk.status, 200); assert.equal(apk.headers['content-type'], 'application/vnd.android.package-archive');
  assert.equal(apk.body.subarray(0, 2).toString(), 'PK'); assert.deepEqual(apk.body, (await req('/zima-video-tv.apk')).body);
  assert.equal((await req('/tv', { auth: false })).status, 401);
});

test('TV: o código roda em navegador antigo de TV (sem recursos que o Chromium 47 não entende)', () => {
  const dir = path.join(__dirname, '..', 'public');
  const js = fs.readFileSync(path.join(dir, 'tv.js'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '').replace(/\s\/\/ .*$/gm, '');
  for (const [nome, re] of [['=>', /=>/], ['let/const', /\b(let|const)\s+[\w{[]/], ['async', /\basync\b/], ['?.', /\?\.[a-z(]/i], ['crase', /`/]]) assert.doesNotMatch(js, re, nome);
  const css = fs.readFileSync(path.join(dir, 'tv.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '');
  assert.doesNotMatch(css, /\b(gap|inset|aspect-ratio):|var\(|clamp\(|color-mix/);
});
