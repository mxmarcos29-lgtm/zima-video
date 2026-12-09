// Testes do servidor: sobem um server.js de verdade numa pasta temporária e fazem pedidos HTTP.
// Rodar com:  npm test   (ou  node --test test/)
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zv-test-'));
const media = path.join(tmp, 'media');
const PORT = 20000 + Math.floor(Math.random() * 20000);
const AUTH = 'Basic ' + Buffer.from('ana:segredo').toString('base64');
let srv;

function req(p, { method = 'GET', headers = {}, auth = true } = {}) {
  return new Promise((resolve, reject) => {
    const r = http.request({ host: '127.0.0.1', port: PORT, path: p, method, headers: { ...(auth ? { authorization: AUTH } : {}), ...headers } }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks) }));
    });
    r.on('error', reject); r.end();
  });
}

before(async () => {
  fs.mkdirSync(path.join(media, 'Filmes'), { recursive: true });
  fs.writeFileSync(path.join(media, 'Filmes', 'a.mp4'), Buffer.alloc(1000, 7));
  fs.writeFileSync(path.join(media, 'Filmes', 'x.svg'), '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>');
  fs.writeFileSync(path.join(media, 'Filmes', '.zv-bak-123-b.mp4'), 'cópia de segurança');
  fs.writeFileSync(path.join(tmp, 'fora.txt'), 'não pode sair da pasta de mídia');
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], {
    env: { ...process.env, PORT: String(PORT), MEDIA_ROOT: media, CACHE_DIR: path.join(tmp, 'cache'), DATA_DIR: path.join(tmp, 'data'),
      AUTH_USER: 'ana', AUTH_PASS: 'segredo', THUMBNAILS: '0', PREVIEWS: '0', PREGEN: 'off' },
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
