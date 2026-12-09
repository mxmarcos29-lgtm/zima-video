'use strict';
// Funções usadas pelo servidor (server.js) e pela thread do reconhecimento facial (people.js).
const fs = require('fs');
const fsp = fs.promises;
const path = require('path');
const crypto = require('crypto');

const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();
const sha1 = (s) => crypto.createHash('sha1').update(s).digest('hex');
class HttpError extends Error { constructor(code, msg) { super(msg); this.code = code; } }

/** resolveSafe: caminho relativo (da URL) → absoluto, sempre dentro de root; relOf: o contrário. */
function pathHelpers(root) {
  function resolveSafe(rel) {
    rel = String(rel || '').replace(/\\/g, '/');
    const abs = path.resolve(root, '.' + path.posix.normalize('/' + rel));
    if (abs !== root && !abs.startsWith(root + path.sep)) throw new HttpError(403, 'Caminho inválido');
    return abs;
  }
  const relOf = (abs) => path.relative(root, abs).split(path.sep).join('/');
  return { resolveSafe, relOf };
}

// ---------------------------------------------------------------- JSON persistente (escrita atômica e em fila)
const jsonWrites = new Map();
function saveJSON(file, data) {
  const body = JSON.stringify(data, null, 1);
  const prev = jsonWrites.get(file) || Promise.resolve();
  const next = prev.then(async () => {
    await fsp.mkdir(path.dirname(file), { recursive: true });
    await fsp.writeFile(file + '.tmp', body);
    await fsp.rename(file + '.tmp', file);
  }).catch((e) => console.warn('[dados]', path.basename(file), e.message));
  jsonWrites.set(file, next);
  return next;
}
async function loadJSON(file, def) { try { return JSON.parse(await fsp.readFile(file, 'utf8')); } catch { return def; } }

// ---------------------------------------------------------------- nomes de tag
const TAG_COLORS = ['#7c5cff', '#ff5c7a', '#2bb673', '#ffb020', '#3ea6ff', '#ff7a2f', '#c05cff', '#14b8a6', '#e5484d', '#8d9eff'];
const ptCollator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const ptSort = (a, b) => ptCollator.compare(a, b);
function cleanTagName(n) {
  n = String(n || '').replace(/\s+/g, ' ').trim().slice(0, 40);
  if (!n) throw new HttpError(400, 'Nome de tag vazio');
  return n;
}
// chave para comparar nomes de tag: sem maiúsculas, acentos e pontuação ("Maria.Souza" = "maria souza")
const tagKey = (s) => norm(String(s || '')).replace(/[^a-z0-9]+/g, ' ').trim();
// tag já existente com o mesmo nome (ou apelido de pessoa) — evita criar duplicadas
function findTag(db, name) {
  if (db.tags[name]) return name;
  const k = tagKey(name); if (!k) return null;
  for (const t of Object.keys(db.tags)) if (tagKey(t) === k) return t;
  for (const [t, v] of Object.entries(db.tags)) if ((v.aliases || []).some((a) => tagKey(a) === k)) return t;
  return null;
}

// ---------------------------------------------------------------- nomes de pessoa nos arquivos
const normName = (s) => ` ${norm(String(s)).replace(/\.[a-z0-9]{2,4}$/, '').replace(/[^a-z0-9]+/g, ' ').trim()} `;
const NAME_STOP = new Set(('the and com sem para por dos das de da do e o a os as em no na vs feat ft part parte cena scene full hd uhd video '
  + 'clip episodio episode temporada season dublado legendado remastered extended director cut edition version official trailer '
  + 'new best collection compilation bonus behind making uncut original').split(' '));
// distância de edição limitada (para achar erros de digitação em nomes)
function editDist(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return max + 1;
  let prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const cur = [i]; let low = i;
    for (let j = 1; j <= b.length; j++) {
      cur[j] = Math.min(prev[j] + 1, cur[j - 1] + 1, prev[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) cur[j] = Math.min(cur[j], prev[j - 2] + 1); // letras trocadas
      low = Math.min(low, cur[j]);
    }
    if (low > max) return max + 1;
    prev = cur;
  }
  return prev[b.length];
}
// "Maria Sousa" x "Maria Souza", "Joao Lmia" x "Joao Lima": mesmo número de palavras, diferença pequena
// (1 letra em nomes curtos, 2 em nomes longos) e a primeira letra de cada palavra igual
function typoOf(a, b) {
  if (!a || !b || a === b) return false;
  const wa = a.split(' '); const wb = b.split(' ');
  if (wa.length !== wb.length || a.length < 7) return false;
  if (wa.some((w, i) => w[0] !== wb[i][0])) return false;
  const max = Math.min(a.length, b.length) >= 12 ? 2 : 1;
  return editDist(a, b, max) <= max;
}

// ---------------------------------------------------------------- conversa entre as threads
// Pedidos com resposta (call → Promise) e avisos sem resposta (emit). Um HttpError lançado do outro lado
// volta como HttpError (mesmo código), para a resposta HTTP sair igual.
// Antes de cada resposta roda `beforeReply` — a thread de Pessoas usa isso para mandar o estado atualizado
// ANTES da resposta (as mensagens chegam na ordem em que saem).
function rpc(port, { handlers = {}, onEvent = () => {}, beforeReply = () => {} } = {}) {
  let seq = 0; const pending = new Map();
  port.on('message', async (m) => {
    if (!m || typeof m !== 'object') return;
    if (m.t === 'ret') {
      const p = pending.get(m.id); if (!p) return;
      pending.delete(m.id);
      if (m.ok) p.resolve(m.value);
      else p.reject(m.code ? new HttpError(m.code, m.message) : new Error(m.message));
      return;
    }
    if (m.t === 'ev') { try { onEvent(m.name, m.data); } catch (e) { console.error('[threads]', m.name, e); } return; }
    if (m.t !== 'call') return;
    let reply;
    try {
      const fn = handlers[m.name];
      if (!fn) throw new Error(`função desconhecida: ${m.name}`);
      reply = { t: 'ret', id: m.id, ok: true, value: await fn(...(m.args || [])) };
    } catch (e) {
      const code = e && Number.isInteger(e.code) ? e.code : 0;
      if (!code) console.error('[threads]', m.name, e);
      reply = { t: 'ret', id: m.id, ok: false, code, message: String((e && e.message) || e) };
    }
    try { beforeReply(); } catch (e) { console.error('[threads]', e); }
    port.postMessage(reply);
  });
  return {
    call(name, ...args) {
      return new Promise((resolve, reject) => {
        const id = ++seq; pending.set(id, { resolve, reject });
        try { port.postMessage({ t: 'call', id, name, args }); } catch (e) { pending.delete(id); reject(e); }
      });
    },
    emit(name, data) { port.postMessage({ t: 'ev', name, data }); },
    // a outra thread caiu: quem estava esperando recebe o erro
    failAll(err) { for (const p of pending.values()) p.reject(err); pending.clear(); },
  };
}

module.exports = {
  norm, sha1, HttpError, pathHelpers, saveJSON, loadJSON, TAG_COLORS, ptSort, cleanTagName, tagKey, findTag,
  normName, NAME_STOP, editDist, typoOf, rpc,
};
