// PIN do modo administrador: criar, entrar, trocar a senha antiga por PIN e bloqueio de tentativas erradas.
// Cada teste sobe o próprio server.js (sem ADMIN_PASSWORD/ADMIN_PIN: o PIN fica guardado em DATA_DIR/admin.json).
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');

async function startServer(prep) {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zv-pin-'));
  const port = 20000 + Math.floor(Math.random() * 20000);
  fs.mkdirSync(path.join(tmp, 'media'), { recursive: true });
  fs.mkdirSync(path.join(tmp, 'data'), { recursive: true });
  if (prep) prep(path.join(tmp, 'data'));
  const env = { ...process.env, PORT: String(port), MEDIA_ROOT: path.join(tmp, 'media'), CACHE_DIR: path.join(tmp, 'cache'), DATA_DIR: path.join(tmp, 'data'), THUMBNAILS: '0', PREVIEWS: '0', PREGEN: 'off' };
  delete env.ADMIN_PASSWORD; delete env.ADMIN_PIN; delete env.AUTH_USER; delete env.AUTH_PASS;
  const proc = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let cookie = '';
  const req = (p, body, { keep = true } = {}) => new Promise((resolve, reject) => {
    const data = body !== undefined ? JSON.stringify(body) : null;
    const headers = { ...(cookie ? { cookie } : {}), ...(data ? { 'content-type': 'application/json', 'x-zv': '1' } : {}) };
    const r = http.request({ host: '127.0.0.1', port, path: p, method: data ? 'POST' : 'GET', headers }, (res) => {
      const chunks = []; res.on('data', (c) => chunks.push(c));
      res.on('end', () => {
        const sc = res.headers['set-cookie'];
        if (keep && sc) cookie = sc[0].split(';')[0];
        const text = Buffer.concat(chunks).toString();
        let json = null; try { json = JSON.parse(text); } catch { /* não é JSON */ }
        resolve({ status: res.statusCode, json, text });
      });
    });
    r.on('error', reject); if (data) r.write(data); r.end();
  });
  for (let i = 0; i < 100; i++) {
    try { await req('/api/admin/status'); break; } catch { await new Promise((r) => setTimeout(r, 100)); }
  }
  return { req, logout: () => { cookie = ''; }, stop: () => { proc.kill('SIGKILL'); fs.rmSync(tmp, { recursive: true, force: true }); }, dataDir: path.join(tmp, 'data') };
}

test('PIN: criar pelo app, entrar, recusar PIN fácil e trocar', async () => {
  const s = await startServer();
  try {
    let st = (await s.req('/api/admin/status')).json;
    assert.equal(st.enabled, false);
    // fácil demais / tamanho errado
    for (const pin of ['1111', '1234', '9876', '12', '123456789', 'abcd']) assert.equal((await s.req('/api/admin/setup', { pin })).status, 400, pin);
    assert.equal((await s.req('/api/admin/setup', { pin: '4826' })).status, 200);
    st = (await s.req('/api/admin/status')).json;
    assert.equal(st.enabled, true); assert.equal(st.logged, true); assert.equal(st.pin, true); assert.equal(st.len, 4);
    // o PIN não fica guardado em texto
    assert.ok(!fs.readFileSync(path.join(s.dataDir, 'admin.json'), 'utf8').includes('4826'));
    // criar de novo não pode
    assert.equal((await s.req('/api/admin/setup', { pin: '5555' })).status, 409);
    s.logout();
    assert.equal((await s.req('/api/admin/login', { pin: '4826' })).status, 200);
    // trocar: pede o atual
    assert.equal((await s.req('/api/admin/pin', { current: '0000', pin: '7391' })).status, 401);
    assert.equal((await s.req('/api/admin/pin', { current: '4826', pin: '739105' })).status, 200);
    assert.equal((await s.req('/api/admin/status')).json.logged, true); // esta sessão continua
    s.logout();
    assert.equal((await s.req('/api/admin/login', { pin: '4826' })).status, 401);
    assert.equal((await s.req('/api/admin/login', { pin: '739105' })).status, 200);
    assert.equal((await s.req('/api/admin/status')).json.len, 6);
  } finally { s.stop(); }
});

test('PIN: a senha antiga entra uma última vez e é trocada por PIN', async () => {
  // admin.json no formato antigo (senha, sem "kind")
  const s = await startServer((dir) => {
    const salt = crypto.randomBytes(16);
    const hash = crypto.scryptSync('minha senha antiga', salt, 32);
    fs.writeFileSync(path.join(dir, 'admin.json'), JSON.stringify({ salt: salt.toString('hex'), hash: hash.toString('hex'), created: 1 }));
  });
  try {
    let st = (await s.req('/api/admin/status')).json;
    assert.equal(st.enabled, true); assert.equal(st.pin, false);
    assert.equal((await s.req('/api/admin/login', { password: 'minha senha antiga' })).status, 200);
    assert.equal((await s.req('/api/admin/pin', { current: 'minha senha antiga', pin: '2580' })).status, 200);
    st = (await s.req('/api/admin/status')).json;
    assert.equal(st.pin, true); assert.equal(st.logged, true);
    s.logout();
    assert.equal((await s.req('/api/admin/login', { password: 'minha senha antiga' })).status, 401);
    assert.equal((await s.req('/api/admin/login', { pin: '2580' })).status, 200);
  } finally { s.stop(); }
});

test('PIN: tentativas erradas bloqueiam (mesmo o PIN certo) e avisam quantas restam', async () => {
  const s = await startServer();
  try {
    await s.req('/api/admin/setup', { pin: '3917' });
    s.logout();
    const msgs = [];
    for (let i = 0; i < 5; i++) { const r = await s.req('/api/admin/login', { pin: '0000' }); assert.equal(r.status, 401); msgs.push(r.json.error); }
    assert.match(msgs[2], /mais 2 tentativa/);
    const r = await s.req('/api/admin/login', { pin: '3917' });
    assert.equal(r.status, 429);
    assert.match(r.json.error, /Tente de novo em 5 min/);
    assert.equal((await s.req('/api/admin/status')).json.logged, false);
  } finally { s.stop(); }
});
