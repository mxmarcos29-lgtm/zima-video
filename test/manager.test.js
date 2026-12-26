'use strict';
// Testes do gerenciador (duplicatas, espaço, organizar pastas e atalhos), com um server.js de verdade.
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'zv-man-'));
const media = path.join(tmp, 'media'); const data = path.join(tmp, 'data');
const PORT = 20000 + Math.floor(Math.random() * 20000);
let srv; let cookie = '';
const at = (p) => path.join(media, p);
const has = (p) => fs.existsSync(at(p));
const link = (p) => { try { return fs.lstatSync(at(p)).isSymbolicLink(); } catch { return false; } };
const put = (p, fill, size = 5000) => { fs.mkdirSync(path.dirname(at(p)), { recursive: true }); fs.writeFileSync(at(p), Buffer.alloc(size, fill)); };
async function call(p, body, code = 200) {
  const r = await fetch(`http://127.0.0.1:${PORT}/api/${p}`, { method: body ? 'POST' : 'GET', headers: { cookie, 'x-zv': '1', 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json(); assert.equal(r.status, code, `${p}: ${JSON.stringify(j).slice(0, 300)}`);
  if (r.headers.get('set-cookie')) cookie = r.headers.get('set-cookie').split(';')[0];
  return j;
}
const until = async (fn) => { for (let i = 0; i < 150; i++) { const r = await fn(); if (r) return r; await new Promise((s) => setTimeout(s, 100)); } throw new Error('demorou demais'); };
async function start() {
  srv = spawn(process.execPath, [path.join(__dirname, '..', 'server.js')], { env: { ...process.env, PORT: String(PORT), MEDIA_ROOT: media, CACHE_DIR: path.join(tmp, 'cache'), DATA_DIR: data, ADMIN_PIN: '123456', AUTH_USER: '', AUTH_PASS: '', THUMBNAILS: '0', PREVIEWS: '0', PREGEN: 'off', WATCH_SECONDS: '1' }, stdio: 'ignore' });
  await until(() => fetch(`http://127.0.0.1:${PORT}/api/config`).then(() => true, () => false));
  await call('admin/login', { pin: '123456' });
}
const stop = () => new Promise((r) => { srv.once('exit', r); srv.kill('SIGKILL'); });
const tag = (p, people, kind) => call(`tags${kind ? '?kind=' + kind : ''}`, { paths: [].concat(p), add: people });
const space = (q = '') => until(async () => { const r = await call('manager/' + q); return r.ready ? r : null; });
const finish = () => until(async () => { const r = await call('manager/organize'); return r.running ? null : r; });
const cfg = { base: 'DATA/Pessoas', scope: '', rule: 'mais', shortcuts: true, skip: [] };

before(async () => {
  put('DATA/Videos/a1.mp4', 1); put('DATA/Videos/a2.mp4', 2, 7000); put('DATA/Videos/junto.mp4', 3, 9000); put('DATA/Videos/junto.pt.srt', 4, 50); put('DATA/Videos/ninguem.mp4', 5);
  put('DATA/Outros/a1.mp4', 6, 6000);          // mesmo nome de outro vídeo da mesma pessoa
  put('DATA/Bia velha/b1.mp4', 7);             // pessoa marcada na pasta, não no vídeo
  fs.mkdirSync(at('DATA/Pessoas'));
  await start();
  await tag(['DATA/Videos/a1.mp4', 'DATA/Videos/a2.mp4', 'DATA/Outros/a1.mp4'], ['Ana']);
  await tag('DATA/Videos/junto.mp4', ['Ana', 'Bia', 'C/D: teste']);
  await tag('DATA/Bia velha', ['Bia']);
  await tag('DATA/Videos/junto.mp4', ['viagem'], 'labels');
});
after(async () => { if (srv) await stop(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('espaço: soma por pessoa (também a marcada na pasta), por tag e por pasta', async () => {
  const s = await space('space');
  const p = Object.fromEntries(s.people.list.map((x) => [x.name, x]));
  assert.equal(p.Ana.size, 5000 + 7000 + 9000 + 6000); assert.equal(p.Ana.only, 18000);
  assert.equal(p.Bia.size, 14000); assert.equal(s.people.none.count, 1);
  assert.equal(s.labels.list[0].size, 9000);
  const f = await space('folder?path=DATA');
  assert.equal(f.dirs[0].name, 'Videos'); assert.equal(f.dirs[0].size, 5000 + 7000 + 9000 + 50 + 5000);
  assert.deepEqual((await space('items?kind=people')).items.map((x) => x.name), ['ninguem.mp4']);
});

test('gerenciador só para o administrador', async () => {
  const keep = cookie; cookie = '';
  for (const p of ['space', 'folder', 'items', 'dups', 'organize']) await call('manager/' + p, null, 401);
  await call('manager/organize?action=plan', cfg, 401); await call('manager/dups?action=resolve', {}, 401);
  cookie = keep;
});

let run;
test('organizar: a prévia não muda nada; depois cada vídeo vai para a pasta da pessoa, com atalhos', async () => {
  const pl = await call('manager/organize?action=plan', cfg);
  assert.equal(pl.moves, 5); assert.equal(pl.subs, 1); assert.equal(pl.links, 2); assert.equal(pl.noPerson, 1); assert.equal(pl.canLink, true);
  assert.deepEqual(fs.readdirSync(at('DATA/Pessoas')), []);
  await call('manager/organize?action=apply', { id: 'errado' }, 409);
  await call('manager/organize?action=apply', { id: pl.id });
  const r = await finish(); run = r.last;
  assert.equal(r.error, ''); assert.equal(r.result.failed, 0, JSON.stringify(r.result.errors));
  assert.deepEqual(fs.readdirSync(at('DATA/Pessoas/Ana')).sort(), ['a1 (2).mp4', 'a1.mp4', 'a2.mp4', 'junto.mp4', 'junto.pt.srt']);
  assert.ok(link('DATA/Pessoas/Bia/junto.mp4') && link('DATA/Pessoas/C D teste/junto.mp4'));
  assert.equal(fs.readlinkSync(at('DATA/Pessoas/Bia/junto.mp4')), '../Ana/junto.mp4');
  assert.ok(has('DATA/Pessoas/Bia/b1.mp4') && has('DATA/Videos/ninguem.mp4'));
  const l = (await call('list?path=DATA/Pessoas/Bia')).entries; const j = l.find((x) => x.name === 'junto.mp4');
  assert.equal(j.link, 'DATA/Pessoas/Ana/junto.mp4'); assert.deepEqual(j.labels, ['viagem']); assert.equal(j.tags.length, 3);
  assert.deepEqual(l.find((x) => x.name === 'b1.mp4').tags, ['Bia']); // a marcação da pasta antiga foi junto
  assert.equal(Buffer.from(await (await fetch(`http://127.0.0.1:${PORT}/api/file?path=DATA/Pessoas/Bia/junto.mp4`, { headers: { cookie } })).arrayBuffer()).length, 9000);
  // quem tinha o vídeo aberto continua pelo endereço antigo; e o atalho não conta espaço
  assert.equal((await fetch(`http://127.0.0.1:${PORT}/api/file?path=DATA/Videos/a2.mp4`, { headers: { cookie } })).status, 200);
  assert.equal((await space('space?fresh=1')).people.list.find((x) => x.name === 'Bia').size, 14000);
  // organizar de novo: nada a fazer
  const again = await call('manager/organize?action=plan', cfg);
  assert.deepEqual([again.moves, again.links, again.drop], [0, 0, 0]);
});

test('atalho acompanha o vídeo: renomear, mover, excluir e restaurar', async () => {
  await call('fs?action=rename', { path: 'DATA/Pessoas/Ana/junto.mp4', name: 'praia.mp4' });
  assert.equal(fs.readFileSync(at('DATA/Pessoas/Bia/praia.mp4')).length, 9000);
  await call('fs?action=move', { paths: ['DATA/Pessoas/Bia/praia.mp4'], dest: 'DATA/Outros' }); // move só o atalho
  assert.ok(link('DATA/Outros/praia.mp4')); assert.equal(fs.readFileSync(at('DATA/Outros/praia.mp4')).length, 9000);
  await call('fs?action=rename', { path: 'DATA/Pessoas', name: 'Gente' });                        // a pasta toda
  assert.equal(fs.readFileSync(at('DATA/Outros/praia.mp4')).length, 9000);
  await call('fs?action=rename', { path: 'DATA/Gente', name: 'Pessoas' });
  await call('fs?action=delete', { paths: ['DATA/Outros/praia.mp4'] });                           // exclui só o atalho
  assert.ok(!link('DATA/Outros/praia.mp4') && has('DATA/Pessoas/Ana/praia.mp4'));
  await call('fs?action=delete', { paths: ['DATA/Pessoas/Ana/praia.mp4'] });                      // exclui o vídeo: o atalho sai junto
  assert.ok(!link('DATA/Pessoas/C D teste/praia.mp4'));
  const { items } = await call('fs?action=trash', {});
  await call('fs?action=restore', { ids: [items[0].id] });
  assert.ok(link('DATA/Pessoas/C D teste/praia.mp4')); assert.equal(fs.readFileSync(at('DATA/Pessoas/C D teste/praia.mp4')).length, 9000);
  await call('fs?action=rename', { path: 'DATA/Pessoas/Ana/praia.mp4', name: 'junto.mp4' });
});

test('desmarcar uma pessoa: o atalho antigo é retirado e o vídeo não sai do lugar', async () => {
  await call('tags', { paths: ['DATA/Pessoas/Ana/junto.mp4'], remove: ['C/D: teste'] });
  const pl = await call('manager/organize?action=plan', cfg);
  assert.deepEqual([pl.moves, pl.links, pl.drop], [0, 1, 1]); // refaz o da Bia (excluído no teste anterior) e tira o outro
  await call('tags', { paths: ['DATA/Pessoas/Ana/junto.mp4'], add: ['C/D: teste'] });
});

test('desfazer devolve tudo ao lugar, com as marcações', async () => {
  await call('manager/organize?action=undo', { id: run.id });
  const r = await finish(); assert.equal(r.result.failed, 0, JSON.stringify(r.result.errors)); assert.equal(r.last, null);
  for (const p of ['DATA/Videos/a1.mp4', 'DATA/Videos/a2.mp4', 'DATA/Videos/junto.mp4', 'DATA/Videos/junto.pt.srt', 'DATA/Outros/a1.mp4', 'DATA/Bia velha/b1.mp4']) assert.ok(has(p), p);
  assert.deepEqual(fs.readdirSync(at('DATA/Pessoas')), []);
  assert.equal((await call('list?path=DATA/Videos')).entries.find((x) => x.name === 'junto.mp4').tags.length, 3);
  const mv = await call('manager/moves?since=1');
  assert.equal(mv.steps.length, 2); assert.ok(mv.steps[1].some(([, b]) => b === 'DATA/Videos/a1.mp4'));
});

test('NAS desligado no meio: ao ligar, as marcações do lote são acertadas e dá para desfazer', async () => {
  await stop();
  const f = path.join(data, 'organize.json'); const db = JSON.parse(fs.readFileSync(f));
  fs.mkdirSync(at('DATA/Pessoas/Ana'), { recursive: true });
  fs.renameSync(at('DATA/Videos/a1.mp4'), at('DATA/Pessoas/Ana/a1.mp4')); // movido, mas nada foi atualizado
  db.runs.push({ id: 'queda', at: 1, base: 'DATA/Pessoas', status: 'fazendo', moves: [['DATA/Videos/a1.mp4', 'DATA/Pessoas/Ana/a1.mp4'], ['DATA/Videos/a2.mp4', 'DATA/Pessoas/Ana/a2.mp4']], links: [], unlinked: [], dirs: ['DATA/Pessoas/Ana'] });
  fs.writeFileSync(f, JSON.stringify(db));
  await start();
  const e = await until(async () => (await call('list?path=DATA/Pessoas/Ana')).entries.find((x) => x.tags));
  assert.deepEqual(e.tags, ['Ana']);
  assert.equal((await call('manager/organize')).last.moves, 1);
  await call('manager/organize?action=undo', { id: 'queda' }); await finish();
  assert.ok(has('DATA/Videos/a1.mp4') && has('DATA/Videos/a2.mp4'));
});

test('duplicatas: acha cópias idênticas, o que fica herda as marcações e o outro vira atalho', async () => {
  fs.copyFileSync(at('DATA/Videos/a2.mp4'), at('DATA/Outros/copia.mp4')); put('DATA/Outros/mesmo tamanho.mp4', 9, 7000);
  await tag('DATA/Outros/copia.mp4', ['Bia']);
  await call('manager/dups?action=scan', {});
  const d = await until(async () => { const r = await call('manager/dups'); return r.running ? null : r; });
  assert.equal(d.groups.length, 1); assert.equal(d.groups[0].kind, 'igual'); assert.equal(d.groups[0].who, 'other');
  assert.deepEqual(d.people.map((x) => x.name), ['Ana', 'Bia']);
  assert.equal((await call('manager/dups?tag=Ana')).groups.length, 1); assert.equal((await call('manager/dups?tag=Ninguem')).groups.length, 0);
  assert.deepEqual(d.groups[0].items.map((x) => x.path).sort(), ['DATA/Outros/copia.mp4', 'DATA/Videos/a2.mp4']);
  // só apaga o que está no grupo
  await call('manager/dups?action=resolve', { items: [{ keep: 'DATA/Videos/a2.mp4', remove: ['DATA/Videos/junto.mp4'] }] }, 404);
  assert.ok(has('DATA/Videos/junto.mp4'));
  const r = await call('manager/dups?action=resolve', { items: [{ keep: 'DATA/Videos/a2.mp4', remove: ['DATA/Outros/copia.mp4'] }], shortcut: true });
  assert.equal(r.deleted, 1); assert.equal(r.groups.length, 0); assert.ok(link('DATA/Outros/copia.mp4'));
  assert.equal(fs.readFileSync(at('DATA/Outros/copia.mp4')).length, 7000);
  assert.deepEqual((await call('list?path=DATA/Videos')).entries.find((x) => x.name === 'a2.mp4').tags, ['Ana', 'Bia']);
});

test('pastas que já são de pessoas: reconhece, não desmonta, aproveita, marca e desfaz', async () => {
  put('Casa/Atrizes/souza, ana (videos)/x1.mp4', 21); put('Casa/Atrizes/souza, ana (videos)/viagem/x2.mp4', 22); // "Ana Souza", sem marcação
  put('Casa/Atrizes/Bia/y1.mp4', 23); put('Casa/Atrizes/Dora Reis/z1.mp4', 24);                               // Dora ainda não existe no app
  put('Casa/Ana Souza e Bia/duas.mp4', 25); put('Casa/solto.mp4', 26); put('Casa/solto2.mp4', 27);
  await tag('Casa/solto.mp4', ['Ana Souza']); await tag('Casa/solto2.mp4', ['Bia', 'Ana Souza']);
  await space('space?fresh=1');
  const d = await call('manager/organize?action=detect', { base: '' });
  assert.equal(d.suggest, 'Casa/Atrizes');
  const known = Object.fromEntries(d.known.map((x) => [x.path, x]));
  assert.deepEqual(known['Casa/Atrizes/souza, ana (videos)'], { path: 'Casa/Atrizes/souza, ana (videos)', people: ['Ana Souza'], files: 2, unmarked: 2 });
  assert.deepEqual(known['Casa/Ana Souza e Bia'].people, ['Ana Souza', 'Bia']);
  assert.deepEqual(d.maybe.map((x) => [x.path, x.name, x.files]), [['Casa/Atrizes/Dora Reis', 'Dora Reis', 1]]);
  const c = { base: 'Casa/Atrizes', scope: 'Casa', rule: 'mais', shortcuts: true, skip: [], neu: ['Casa/Atrizes/Dora Reis'] };
  const pl = await call('manager/organize?action=plan', c);
  assert.deepEqual([pl.moves, pl.marks, pl.newPeople], [2, 5, 1], JSON.stringify(pl.sample));
  await call('manager/organize?action=apply', { id: pl.id });
  const r = await finish(); assert.equal(r.result.failed, 0, JSON.stringify(r.result.errors));
  const home = 'Casa/Atrizes/souza, ana (videos)';
  for (const p of [`${home}/x1.mp4`, `${home}/viagem/x2.mp4`, `${home}/solto.mp4`, 'Casa/Atrizes/Bia/solto2.mp4', 'Casa/Atrizes/Bia/y1.mp4', 'Casa/Ana Souza e Bia/duas.mp4']) assert.ok(has(p) && !link(p), p);
  assert.ok(link(`${home}/solto2.mp4`) && link('Casa/Atrizes/Bia/duas.mp4') && link(`${home}/duas.mp4`));
  assert.ok(!has('Casa/Atrizes/Ana Souza'));
  assert.deepEqual((await call('list?path=Casa/Atrizes/Dora%20Reis')).entries[0].tags, ['Dora Reis']);
  const again = await call('manager/organize?action=plan', c); assert.deepEqual([again.moves, again.links, again.drop, again.marks], [0, 0, 0, 0]);
  // desmarcou depois: a pasta não marca de novo
  await call('tags', { paths: [`${home}/x1.mp4`], remove: ['Ana Souza'] });
  assert.equal((await call('manager/organize?action=plan', c)).marks, 0);
  await call('manager/organize?action=undo', { id: r.last.id }); await finish();
  assert.ok(has('Casa/solto.mp4') && has('Casa/solto2.mp4') && !has(`${home}/duas.mp4`));
  assert.equal((await call('list?path=Casa/Atrizes/Bia')).entries[0].tags, undefined);
  assert.ok(!(await call('tags')).tags.some((x) => x.name === 'Dora Reis'));
  // desligada a opção, a pasta de fora da escolhida não conta
  assert.equal((await call('manager/organize?action=plan', { ...c, neu: [], existing: false })).kept, 0);
});
