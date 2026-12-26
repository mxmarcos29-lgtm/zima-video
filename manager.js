'use strict';
// Gerenciador de arquivos: espaço ocupado (por pessoa, pasta e tag), vídeos duplicados e organização em pastas
// de cada pessoa. O servidor (server.js) entrega aqui o que já sabe fazer (índice, tags, mover, lixeira, atalhos).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { norm, HttpError, saveJSON, loadJSON, ptSort, tagKey, findTag, cleanTagName } = require('./common');

module.exports = (S) => {
  const { ROOT, CACHE, DATA_DIR, statSafe, exists, relOf, resolveSafe, underRel, parentRel, linkMap } = S;
  const MEDIA = new Set(['video', 'audio', 'image']);
  const base = path.posix.basename;
  const absOf = (rel) => path.join(ROOT, rel);
  const breathe = () => new Promise((r) => setImmediate(r));

  // ===================================================================== tamanhos
  // O índice não guarda tamanhos: são lidos aqui, em lotes, e guardados na memória.
  const sizes = new Map(); // caminho -> { s: tamanho, m: data, ino? }
  let scan = null; let scannedAt = 0; let scanErr = null;
  // `force`: relê as pastas antes (arquivos copiados por fora do app podem ainda não estar no índice)
  async function startScan(force) {
    if (scan && force) await scan.p;
    if (scan) return scan.p;
    if (force) S.refresh([]);
    const st = { done: 0, total: 0, p: null };
    scan = st;
    st.p = (async () => {
      try {
        const files = (await S.freshIndex()).filter((it) => !it.d && !it.l);
        st.total = files.length;
        const next = new Map();
        for (let i = 0; i < files.length; i += 64) {
          const chunk = files.slice(i, i + 64);
          const sts = await Promise.all(chunk.map((it) => statSafe(absOf(it.p))));
          chunk.forEach((it, k) => { const s = sts[k]; if (s && s.isFile()) next.set(it.p, { s: s.size, m: s.mtimeMs, t: it.t, ...(s.nlink > 1 ? { ino: `${s.dev}:${s.ino}` } : {}) }); });
          st.done = Math.min(files.length, i + 64);
        }
        sizes.clear(); for (const [k, v] of next) sizes.set(k, v);
        scannedAt = Date.now(); scanErr = null;
      } catch (e) { scanErr = e.message; console.warn('[espaço]', e.message); } finally { scan = null; }
    })();
    return st.p;
  }
  // devolve null quando já dá para responder; senão, o andamento da leitura (o app pergunta de novo).
  // Bibliotecas pequenas ficam prontas dentro da própria espera de 1,5 s
  async function needSizes(fresh, ttl = 60000) {
    if (fresh || !scannedAt || Date.now() - scannedAt > ttl) {
      const p = startScan(fresh);
      await Promise.race([p, new Promise((r) => setTimeout(r, 1500))]);
    }
    if (scannedAt) return null;
    if (scanErr) throw new HttpError(500, scanErr);
    return { ready: false, done: scan ? scan.done : 0, total: scan ? scan.total : 0 };
  }

  // marcação de um arquivo: a dele mesmo + a das pastas acima dele (dá para marcar uma pasta inteira)
  async function tagReader(kind) {
    const db = await (kind === 'labels' ? S.loadLabels() : S.loadTags());
    const dirs = new Map();
    for (const [rel, list] of Object.entries(db.items)) if (!sizes.has(rel) && list.length) dirs.set(rel, list);
    const inherited = (rel) => {
      if (!dirs.size) return [];
      const out = [];
      for (let d = parentRel(rel); d; d = parentRel(d)) if (dirs.has(d)) out.push(...dirs.get(d));
      return out;
    };
    const of = (rel) => {
      const own = db.items[rel] || []; const inh = inherited(rel);
      return inh.length ? [...new Set([...own, ...inh])] : own;
    };
    return { db, of, inherited };
  }

  // ===================================================================== espaço
  async function byTag(kind) {
    const { db, of } = await tagReader(kind);
    const acc = new Map(); const none = { size: 0, count: 0 };
    for (const [rel, f] of sizes) {
      if (!MEDIA.has(f.t)) continue;
      const l = of(rel);
      if (!l.length) { none.size += f.s; none.count++; continue; }
      for (const t of l) {
        let a = acc.get(t); if (!a) acc.set(t, a = { size: 0, count: 0, only: 0 });
        a.size += f.s; a.count++; if (l.length === 1) a.only += f.s;
      }
    }
    const list = [...acc].filter(([n]) => db.tags[n]).map(([name, a]) => ({ name, ...a })).sort((a, b) => b.size - a.size);
    return { list, none };
  }
  async function disks() {
    const roots = new Map(); // montagem -> um caminho dela
    for (const rel of sizes.keys()) { const top = rel.split('/').slice(0, 2).join('/'); if (!roots.has(top)) roots.set(top, rel); }
    const out = new Map();
    for (const rel of roots.values()) {
      try {
        const m = await S.mountRoot(absOf(rel)); if (out.has(m)) continue;
        const v = await fsp.statfs(m); const st = await fsp.stat(m);
        out.set(m, { dev: st.dev, name: relOf(m) || 'Biblioteca', total: v.blocks * v.bsize, free: v.bavail * v.bsize });
      } catch { /* sem essa informação */ }
    }
    // o mesmo disco montado em duas pastas aparece uma vez só
    const seen = new Set();
    return [...out.values()].filter((d) => { const k = `${d.dev}|${d.total}`; if (seen.has(k)) return false; seen.add(k); return true; }).map(({ dev, ...d }) => d);
  }
  async function space(fresh) {
    const wait = await needSizes(fresh); if (wait) return wait;
    const total = { size: 0, count: 0, videos: 0 }; const inos = new Set();
    for (const f of sizes.values()) {
      if (f.t === 'video') total.videos++;
      total.count++;
      if (f.ino) { if (inos.has(f.ino)) continue; inos.add(f.ino); } // mesma cópia no disco: conta uma vez
      total.size += f.s;
    }
    const trash = await loadJSON(S.TRASH_FILE, []);
    const [people, labels, dk] = await Promise.all([byTag('people'), byTag('labels'), disks()]);
    const trashed = (await Promise.all(trash.map(trashSize))).reduce((a, b) => a + b, 0);
    return { ready: true, at: scannedAt, total, people, labels, disks: dk, links: linkMap.size,
      trash: { count: trash.length, size: trashed } };
  }
  // pasta na Lixeira: soma o que há dentro (uma vez só; lá dentro nada muda)
  const trashDirs = new Map();
  async function trashSize(t) {
    if (!t.dir) return t.size || 0;
    if (!trashDirs.has(t.id)) {
      const walk = async (d) => { let n = 0; for (const e of await fsp.readdir(d, { withFileTypes: true }).catch(() => [])) { const p = path.join(d, e.name); if (e.isDirectory()) n += await walk(p); else if (e.isFile()) n += ((await statSafe(p)) || { size: 0 }).size; } return n; };
      trashDirs.set(t.id, await walk(absOf(t.stored)));
    }
    return trashDirs.get(t.id);
  }
  const fileRow = (rel) => {
    const f = sizes.get(rel);
    return { path: rel, name: base(rel), type: f.t, size: f.s, mtime: f.m, tags: S.tagsOf(rel), labels: S.labelsOf(rel), views: S.viewsOf(rel) };
  };
  const LIMIT = 500;
  const biggest = (rels) => ({ count: rels.length, size: rels.reduce((a, r) => a + sizes.get(r).s, 0),
    items: rels.sort((a, b) => sizes.get(b).s - sizes.get(a).s).slice(0, LIMIT).map(fileRow) });
  async function folder(rel) {
    const wait = await needSizes(false); if (wait) return wait;
    const dirs = new Map(); const files = []; let size = 0; let count = 0;
    const pre = rel ? rel + '/' : '';
    for (const [p, f] of sizes) {
      if (!p.startsWith(pre)) continue;
      size += f.s; count++;
      const rest = p.slice(pre.length); const i = rest.indexOf('/');
      if (i < 0) { files.push(p); continue; }
      const d = rest.slice(0, i); let a = dirs.get(d); if (!a) dirs.set(d, a = { size: 0, count: 0 });
      a.size += f.s; a.count++;
    }
    return { ready: true, path: rel, size, count, dirs: [...dirs].map(([name, a]) => ({ name, path: pre + name, ...a })).sort((a, b) => b.size - a.size),
      files: biggest(files) };
  }
  // vídeos de uma pessoa/tag (sem tag = os que não têm nenhuma), do maior para o menor
  async function items(kind, tag) {
    const wait = await needSizes(false); if (wait) return wait;
    const { of } = await tagReader(kind === 'labels' ? 'labels' : 'people');
    const rels = [];
    for (const [rel, f] of sizes) { if (!MEDIA.has(f.t)) continue; const l = of(rel); if (tag ? l.includes(tag) : !l.length) rels.push(rel); }
    return { ready: true, ...biggest(rels) };
  }

  // ===================================================================== duplicatas
  // 1) cópias idênticas: mesmo tamanho e mesmo conteúdo em trechos espalhados pelo arquivo;
  // 2) o mesmo vídeo em outra qualidade/formato: duração igual, imagens parecidas (miniaturas da barra de progresso,
  //    que o NAS já deixa prontas) e, para confirmar, o mesmo MOVIMENTO nos mesmos instantes. Descontar o fundo
  //    parado é o que separa "o mesmo vídeo" de "outro vídeo gravado com a mesma câmera no mesmo lugar".
  const DUP_FILE = path.join(DATA_DIR, 'duplicates.json');
  const FP_FILE = path.join(CACHE, 'fingerprints.json');
  let dupDb = null; // { at, groups: [{ kind, paths }], ignored: [chave] }
  let fpDb = null;  // "tamanho|data|caminho" -> { h } (trechos) ou { f, iv, r } (imagens)
  let fpDirty = false;
  const dup = { running: false, stage: '', done: 0, total: 0, stop: false, error: '' };
  async function loadDup() {
    if (!dupDb) { dupDb = await loadJSON(DUP_FILE, null); if (!dupDb || !Array.isArray(dupDb.groups)) dupDb = { at: 0, groups: [], ignored: [] }; }
    return dupDb;
  }
  const saveDup = () => saveJSON(DUP_FILE, dupDb);
  // a identidade de um arquivo não depende do nome nem da pasta (continua valendo depois de organizar)
  const idOf = (rel) => { const f = sizes.get(rel); return `${f.s}|${Math.round(f.m)}`; };
  const pairKey = (a, b) => [idOf(a), idOf(b)].sort().join('~');

  async function sampleHash(rel) {
    const f = sizes.get(rel); const key = `h|${rel}|${idOf(rel)}`;
    if (fpDb[key]) return fpDb[key];
    const h = crypto.createHash('sha256'); const fh = await fsp.open(absOf(rel), 'r');
    try {
      const PART = 128 * 1024; const N = 16;
      if (f.s <= PART * N) h.update(await fh.readFile());
      else {
        const buf = Buffer.alloc(PART);
        for (let i = 0; i < N; i++) {
          const { bytesRead } = await fh.read(buf, 0, PART, Math.floor(((f.s - PART) * i) / (N - 1)));
          h.update(buf.subarray(0, bytesRead));
        }
      }
    } finally { await fh.close(); }
    fpDirty = true;
    return (fpDb[key] = h.digest('hex'));
  }
  // impressão visual: um resumo de 64 bits (mais claro/mais escuro que o vizinho) de cada miniatura
  const TW = 64; const TH = 36; const MAX_TILES = 120;
  async function visualPrint(rel, info) {
    const key = `v|${rel}|${idOf(rel)}`;
    if (fpDb[key]) return unpack(fpDb[key]);
    const sb = await S.storyboard(absOf(rel), { bg: true });
    if (!sb || !sb.ready) return null;
    const { dir } = await S.storyboardInfo(absOf(rel));
    const count = Math.min(sb.count, sb.sheets * sb.cols * sb.rows);
    const step = Math.max(1, Math.ceil(count / MAX_TILES)); const hashes = [];
    // só a parte da miniatura com imagem (vídeo em pé fica com faixas pretas dos lados)
    const ar = info.video && info.video.width && info.video.height ? info.video.width / info.video.height : 16 / 9;
    const w = Math.min(TW, TH * ar); const h = Math.min(TH, TW / ar);
    const x0 = (TW - w) / 2; const y0 = (TH - h) / 2;
    const W = TW * sb.cols;
    for (let s = 0; s < sb.sheets; s++) {
      const raw = await S.run(S.FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-i', path.join(dir, `sb_${s + 1}.jpg`),
        '-vf', `scale=${W}:${TH * sb.rows}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { timeout: 30000, bg: true });
      if (raw.length < W * TH * sb.rows) continue;
      for (let i = 0; i < sb.cols * sb.rows; i++) {
        const n = s * sb.cols * sb.rows + i; if (n >= count || n % step) continue;
        hashes.push(tileHash(raw, W, (i % sb.cols) * TW + x0, Math.floor(i / sb.cols) * TH + y0, w, h));
      }
    }
    const v = { iv: sb.interval * step, h: hashes };
    fpDb[key] = pack(v); fpDirty = true;
    return v;
  }
  function tileHash(raw, W, x0, y0, w, h) {
    const g = new Float64Array(72); let sum = 0; let sq = 0;
    for (let r = 0; r < 8; r++) {
      for (let c = 0; c < 9; c++) {
        const xa = Math.floor(x0 + (c * w) / 9); const xb = Math.max(xa + 1, Math.floor(x0 + ((c + 1) * w) / 9));
        const ya = Math.floor(y0 + (r * h) / 8); const yb = Math.max(ya + 1, Math.floor(y0 + ((r + 1) * h) / 8));
        let a = 0; for (let y = ya; y < yb; y++) for (let x = xa; x < xb; x++) a += raw[y * W + x];
        a /= (xb - xa) * (yb - ya); g[r * 9 + c] = a; sum += a; sq += a * a;
      }
    }
    // quadro liso (preto, branco, abertura): não serve para comparar
    if (Math.sqrt(Math.max(0, sq / 72 - (sum / 72) ** 2)) < 5) return null;
    let hi = 0; let lo = 0;
    for (let r = 0; r < 8; r++) for (let c = 0; c < 8; c++) {
      const bit = g[r * 9 + c + 1] > g[r * 9 + c] ? 1 : 0; const k = r * 8 + c;
      if (k < 32) hi |= bit << k; else lo |= bit << (k - 32);
    }
    return [hi >>> 0, lo >>> 0, sum / 72];
  }
  const pack = (v) => { const b = Buffer.alloc(4 + v.h.length * 9); b.writeFloatLE(v.iv, 0); v.h.forEach((x, i) => { if (!x) return; b.writeUInt32LE(x[0], 4 + i * 9); b.writeUInt32LE(x[1], 8 + i * 9); b[12 + i * 9] = Math.max(1, Math.min(255, Math.round(x[2]))); }); return b.toString('base64'); };
  const unpack = (s) => { const b = Buffer.from(s, 'base64'); const h = []; for (let o = 4; o < b.length; o += 9) h.push(b[o + 8] ? [b.readUInt32LE(o), b.readUInt32LE(o + 4), b[o + 8]] : null); return { iv: b.readFloatLE(0), h }; };
  const bits = (x) => { x -= (x >>> 1) & 0x55555555; x = (x & 0x33333333) + ((x >>> 2) & 0x33333333); return (((x + (x >>> 4)) & 0x0f0f0f0f) * 0x01010101) >>> 24; };
  // fração dos momentos em que as duas imagens batem (aceita o quadro vizinho: cada arquivo tem seus quadros-chave)
  function likeness(A, B) {
    let ok = 0; let n = 0;
    for (let i = 0; i < A.h.length; i++) {
      const a = A.h[i]; if (!a) continue;
      const j0 = Math.round((i * A.iv) / B.iv); let best = 99;
      for (let j = j0 - 1; j <= j0 + 1; j++) { const b = B.h[j]; if (b) best = Math.min(best, bits((a[0] ^ b[0]) >>> 0) + bits((a[1] ^ b[1]) >>> 0)); }
      if (best === 99) continue;
      n++; if (best <= 14) ok++;
    }
    return { score: n ? ok / n : 0, n };
  }
  // confirmação: 12 quadros exatos, nos mesmos instantes dos dois vídeos (o intervalo vem de degraus de duração,
  // para servir a todos os vídeos de duração parecida sem ler de novo)
  const FW = 48; const FH = 27; const FN = 12; const STEP = Math.log(1.25);
  const gridOf = (d) => Math.floor(Math.log(d) / STEP);
  async function motionPrint(rel, k) {
    const key = `m${k}|${rel}|${idOf(rel)}`;
    if (fpDb[key] == null) {
      const q = 1.25 ** k / FN; const out = Buffer.alloc(FW * FH * FN);
      for (let i = 0; i < FN; i++) {
        const raw = await S.run(S.FFMPEG, ['-hide_banner', '-loglevel', 'error', '-nostdin', '-ss', ((i + 0.5) * q).toFixed(3), '-i', absOf(rel), '-map', '0:v:0', '-frames:v', '1',
          '-vf', `scale=${FW}:${FH}:flags=area,format=gray`, '-f', 'rawvideo', 'pipe:1'], { timeout: 60000, bg: true });
        if (raw.length < FW * FH) throw new Error('sem quadro');
        raw.copy(out, i * FW * FH, 0, FW * FH);
      }
      fpDb[key] = zlib.deflateSync(out).toString('base64'); fpDirty = true;
    }
    const b = zlib.inflateSync(Buffer.from(fpDb[key], 'base64')); const N = FW * FH;
    // cada quadro menos a média dos quadros = só o que se mexeu
    const mean = new Float64Array(N); for (let i = 0; i < b.length; i++) mean[i % N] += b[i] / FN;
    return Array.from({ length: FN }, (_, f) => { const v = new Float32Array(N); let m = 0; for (let i = 0; i < N; i++) { v[i] = b[f * N + i] - mean[i]; m += v[i]; } m /= N; let e = 0; for (let i = 0; i < N; i++) { v[i] -= m; e += v[i] * v[i]; } return { v, e: Math.sqrt(e) }; });
  }
  function sameMotion(A, B) {
    const r = [];
    for (let f = 0; f < FN; f++) {
      const a = A[f]; const b = B[f]; const min = 1.2 * Math.sqrt(FW * FH);
      if (a.e < min || b.e < min) continue; // nada se mexeu neste quadro
      let s = 0; for (let i = 0; i < a.v.length; i++) s += a.v[i] * b.v[i];
      r.push(s / (a.e * b.e));
    }
    r.sort((x, y) => x - y);
    return { n: r.length, mid: r.length ? r[r.length >> 1] : 0, low: r.length ? r[r.length >> 2] : 0 };
  }

  async function dupScan() {
    if (dup.running) return;
    Object.assign(dup, { running: true, stage: 'Lendo os arquivos', done: 0, total: 0, stop: false, error: '' });
    const stopped = () => { if (dup.stop) throw new Error('parado'); };
    const quiet = async () => { stopped(); while (S.watching() && !dup.stop) await new Promise((r) => setTimeout(r, 3000)); stopped(); };
    try {
      await loadDup();
      if (!fpDb) fpDb = await loadJSON(FP_FILE, {});
      await startScan(true); stopped();
      if (scanErr) throw new Error(scanErr);
      const ignored = new Set(dupDb.ignored); const groups = [];
      // --- cópias idênticas
      const bySize = new Map();
      for (const [rel, f] of sizes) { if (!MEDIA.has(f.t) || !f.s) continue; const l = bySize.get(f.s); if (l) l.push(rel); else bySize.set(f.s, [rel]); }
      const same = [...bySize.values()].filter((l) => l.length > 1);
      dup.stage = 'Procurando cópias idênticas'; dup.total = same.reduce((a, l) => a + l.length, 0); dup.done = 0;
      const twin = new Set(); // cópias que já estão num grupo (só a primeira segue para a comparação de imagens)
      for (const list of same) {
        const byHash = new Map();
        for (const rel of list) {
          await quiet();
          try { const h = await sampleHash(rel); if (byHash.has(h)) byHash.get(h).push(rel); else byHash.set(h, [rel]); } catch { /* sumiu ou não deu para ler */ }
          dup.done++;
        }
        for (const l0 of byHash.values()) {
          const seen = new Set(); // dois nomes para a mesma cópia no disco: apagar um não libera espaço
          const l = l0.filter((r) => { const i = sizes.get(r).ino; if (!i) return true; if (seen.has(i)) return false; seen.add(i); return true; });
          if (l.length < 2) continue;
          l.slice(1).forEach((r) => twin.add(r));
          groups.push({ kind: 'igual', paths: l });
        }
      }
      // --- mesmo vídeo em outra qualidade
      const vids = [...sizes].filter(([r, f]) => f.t === 'video' && f.s && !twin.has(r)).map(([r]) => r);
      dup.stage = 'Lendo a duração dos vídeos'; dup.total = vids.length; dup.done = 0;
      const meta = []; const ppl = await tagReader('people');
      for (let i = 0; i < vids.length; i += 4) {
        await quiet();
        await Promise.all(vids.slice(i, i + 4).map(async (rel) => { try { const info = await S.probe(absOf(rel)); if (info.video && info.duration >= 3) meta.push({ rel, d: info.duration, info, who: ppl.of(rel) }); } catch { /* defeito */ } dup.done++; }));
      }
      meta.sort((a, b) => a.d - b.d);
      const near = (a, b) => Math.abs(a.d - b.d) <= Math.min(2, Math.max(0.6, a.d * 0.004));
      const cand = meta.filter((m, i) => (i && near(meta[i - 1], m)) || (i + 1 < meta.length && near(m, meta[i + 1])));
      dup.stage = 'Comparando as imagens'; dup.total = cand.length; dup.done = 0;
      for (const m of cand) {
        await quiet();
        try { m.fp = await visualPrint(m.rel, m.info); } catch { m.fp = null; }
        if (++dup.done % 50 === 0) await saveFp();
      }
      const up = new Map(); const find = (x) => { while (up.has(x)) x = up.get(x); return x; };
      let ops = 0;
      for (let i = 0; i < cand.length; i++) {
        const a = cand[i];
        for (let j = i + 1; j < cand.length && near(a, cand[j]); j++) {
          const b = cand[j]; if (find(a.rel) === find(b.rel)) continue;
          if (++ops % 2000 === 0) { await breathe(); stopped(); }
          const ra = a.info.video.width / a.info.video.height; const rb = b.info.video.width / b.info.video.height;
          if (Math.abs(ra / rb - 1) > 0.05 || ignored.has(pairKey(a.rel, b.rel))) continue;
          // pessoas marcadas também contam: se são outras, só vale com a imagem praticamente idêntica (e, sem
          // miniaturas que confirmem, nem compara: poupa a leitura dos dois vídeos)
          const other = a.who.length && b.who.length && !a.who.some((x) => b.who.includes(x));
          // peneira: vídeos curtos (ou sem miniaturas) têm pouco para decidir, então vão direto para a confirmação
          const l = a.fp && b.fp ? likeness(a.fp, b.fp) : { n: 0, score: 0 }; const l2 = a.fp && b.fp ? likeness(b.fp, a.fp) : l;
          if (Math.min(l.n, l2.n) >= 15 && Math.max(l.score, l2.score) < 0.35) continue;
          if (other && (Math.min(l.n, l2.n) < 5 || Math.max(l.score, l2.score) < 0.7)) continue;
          const k = Math.min(gridOf(a.d), gridOf(b.d));
          try {
            await quiet();
            if (a.bad || b.bad) continue;
            const pa = await motionPrint(a.rel, k).catch(() => { a.bad = true; }); if (!pa) break;
            const pb = await motionPrint(b.rel, k).catch(() => { b.bad = true; }); if (!pb) continue;
            const m = sameMotion(pa, pb);
            if (process.env.DUP_DEBUG) console.log('[dup]', base(a.rel), '×', base(b.rel), l.score.toFixed(2), l.n, m);
            if (other ? m.n >= 8 && m.mid >= 0.95 && m.low >= 0.9 : m.n >= 4 && m.mid >= 0.8 && m.low >= 0.6) up.set(find(b.rel), find(a.rel));
          } catch (e) { if (e.message === 'parado') throw e; }
        }
      }
      const sim = new Map();
      for (const m of cand) { const r = find(m.rel); if (!sim.has(r)) sim.set(r, []); sim.get(r).push(m.rel); }
      for (const paths of sim.values()) if (paths.length > 1) groups.push({ kind: 'parecido', paths });
      dupDb.groups = groups.filter((g) => g.kind !== 'igual' || !g.paths.slice(1).every((p) => ignored.has(pairKey(g.paths[0], p) + '#')));
      dupDb.at = Date.now();
      await saveDup();
    } catch (e) { if (e.message !== 'parado') { dup.error = e.message; console.warn('[duplicatas]', e.message); } } finally {
      await saveFp().catch(() => {});
      dup.running = false; dup.stage = '';
    }
  }
  async function saveFp() {
    if (!fpDirty) return; fpDirty = false;
    // só guarda o que ainda existe
    for (const k of Object.keys(fpDb)) { const [, ...r] = k.split('|'); const rel = r.slice(0, -2).join('|'); if (!sizes.has(rel)) delete fpDb[k]; }
    await saveJSON(FP_FILE, fpDb);
  }
  async function dupGroups(max = Infinity, tag = '') {
    const db = await loadDup(); const favs = new Set((await S.loadFavorites()).map((f) => f.path)); const out = [];
    const st = new Map();
    const all = [...new Set(db.groups.flatMap((g) => g.paths))];
    for (let i = 0; i < all.length; i += 64) {
      const ch = all.slice(i, i + 64); const r = await Promise.all(ch.map((p) => fsp.lstat(absOf(p)).catch(() => null)));
      ch.forEach((p, k) => { if (r[k] && r[k].isFile()) st.set(p, r[k]); });
    }
    // primeiro os que mais ocupam espaço
    const waste = (g) => { const s = g.paths.map((p) => (st.get(p) || { size: 0 }).size); return s.reduce((a, x) => a + x, 0) - Math.max(...s); };
    const n = new Map(); // em quantos grupos cada pessoa aparece (filtro da tela)
    const live = db.groups.filter((g) => g.paths.filter((p) => st.has(p)).length > 1);
    for (const g of live) for (const x of new Set(g.paths.flatMap((p) => S.tagsOf(p) || []))) n.set(x, (n.get(x) || 0) + 1);
    out.people = [...n].map(([name, count]) => ({ name, count })).sort((a, b) => b.count - a.count || ptSort(a.name, b.name));
    const order = live.filter((g) => !tag || g.paths.some((p) => (S.tagsOf(p) || []).includes(tag))).filter((g) => g.paths.filter((p) => st.has(p)).length > 1).map((g) => [waste(g), g]).sort((a, b) => b[0] - a[0]);
    out.total = order.length; out.waste = order.reduce((a, x) => a + x[0], 0);
    out.equal = order.filter(([, g]) => g.kind === 'igual').reduce((a, [w, g]) => ({ groups: a.groups + 1, files: a.files + g.paths.filter((p) => st.has(p)).length - 1, size: a.size + w }), { groups: 0, files: 0, size: 0 });
    for (const [, g] of order.slice(0, max)) {
      const list = [];
      for (const p of g.paths) {
        const s = st.get(p); if (!s) continue;
        // cópias idênticas têm os mesmos dados: lê só a primeira
        let info = null;
        if (S.typeOf(p) === 'video' && max !== Infinity) { if (g.kind === 'igual' && list.length) info = list.info; else { try { info = await S.probe(absOf(p)); } catch { /* sem detalhes */ } } if (!list.length) list.info = info; }
        list.push({ path: p, name: base(p), type: S.typeOf(p), size: s.size, mtime: s.mtimeMs, tags: S.tagsOf(p), labels: S.labelsOf(p), views: S.viewsOf(p), fav: favs.has(p) || undefined,
          ...(info ? { duration: info.duration, codec: info.video ? info.video.codec : '', width: info.video ? info.video.width : 0, height: info.video ? info.video.height : 0 } : {}) });
      }
      if (list.length < 2) continue;
      // sugestão do que fica: maior resolução, depois o maior arquivo (menos comprimido); entre cópias idênticas,
      // o que já está marcado, assistido ou favorito e, por fim, o mais antigo
      const worth = (x) => ((x.tags || []).length + (x.labels || []).length) * 4 + (x.fav ? 6 : 0) + Math.min(3, (x.views && x.views.n) || 0);
      list.sort((a, b) => ((b.width || 0) * (b.height || 0) - (a.width || 0) * (a.height || 0)) || b.size - a.size || worth(b) - worth(a) || a.mtime - b.mtime || a.path.length - b.path.length);
      const who = list.map((x) => x.tags || []); const both = who.filter((x) => x.length);
      out.push({ kind: g.kind, who: both.length < 2 ? '' : both.every((x) => x.some((t) => both[0].includes(t))) ? 'same' : 'other', items: list, waste: list.slice(1).reduce((a, x) => a + x.size, 0) });
    }
    return out;
  }
  const dupStatus = () => ({ running: dup.running, stage: dup.stage, done: dup.done, total: dup.total, error: dup.error, waiting: dup.running && S.watching() });
  async function dups(tag = '') {
    const db = await loadDup();
    if (dup.running) return { ...dupStatus(), at: db.at, groups: [] };
    const groups = await dupGroups(200, tag);
    return { ...dupStatus(), at: db.at, tag, people: groups.people, groups, more: groups.total - groups.length, waste: groups.waste, ignored: db.ignored.length, equal: groups.equal };
  }
  async function dupAction(action, b) {
    const db = await loadDup();
    if (action === 'scan') { dupScan(); return { ...dupStatus(), ok: true }; }
    if (action === 'stop') { dup.stop = true; return { ok: true }; }
    if (dup.running) throw new HttpError(409, 'Espere a busca terminar');
    if (action === 'forget-ignored') { db.ignored = []; await saveDup(); return { ok: true }; }
    if (action === 'ignore') {
      const g = db.groups.find((x) => (b.paths || []).length > 1 && b.paths.every((p) => x.paths.includes(p)));
      if (!g) throw new HttpError(404, 'Grupo não encontrado: procure de novo');
      if (!sizes.size) await startScan();
      const l = g.paths.filter((p) => sizes.has(p)); const set = new Set(db.ignored);
      for (let i = 0; i < l.length; i++) for (let j = i + 1; j < l.length; j++) set.add(pairKey(l[i], l[j]) + (g.kind === 'igual' ? '#' : ''));
      db.ignored = [...set]; db.groups = db.groups.filter((x) => x !== g);
      await saveDup(); return dups();
    }
    if (action === 'resolve') {
      let list = b.items || [];
      // "todas as cópias idênticas": o servidor escolhe, com a mesma sugestão mostrada na tela
      if (b.allEqual) list = (await dupGroups(Infinity, String(b.tag || ''))).filter((g) => g.kind === 'igual').map((g) => ({ keep: g.items[0].path, remove: g.items.slice(1).map((x) => x.path) }));
      const del = []; const errors = []; const heirs = [];
      for (const it of list) {
        const g = db.groups.find((x) => x.paths.includes(it.keep));
        const remove = [...new Set(it.remove || [])].filter((p) => p !== it.keep);
        if (!g || !remove.length || !remove.every((p) => g.paths.includes(p))) { errors.push('Grupo não encontrado: procure de novo'); continue; }
        // o que fica precisa existir de verdade (e não ser um atalho) antes de apagar qualquer outro
        const ks = await fsp.lstat(absOf(it.keep)).catch(() => null);
        if (!ks || !ks.isFile()) { errors.push(`${base(it.keep)}: não existe mais`); continue; }
        for (const p of remove) { if (await fsp.lstat(absOf(p)).then((s) => s.isFile(), () => false)) { del.push(p); heirs.push([p, it.keep]); } }
      }
      if (!del.length) { if (errors.length) throw new HttpError(404, errors[0]); return dups(String(b.tag || '')); }
      await inherit(heirs);
      const size = (await Promise.all(del.map((p) => statSafe(absOf(p))))).reduce((a, s) => a + (s ? s.size : 0), 0);
      const r = await S.fsAction('delete', { paths: del });
      let links = 0;
      if (b.shortcut) {
        const gone = new Set(r.deleted);
        for (const [p, keep] of heirs) {
          if (!gone.has(p) || parentRel(p) === parentRel(keep) || (await S.mountRoot(absOf(p))) !== (await S.mountRoot(absOf(keep)))) continue;
          try { await S.writeLink(absOf(keep), absOf(p.slice(0, p.length - path.extname(p).length) + path.extname(keep))); links++; } catch { /* disco sem atalhos */ }
        }
      }
      for (const p of r.deleted) sizes.delete(p);
      S.refresh([]);
      return { ...(await dups(String(b.tag || ''))), deleted: r.deleted.length, freed: size, links, errors: [...errors, ...r.errors] };
    }
    throw new HttpError(404, 'Ação desconhecida');
  }
  // o vídeo que fica herda pessoas, tags, visualizações, favorito e atalhos dos que saem
  async function inherit(heirs) {
    const db = await S.loadTags(); const ldb = await S.loadLabels(); const vdb = await S.loadViews(); const favs = await S.loadFavorites();
    let ct = false; let cl = false; let cv = false; let cf = false;
    for (const [from, to] of heirs) {
      for (const [d, set] of [[db, () => { ct = true; }], [ldb, () => { cl = true; }]]) {
        const add = (d.items[from] || []).filter((t) => !(d.items[to] || []).includes(t));
        if (add.length) { d.items[to] = [...(d.items[to] || []), ...add].sort(ptSort); set(); }
      }
      const v = vdb[from];
      if (v) { const k = vdb[to] || { n: 0, first: v.first, last: 0 }; vdb[to] = { ...k, n: k.n + v.n, first: Math.min(k.first || v.first, v.first || k.first), last: Math.max(k.last || 0, v.last || 0) }; cv = true; }
      const f = favs.find((x) => x.path === from);
      if (f && !favs.some((x) => x.path === to)) { favs.push({ ...f, path: to }); cf = true; }
      for (const [l, t] of [...linkMap]) if (t === from && l !== to) await S.writeLink(absOf(to), absOf(l)).catch(() => {});
    }
    if (ct) await S.saveTags(); if (cl) await S.saveLabels(); if (cv) await S.saveViews(true); if (cf) await S.saveFavorites();
  }

  // ===================================================================== organizar em pastas
  // Cada vídeo com pessoa marcada vai para "<pasta escolhida>/<Pessoa>/". Com mais de uma pessoa, o vídeo fica na
  // pasta de uma delas e as outras ganham um atalho. Primeiro a prévia (nada muda), depois a mudança em lotes, com
  // tudo anotado em organize.json: dá para desfazer, e se o NAS desligar no meio nada se perde.
  const ORG_FILE = path.join(DATA_DIR, 'organize.json');
  let orgDb = null; // { cfg, runs: [{ id, at, base, status, moves: [[de, para]], links: [[atalho, vídeo]], unlinked, dirs, undoneAt }] }
  let plan = null;  // última prévia (fica na memória)
  const org = { running: false, what: '', done: 0, total: 0, stop: false, error: '', result: null };
  async function loadOrg() {
    if (!orgDb) { orgDb = await loadJSON(ORG_FILE, null); if (!orgDb || !Array.isArray(orgDb.runs)) orgDb = { cfg: null, runs: [] }; }
    return orgDb;
  }
  const saveOrg = () => saveJSON(ORG_FILE, orgDb);
  // nome de pessoa → nome de pasta que o Windows também aceita
  const RESERVED = /^(con|prn|aux|nul|com\d|lpt\d)$/i;
  function dirName(person) {
    let n = person.replace(/[<>:"/\\|?*\x00-\x1f]/g, ' ').replace(/\s+/g, ' ').trim().replace(/^\.+/, '').replace(/[. ]+$/, '');
    if (!n) n = 'Pessoa'; if (RESERVED.test(n)) n += '_';
    return n;
  }
  const low = (s) => s.normalize('NFC').toLowerCase();

  // Pastas que JÁ são de uma pessoa, em qualquer lugar da biblioteca: o nome da pasta é o da pessoa ou um apelido
  // ("Ana Souza", "ana.souza", "Souza, Ana", "Ana Souza (videos)"), ou de várias ("Ana e Bia").
  const FILLER = new Set('video videos foto fotos filme filmes pasta hd fullhd 4k colecao completo completos novo novos arquivos pack packs diversos outros'.split(' '));
  const core = (name) => tagKey(name.replace(/[([{][^)\]}]*[)\]}]/g, ' ')).split(' ').filter((w) => w && !FILLER.has(w) && !/^\d+$/.test(w));
  const personName = (dir) => cleanTagName(base(dir).replace(/[([{][^)\]}]*[)\]}]/g, ' ').replace(/[._]+/g, ' ').trim() || base(dir));
  function nameResolver(db) {
    const keys = new Map(); const sorted = new Map();
    const add = (n, tag) => { const k = tagKey(n); if (!k) return; if (!keys.has(k)) keys.set(k, tag); const w = k.split(' '); if (w.length > 1) { const s = w.sort().join(' '); if (!sorted.has(s)) sorted.set(s, tag); } };
    for (const n of Object.keys(db.tags)) add(n, n);
    for (const [n, v] of Object.entries(db.tags)) for (const a of v.aliases || []) add(a, n);
    const one = (n) => { const k = tagKey(n); const c = core(n); return keys.get(k) || sorted.get(k.split(' ').sort().join(' ')) || keys.get(c.join(' ')) || (c.length > 1 && sorted.get(c.sort().join(' '))) || null; };
    return (n) => {
      const p = one(n); if (p) return [p];
      const parts = n.split(/\s+(?:e|and|x|com|with|feat\.?|ft\.?)\s+|\s*[&,+]\s*/i).filter(Boolean); if (parts.length < 2) return null;
      const l = parts.map(one); return l.every(Boolean) ? [...new Set(l)] : null;
    };
  }
  // dirs: pasta -> [pessoas]; whoIn(caminho): a pasta de pessoa mais próxima acima dele; livesWith: já está numa pasta dela
  async function folderReader(db, cfg, baseRel, byDir) {
    const all = (await S.freshIndex()).filter((it) => it.d).map((it) => it.p);
    const off = new Set(cfg.off); const neu = new Set(cfg.neu); const resolve = nameResolver(db); const dirs = new Map();
    for (const d of all) {
      if (baseRel && underRel(baseRel, d)) continue; // a própria pasta escolhida (ou uma acima dela)
      const child = baseRel && parentRel(d) === baseRel && byDir ? byDir.get(low(base(d))) : null;
      if (child) { dirs.set(d, [child]); continue; }
      if (cfg.existing === false || off.has(d)) continue;
      const p = resolve(base(d)) || (neu.has(d) ? [findTag(db, personName(d)) || personName(d)] : null);
      if (p) dirs.set(d, p);
    }
    const memo = new Map();
    const up = (d) => { if (!d) return null; if (!memo.has(d)) memo.set(d, dirs.has(d) ? { dir: d, people: dirs.get(d) } : up(parentRel(d))); return memo.get(d); };
    const livesWith = (rel, t) => { for (let w = up(parentRel(rel)); w; w = up(parentRel(w.dir))) if (w.people.length === 1 && w.people[0] === t) return true; return false; };
    return { all, dirs, whoIn: (rel) => up(parentRel(rel)), livesWith };
  }
  // o que mostrar antes da prévia: pastas reconhecidas, pastas vizinhas que talvez sejam de pessoas e a sugestão de onde organizar
  async function detect(cfg) {
    if (!scannedAt || Date.now() - scannedAt > 60000) await startScan();
    if (scanErr) throw new HttpError(500, scanErr);
    const ppl = await tagReader('people'); const labels = await S.loadLabels();
    let baseRel = relOf(resolveSafe(cfg.base || ''));
    const fr = await folderReader(ppl.db, { existing: true, off: [], neu: [] }, baseRel);
    const byParent = new Map();
    for (const [d, p] of fr.dirs) if (p.length === 1 && parentRel(d)) byParent.set(parentRel(d), (byParent.get(parentRel(d)) || 0) + 1);
    const suggest = ([...byParent].sort((a, b) => b[1] - a[1] || a[0].length - b[0].length)[0] || [''])[0];
    const parents = new Set([...byParent].filter(([, n]) => n > 1).map(([d]) => d)); if (baseRel || suggest) parents.add(baseRel || suggest);
    const holds = new Set(); for (const d of [...fr.dirs.keys(), ...(baseRel ? [baseRel + '/x'] : [])]) for (let x = parentRel(d); x; x = parentRel(x)) holds.add(x);
    const lk = new Set(Object.keys(labels.tags).map(tagKey)); const maybe = new Map();
    for (const d of fr.all) if (parents.has(parentRel(d)) && !fr.dirs.has(d) && !holds.has(d) && base(d).length <= 40 && core(base(d)).join('').length > 1 && !lk.has(tagKey(base(d)))) maybe.set(d, 0);
    const known = new Map([...fr.dirs].map(([d, p]) => [d, { path: d, people: p, files: 0, unmarked: 0 }]));
    for (const [rel, f] of sizes) {
      if (!MEDIA.has(f.t)) continue;
      const w = fr.whoIn(rel);
      if (w) { const k = known.get(w.dir); k.files++; const l = ppl.of(rel); if (!w.people.every((t) => l.includes(t))) k.unmarked++; continue; }
      if (maybe.size) for (let d = parentRel(rel); d; d = parentRel(d)) if (maybe.has(d)) { maybe.set(d, maybe.get(d) + 1); break; }
    }
    const byPath = (a, b) => ptSort(a.path, b.path);
    return { suggest, known: [...known.values()].sort(byPath), maybe: [...maybe].filter(([, n]) => n).map(([d, n]) => ({ path: d, name: personName(d), files: n })).sort(byPath).slice(0, 500) };
  }

  async function makePlan(cfg) {
    const baseRel = relOf(resolveSafe(cfg.base || ''));
    if (!baseRel) throw new HttpError(400, 'Escolha onde ficarão as pastas das pessoas');
    const bs = await statSafe(absOf(baseRel));
    if (!bs || !bs.isDirectory()) throw new HttpError(400, 'A pasta escolhida não existe mais');
    try { await fsp.access(absOf(baseRel), fs.constants.W_OK); } catch (e) { throw S.fsError(e); }
    const scope = relOf(resolveSafe(cfg.scope || ''));
    const skip = new Set(cfg.skip || []); const rule = cfg.rule === 'fav' ? 'fav' : 'mais'; const shortcuts = cfg.shortcuts !== false;
    await startScan(true); if (scanErr) throw new HttpError(500, scanErr);
    const ppl = await tagReader('people');
    const baseMount = await S.mountRoot(path.join(absOf(baseRel), 'x'));
    const mounts = new Map();
    const mountOf = async (dir) => { if (!mounts.has(dir)) mounts.set(dir, await S.mountRoot(path.join(absOf(dir), 'x'))); return mounts.get(dir); };
    // cada disco aceita atalhos? (exFAT, por exemplo, não). `dir` existe
    const linkOk = new Map();
    const linkable = async (dir) => {
      const m = await mountOf(dir); if (linkOk.has(m)) return linkOk.get(m);
      const probeLink = path.join(absOf(dir), `.zv-lnk-${crypto.randomBytes(4).toString('hex')}`); let ok = true;
      try { await fsp.symlink('teste', probeLink); } catch { ok = false; } finally { await fsp.rm(probeLink, { force: true }).catch(() => {}); }
      linkOk.set(m, ok); return ok;
    };
    let canLink = await linkable(baseRel);

    // pastas das pessoas (duas pessoas não dividem a mesma pasta)
    const folders = new Map(); const usedDir = new Set();
    const neu = cfg.existing === false ? [] : cfg.neu.map((d) => findTag(ppl.db, personName(d)) || personName(d));
    const persons = [...new Set([...Object.keys(ppl.db.tags), ...neu])].sort(ptSort);
    for (const p of persons) { let d = dirName(p); let i = 2; while (usedDir.has(low(d))) d = `${dirName(p)} (${i++})`; usedDir.add(low(d)); folders.set(p, d); }
    const byDir = new Map([...folders].map(([p, d]) => [low(d), p]));
    // pasta já existente com outra grafia de maiúsculas: usa a que existe
    try { for (const n of await fsp.readdir(absOf(baseRel))) { const p = byDir.get(low(n)); if (p) folders.set(p, n); } } catch { /* vazia */ }
    const fr = await folderReader(ppl.db, cfg, baseRel, byDir);
    // o que uma organização anterior já arrumou: se a pessoa foi desmarcada depois, a pasta não a marca de novo
    const handled = new Set(orgDb.runs.filter((r) => !r.undoneAt).flatMap((r) => [...r.moves.map((m) => m[1]), ...(r.marks || []).map((m) => m[0])]));
    const total = new Map(); const files = []; const inDir = new Map();
    for (const [rel, f] of sizes) {
      if (!MEDIA.has(f.t)) continue;
      const own = ppl.of(rel).filter((t) => ppl.db.tags[t]);
      // vídeo já separado numa pasta de pessoa conta como dela, mesmo sem estar marcado
      const w = fr.whoIn(rel); const miss = w && !handled.has(rel) ? w.people.filter((t) => !own.includes(t) && !skip.has(t)) : [];
      const l = miss.length ? [...own, ...miss] : own;
      for (const t of l) total.set(t, (total.get(t) || 0) + 1);
      if (w) inDir.set(w.dir, (inDir.get(w.dir) || 0) + 1);
      files.push([rel, l, miss, w]);
    }
    // a pasta de cada pessoa em cada disco: a que já existe (dentro da escolhida, ou a mais cheia); senão, uma nova na escolhida
    const homes = new Map();
    for (const [d, p] of fr.dirs) {
      if (p.length !== 1) continue;
      const k = `${p[0]}|${await mountOf(d)}`; const score = (parentRel(d) === baseRel ? 1e12 : 0) + (inDir.get(d) || 0); const h = homes.get(k);
      if (!h || score > h.score) homes.set(k, { d, score });
    }
    const homeOf = (t, mount) => { const h = homes.get(`${t}|${mount}`); return h ? h.d : mount === baseMount ? `${baseRel}/${folders.get(t)}` : null; };
    const fav = (t) => ((ppl.db.tags[t] || {}).fav ? 1 : 0);
    const rank = (a, b) => (rule === 'fav' ? fav(b) - fav(a) : 0) || total.get(b) - total.get(a) || ptSort(a, b);
    const drop = [];
    // nomes já usados em cada pasta de destino (sem diferenciar maiúsculas: Windows)
    const names = new Map();
    const taken = async (dir) => {
      if (!names.has(dir)) {
        const set = new Set(); let l = []; try { l = await fsp.readdir(absOf(dir), { withFileTypes: true }); } catch { /* ainda não existe */ }
        for (const d of l) {
          // atalho quebrado (o vídeo sumiu por fora do app): é retirado
          if (d.isSymbolicLink() && !(await exists(path.join(absOf(dir), d.name)))) drop.push([`${dir}/${d.name}`, null]); else set.add(low(d.name));
        }
        names.set(dir, set);
      }
      return names.get(dir);
    };
    const reserve = async (dir, name) => {
      const set = await taken(dir); const ext = path.extname(name); const b = name.slice(0, name.length - ext.length);
      let n = name; let i = 2; while (set.has(low(n))) n = `${b} (${i++})${ext}`;
      set.add(low(n)); return n;
    };
    const subsIn = new Map();
    for (const [rel, f] of sizes) if (f.t === 'subtitle') { const d = parentRel(rel); if (!subsIn.has(d)) subsIn.set(d, []); subsIn.get(d).push(rel); }
    const linksTo = new Map(); for (const [l, t] of linkMap) { if (!linksTo.has(t)) linksTo.set(t, []); linksTo.get(t).push(l); }

    const moves = []; const links = []; const extra = []; const marks = []; const per = new Map();
    const P = (t) => { let a = per.get(t); if (!a) per.set(t, a = { name: t, folder: homeOf(t, baseMount), moves: 0, size: 0, links: 0, stay: 0 }); return a; };
    const count = { otherDisk: 0, noPerson: 0, stay: 0, size: 0, subs: 0, kept: 0 };
    let k = 0;
    for (const [rel, all, miss, w] of files) {
      if (++k % 3000 === 0) await breathe();
      if (!rel.startsWith(baseRel + '/') && scope && !underRel(rel, scope)) continue;
      const l = all.filter((t) => !skip.has(t));
      if (!l.length) { if (!all.length) count.noPerson++; continue; }
      // pasta de alguém que ficou de fora: não se mexe no que está lá
      if (w && !handled.has(rel) && w.people.every((t) => skip.has(t))) continue;
      const mount = await mountOf(parentRel(rel));
      // já está na pasta de uma das pessoas dele: fica (organizar de novo não troca nada de lugar)
      const stay = w && w.people.some((t) => all.includes(t));
      const main = stay ? w.people.find((t) => all.includes(t)) : l.filter((t) => homeOf(t, mount)).sort(rank)[0];
      if (!main) { count.otherDisk++; continue; }
      let to = rel;
      if (stay) { P(main).stay++; count.stay++; if (parentRel(w.dir) !== baseRel) count.kept++; } else {
        const dir = homeOf(main, mount);
        to = `${dir}/${await reserve(dir, base(rel))}`;
        moves.push([rel, to]); P(main).moves++; P(main).size += sizes.get(rel).s; count.size += sizes.get(rel).s;
        const inh = ppl.inherited(rel).filter((t) => !(ppl.db.items[rel] || []).includes(t));
        if (inh.length) extra.push([to, inh]); // a pessoa estava marcada na pasta antiga: passa para o próprio vídeo
        // legendas do vídeo vão junto
        const stem = base(rel).slice(0, base(rel).length - path.extname(rel).length);
        for (const s of (S.typeOf(rel) === 'video' && subsIn.get(parentRel(rel))) || []) {
          const sn = base(s); const rest = sn.slice(stem.length);
          if (!norm(sn).startsWith(norm(stem)) || !/^[ ._-]/.test(rest)) continue;
          const stemTo = base(to).slice(0, base(to).length - path.extname(to).length);
          moves.push([s, `${dir}/${await reserve(dir, stemTo + rest)}`]); count.subs++;
        }
      }
      if (cfg.mark !== false && miss.length) marks.push([to, miss]);
      if (!shortcuts) continue;
      for (const t of l) {
        if (fr.livesWith(to, t) || (!stay && t === main)) continue;
        const dir = homeOf(t, mount); if (!dir) continue;
        if ((linksTo.get(rel) || []).some((x) => fr.livesWith(x, t))) continue;
        if (!(await linkable(parentRel(rel)))) { canLink = false; continue; }
        links.push([`${dir}/${await reserve(dir, base(to))}`, to]); P(t).links++;
      }
    }
    // atalhos antigos que não valem mais (a pessoa foi desmarcada, ou o vídeo agora mora nessa pasta).
    // Fora da pasta escolhida, só os que o próprio organizador criou
    const personOf = new Map(files); const finalOf = new Map(moves); const ours = new Set(orgDb.runs.flatMap((r) => r.links.map((x) => x[0])));
    for (const [l, t] of linkMap) {
      if (!personOf.has(t) || !(l.startsWith(baseRel + '/') || ours.has(l))) continue;
      const w = fr.whoIn(l); if (!w || w.people.length !== 1) continue; const who = w.people[0];
      if (!personOf.get(t).includes(who) || fr.livesWith(finalOf.get(t) || t, who) || parentRel(finalOf.get(t) || t) === parentRel(l)) drop.push([l, t]);
    }
    const movedTo = new Set(moves.map((m) => m[1])); const linksOf = new Map(); for (const [l, t] of links) { if (!linksOf.has(t)) linksOf.set(t, []); linksOf.get(t).push(l); }
    plan = { id: crypto.randomBytes(6).toString('hex'), at: Date.now(), base: baseRel, moves, links, extra, drop, marks, neu };
    const known = new Set([...fr.dirs.keys()]);
    return {
      id: plan.id, base: baseRel, scope, canLink, moves: moves.length - count.subs, subs: count.subs, links: links.length, drop: drop.length, ...{ stay: count.stay, otherDisk: count.otherDisk, noPerson: count.noPerson, size: count.size },
      kept: count.kept, marks: marks.length, folders: known.size, newPeople: neu.filter((n) => !ppl.db.tags[n]).length,
      markSample: marks.slice(0, 100).map(([p, l]) => ({ path: p, people: l })),
      people: [...per.values()].sort((a, b) => (b.moves + b.links) - (a.moves + a.links) || ptSort(a.name, b.name)),
      sample: [...moves.filter(([a]) => S.typeOf(a) !== 'subtitle').slice(0, 200).map(([from, to]) => ({ from, to, links: linksOf.get(to) || [] })),
        ...links.filter(([, t]) => !movedTo.has(t)).slice(0, 100).map(([l, t]) => ({ from: t, to: t, links: [l] }))].slice(0, 200),
    };
  }

  // apaga pastas de pessoa que ficaram vazias (só as que o organizador criou)
  async function rmEmpty(dirs) { for (const d of dirs) await fsp.rmdir(absOf(d)).catch(() => {}); }
  async function job(what, total, fn) {
    if (org.running) throw new HttpError(409, 'Já existe uma organização em andamento');
    Object.assign(org, { running: true, what, done: 0, total, stop: false, error: '', result: null });
    (async () => {
      try { org.result = await fn(); } catch (e) { org.error = e.message; console.warn('[organizar]', e.message); } finally {
        org.running = false; scannedAt = 0; S.refresh([]); S.freshIndex().catch(() => {});
      }
    })();
    return organizeStatus();
  }
  // move uma lista em lotes: anota, move, e só então atualiza tags/rostos/favoritos do lote
  async function moveBatch(pairs, errors) {
    const ok = [];
    for (const [a, b] of pairs) {
      try {
        const st = await fsp.lstat(absOf(a));
        if (!st.isFile()) throw new Error('não é um arquivo');
        if (await fsp.lstat(absOf(b)).then(() => true, () => false)) throw new Error('já existe um arquivo com esse nome no destino');
        await fsp.mkdir(path.dirname(absOf(b)), { recursive: true });
        await fsp.rename(absOf(a), absOf(b));
        ok.push([a, b]);
      } catch (e) { errors.push(`${base(a)}: ${e.code ? S.fsError(e).message : e.message}`); }
      org.done++;
    }
    if (ok.length) await S.relocate(ok);
    return ok;
  }
  async function applyPlan(id) {
    const db = await loadOrg();
    if (!plan || plan.id !== id || Date.now() - plan.at > 60 * 60000) throw new HttpError(409, 'A prévia ficou velha: veja a prévia de novo');
    const pl = plan;
    return job('organizar', pl.moves.length + pl.links.length + pl.drop.length + pl.marks.length, async () => {
      plan = null;
      const run = { id: pl.id, at: Date.now(), base: pl.base, status: 'fazendo', moves: [], links: [], unlinked: [], dirs: [], marks: [], people: [] };
      db.runs.push(run); if (db.runs.length > 10) db.runs.shift();
      const errors = [];
      for (const d of new Set([...pl.moves.map((m) => parentRel(m[1])), ...pl.links.map((l) => parentRel(l[0]))])) if (!(await exists(absOf(d)))) run.dirs.push(d);
      for (const [l, t] of pl.drop) { if (await S.isLink(absOf(l))) { await fsp.unlink(absOf(l)).catch(() => {}); linkMap.delete(l); if (t) run.unlinked.push([l, t]); } org.done++; }
      const extra = new Map(pl.extra); const doneTo = new Set();
      for (let i = 0; i < pl.moves.length && !org.stop; i += 50) {
        const part = pl.moves.slice(i, i + 50);
        const n0 = run.moves.length; run.moves.push(...part); await saveOrg(); // anotado antes de mexer
        const ok = await moveBatch(part, errors);
        run.moves.length = n0; run.moves.push(...ok);
        for (const [, b] of ok) { doneTo.add(b); if (extra.has(b)) await S.assignTags({ paths: [b], add: extra.get(b) }); }
      }
      const moved = new Set(pl.moves.map((m) => m[1])); const went = (p) => (moved.has(p) ? doneTo.has(p) : !org.stop);
      // marca a pessoa da pasta nos vídeos que ainda não tinham (em grupos com as mesmas pessoas)
      const byWho = new Map(); for (const [p, l] of pl.marks) { org.done++; if (!went(p)) continue; const k = JSON.stringify(l); if (!byWho.has(k)) byWho.set(k, []); byWho.get(k).push(p); }
      if (byWho.size) {
        const tags = (await S.loadTags()).tags; const fresh = pl.neu.filter((n) => !tags[n]);
        for (const [k, l] of byWho) run.marks.push(...l.map((p) => [p, JSON.parse(k)]));
        run.people = fresh; await saveOrg();
        for (const [k, l] of byWho) await S.assignTags({ paths: l, add: JSON.parse(k) });
        for (const n of fresh) if (tags[n]) tags[n].person = true;
        if (fresh.length) await S.saveTags();
      }
      for (const [l, t] of pl.links) {
        org.done++;
        if (!went(t)) continue; // o vídeo não foi: sem atalho para ele
        try { await fsp.mkdir(path.dirname(absOf(l)), { recursive: true }); await S.writeLink(absOf(t), absOf(l)); run.links.push([l, t]); } catch (e) { errors.push(`Atalho de ${base(t)}: ${e.message}`); }
      }
      run.status = 'feito'; run.end = Date.now(); await saveOrg();
      await rmEmpty(run.dirs);
      return { kind: 'organizar', moved: run.moves.length, links: run.links.length, marks: run.marks.length, stopped: org.stop, errors: errors.slice(0, 20), failed: errors.length };
    });
  }
  const lastRun = () => orgDb.runs.filter((r) => !r.undoneAt && (r.moves.length || r.links.length || r.unlinked.length || (r.marks || []).length)).pop();
  async function undo(id) {
    const db = await loadOrg(); const run = lastRun();
    if (!run || run.id !== id) throw new HttpError(409, 'Só dá para desfazer a última organização');
    return job('desfazer', run.moves.length + run.links.length, async () => {
      const errors = []; const back = [];
      for (const [l] of run.links) { org.done++; if (await S.isLink(absOf(l))) { await fsp.unlink(absOf(l)).catch(() => {}); linkMap.delete(l); } }
      const list = run.moves.slice().reverse(); const undone = new Set(run.undone || []);
      for (let i = 0; i < list.length && !org.stop; i += 50) {
        const part = list.slice(i, i + 50).filter((m) => !undone.has(m[1])).map(([a, b]) => [b, a]);
        const ok = await moveBatch(part, errors); back.push(...ok);
        for (const [b] of ok) undone.add(b);
        run.undone = [...undone]; await saveOrg();
      }
      for (const [l, t] of run.unlinked) { const a = back.find((x) => x[0] === t); const tgt = a ? a[1] : t; if (await exists(absOf(tgt))) await S.writeLink(absOf(tgt), absOf(l)).catch(() => {}); }
      if (!org.stop && (run.marks || []).length) {
        const src = new Map(run.moves.map(([a, b]) => [b, a])); const by = new Map();
        for (const [p, l] of run.marks) { const k = JSON.stringify(l); if (!by.has(k)) by.set(k, []); by.get(k).push(undone.has(p) ? src.get(p) : p); }
        for (const [k, l] of by) await S.assignTags({ paths: l, remove: JSON.parse(k) });
        // pessoas criadas só por causa das pastas saem, se ninguém mais as usou
        const db2 = await S.loadTags(); const used = new Set(Object.values(db2.items).flat());
        for (const n of run.people || []) if (db2.tags[n] && !used.has(n)) await S.editTag({ name: n, remove: true });
      }
      await rmEmpty(run.dirs);
      if (!org.stop) run.undoneAt = Date.now();
      await saveOrg();
      return { kind: 'desfazer', moved: back.length, stopped: org.stop, errors: errors.slice(0, 20), failed: errors.length };
    });
  }
  async function organizeStatus() {
    const db = await loadOrg(); const l = lastRun();
    return { running: org.running, what: org.what, done: org.done, total: org.total, error: org.error, result: org.result, cfg: db.cfg,
      last: l ? { id: l.id, at: l.at, base: l.base, moves: l.moves.length, links: l.links.length, marks: (l.marks || []).length } : null };
  }
  async function organizeAction(action, b) {
    const db = await loadOrg();
    if (action === 'stop') { org.stop = true; return { ok: true }; }
    if (org.running) throw new HttpError(409, 'Já existe uma organização em andamento');
    const list = (x) => (Array.isArray(x) ? x : []).map(String).slice(0, 5000);
    if (action === 'detect') return detect({ base: String(b.base || '') });
    if (action === 'plan') {
      db.cfg = { existing: b.existing !== false, mark: b.mark !== false, off: list(b.off), neu: list(b.neu), base: String(b.base || ''), scope: String(b.scope || ''), rule: b.rule === 'fav' ? 'fav' : 'mais', shortcuts: b.shortcuts !== false, skip: list(b.skip) };
      const r = await makePlan(db.cfg); await saveOrg(); return r;
    }
    if (action === 'apply') return applyPlan(String(b.id || ''));
    if (action === 'undo') return undo(String(b.id || ''));
    throw new HttpError(404, 'Ação desconhecida');
  }
  // mudanças de lugar desde `since`: o "continuar assistindo" fica em cada aparelho e acompanha os vídeos
  async function moves(since) {
    const db = await loadOrg(); const ev = [];
    for (const r of db.runs) {
      if (r.end && r.end > since) ev.push([r.end, r.moves]);
      if (r.undoneAt && r.undoneAt > since) ev.push([r.undoneAt, r.moves.filter((m) => (r.undone || []).includes(m[1])).map(([a, b]) => [b, a])]);
    }
    ev.sort((a, b) => a[0] - b[0]);
    return { at: Date.now(), steps: ev.map((e) => e[1]) };
  }

  // excluído pelo app: some das contas na hora
  function removed(rel) { for (const k of [...sizes.keys()]) if (underRel(k, rel)) sizes.delete(k); }

  // algo mudou de caminho (qualquer renomear/mover do app): os resultados guardados acompanham
  function relocated(map) {
    for (const [k, v] of [...sizes]) { const n = map(k); if (n !== null) { sizes.delete(k); sizes.set(n, v); } }
    if (fpDb) for (const k of Object.keys(fpDb)) { const m = /^([hv]|m-?\d+)\|(.*)\|(\d+\|-?\d+)$/.exec(k); const n = m && map(m[2]); if (n) { fpDb[`${m[1]}|${n}|${m[3]}`] = fpDb[k]; delete fpDb[k]; fpDirty = true; } }
    if (dupDb) { let c = false; for (const g of dupDb.groups) g.paths = g.paths.map((p) => { const n = map(p); if (n !== null) { c = true; return n; } return p; }); if (c) saveDup(); }
  }
  // ao ligar: se o NAS desligou no meio de uma organização, acerta tags e rostos do lote que ficou pela metade
  async function start() {
    const db = await loadOrg(); await loadDup();
    const run = db.runs.find((r) => r.status === 'fazendo'); if (!run) return;
    const done = [];
    for (const [a, b] of run.moves) if (!(await exists(absOf(a))) && await exists(absOf(b))) done.push([a, b]);
    await S.getIndex();
    if (done.length) await S.relocate(done);
    run.moves = done; run.status = 'interrompido'; run.end = Date.now(); await saveOrg();
    console.log(`[organizar] organização interrompida: ${done.length} arquivo(s) já movidos foram conferidos`);
  }

  return { space, folder, items, dups, dupAction, organizeStatus, organizeAction, moves, relocated, removed, start };
};
