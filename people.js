'use strict';
/*
 * Zima Video — reconhecimento facial numa thread separada (worker_threads).
 * Aqui ficam os rostos (assinaturas), o people.json e todas as contas de Pessoas: distribuir as pessoas
 * pelos vídeos, grupos sem nome, sugestões, aprender pelas tags e a marcação automática. As contas pesadas
 * (segundos numa biblioteca grande) rodam aqui, então o servidor continua respondendo enquanto isso.
 *
 * O servidor (server.js) continua dono das tags (tags.json): manda uma cópia a cada gravação e aplica as
 * mudanças que esta thread pede. Os rostos ficam SÓ aqui (não são copiados para o servidor).
 */
const { parentPort, workerData } = require('worker_threads');
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const {
  sha1, HttpError, pathHelpers, saveJSON, TAG_COLORS, ptSort, cleanTagName, findTag, normName, NAME_STOP, rpc,
} = require('./common');

const ROOT = workerData.root;
const DATA_DIR = workerData.dataDir;
const { resolveSafe, relOf } = pathHelpers(ROOT);

// ---- espelho das tags (o servidor é o dono; chega uma cópia nova a cada gravação)
let tagDb = null; let tagVer = 0; let tagBase = null;
let tagsArrived; const tagsReady = new Promise((r) => { tagsArrived = r; });
const loadTags = async () => { if (!tagDb) await tagsReady; return tagDb; };
// pastas de cache que estão dentro da biblioteca (nunca entram na análise)
let cacheRels = new Set();
const inCacheRel = (rel) => { for (const c of cacheRels) if (rel === c || rel.startsWith(c + '/')) return true; return false; };
// ---- o que o servidor precisa saber na hora, sem perguntar: listas de pastas, fotos das pessoas e,
// por vídeo, se já foi analisado (para escolher o próximo trabalho do ajudante)
let stateDirty = true;
const metaDirty = new Set();
let pushTimer = null;
// ---------------------------------------------------------------- pessoas
// Duas fontes de sugestão de tags de pessoa (tags marcadas como "pessoa"):
//  1) nome do arquivo: procura o nome/apelidos da pessoa no nome do arquivo (sem acentos, pontuação etc.)
//  2) rosto: um "ajudante" no PC analisa quadros dos vídeos (detecção SCRFD + assinatura ArcFace) e manda
//     as assinaturas dos rostos. Aqui elas são agrupadas (rostos parecidos) e comparadas com as pessoas que
//     o usuário nomeou. O NAS não faz o trabalho pesado: só guarda e compara (produto escalar de vetores).
const PEOPLE_DIR = path.join(DATA_DIR, 'faces');
const PEOPLE_FILE = path.join(DATA_DIR, 'people.json');
const FACE_MATCH = 0.42;   // semelhança mínima para sugerir uma pessoa (ArcFace: mesma pessoa ~0,5–0,99; outra < 0,3)
const FACE_CLUSTER = 0.5;  // semelhança mínima para juntar rostos sem nome no mesmo grupo
fs.mkdirSync(path.join(PEOPLE_DIR, 'v'), { recursive: true });
fs.mkdirSync(path.join(PEOPLE_DIR, 'c'), { recursive: true });
fs.mkdirSync(path.join(PEOPLE_DIR, 'f'), { recursive: true });

const faceVideos = new Map(); // path -> { key, at, frames, faces: [{ id, t, score, n, emb: Float32Array }] }
const faceById = new Map();   // id -> { path, face }
let peopleDb = { refs: {}, ignored: {}, excluded: [], auto: {}, neg: {}, answered: {}, blocked: {}, notPerson: {}, nameExcluded: [], nameIgnored: {}, nameRejected: {}, compressExcluded: [], autoMarked: {}, autoMark: true, nameNoFace: {}, named: {} };
// named: rosto -> pessoa (todos os rostos de um grupo que você nomeou; só os melhores viram referência,
//   mas nenhum volta para "Rostos sem nome")
// nameNoFace: chave do nome -> 1 (o usuário disse que o rosto em comum dos vídeos com esse nome não é a pessoa)
// autoMarked: 'caminho|pessoa' -> { at, face, sim } (vídeos marcados sozinhos, com muita certeza; dá para desfazer);
// autoMark: liga/desliga a marcação automática
// nameExcluded: pastas fora da busca pelo nome do arquivo; nameIgnored: chave do nome -> nome ("não é nome de pessoa");
// nameRejected: 'caminho|tag' -> 1 (o nome no arquivo não é esta pessoa)
// auto: faceId -> tag (aprendido sozinho pelas tags); answered: 'path|tag' -> resposta do usuário;
// blocked: 'tag|faceId' -> rosto que o usuário disse não ser a pessoa; notPerson: tag -> 1 (não perguntar se é pessoa) // refs: tag -> [faceId]; ignored: faceId -> 1; excluded: pastas fora da análise de rosto
// pasta (ou algo dentro dela) excluída da análise de rosto?
const faceExcluded = (rel) => peopleDb.excluded.some((x) => rel === x || rel.startsWith(x + '/'));
let clusterCache = null;   // grupos sem nome como a tela mostra (derivados da base; baratos de refazer)
let clusterBase = null;    // agrupamento completo (caro): refeito quando chegam rostos novos ou por trás, com o app parado
let clusterRebuildTimer = null;
let faceVer = 0;               // muda quando chegam ou saem rostos
let peopleVer = 0;             // muda a cada alteração em people.json
let protoSeq = 0;
const groupRows = new Map();   // rel -> [{ key, rel, ids, mean, n, simV, simVer }] (semelhança a cada pessoa, em tabela compacta)
const b64ToEmb = (b) => { const buf = Buffer.from(b, 'base64'); return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.length)); };
const embToB64 = (e) => Buffer.from(e.buffer, e.byteOffset, e.byteLength).toString('base64');
const dot = (a, b) => { let s = 0; for (let i = 0; i < a.length; i++) s += a[i] * b[i]; return s; };
const videoFile = (rel) => path.join(PEOPLE_DIR, 'v', sha1(rel).slice(0, 2), sha1(rel) + '.json');

// Assinatura do rosto guardada na memória em 8 bits (512 bytes em vez de 2 KB): o NAS guarda dezenas de
// milhares de rostos. A diferença na semelhança entre dois rostos fica abaixo de 0,005 (os limites são ~0,4).
// O arquivo em disco continua com a assinatura completa (32 bits).
class Face {
  #q; #s;
  constructor(o) {
    // fr: tem o quadro inteiro guardado (fb: onde está o rosto nele, em frações); nf: não deu para pegar o quadro
    for (const k of ['id', 't', 'score', 'n', 'g', 'q', 'fr', 'fb', 'nf']) if (o[k] !== undefined) this[k] = o[k];
    this.emb = o.emb;
  }
  set emb(e) {
    let m = 0; for (let i = 0; i < e.length; i++) { const a = Math.abs(e[i]); if (a > m) m = a; }
    const s = m > 0 ? 127 / m : 1; const q = new Int8Array(e.length);
    for (let i = 0; i < e.length; i++) q[i] = Math.round(e[i] * s);
    this.#q = q; this.#s = s;
  }
  get emb() { const q = this.#q; const k = 1 / this.#s; const e = new Float32Array(q.length); for (let i = 0; i < q.length; i++) e[i] = q[i] * k; return e; }
  // semelhança direta (sem montar a assinatura completa) com uma assinatura em 32 bits
  dotWith(v) { const q = this.#q; let s = 0; for (let i = 0; i < q.length; i++) s += q[i] * v[i]; return s / this.#s; }
  toJSON() { return { id: this.id, t: this.t, score: this.score, n: this.n, g: this.g, q: this.q, fr: this.fr, fb: this.fb, nf: this.nf }; }
}
const toFace = (f) => (f instanceof Face ? f : new Face(f));

function indexFaces(rel, rec) {
  if (rec && rec.faces) rec.faces = rec.faces.map(toFace);
  const old = faceVideos.get(rel);
  if (old) for (const f of old.faces) faceById.delete(f.id);
  groupRows.delete(rel); faceVer++; metaChanged(rel);
  if (clusterBase) clusterBase.dirty.add(rel);
  if (!rec) { faceVideos.delete(rel); clusterCache = null; return; }
  faceVideos.set(rel, rec);
  for (const f of rec.faces) faceById.set(f.id, { path: rel, face: f });
  clusterCache = null;
}
(function loadFaces() {
  try {
    for (const d of fs.readdirSync(path.join(PEOPLE_DIR, 'v'))) {
      for (const f of fs.readdirSync(path.join(PEOPLE_DIR, 'v', d))) {
        try {
          const j = JSON.parse(fs.readFileSync(path.join(PEOPLE_DIR, 'v', d, f), 'utf8'));
          indexFaces(j.path, { key: j.key, at: j.at, frames: j.frames, status: j.status, v: j.v || 1, faces: (j.faces || []).map((x) => ({ ...x, emb: b64ToEmb(x.emb) })),
            groups: (j.groups || []).map((g) => ({ ...g, tpl: b64ToEmb(g.tpl) })) });
        } catch { /* arquivo corrompido: ignora */ }
      }
    }
  } catch { /* sem dados */ }
  try { const j = JSON.parse(fs.readFileSync(PEOPLE_FILE, 'utf8')); peopleDb = { refs: j.refs || {}, ignored: j.ignored || {}, excluded: j.excluded || [], auto: j.auto || {}, neg: j.neg || {}, answered: j.answered || {}, blocked: j.blocked || {}, notPerson: j.notPerson || {}, nameExcluded: j.nameExcluded || [], nameIgnored: j.nameIgnored || {}, nameRejected: j.nameRejected || {}, compressExcluded: j.compressExcluded || [], autoMarked: j.autoMarked || {}, autoMark: j.autoMark !== false, nameNoFace: j.nameNoFace || {}, named: j.named || {} }; } catch { /* vazio */ }
})();
async function saveFaceVideo(rel, rec) {
  const file = videoFile(rel);
  await fsp.mkdir(path.dirname(file), { recursive: true });
  await saveJSON(file, { path: rel, key: rec.key, at: rec.at, frames: rec.frames, status: rec.status, v: rec.v || 1,
    faces: rec.faces.map((f) => ({ ...f, emb: embToB64(f.emb) })), groups: (rec.groups || []).map((g) => ({ ...g, tpl: embToB64(g.tpl) })) });
}
const savePeople = () => {
  clusterCache = null; peopleVer++; stateDirty = true; schedulePush();
  // a base de grupos é refeita por trás, 45 s depois da última mudança (para quem perdeu o nome voltar aos grupos)
  clearTimeout(clusterRebuildTimer);
  clusterRebuildTimer = setTimeout(() => { if (clusterBase && clusterBase.pv !== peopleVer) { clusterBase = null; clusterCache = null; try { faceClusters(); } catch { /* ignora */ } } }, 45000);
  return saveJSON(PEOPLE_FILE, peopleDb);
};
async function peopleTagRenamed(from, to) {
  // respostas ('caminho|tag') e bloqueios ('tag|rosto') acompanham a tag renomeada/juntada
  for (const k of ['answered', 'nameRejected']) {
    for (const key of Object.keys(peopleDb[k])) {
      const i = key.lastIndexOf('|'); if (key.slice(i + 1) !== from) continue;
      const v = peopleDb[k][key]; delete peopleDb[k][key];
      if (to) peopleDb[k][`${key.slice(0, i)}|${to}`] = v;
    }
  }
  for (const key of Object.keys(peopleDb.blocked)) {
    const i = key.lastIndexOf('|'); if (key.slice(0, i) !== from) continue;
    delete peopleDb.blocked[key];
    if (to) peopleDb.blocked[`${to}|${key.slice(i + 1)}`] = 1;
  }
  for (const k of ['auto', 'named']) for (const [id, t] of Object.entries(peopleDb[k])) if (t === from) { if (to) peopleDb[k][id] = to; else delete peopleDb[k][id]; }
  delete peopleDb.notPerson[from];
  if (!peopleDb.refs[from]) { await savePeople(); return; }
  if (to) peopleDb.refs[to] = [...new Set([...(peopleDb.refs[to] || []), ...peopleDb.refs[from]])];
  delete peopleDb.refs[from];
  await savePeople();
}
// renomear/mover/excluir arquivos: os rostos acompanham
async function peopleRelocate(pairs, removed = []) {
  const map = (p) => { for (const [a, b] of pairs) { if (p === a) return b; if (p.startsWith(a + '/')) return b + p.slice(a.length); } return null; };
  let moved = false;
  for (const k of ['excluded', 'nameExcluded', 'compressExcluded']) {
    const ex = peopleDb[k].map((x) => map(x) ?? x).filter((x) => !removed.some((a) => x === a || x.startsWith(a + '/')));
    if (ex.join('\n') !== peopleDb[k].join('\n')) { peopleDb[k] = ex; moved = true; }
  }
  for (const k of ['answered', 'nameRejected']) {
    for (const key of Object.keys(peopleDb[k])) {
      const i = key.lastIndexOf('|'); const p = key.slice(0, i); const n = map(p);
      const gone = removed.some((x) => p === x || p.startsWith(x + '/'));
      if (n === null && !gone) continue;
      const v = peopleDb[k][key]; delete peopleDb[k][key]; moved = true;
      if (n !== null) peopleDb[k][`${n}|${key.slice(i + 1)}`] = v;
    }
  }
  if (moved) await savePeople();
  for (const [rel, rec] of [...faceVideos.entries()]) {
    const n = map(rel);
    const gone = removed.some((a) => rel === a || rel.startsWith(a + '/'));
    if (n === null && !gone) continue;
    const oldFile = videoFile(rel);
    indexFaces(rel, null);
    if (n !== null) {
      // o arquivo de rostos vai para o caminho novo sem regravar as assinaturas (ficam completas, em 32 bits)
      try {
        const j = JSON.parse(await fsp.readFile(oldFile, 'utf8')); j.path = n;
        await fsp.mkdir(path.dirname(videoFile(n)), { recursive: true }); await saveJSON(videoFile(n), j);
      } catch { await saveFaceVideo(n, rec); }
      indexFaces(n, rec);
    }
    fs.rm(oldFile, { force: true }, () => {});
  }
}

// ===================================================================== índice de grupos
// Cada "linha" é uma pessoa dentro de um vídeo (o ajudante já agrupa os rostos do mesmo vídeo), com a
// semelhança dela a cada pessoa conhecida guardada em cache. Quando os rostos de referência de UMA pessoa
// mudam, só a coluna dessa pessoa é recalculada — por isso confirmar/recusar é rápido mesmo com milhares de vídeos.
function rowsOf(rel) {
  let r = groupRows.get(rel);
  if (r === undefined) {
    const gs = videoGroups(rel);
    r = gs ? gs.map((g, i) => ({ key: `${rel}#${i}`, rel, ids: g.ids, mean: g.mean, n: g.n, q: g.q })) : [];
    groupRows.set(rel, r);
  }
  return r;
}
function allRows() {
  const out = [];
  for (const rel of faceVideos.keys()) if (!faceExcluded(rel) && !inCacheRel(rel)) for (const r of rowsOf(rel)) out.push(r);
  return out;
}
// protótipos de cada pessoa: até 12 rostos de referência bem diferentes entre si (cobre ângulos e idades)
function pickDiverse(embs, k) {
  if (embs.length <= k) return embs;
  const out = [embs[0]]; const near = embs.map((e) => dot(e, embs[0]));
  while (out.length < k) {
    let bi = -1; let bv = 2;
    for (let i = 0; i < embs.length; i++) if (near[i] < bv) { bv = near[i]; bi = i; }
    if (bi < 0 || bv > 0.97) break;
    out.push(embs[bi]);
    for (let i = 0; i < embs.length; i++) { const x = dot(embs[i], embs[bi]); if (x > near[i]) near[i] = x; }
  }
  return out;
}
// Cada pessoa tem: protótipos (rostos de referência bem diferentes entre si), o "centro" dela e exemplos
// negativos (rostos que o usuário disse NÃO serem ela). Rostos de referência que destoam do resto
// (provavelmente marcados errado, ou de baixa qualidade) ficam de fora da comparação.
const protoCache = new Map(); // tag -> { key, pv, fv, ver, embs, center, negs, bad: Set(ids suspeitos) }
function normalized(sum) { let n = 0; for (let i = 0; i < sum.length; i++) n += sum[i] * sum[i]; n = Math.sqrt(n) || 1; return sum.map((x) => x / n); }
function protosOf(tag) {
  let c = protoCache.get(tag);
  if (c && c.pv === peopleVer && c.fv === faceVer) return c;
  const ids = (peopleDb.refs[tag] || []).filter((id) => faceById.has(id));
  const nids = (peopleDb.neg[tag] || []).filter((id) => faceById.has(id));
  const key = ids.join(',') + '|' + nids.join(',');
  if (c && c.key === key) { c.pv = peopleVer; c.fv = faceVer; return c; }
  const faces = ids.map((id) => faceById.get(id).face);
  const E = new Map(faces.map((f) => [f.id, f.emb])); // assinaturas montadas uma vez só
  const negs = pickDiverse(nids.map((id) => faceById.get(id).face.emb), 60);
  const bad = new Set();
  let good = faces;
  if (faces.length >= 3) {
    // centro robusto: média dos rostos mais "concordantes" (cada um comparado com todos os outros)
    const agree = faces.map((f, i) => { const xs = faces.map((g, j) => (i === j ? -1 : dot(E.get(f.id), E.get(g.id)))).sort((a, b) => b - a); const k = Math.max(1, Math.ceil((faces.length - 1) / 2)); return xs.slice(0, k).reduce((a, b) => a + b, 0) / k; });
    const sorted = [...agree].sort((a, b) => a - b);
    const med = sorted[Math.floor(sorted.length / 2)];
    for (let i = 0; i < faces.length; i++) {
      const negHit = negs.length ? refSim(E.get(faces[i].id), negs) : -1;
      if (agree[i] < Math.max(0.28, med - 0.18) || negHit >= 0.6) bad.add(faces[i].id);
    }
    if (bad.size < faces.length) good = faces.filter((f) => !bad.has(f.id)); else bad.clear();
  }
  const sum = new Float32Array(512);
  for (const f of good) { const w = Math.max(0.05, f.q != null ? f.q : 0.6) ** 2; const e = E.get(f.id); for (let i = 0; i < 512; i++) sum[i] += e[i] * w; }
  c = { key, pv: peopleVer, fv: faceVer, ver: ++protoSeq, embs: pickDiverse(good.map((f) => E.get(f.id)), 12), center: good.length ? normalized(sum) : null, negs, bad };
  // limite próprio da pessoa: se rostos que você disse NÃO serem ela pontuam alto, a exigência sobe
  // (pessoas com sósias/irmãos ficam mais exigentes; as fáceis continuam no limite padrão)
  c.thr = FACE_MATCH;
  if (negs.length >= 2 && c.embs.length) {
    const ns = negs.map((e) => scoreFor(e, { ...c, negs: [] })).sort((a, b) => a - b);
    const p90 = ns[Math.min(ns.length - 1, Math.floor(ns.length * 0.9))];
    c.thr = Math.min(0.62, Math.max(FACE_MATCH, p90 + 0.03));
  }
  protoCache.set(tag, c);
  return c;
}
const refTags = () => Object.keys(peopleDb.refs).filter((t) => protosOf(t).embs.length);
// Pontuação de um rosto para uma pessoa. Não basta parecer com UM rosto de referência (um único rosto
// errado fazia muita gente diferente "virar" a pessoa): precisa concordar com o segundo mais parecido e com
// o centro dela; e perde se for mais parecido com um exemplo negativo dela.
function scoreFor(mean, p) {
  if (!p.embs.length) return -1;
  // atalho: a pontuação nunca passa de "centro + 0,12"; se nem assim chega perto dos limites usados,
  // não precisa comparar com todos os rostos de referência (deixa tudo ~10x mais rápido)
  const center = p.center && p.embs.length > 1 ? dot(mean, p.center) : null;
  if (center !== null && center + 0.12 < 0.26) return center + 0.12 - 0.3;
  let s1 = -1; let s2 = -1;
  for (const e of p.embs) { const x = dot(mean, e); if (x > s1) { s2 = s1; s1 = x; } else if (x > s2) s2 = x; }
  let sc;
  if (p.embs.length === 1) sc = s1;
  else {
    const c = center ?? s1;
    sc = Math.min(s1, (s1 + Math.max(s2, -1)) / 2 + 0.06, c + 0.12);
  }
  // Uma referência negativa já basta para aplicar a penalidade.
  for (const neg of p.negs) {
    if (dot(mean, neg) >= sc - 0.02) return sc - 0.3;
  }
  return sc;
}
// cada pessoa tem uma coluna fixa; cada linha guarda a semelhança (32 bits) e a versão dos rostos de
// referência usada no cálculo (antes era um Map por linha: ~500 MB com milhares de vídeos e centenas de pessoas)
const simCol = new Map();
const colOf = (tag) => { let i = simCol.get(tag); if (i === undefined) { i = simCol.size; simCol.set(tag, i); } return i; };
function growSim(row, i) {
  const n = Math.max(i + 1, simCol.size) + 8;
  const v = new Float32Array(n); const ver = new Uint32Array(n);
  if (row.simV) { v.set(row.simV); ver.set(row.simVer); }
  row.simV = v; row.simVer = ver;
}
// laços que comparam MUITOS rostos com as mesmas pessoas resolvem cada pessoa uma vez só (protótipos e coluna)
// em vez de a cada comparação — com milhares de vídeos e centenas de pessoas isso era a maior parte do tempo
const tagCols = (tags) => tags.map((t) => ({ t, p: protosOf(t), i: colOf(t) }));
function simAt(row, c) {
  const i = c.i;
  if (!row.simV || row.simV.length <= i) growSim(row, i);
  if (row.simVer[i] === c.p.ver) return row.simV[i];
  const v = scoreFor(row.mean, c.p);
  row.simV[i] = v; row.simVer[i] = c.p.ver;
  return v;
}
const simTo = (row, tag) => simAt(row, { p: protosOf(tag), i: colOf(tag) });
// melhor pessoa para um rosto, exigindo uma folga sobre a segunda colocada (pessoas parecidas não se confundem)
function bestOf(row, tags) {
  let tag = null; let sim = -1; let second = -1;
  for (const t of tags) { const v = simTo(row, t); if (v > sim) { second = sim; sim = v; tag = t; } else if (v > second) second = v; }
  if (tag && second > 0 && sim - second < 0.05) sim = Math.min(sim, FACE_MATCH - 0.01); // empate: não decide
  return { tag, sim };
}
const allIgnored = (row) => row.ids.every((id) => peopleDb.ignored[id]);
// rosto de um grupo que você nomeou (a pessoa ainda existe e o rosto não foi tirado dela depois)
const namedTo = (id) => { const t = peopleDb.named[id]; return t && peopleDb.refs[t] && !peopleDb.blocked[`${t}|${id}`] ? t : null; };


// ===================================================================== cruzamento por vídeo
// Pistas que valem para o vídeo inteiro:
//  - cada pessoa aparece no máximo UMA vez por vídeo (o ajudante já juntou as aparições dela);
//  - pessoas diferentes do mesmo vídeo nunca são a mesma pessoa;
//  - o nome de uma pessoa no nome do arquivo (ou da pasta) deixa o reconhecimento dela um pouco menos exigente ali.
let nameHitCache = { key: '', map: new Map() };
const nameExcludedRel = (rel) => peopleDb.nameExcluded.some((x) => rel === x || rel.startsWith(x + '/'));
function nameHits(rel) {
  const key = `${tagVer}`;
  if (nameHitCache.key !== key) nameHitCache = { key, map: new Map(), pats: null };
  const c = nameHitCache;
  if (!c.pats) {
    const db = tagDb || { tags: {} };
    c.pats = Object.entries(db.tags).filter(([, v]) => v.person)
      .map(([t, v]) => ({ t, pats: [t, ...(v.aliases || [])].map((x) => normName(x)).filter((x) => x.trim().length >= 3) }));
  }
  if (!c.map.has(rel)) {
    // nome do arquivo e das pastas (ex.: "Família/Ana Souza/praia.mp4"), fora das pastas excluídas da busca por nome
    const n = nameExcludedRel(rel) ? '' : normName(rel.replace(/\//g, ' '));
    c.map.set(rel, new Set(c.pats.filter((p) => p.pats.some((x) => n.includes(x))).map((p) => p.t)));
  }
  return c.map.get(rel);
}
const NAME_BONUS = 0.06;
// distribui as pessoas entre os rostos de um vídeo: maior pontuação primeiro, cada pessoa e cada rosto uma vez só
function assignVideo(rows, tags, cols = tagCols(tags)) {
  if (!tags.length || !rows.length) return new Map();
  const hits = nameHits(rows[0].rel);
  const cand = [];
  for (const r of rows) {
    if (allIgnored(r)) continue;
    // só as 3 pessoas mais parecidas importam: acha as 3 numa passada (sem montar e ordenar a lista toda);
    // em empate fica a ordem das pessoas, como na ordenação estável de antes
    let v0 = -Infinity; let v1 = -Infinity; let v2 = -Infinity; let c0 = null; let c1 = null; let c2 = null;
    for (const c of cols) {
      const v = simAt(r, c);
      if (v > v0) { v2 = v1; c2 = c1; v1 = v0; c1 = c0; v0 = v; c0 = c; }
      else if (v > v1) { v2 = v1; c2 = c1; v1 = v; c1 = c; }
      else if (v > v2) { v2 = v; c2 = c; }
    }
    const sc = [[c0, v0], [c1, v1], [c2, v2]].slice(0, Math.min(3, cols.length));
    for (let i = 0; i < sc.length; i++) {
      const [c, v] = sc[i]; const t = c.t; const bonus = hits.has(t) ? NAME_BONUS : 0; const thr = c.p.thr;
      if (v + bonus < thr) continue;
      // empate com outra pessoa (sósias) e sem pista do nome: não decide
      const other = i === 0 ? sc[1] : sc[0];
      if (other && v - other[1] < 0.05 && !bonus) continue;
      cand.push({ r, t, v, adj: v + bonus, thr, bonus });
    }
  }
  cand.sort((a, b) => b.adj - a.adj);
  const usedR = new Set(); const usedT = new Set(); const out = new Map();
  for (const c of cand) {
    if (usedR.has(c.r.key) || usedT.has(c.t)) continue;
    usedR.add(c.r.key); usedT.add(c.t);
    const conf = c.v >= c.thr + 0.1 || (c.bonus && c.v >= c.thr) ? 'alta' : 'media';
    out.set(c.r.key, { tag: c.t, sim: c.v, conf, name: !!c.bonus });
  }
  return out;
}
function rowsByVideo() {
  const by = new Map();
  for (const r of allRows()) { if (!by.has(r.rel)) by.set(r.rel, []); by.get(r.rel).push(r); }
  return by;
}
let assignCache = { key: '', map: null };
function allAssignments() {
  const key = `${faceVer}|${peopleVer}|${tagVer}`;
  if (assignCache.key === key) return assignCache.map;
  const tags = refTags(); const cols = tagCols(tags); const map = new Map();
  for (const rows of rowsByVideo().values()) for (const [k, v] of assignVideo(rows, tags, cols)) map.set(k, v);
  assignCache = { key, map };
  return map;
}

// grupos de rostos sem nome, em duas passadas (como o Apple Fotos descreve):
//  1) gulosa e conservadora (só junta o que é bem parecido) — poucos erros;
//  2) junta grupos inteiros pela média, para recuperar a mesma pessoa em fotos mais difíceis.
// Nunca junta duas pessoas do mesmo vídeo; rostos de qualidade muito baixa não formam grupos.
const CLUSTER_STRICT = 0.55;
function faceClusters() {
  if (clusterCache) return clusterCache;
  if (!clusterBase) clusterBase = buildClusterBase();
  applyClusterChanges();
  // visão atual: tira dos grupos quem já tem nome, foi ignorado ou foi reconhecido (rápido)
  const asg = allAssignments();
  const named = new Set(Object.values(peopleDb.refs).flat());
  clusterCache = clusterBase.clusters.map((c) => {
    const rows = c.rows.filter((r) => !faceExcluded(r.rel) && !allIgnored(r) && !r.ids.some((id) => named.has(id) || namedTo(id)) && !asg.has(r.key));
    if (!rows.length) return null;
    const faces = rows.flatMap((r) => r.ids.filter((id) => !peopleDb.ignored[id]));
    const q = Math.max(...rows.map((r) => r.q || 0.6));
    return { id: c.id, faces, sample: rows.slice(0, 8).map((r) => r.ids[0]), count: faces.length, videos: new Set(rows.map((r) => r.rel)).size, q: +q.toFixed(2), _mean: c.mean };
  }).filter((c) => c && c.faces.length).sort((a, b) => b.videos - a.videos || b.q - a.q);
  return clusterCache;
}
function buildClusterBase() {
  const pv = peopleVer;
  const asg = allAssignments();
  const named = new Set(Object.values(peopleDb.refs).flat());
  const pool = allRows().filter((r) => !allIgnored(r) && !r.ids.some((id) => named.has(id) || namedTo(id)) && !asg.has(r.key) && (r.q == null || r.q >= 0.3));
  pool.sort((a, b) => (b.q || 0.6) * Math.log2(1 + b.n) - (a.q || 0.6) * Math.log2(1 + a.n));
  const clusters = [];
  for (const r of pool) placeRow(clusters, r);
  // 2ª passada: junta grupos (no máximo os 1500 maiores, para o NAS não sofrer)
  const big = clusters.slice().sort((a, b) => b.rows.length - a.rows.length).slice(0, 1500);
  const pairs = [];
  for (let i = 0; i < big.length; i++) for (let j = i + 1; j < big.length; j++) {
    const x = dot(big[i].mean, big[j].mean);
    if (x >= FACE_CLUSTER - 0.05) pairs.push([x, i, j]);
  }
  pairs.sort((a, b) => b[0] - a[0]);
  const alive = big.map(() => true);
  for (const [, i, j] of pairs) {
    if (!alive[i] || !alive[j]) continue;
    const A = big[i]; const B = big[j];
    if ([...B.videos].some((v) => A.videos.has(v))) continue; // mesma pessoa não aparece duas vezes no vídeo
    if (dot(A.mean, B.mean) < FACE_CLUSTER - 0.05) continue;     // a média mudou depois de outras junções
    for (const r of B.rows) addTo(A, r);
    alive[j] = false;
  }
  const final = big.filter((_, i) => alive[i]).concat(clusters.filter((c) => !big.includes(c)));
  for (const c of final) { c.rows.sort((a, b) => (b.q || 0.6) - (a.q || 0.6)); c.id = c.rows[0].ids[0]; }
  return { pv, clusters: final, dirty: new Set() };
}
function addTo(c, r) {
  const w = Math.max(0.05, r.q || 0.6);
  for (let i = 0; i < 512; i++) c.sum[i] += r.mean[i] * w;
  c.mean = normalized(c.sum); c.rows.push(r); c.videos.add(r.rel);
}
// põe um rosto (grupo do vídeo) no grupo sem nome mais parecido, ou cria um grupo novo
function placeRow(clusters, r) {
  let best = null; let bs = CLUSTER_STRICT;
  for (const c of clusters) { if (c.videos.has(r.rel)) continue; const x = dot(r.mean, c.mean); if (x > bs) { bs = x; best = c; } }
  if (!best) { best = { sum: new Float32Array(512), mean: null, rows: [], videos: new Set(), id: r.ids[0] }; clusters.push(best); }
  addTo(best, r);
}
// vídeo novo (ou refeito) entra nos grupos existentes sem refazer tudo — o servidor não trava a cada vídeo do ajudante
function applyClusterChanges() {
  if (!clusterBase || !clusterBase.dirty.size) return;
  const rels = clusterBase.dirty; clusterBase.dirty = new Set();
  for (const c of clusterBase.clusters) {
    if (![...rels].some((rel) => c.videos.has(rel))) continue;
    const keep = c.rows.filter((r) => !rels.has(r.rel));
    c.rows = []; c.videos = new Set(); c.sum = new Float32Array(512);
    for (const r of keep) addTo(c, r);
  }
  clusterBase.clusters = clusterBase.clusters.filter((c) => c.rows.length);
  const asg = allAssignments();
  const named = new Set(Object.values(peopleDb.refs).flat());
  for (const rel of rels) {
    if (!faceVideos.has(rel) || faceExcluded(rel) || inCacheRel(rel)) continue;
    for (const r of rowsOf(rel)) {
      if (allIgnored(r) || r.ids.some((id) => named.has(id) || namedTo(id)) || asg.has(r.key) || (r.q != null && r.q < 0.3)) continue;
      placeRow(clusterBase.clusters, r);
    }
  }
}

// A tela recebe só os primeiros rostos de cada grupo (a lista completa de 400 grupos passava de 1 MB a cada
// atualização); ao dar nome ou ignorar ela manda o id do grupo e aqui entram todos os rostos dele.
const CLUSTER_SHOW = 40;
function withClusterFaces(b) {
  if (!Array.isArray(b.clusters) || !b.clusters.length) return b;
  const by = new Map(faceClusters().map((c) => [c.id, c]));
  const all = new Set(b.faces || []);
  for (const id of b.clusters) { const c = by.get(id); if (c) for (const f of c.faces) all.add(f); }
  return { ...b, faces: [...all] };
}

// sugestões de tags: pessoas reconhecidas em vídeos que ainda não têm a tag
async function faceSuggestions() {
  const db = await loadTags();
  const asg = allAssignments();
  const rowByKey = new Map(allRows().map((r) => [r.key, r]));
  const out = [];
  for (const [k, a] of asg) {
    const r = rowByKey.get(k); if (!r) continue;
    const key = `${r.rel}|${a.tag}`;
    if ((db.items[r.rel] || []).includes(a.tag) || peopleDb.answered[key] === 'none') continue;
    if (r.ids.every((id) => peopleDb.blocked[`${a.tag}|${id}`])) continue;
    out.push({ path: r.rel, name: path.posix.basename(r.rel), tag: a.tag, sim: +a.sim.toFixed(3), conf: a.conf, byName: a.name,
      face: r.ids.find((id) => !peopleDb.ignored[id]) || r.ids[0], faces: r.ids.slice(0, 6), via: 'rosto' });
  }
  return out.sort((a, b) => (a.conf === b.conf ? 0 : a.conf === 'alta' ? -1 : 1) || b.sim - a.sim).slice(0, 2000);
}

// perguntas "é a mesma pessoa?" (como o Google Fotos): grupo sem nome quase parecido com alguém
function sameQuestions() {
  const tags = refTags(); if (!tags.length) return [];
  const out = [];
  for (const c of faceClusters().slice(0, 300)) {
    if (!c._mean) continue;
    let best = null; let bs = -1;
    for (const t of tags) { const v = scoreFor(c._mean, protosOf(t)); if (v > bs) { bs = v; best = t; } }
    const thr = best ? protosOf(best).thr : FACE_MATCH;
    if (best && bs >= thr - 0.12 && bs < thr + 0.05) {
      out.push({ kind: 'same', tag: best, sim: +bs.toFixed(3), faces: c.faces.slice(0, CLUSTER_SHOW), count: c.count, sample: c.sample.slice(0, 6), videos: c.videos, id: c.id });
    }
    if (out.length >= 30) break;
  }
  return out.sort((a, b) => b.videos - a.videos || b.sim - a.sim);
}

// aplicar sugestões (pares arquivo → tag)
async function applySuggestions(pairs) {
  const db = await loadTags();
  let n = 0; let learned = false;
  for (const { path: p, tag, face } of pairs || []) {
    const rel = relOf(resolveSafe(p)); const t = cleanTagName(tag);
    if (!db.tags[t]) continue;
    const set = new Set(db.items[rel] || []);
    if (!set.has(t)) { set.add(t); db.items[rel] = [...set].sort(ptSort); n++; }
    // sugestão por rosto confirmada por você: esse rosto vira referência da pessoa (como "confirmar rostos"
    // no Google/Apple Fotos) — a pessoa passa a ser reconhecida em mais ângulos e situações
    if (face && faceById.has(face) && db.tags[t].person) {
      delete peopleDb.blocked[`${t}|${face}`];
      if ((peopleDb.refs[t] || []).includes(face)) { if (peopleDb.auto[face]) { delete peopleDb.auto[face]; learned = true; } } // aprendido e agora confirmado
      else if (addRefSmart(t, [face], false, 1)) learned = true;
    }
    delete peopleDb.autoMarked[`${rel}|${t}`];
  }
  // tags primeiro: as mudanças nelas saem daqui antes de esperar qualquer gravação
  await saveTags();
  if (learned) await savePeople();
  return { ok: true, applied: n, __tags: 1 };
}
async function ensurePersonTag(name) {
  const db = await loadTags(); const t = findTag(db, cleanTagName(name)) || cleanTagName(name);
  if (!db.tags[t]) db.tags[t] = { color: TAG_COLORS[Object.keys(db.tags).length % TAG_COLORS.length] };
  db.tags[t].person = true;
  await saveTags();
  return t;
}
// dar nome a um grupo de rostos: vira referência da pessoa (e marca os vídeos desses rostos)
async function nameFaces({ faces, name, apply = true }) {
  const t = await ensurePersonTag(name);
  const ids = (faces || []).filter((id) => faceById.has(id));
  // referência: os melhores rostos do grupo, no máximo 3 por vídeo e 24 no total (a tag vai para todos os vídeos)
  const perVid = {};
  const refs = ids.map((id) => faceById.get(id)).sort((a, b) => b.face.score - a.face.score)
    .filter((x) => (perVid[x.path] = (perVid[x.path] || 0) + 1) <= 3).slice(0, 24).map((x) => x.face.id);
  for (const id of ids) { delete peopleDb.ignored[id]; delete peopleDb.blocked[`${t}|${id}`]; peopleDb.named[id] = t; }
  for (const id of refs) if ((peopleDb.refs[t] || []).includes(id)) delete peopleDb.auto[id];
  addRefSmart(t, refs, false, refs.length);
  await savePeople();
  if (apply) await applySuggestions([...new Set(ids.map((id) => faceById.get(id).path))].map((p) => ({ path: p, tag: t })));
  return { ok: true, tag: t, __tags: 1 };
}
async function ignoreFaces({ faces }) {
  for (const id of faces || []) if (faceById.has(id)) peopleDb.ignored[id] = 1;
  await savePeople();
  return { ok: true };
}
// ===================================================================== cruzamento: tags x rostos
// Os vídeos que já têm a tag de uma pessoa (manual ou pelo nome do arquivo) ensinam como ela é:
//  - o rosto que se repete nos vídeos com a tag (e não é de outra pessoa conhecida) é aprendido sozinho;
//  - se o vídeo tem várias pessoas e não dá para saber qual é, vira uma pergunta;
//  - tag comum (não marcada como pessoa) cujos vídeos têm sempre o mesmo rosto: pergunta se é uma pessoa.
const LEARN_SAMPLE = 80;      // vídeos por pessoa usados para comparar
const LEARN_MAX_REFS = 80;    // rostos aprendidos sozinhos por pessoa (dentro do total abaixo)
const REFS_MAX = 140;         // rostos de referência por pessoa (confirmados + aprendidos)
// Conjunto de referência que continua aprendendo: quando enche, o rosto aprendido mais "repetido" (o mais
// parecido com outro da lista) dá lugar a um rosto novo que traga um visual diferente (ângulo, luz, idade).
// Assim a pessoa nunca para de ser reforçada, sem a lista crescer sem fim.
function refRedundancy(E, i) { let m = -1; for (let j = 0; j < E.length; j++) if (j !== i) { const x = dot(E[i], E[j]); if (x > m) m = x; } return m; }
// o aprendido mais "repetido" de uma lista cheia (comparar todos com todos custa ~10 ms com 140 rostos):
// guardado até a lista mudar — o cruzamento com as tags testa os mesmos candidatos a cada atualização
const victimCache = new Map(); // tag -> { key, E, vi, vr }
function refVictim(tag, refs) {
  const key = refs.map((x) => (peopleDb.auto[x] ? '+' : '') + x).join(',');
  const c = victimCache.get(tag);
  if (c && c.key === key) return c;
  const E = refs.map((x) => faceById.get(x).face.emb);
  let vi = -1; let vr = -2;
  for (let i = 0; i < refs.length; i++) if (peopleDb.auto[refs[i]]) { const r = refRedundancy(E, i); if (r > vr) { vr = r; vi = i; } }
  const out = { key, E, vi, vr };
  victimCache.set(tag, out);
  return out;
}
function addRefSmart(tag, ids, auto, max = 2) {
  const refs = (peopleDb.refs[tag] || []).filter((id) => faceById.has(id));
  peopleDb.refs[tag] = refs;
  let n = 0;
  for (const id of ids) {
    if (n >= max) break;
    if (refs.includes(id) || !faceById.has(id) || peopleDb.ignored[id] || peopleDb.blocked[`${tag}|${id}`]) continue;
    const autoN = refs.reduce((a, x) => a + (peopleDb.auto[x] ? 1 : 0), 0);
    if (refs.length >= REFS_MAX || (auto && autoN >= LEARN_MAX_REFS)) {
      const { E, vi, vr } = refVictim(tag, refs);
      const newE = faceById.get(id).face.emb;
      let nr = -1; for (const e of E) { const x = dot(newE, e); if (x > nr) nr = x; }
      if (vi < 0 || (auto && nr >= vr)) continue; // o novo não acrescenta nada de diferente
      delete peopleDb.auto[refs[vi]]; refs.splice(vi, 1);
    }
    refs.push(id);
    if (auto) peopleDb.auto[id] = tag; else { delete peopleDb.auto[id]; delete peopleDb.ignored[id]; }
    n++;
  }
  return n;
}
const LEARN_SURE = 0.56;      // pontuação para reforçar a referência com um vídeo novo
function videoGroups(rel) {
  const rec = faceVideos.get(rel);
  if (!rec || rec.status === 'failed' || !rec.faces.length) return null;
  const meta = new Map((rec.groups || []).map((g) => [g.g, g]));
  const by = new Map();
  for (const f of rec.faces) {
    const k = f.g != null ? 'g' + f.g : f.id;
    if (!by.has(k)) by.set(k, { g: f.g, faces: [], sum: new Float32Array(512), n: 0 });
    const g = by.get(k); g.faces.push(f); g.n = Math.max(g.n, f.n || 1);
    const w = Math.max(0.05, f.q != null ? f.q : 0.6) ** 2; // rostos melhores pesam mais
    const e = f.emb; for (let i = 0; i < 512; i++) g.sum[i] += e[i] * w;
  }
  const out = [...by.values()].map((g) => {
    const m = g.g != null ? meta.get(g.g) : null;
    // análise nova: o ajudante já manda a assinatura do grupo (todas as aparições, ponderadas pela qualidade)
    const mean = m && m.tpl && m.tpl.length === 512 ? m.tpl : normalized(g.sum);
    g.faces.sort((a, b) => (b.q != null ? b.q : b.score) - (a.q != null ? a.q : a.score));
    const q = m && m.q != null ? m.q : Math.max(...g.faces.map((f) => (f.q != null ? f.q : 0.6)));
    return { g: g.g, faces: g.faces, ids: g.faces.map((f) => f.id), mean, n: m ? m.n : g.n, q, co: m ? m.co || [] : [] };
  });
  return out;
}
const refSim = (mean, embs) => { let m = -1; for (const e of embs) { const x = dot(mean, e); if (x > m) m = x; } return m; };
let learnTimer = null; let learnLast = null;
function scheduleLearn() { clearTimeout(learnTimer); learnTimer = setTimeout(warmPeople, 4000); }
// deixa Pessoas pronta antes de alguém abrir: distribuição das pessoas, grupos sem nome e cruzamento com as tags
async function warmPeople() {
  if (!faceVideos.size) return;
  try { await loadTags(); allAssignments(); faceClusters(); await learnFromTags(); await autoMarkPass(); sameQuestions(); } catch (e) { console.error('pessoas', e); }
}
// Marcação automática: quando o reconhecimento tem MUITA certeza (bem acima do limite da pessoa e bem à frente
// da segunda colocada, e a pessoa já é bem conhecida), marca a pessoa no vídeo sozinho e aprende o rosto.
// Tudo fica numa lista para revisar; desfazer ensina que aquele rosto não é a pessoa.
const AUTO_MARK_OVER = 0.14;   // acima do limite da pessoa
const AUTO_MARK_GAP = 0.12;    // à frente da segunda pessoa mais parecida
const AUTO_MARK_REFS = 6;      // rostos de referência mínimos da pessoa
let autoMarkKey = '';
async function autoMarkPass() {
  if (peopleDb.autoMark === false) return 0;
  const db = await loadTags();
  const k0 = `${faceVer}|${peopleVer}|${tagVer}`; if (autoMarkKey === k0) return 0;
  const asg = allAssignments(); const tags = refTags();
  const rowBy = new Map(); for (const r of allRows()) rowBy.set(r.key, r);
  let n = 0; let learned = 0;
  for (const [key, a] of asg) {
    if (n >= 400) break;
    const r = rowBy.get(key); if (!r) continue;
    const t = a.tag; if (!db.tags[t] || !db.tags[t].person) continue;
    if ((db.items[r.rel] || []).includes(t)) continue;
    if (peopleDb.answered[`${r.rel}|${t}`] || peopleDb.nameRejected[`${r.rel}|${t}`] || faceExcluded(r.rel)) continue;
    const p = protosOf(t);
    if ((peopleDb.refs[t] || []).length < AUTO_MARK_REFS || p.bad.size * 3 > (peopleDb.refs[t] || []).length) continue;
    if (a.sim < p.thr + AUTO_MARK_OVER || (r.q != null && r.q < 0.45)) continue;
    let second = -1; for (const t2 of tags) if (t2 !== t) { const v = simTo(r, t2); if (v > second) second = v; }
    if (a.sim - second < AUTO_MARK_GAP) continue;
    if (r.ids.some((id) => peopleDb.blocked[`${t}|${id}`])) continue;
    db.items[r.rel] = [...new Set([...(db.items[r.rel] || []), t])].sort(ptSort);
    const face = r.ids[0];
    peopleDb.autoMarked[`${r.rel}|${t}`] = { at: Date.now(), face, sim: +a.sim.toFixed(3) };
    if (addRefSmart(t, [face], true, 1)) learned++;
    n++;
  }
  if (n) {
    // lista para revisar: guarda as 3000 mais recentes
    const ks = Object.keys(peopleDb.autoMarked);
    if (ks.length > 3000) for (const k of ks.sort((x, y) => peopleDb.autoMarked[x].at - peopleDb.autoMarked[y].at).slice(0, ks.length - 3000)) delete peopleDb.autoMarked[k];
    await saveTags(); await savePeople();
    console.log(`[pessoas] ${n} vídeo(s) marcados sozinhos (muita certeza), ${learned} rosto(s) aprendidos`);
  }
  autoMarkKey = `${faceVer}|${peopleVer}|${tagVer}`;
  if (n >= 400) scheduleLearn(); // ainda tem mais: continua daqui a pouco (em partes, sem travar o NAS)
  return n;
}
// desfazer marcações automáticas: tira a pessoa do vídeo e ensina que aquele rosto não é ela
async function undoAutoMark(list) {
  const db = await loadTags(); let n = 0;
  for (const { path: p, tag } of list || []) {
    const rel = relOf(resolveSafe(p)); const k = `${rel}|${tag}`; const m = peopleDb.autoMarked[k];
    if (!m) continue;
    const l = (db.items[rel] || []).filter((x) => x !== tag); if (l.length) db.items[rel] = l; else delete db.items[rel];
    peopleDb.answered[k] = 'none';
    const row = rowsOf(rel).find((r) => r.ids.includes(m.face));
    const ids = row ? row.ids : [m.face];
    peopleDb.refs[tag] = (peopleDb.refs[tag] || []).filter((id) => !ids.includes(id));
    for (const id of ids) delete peopleDb.auto[id];
    addNeg(tag, ids.slice(0, 10));
    delete peopleDb.autoMarked[k]; n++;
  }
  await saveTags(); await savePeople();
  return n;
}
// apoio de cada grupo dentro de uma tag: em quantos OUTROS vídeos com a mesma tag aparece um rosto parecido.
// Só depende dos vídeos da tag e dos rostos (não das respostas), então fica em cache entre as confirmações.
const supportCache = new Map(); // tag -> { key, fv, map: rowKey -> contagem }
function supportFor(tag, vids) {
  const key = vids.join('\n');
  const c = supportCache.get(tag);
  if (c && c.key === key && c.fv === faceVer) return c.map;
  const map = new Map();
  const rows = vids.map((v) => rowsOf(v));
  for (let i = 0; i < vids.length; i++) {
    for (const g of rows[i]) {
      let n = 0;
      for (let j = 0; j < vids.length; j++) {
        if (j === i) continue;
        for (const h of rows[j]) if (dot(g.mean, h.mean) >= FACE_CLUSTER) { n++; break; }
      }
      map.set(g.key, n);
    }
  }
  supportCache.set(tag, { key, fv: faceVer, map });
  return map;
}
let learnKey = '';
async function learnFromTags() {
  const db = await loadTags();
  const k0 = `${faceVer}|${peopleVer}|${tagVer}`;
  if (learnLast && learnKey === k0) return { ...learnLast, learned: 0 };
  const byTag = {};
  for (const [rel, list] of Object.entries(db.items)) {
    if (faceExcluded(rel) || !faceVideos.has(rel)) continue;
    for (const t of list) if (db.tags[t]) (byTag[t] = byTag[t] || []).push(rel);
  }
  // vídeos com o nome da pessoa no arquivo/pasta mas ainda sem a tag: também ensinam como ela é (só quando o
  // mesmo rosto se repete; nunca viram pergunta). Filtro inicial: quem cadastra uma pessoa já ganha os rostos dela.
  const byNameOnly = new Map(); // tag -> Set(rel)
  for (const rel of faceVideos.keys()) {
    if (faceExcluded(rel) || inCacheRel(rel)) continue;
    for (const t of nameHits(rel)) {
      if (!db.tags[t] || (db.items[rel] || []).includes(t) || peopleDb.nameRejected[`${rel}|${t}`] || peopleDb.answered[`${rel}|${t}`] === 'none') continue;
      if (!byNameOnly.has(t)) byNameOnly.set(t, new Set());
      byNameOnly.get(t).add(rel);
    }
  }
  // os marcados por último: a amostra de cada pessoa (os últimos LEARN_SAMPLE) prefere os vídeos com a tag
  for (const [t, set] of byNameOnly) byTag[t] = [...set, ...(byTag[t] || [])];
  const learned = []; const questions = [];
  const addRefs = (tag, g, max) => addRefSmart(tag, g.ids, true, max);
  const persons = Object.keys(byTag).filter((t) => db.tags[t].person);
  // duas passadas: a primeira aprende o que é certo; a segunda usa o aprendido para resolver o resto
  for (let pass = 0; pass < 2; pass++) {
    peopleVer++; // os rostos aprendidos na passada anterior já valem como referência
    const known = refTags();
    for (const tag of persons) {
      const vids = byTag[tag].filter((r) => rowsOf(r).length).slice(-LEARN_SAMPLE);
      if (!vids.length) continue;
      const others = known.filter((t) => t !== tag);
      const mineKnown = known.includes(tag);
      let support = null;
      const onlyName = byNameOnly.get(tag);
      for (const rel of vids) {
        if (peopleDb.answered[`${rel}|${tag}`]) continue; // usuário já respondeu
        // tira rostos que são claramente de outra pessoa conhecida ou que o usuário disse não ser esta
        const cand = rowsOf(rel).filter((g) => {
          if (g.ids.every((id) => peopleDb.ignored[id] || peopleDb.blocked[`${tag}|${id}`])) return false;
          if (!others.length) return true;
          const mine = mineKnown ? simTo(g, tag) : -1;
          const o = bestOf(g, others).sim;
          return !(o >= FACE_MATCH && o > mine);
        });
        if (!cand.length) continue;
        // 1) já conhece a pessoa: confere qual rosto é ela
        if (mineKnown) {
          const sims = cand.map((g) => simTo(g, tag));
          const bi = sims.indexOf(Math.max(...sims));
          if (sims[bi] >= protosOf(tag).thr) {
            const has = cand[bi].ids.some((id) => (peopleDb.refs[tag] || []).includes(id));
            if (!has && sims[bi] >= LEARN_SURE && pass === 0 && addRefs(tag, cand[bi], 1)) learned.push({ tag, path: rel });
            continue;
          }
        }
        // 2) não conhece (ou não achou): o rosto que se repete nos outros vídeos com a mesma tag
        if (!support) support = supportFor(tag, vids);
        const sup = cand.map((g) => support.get(g.key) || 0);
        const order = cand.map((g, i) => i).sort((a, b) => sup[b] - sup[a] || cand[b].n - cand[a].n);
        const top = order[0]; const second = order[1];
        // só aprende sozinho quando o mesmo rosto se repete em outros vídeos com a tag (um vídeo só não basta:
        // o nome no arquivo pode estar errado ou a pessoa nem aparecer)
        const sure = cand.length === 1
          ? sup[top] >= 1
          : sup[top] >= 2 && sup[top] > (second != null ? sup[second] : -1) * 2;
        if (sure && pass === 0) {
          if (addRefs(tag, cand[top], 2)) learned.push({ tag, path: rel });
        } else if (!sure && pass === 1 && !(onlyName && onlyName.has(rel))) {
          questions.push({
            kind: 'who', tag, path: rel, name: path.posix.basename(rel),
            reason: cand.length > 1 ? `Há ${cand.length} pessoas neste vídeo e não sei qual é ${tag}` : `Não tenho certeza se este rosto é ${tag}`,
            options: order.slice(0, 6).map((i) => ({ faces: cand[i].ids.slice(0, 4), all: cand[i].ids, n: cand[i].n, seen: sup[i] })),
          });
        }
      }
    }
  }
  // tags comuns cujos vídeos têm sempre o mesmo rosto: talvez seja uma pessoa
  const known = refTags();
  for (const [tag, vids0] of Object.entries(byTag)) {
    if (db.tags[tag].person || peopleDb.notPerson[tag] || byNameOnly.has(tag)) continue;
    const vids = vids0.filter((r) => rowsOf(r).length).slice(-LEARN_SAMPLE);
    if (vids.length < 3) continue;
    const support = supportFor(tag, vids);
    let best = null;
    for (const rel of vids) {
      for (const g of rowsOf(rel)) {
        const c = (support.get(g.key) || 0) + 1;
        if (best && (c < best.c || (c === best.c && g.n <= best.g.n))) continue;
        if (known.length && bestOf(g, known).sim >= FACE_MATCH) continue; // já é outra pessoa
        best = { c, g, rel };
      }
    }
    if (best && best.c >= Math.max(3, Math.ceil(vids.length * 0.6))) {
      questions.push({ kind: 'isperson', tag, path: best.rel, name: path.posix.basename(best.rel), reason: `O mesmo rosto aparece em ${best.c} de ${vids.length} vídeos com a tag “${tag}”`, options: [{ faces: best.g.ids.slice(0, 4), all: best.g.ids, n: best.g.n, seen: best.c }] });
    }
  }
  // nomes que se repetem nos arquivos e ainda não são pessoas: o rosto em comum desses vídeos
  try { for (const q of nameQuestions(db)) questions.push(q); } catch (e) { console.error('nomes x rostos', e); }
  if (learned.length) await savePeople();
  learnLast = { at: Date.now(), learned: learned.length, questions };
  learnKey = `${faceVer}|${peopleVer}|${tagVer}`;
  return learnLast;
}
// ===================================================================== nomes nos arquivos x rostos
// Um nome que se repete no nome de vários vídeos (ex.: "Maria Souza") e um rosto que aparece na maioria
// desses mesmos vídeos: provavelmente é a pessoa. Vira pergunta ("É a Maria Souza?") e, na aba "Pelo nome do
// arquivo", mostra o rosto ao lado do nome. Se o rosto já é de alguém cadastrado, o nome deve ser apelido dela.
const NAME_CAP = /^[A-ZÀ-Þ][a-zà-ÿ]{1,}$/;
function nameCandsOf(rel) {
  const words = path.posix.basename(rel).replace(/\.[A-Za-z0-9]{2,4}$/, '').split(/[\s._\-[\](){},+&@#!]+/).filter(Boolean);
  const out = new Map(); // chave -> grafia
  for (let i = 0; i < words.length; i++) {
    for (const len of [2, 3]) {
      const seq = words.slice(i, i + len);
      if (seq.length < len || !seq.every((w) => NAME_CAP.test(w) && !NAME_STOP.has(normName(w).trim()))) continue;
      out.set(normName(seq.join(' ')).trim(), seq.join(' '));
    }
  }
  return out;
}
// vídeos analisados cujo nome de arquivo tem um destes nomes (chaves normalizadas)
function videosNamed(keys) {
  const out = [];
  for (const [rel, rec] of faceVideos) {
    if (rec.status === 'failed' || faceExcluded(rel) || inCacheRel(rel) || nameExcludedRel(rel)) continue;
    const n = normName(path.posix.basename(rel));
    if (keys.some((k) => k && n.includes(` ${k} `))) out.push(rel);
  }
  return out;
}
function nameEvidence(keys) {
  keys = [...new Set(keys.map((k) => normName(k).trim()).filter((k) => k.length >= 3))];
  if (!keys.length) return null;
  const vids = videosNamed(keys).filter((r) => rowsOf(r).length);
  if (vids.length < 2) return { files: vids.length, seen: 0 };
  const sample = vids.slice(-40);
  const support = supportFor('\u0000nome:' + keys.join('|'), sample);
  let best = null;
  for (const rel of sample) {
    for (const g of rowsOf(rel)) {
      if (allIgnored(g)) continue;
      const c = (support.get(g.key) || 0) + 1;
      if (best && (c < best.c || (c === best.c && g.n <= best.g.n))) continue;
      best = { c, g, rel };
    }
  }
  // o rosto precisa estar em pelo menos metade dos vídeos com o nome (e em 2 ou mais)
  if (!best || best.c < Math.max(2, Math.ceil(sample.length * 0.5))) return { files: vids.length, sample: sample.length, seen: best ? best.c : 0 };
  const known = refTags();
  const who = known.length ? bestOf(best.g, known) : { tag: null, sim: -1 };
  // o mesmo rosto em todos os vídeos com o nome (para marcar a pessoa onde ela realmente aparece)
  const all = []; let videos = 0;
  for (const rel of vids) {
    const g = rowsOf(rel).find((x) => !allIgnored(x) && dot(x.mean, best.g.mean) >= FACE_CLUSTER);
    if (g) { all.push(...g.ids.slice(0, 3)); videos++; }
  }
  return { files: vids.length, sample: sample.length, seen: best.c, rel: best.rel, faces: best.g.ids.slice(0, 4), all: all.slice(0, 600), videos, known: who.sim >= FACE_MATCH ? who.tag : null };
}
function nameQuestions(db) {
  const known = new Set(Object.entries(db.tags).flatMap(([t, v]) => [t, ...(v.aliases || [])].map((x) => normName(x).trim())));
  const personKeys = Object.entries(db.tags).filter(([, v]) => v.person).flatMap(([t, v]) => [t, ...(v.aliases || [])].map((x) => normName(x).trim()));
  const count = new Map(); // chave -> { name, n }
  for (const [rel, rec] of faceVideos) {
    if (rec.status === 'failed' || !rec.faces.length || faceExcluded(rel) || inCacheRel(rel) || nameExcludedRel(rel)) continue;
    for (const [k, name] of nameCandsOf(rel)) {
      if (known.has(k) || peopleDb.nameIgnored[k] || peopleDb.nameNoFace[k] || personKeys.some((pk) => k.includes(pk))) continue;
      const c = count.get(k); if (c) c.n++; else count.set(k, { name, n: 1 });
    }
  }
  const out = [];
  // nomes de 3 palavras que contêm um de 2 com a mesma contagem: fica só o mais completo
  const cands = [...count].filter(([, c]) => c.n >= 3).sort((a, b) => b[1].n - a[1].n);
  const kept = cands.filter(([k, c]) => !cands.some(([k2, c2]) => k2 !== k && k2.includes(k) && c2.n === c.n)).slice(0, 15);
  for (const [k, c] of kept) {
    const ev = nameEvidence([k]);
    if (!ev || !ev.faces) continue;
    const rel = ev.rel;
    const base = { tag: c.name, key: k, path: rel, name: path.posix.basename(rel), options: [{ faces: ev.faces, all: ev.all, n: ev.videos, seen: ev.seen }], files: ev.files, videos: ev.videos };
    if (ev.known) out.push({ ...base, kind: 'alias', person: ev.known, reason: `O nome “${c.name}” aparece em ${ev.files} vídeos e o rosto em comum (${ev.seen} de ${ev.sample}) é de ${ev.known}` });
    else out.push({ ...base, kind: 'isname', reason: `O nome “${c.name}” aparece em ${ev.files} vídeos e este rosto aparece em ${ev.seen} de ${ev.sample} deles` });
  }
  return out;
}

// resposta do usuário a uma pergunta: { tag, path, faces } = este rosto é a pessoa; { none } = não aparece; { notPerson } = a tag não é pessoa
// exemplos negativos: rostos que o usuário disse não serem a pessoa (ensina o que NÃO é ela)
function addNeg(tag, ids) {
  const cur = new Set(peopleDb.neg[tag] || []);
  for (const id of ids || []) if (faceById.has(id) && !(peopleDb.refs[tag] || []).includes(id)) { cur.add(id); peopleDb.blocked[`${tag}|${id}`] = 1; }
  peopleDb.neg[tag] = [...cur].slice(-300);
}
async function answerQuestion({ tag, path: p, faces, none, notPerson, others }) {
  const db = await loadTags();
  if (!db.tags[tag]) throw new HttpError(404, 'Tag não encontrada');
  const rel = p ? relOf(resolveSafe(p)) : '';
  if (notPerson) { peopleDb.notPerson[tag] = 1; await savePeople(); return { ok: true }; }
  if (none) { peopleDb.answered[`${rel}|${tag}`] = 'none'; addNeg(tag, (others || []).slice(0, 30)); await savePeople(); return { ok: true }; }
  const ids = (faces || []).filter((id) => faceById.has(id));
  if (!ids.length) throw new HttpError(400, 'Escolha um rosto');
  if (!db.tags[tag].person) { db.tags[tag].person = true; await saveTags(); }
  const best = ids.map((id) => faceById.get(id).face).sort((a, b) => b.score - a.score).slice(0, 3).map((f) => f.id);
  for (const id of best) { delete peopleDb.ignored[id]; delete peopleDb.blocked[`${tag}|${id}`]; if ((peopleDb.refs[tag] || []).includes(id)) delete peopleDb.auto[id]; }
  addRefSmart(tag, best, false, best.length);
  if (rel) peopleDb.answered[`${rel}|${tag}`] = 'faces';
  addNeg(tag, (others || []).filter((id) => !ids.includes(id)).slice(0, 30)); // as outras opções do vídeo não são ela
  await savePeople();
  return { ok: true, __tags: 1 };
}

// reanálise de um vídeo: cada rosto antigo marcado (referência, negativo, ignorado...) passa para o rosto
// novo mais parecido do mesmo vídeo (se for claramente o mesmo), para não perder o que o usuário ensinou
function migrateFaceIdentity(oldFaces, newFaces) {
  if (!newFaces.length) return;
  const mapId = new Map();
  for (const o of oldFaces) {
    let best = null; let bs = 0.55;
    const oe = o.emb;
    for (const n of newFaces) { const x = dot(oe, n.emb); if (x > bs) { bs = x; best = n; } }
    if (best) mapId.set(o.id, best.id);
  }
  if (!mapId.size) return;
  const swap = (list) => [...new Set(list.map((id) => mapId.get(id) || id))];
  for (const t of Object.keys(peopleDb.refs)) peopleDb.refs[t] = swap(peopleDb.refs[t]);
  for (const t of Object.keys(peopleDb.neg)) peopleDb.neg[t] = swap(peopleDb.neg[t]);
  for (const k of ['ignored', 'auto']) {
    for (const [id, v] of Object.entries(peopleDb[k])) { const n = mapId.get(id); if (n) { delete peopleDb[k][id]; peopleDb[k][n] = v; } }
  }
  for (const key of Object.keys(peopleDb.blocked)) {
    const i = key.lastIndexOf('|'); const n = mapId.get(key.slice(i + 1));
    if (n) { delete peopleDb.blocked[key]; peopleDb.blocked[`${key.slice(0, i)}|${n}`] = 1; }
  }
  savePeople();
}
// ===================================================================== conversa com o servidor
let main = null;
function metaChanged(rel) { metaDirty.add(rel); schedulePush(); }
function schedulePush() { if (!pushTimer) pushTimer = setImmediate(flushPush); }
// ---- quadros para ampliar um rosto
// rosto com quadro guardado (ele mesmo ou outro momento da mesma pessoa no mesmo vídeo)
function frameOf(rec, f) {
  if (f.fr) return f;
  if (!rec || f.g == null) return null;
  return rec.faces.find((x) => x.g === f.g && x.fr) || null;
}
// o melhor rosto de cada pessoa do vídeo que ainda não tem quadro (o ajudante manda os rostos do melhor para o pior)
function framesNeeded(rel, rec) {
  if (!rec || rec.status === 'failed' || faceExcluded(rel) || inCacheRel(rel)) return [];
  const seen = new Set(); const out = [];
  for (const f of rec.faces) {
    const k = f.g != null ? 'g' + f.g : f.id; if (seen.has(k)) continue; seen.add(k);
    if (!f.nf && !frameOf(rec, f)) out.push(f);
  }
  return out;
}
// ordem do preenchimento: primeiro os vídeos dos grupos sem nome e das sugestões (os que a tela mostra)
let frameQueue = null;
function frameOrder() {
  const first = new Set();
  try { for (const c of faceClusters().slice(0, 400)) for (const id of c.faces.slice(0, 40)) { const x = faceById.get(id); if (x) first.add(x.path); } } catch { /* sem grupos ainda */ }
  try { for (const k of allAssignments().keys()) first.add(k.slice(0, k.lastIndexOf('#'))); } catch { /* sem pessoas */ }
  const rest = [...faceVideos.keys()].filter((r) => !first.has(r));
  return [...rest, ...[...first].filter((r) => faceVideos.has(r)).reverse()]; // pop() tira do fim
}
setInterval(() => { if (frameQueue && !frameQueue.length) frameQueue = null; }, 6 * 3600000).unref(); // de tempos em tempos confere de novo

const metaOf = (rec) => ({ v: rec.v || 1, status: rec.status, at: rec.at || 0, n: rec.faces.length });
// foto de cada pessoa: rosto de referência de melhor qualidade, senão o melhor que o reconhecimento já ligou a ela
// (a escolhida pelo usuário fica nas tags; o servidor decide entre as duas como antes)
function avatarState() {
  const q = (id) => { const f = faceById.get(id); return f ? (f.face.q != null ? f.face.q : 0.6) : -1; };
  const auto = {};
  for (const [id, t] of Object.entries(peopleDb.auto || {})) if (faceById.has(id) && q(id) > q(auto[t] || '')) auto[t] = id;
  const refs = {};
  for (const [t, list] of Object.entries(peopleDb.refs)) {
    let best = null;
    for (const id of list || []) if (faceById.has(id) && (!best || q(id) > q(best))) best = id;
    if (best) refs[t] = best;
  }
  // fotos escolhidas pelo usuário cujo rosto não existe mais (reanalisado/apagado)
  const gone = [];
  for (const v of Object.values((tagDb && tagDb.tags) || {})) if (v.avatar && !faceById.has(v.avatar)) gone.push(v.avatar);
  return { refs, auto, gone };
}
function flushPush() {
  clearImmediate(pushTimer); pushTimer = null;
  if (!main) return;
  if (metaDirty.size) {
    const meta = {};
    for (const rel of metaDirty) { const rec = faceVideos.get(rel); meta[rel] = rec ? metaOf(rec) : null; }
    metaDirty.clear();
    main.emit('meta', meta);
    stateDirty = true; // rostos saíram/entraram: as fotos das pessoas podem mudar
  }
  if (stateDirty) {
    stateDirty = false;
    main.emit('state', {
      excluded: peopleDb.excluded, nameExcluded: peopleDb.nameExcluded, compressExcluded: peopleDb.compressExcluded,
      nameIgnored: peopleDb.nameIgnored, nameRejected: peopleDb.nameRejected, people: Object.keys(peopleDb.refs).length,
      avatars: avatarState(),
    });
  }
}

// mudanças nas tags feitas aqui (marcar vídeos, virar pessoa...) vão para o servidor, que grava e devolve a
// cópia nova. Vai só o que mudou; se o servidor mexeu na mesma lista nesse meio-tempo, junta as duas mudanças.
const sameList = (a, b) => (a === b) || (!!a && !!b && a.length === b.length && a.every((x, i) => x === b[i]));
async function saveTags() {
  const db = tagDb; const base = tagBase;
  const items = [];
  for (const rel of new Set([...Object.keys(base.items), ...Object.keys(db.items)])) {
    if (!sameList(base.items[rel], db.items[rel])) items.push({ rel, base: base.items[rel] || null, next: db.items[rel] || null });
  }
  const tags = [];
  for (const t of new Set([...Object.keys(base.tags), ...Object.keys(db.tags)])) {
    if (JSON.stringify(base.tags[t]) !== JSON.stringify(db.tags[t])) tags.push({ name: t, base: base.tags[t] || null, next: db.tags[t] || null });
  }
  if (!items.length && !tags.length) return;
  await main.call('tagOps', { items, tags });
}
function setTags({ db, ver }) {
  tagDb = db; tagVer = ver; tagBase = structuredClone(db);
  stateDirty = true; schedulePush();
  tagsArrived();
}

// ---- rotas de /api/people/* (o servidor confere a senha e lê o corpo; aqui só a lógica)
const routes = {
  // tudo o que a tela abre de uma vez, num pedido só: as sugestões são calculadas uma vez (antes, a lista de
  // pessoas e a de sugestões calculavam cada uma) e a tela não dispara seis pedidos a cada atualização
  async overview() {
    const qd = await routes.questions();
    const sg = await faceSuggestions();
    const { persons } = await routes.persons({}, sg);
    return { qd, cl: routes.clusters().clusters, sg, persons, am: routes.automarkList() };
  },
  async persons(_, sug) {
    // todas as pessoas de uma vez (para a barra lateral): rosto para o avatar e números
    const db = await loadTags();
    const count = {};
    for (const list of Object.values(db.items)) for (const t of list) count[t] = (count[t] || 0) + 1;
    const sugg = {}; for (const x of sug || await faceSuggestions()) sugg[x.tag] = (sugg[x.tag] || 0) + 1;
    const out = Object.entries(db.tags).filter(([, v]) => v.person).map(([t, v]) => {
      const ids = (peopleDb.refs[t] || []).filter((id) => faceById.has(id));
      const p = ids.length ? protosOf(t) : null;
      const best = ids.filter((id) => !(p && p.bad.has(id))).sort((a, b) => ((faceById.get(b).face.q || 0.6) - (faceById.get(a).face.q || 0.6)))[0] || ids[0] || null;
      return { tag: t, color: v.color, count: count[t] || 0, refs: ids.length, bad: p ? p.bad.size : 0, face: best, sugg: sugg[t] || 0, thr: p ? +p.thr.toFixed(2) : FACE_MATCH };
    }).sort((a, b) => ptSort(a.tag, b.tag));
    return { persons: out };
  },
  apply: (b) => applySuggestions(b.pairs),
  automarkList() {
    const items = Object.entries(peopleDb.autoMarked).map(([k, v]) => { const i = k.lastIndexOf('|'); const rel = k.slice(0, i); return { path: rel, name: path.posix.basename(rel), tag: k.slice(i + 1), face: v.face, sim: v.sim, at: v.at }; })
      .filter((x) => faceById.has(x.face)).sort((a, b) => b.at - a.at);
    return { enabled: peopleDb.autoMark !== false, total: items.length, items: items.slice(0, 600) };
  },
  async automark(b) {
    if (b.enabled != null) { peopleDb.autoMark = !!b.enabled; autoMarkKey = ''; await savePeople(); if (b.enabled) setTimeout(() => autoMarkPass().catch(() => {}), 500); return { ok: true, enabled: peopleDb.autoMark }; }
    if (b.undo) { const n = await undoAutoMark(b.undo); return { ok: true, undone: n, __tags: 1 }; }
    if (b.ok) {
      // conferido: sai da lista e o rosto vira referência confirmada
      for (const { path: p, tag } of b.ok) { const k = `${relOf(resolveSafe(p))}|${tag}`; const m = peopleDb.autoMarked[k]; if (!m) continue; if ((peopleDb.refs[tag] || []).includes(m.face)) delete peopleDb.auto[m.face]; else addRefSmart(tag, [m.face], false, 1); delete peopleDb.autoMarked[k]; }
      await savePeople(); return { ok: true };
    }
    throw new HttpError(400, 'Pedido inválido');
  },
  async questions() {
    const r = await learnFromTags();
    // uma pergunta por pessoa (a mais fácil): a resposta costuma resolver os outros vídeos dela sozinha
    const one = new Map();
    for (const qq of r.questions) {
      const k = qq.kind + '|' + qq.tag; const cur = one.get(k);
      if (!cur) one.set(k, { ...qq, more: 0 });
      else { cur.more++; if (qq.options.length < cur.options.length) one.set(k, { ...qq, more: cur.more }); }
    }
    return { learned: r.learned, questions: [...one.values()].slice(0, 100), total: r.questions.length, auto: Object.keys(peopleDb.auto).length, same: sameQuestions() };
  },
  answer: (b) => answerQuestion(b),
  clusters: () => ({ clusters: faceClusters().slice(0, 400).map(({ _mean, ...c }) => ({ ...c, faces: c.faces.slice(0, CLUSTER_SHOW) })) }),
  suggestions: async () => ({ suggestions: await faceSuggestions() }),
  name: (b) => nameFaces(withClusterFaces(b)),
  ignore: (b) => ignoreFaces(withClusterFaces(b)),
  person({ tag }) {
    const t = tag || '';
    const ids = (peopleDb.refs[t] || []).filter((id) => faceById.has(id)).slice(0, 60);
    const bad = protosOf(t).bad;
    // suspeitos primeiro, para revisar
    ids.sort((a, b) => (bad.has(b) ? 1 : 0) - (bad.has(a) ? 1 : 0));
    return { tag: t, faces: ids, auto: ids.filter((id) => peopleDb.auto[id]), bad: ids.filter((id) => bad.has(id)), neg: (peopleDb.neg[t] || []).length };
  },
  async reject(b) {
    // { tag, faces, path }: "não é esta pessoa" — vira exemplo negativo dela (não some para as outras pessoas)
    const t = cleanTagName(b.tag);
    addNeg(t, b.faces);
    if (b.path) peopleDb.answered[`${relOf(resolveSafe(b.path))}|${t}`] = 'none';
    await savePeople(); return { ok: true };
  },
  async resetAuto(b) {
    // { tag, only: 'bad' | 'auto' }: tira os suspeitos, ou tudo que foi aprendido sozinho (e não reaprende)
    const t = cleanTagName(b.tag);
    const bad = protosOf(t).bad;
    const drop = (peopleDb.refs[t] || []).filter((id) => (b.only === 'bad' ? bad.has(id) : peopleDb.auto[id]));
    peopleDb.refs[t] = (peopleDb.refs[t] || []).filter((id) => !drop.includes(id));
    for (const id of drop) { peopleDb.blocked[`${t}|${id}`] = 1; delete peopleDb.auto[id]; }
    await savePeople(); return { ok: true, removed: drop.length };
  },
  async unlink(b) {
    peopleDb.refs[b.tag] = (peopleDb.refs[b.tag] || []).filter((id) => !(b.faces || []).includes(id));
    // não reaprender este rosto para esta pessoa
    for (const id of b.faces || []) { peopleDb.blocked[`${b.tag}|${id}`] = 1; delete peopleDb.auto[id]; }
    addNeg(b.tag, b.faces); // ensina que esse rosto não é a pessoa
    await savePeople(); return { ok: true };
  },
  face({ id }) {
    // de onde veio um rosto: vídeo e momento (para ampliar e abrir o vídeo naquele ponto) e o quadro guardado
    // (dele mesmo ou, se não tiver, de outro momento da mesma pessoa no mesmo vídeo)
    const f = faceById.get(id || '');
    if (!f) throw new HttpError(404, 'Rosto não encontrado');
    const fr = frameOf(faceVideos.get(f.path), f.face);
    return { id: f.face.id, path: f.path, name: path.posix.basename(f.path), t: f.face.t, score: f.face.score,
      frame: fr ? fr.id : null, ft: fr ? fr.t : null, fb: fr ? fr.fb || null : null, own: fr === f.face };
  },
  // rosto em comum dos vídeos de cada nome (a aba "Pelo nome do arquivo" mostra ao lado do nome)
  // pessoas mais parecidas com um grupo sem nome (a tela de dar nome mostra com foto, a mais provável primeiro)
  like(b) {
    const by = new Map(faceClusters().map((c) => [c.id, c]));
    const cs = (b.clusters || []).map((id) => by.get(id)).filter((c) => c && c._mean);
    let mean = null;
    if (cs.length) { const sum = new Float32Array(512); for (const c of cs) for (let i = 0; i < 512; i++) sum[i] += c._mean[i] * c.faces.length; mean = normalized(sum); }
    else {
      const fs = (b.faces || []).slice(0, 40).map((id) => faceById.get(id)).filter(Boolean);
      if (!fs.length) return { like: [] };
      const sum = new Float32Array(512); for (const f of fs) for (let i = 0; i < 512; i++) sum[i] += f.face.emb[i];
      mean = normalized(sum);
    }
    const out = refTags().map((t) => { const p = protosOf(t); return { tag: t, sim: scoreFor(mean, p), thr: p.thr }; })
      .filter((x) => x.sim >= x.thr - 0.2).sort((x, y) => y.sim - x.sim).slice(0, 6);
    return { like: out.map((x) => ({ tag: x.tag, sim: +x.sim.toFixed(3), likely: x.sim >= x.thr - 0.06 })) };
  },
  nameEvidence: (b) => ({ names: (b.names || []).slice(0, 80).map((keys) => { try { return nameEvidence(keys); } catch { return null; } }) }),
  // o rosto em comum dos vídeos com este nome não é a pessoa: não perguntar de novo
  async nameNoFace(b) {
    const k = normName(b.name || '').trim(); if (!k) throw new HttpError(400, 'Nome vazio');
    peopleDb.nameNoFace[k] = 1; await savePeople(); return { ok: true };
  },
  // cada arquivo com o nome de uma pessoa: o rosto dela aparece nele? (filtro antes de marcar pelo nome)
  nameFaceCheck(b) {
    const out = [];
    for (const x of (b.pairs || []).slice(0, 3000)) {
      const rel = x.path; const rec = faceVideos.get(rel);
      if (!rec || rec.status === 'failed') { out.push(null); continue; }
      const rows = rowsOf(rel);
      if (!rows.length) { out.push('sem'); continue; }
      const p = (peopleDb.refs[x.tag] || []).length ? protosOf(x.tag) : null;
      if (!p || !p.embs.length) { out.push(null); continue; }
      let best = -1; for (const r of rows) { const v = simTo(r, x.tag); if (v > best) best = v; }
      out.push(best >= p.thr - 0.04 ? 'sim' : best < p.thr - 0.14 ? 'nao' : null);
    }
    return { checks: out };
  },
  async nameIgnore(b) {
    for (const n of b.names || []) { const k = normName(n).trim(); if (!k) continue; if (b.on === false) delete peopleDb.nameIgnored[k]; else peopleDb.nameIgnored[k] = String(n).slice(0, 80); }
    await savePeople(); return { ok: true };
  },
  async nameReject(b) {
    // { pairs: [{ path, tag }] }: o nome encontrado neste arquivo não é esta pessoa (não sugerir de novo)
    for (const x of b.pairs || []) peopleDb.nameRejected[`${relOf(resolveSafe(x.path))}|${cleanTagName(x.tag)}`] = 1;
    await savePeople(); return { ok: true };
  },
};

// ---- avisos do servidor (sem resposta)
const events = {
  tags: (t) => setTags(t),
  cacheRels: (list) => { cacheRels = new Set(list); },
};
// ---- outras funções que o servidor chama
const handlers = {
  route: (name, arg) => { const fn = routes[name]; if (!fn) throw new HttpError(404, 'Rota não encontrada'); return fn(arg || {}); },
  // pastas tiradas (on) ou devolvidas da análise de rosto, da busca pelo nome ou da compressão
  async setExclude(list, rel, on) {
    const set = new Set(peopleDb[list]);
    if (on) set.add(rel); else set.delete(rel);
    peopleDb[list] = [...set].sort(ptSort);
    await savePeople();
    return { excluded: peopleDb.excluded, names: peopleDb.nameExcluded, compress: peopleDb.compressExcluded };
  },
  tagRenamed: (from, to) => peopleTagRenamed(from, to),
  relocate: (pairs, removed) => peopleRelocate(pairs, removed),
  // tira as análises que tenham ido parar em arquivos do cache
  purgeCache(list) {
    cacheRels = new Set(list);
    let f = 0;
    for (const rel of [...faceVideos.keys()]) if (inCacheRel(rel)) { fs.rm(videoFile(rel), { force: true }, () => {}); indexFaces(rel, null); f++; }
    return f;
  },
  reanalyze(b) {
    for (const p of b.paths || []) { const r = relOf(resolveSafe(p)); fs.rm(videoFile(r), { force: true }, () => {}); indexFaces(r, null); }
    if (b.failed) for (const [r, rec] of [...faceVideos]) if (rec.status === 'failed') { fs.rm(videoFile(r), { force: true }, () => {}); indexFaces(r, null); }
    return { ok: true };
  },
  // resultado do ajudante (os recortes já foram gravados pelo servidor)
  async ingest(rel, rec, failed) {
    // substitui análise antiga (apaga recortes antigos). O que você já ensinou sobre os rostos antigos
    // (rostos de referência, "não é ela", ignorados) passa para os rostos novos equivalentes.
    const old = faceVideos.get(rel);
    if (old && !failed) migrateFaceIdentity(old.faces, rec.faces);
    if (old) for (const f of old.faces) for (const d of ['c', 'f']) fs.rm(path.join(PEOPLE_DIR, d, f.id.slice(0, 2), f.id + '.jpg'), { force: true }, () => {});
    await saveFaceVideo(rel, rec); // antes de indexar: no disco vai a assinatura completa
    indexFaces(rel, rec);
    scheduleLearn();
    return { ok: true, faces: rec.faces.length };
  },
  faceExists: (id) => faceById.has(id),
  // próximo vídeo com rostos sem quadro: primeiro os que a tela pediu, depois os outros aos poucos
  frameJob(want) {
    const rows = (rel, faces) => ({ path: rel, frames: faces.slice(0, 8).map((f) => ({ id: f.id, t: f.t, emb: embToB64(f.emb) })) });
    for (const id of want || []) {
      const x = faceById.get(id); if (!x) continue;
      const rec = faceVideos.get(x.path);
      if (x.face.nf || frameOf(rec, x.face)) continue;
      const same = new Map(); // um por pessoa do vídeo: o quadro serve para todos os rostos dela
      for (const y of want) { const z = faceById.get(y); if (z && z.path === x.path && !z.face.nf && !frameOf(rec, z.face)) { const k = z.face.g != null ? 'g' + z.face.g : z.face.id; if (!same.has(k)) same.set(k, z.face); } }
      return rows(x.path, [...same.values()]);
    }
    if (!frameQueue) frameQueue = frameOrder();
    while (frameQueue.length) {
      const rel = frameQueue.pop();
      const list = framesNeeded(rel, faceVideos.get(rel));
      if (list.length) return rows(rel, list);
    }
    return null;
  },
  async framesIngest(rel, list) {
    const rec = faceVideos.get(rel); if (!rec) return { ok: false };
    const by = new Map(rec.faces.map((f) => [f.id, f]));
    const patch = new Map();
    for (const x of list || []) {
      const f = by.get(x.id); if (!f) continue;
      if (x.ok) { f.fr = 1; delete f.nf; if (x.fb) f.fb = x.fb; } else f.nf = 1;
      patch.set(f.id, f);
    }
    if (!patch.size) return { ok: true, n: 0 };
    // grava só os campos novos no arquivo do vídeo (a assinatura de 32 bits do disco continua intacta)
    try {
      const j = JSON.parse(await fsp.readFile(videoFile(rel), 'utf8'));
      for (const x of j.faces || []) { const f = patch.get(x.id); if (!f) continue; for (const k of ['fr', 'fb', 'nf']) if (f[k] !== undefined) x[k] = f[k]; else delete x[k]; }
      await saveJSON(videoFile(rel), j);
    } catch { /* arquivo sumiu (vídeo refeito): os rostos antigos já não existem */ }
    return { ok: true, n: patch.size };
  },
  // memória desta thread (para o diagnóstico)
  mem: () => process.memoryUsage(),
};

main = rpc(parentPort, { handlers, beforeReply: flushPush, onEvent: (name, data) => { if (events[name]) events[name](data); } });
// pronto: o servidor recebe a situação de cada vídeo de uma vez
{
  const meta = {};
  for (const [rel, rec] of faceVideos) meta[rel] = metaOf(rec);
  metaDirty.clear(); stateDirty = true;
  main.emit('ready', meta);
  flushPush();
}
// calcula Pessoas logo depois de ligar (a primeira abertura fica rápida)
tagsReady.then(() => setTimeout(warmPeople, 1500));
