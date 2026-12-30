'use strict';
/* Zima Video — frontend (JS puro, sem build) */

// ===================================================================== utilidades
const $ = (s, el = document) => el.querySelector(s);
const el = (tag, cls, html) => { const e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; };
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const icon = (id) => `<svg><use href="#i-${id}"/></svg>`;
const clamp = (v, a, b) => Math.min(b, Math.max(a, v));
const qs = (o) => new URLSearchParams(Object.entries(o).filter(([, v]) => v != null && v !== '')).toString();
const collator = new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' });
const basename = (p) => p.split('/').pop();
const dirname = (p) => p.split('/').slice(0, -1).join('/');
const extname = (p) => { const m = /\.([^./]+)$/.exec(p); return m ? m[1].toLowerCase() : ''; };
const stripExt = (n) => n.replace(/\.[^.]+$/, '');
const norm = (s) => s.normalize('NFD').replace(/[̀-ͯ]/g, '').toLowerCase();

function fmtTime(s) {
  if (!isFinite(s) || s < 0) s = 0;
  s = Math.floor(s);
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), x = s % 60;
  return h ? `${h}:${String(m).padStart(2, '0')}:${String(x).padStart(2, '0')}` : `${m}:${String(x).padStart(2, '0')}`;
}
function fmtSize(b) {
  if (!b) return '';
  const u = ['B', 'KB', 'MB', 'GB', 'TB']; let i = 0;
  while (b >= 1024 && i < u.length - 1) { b /= 1024; i++; }
  return `${b.toFixed(b < 10 && i ? 1 : 0)} ${u[i]}`;
}
function fmtDate(ms) {
  if (!ms) return '';
  const d = new Date(ms), now = new Date();
  const days = Math.floor((now - d) / 86400000);
  if (days < 1 && d.getDate() === now.getDate()) return 'hoje';
  if (days < 2) return 'ontem';
  if (days < 7) return `há ${days} dias`;
  return d.toLocaleDateString('pt-BR', { day: '2-digit', month: 'short', year: d.getFullYear() === now.getFullYear() ? undefined : 'numeric' });
}
async function api(path, params = {}, opts = {}) {
  const r = await fetch(`/api/${path}?${qs(params)}`, { signal: opts.signal });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error || `Erro ${r.status}`);
  return j;
}
const fileUrl = (p, extra = {}) => `/api/file?${qs({ path: p, ...extra })}`;
// v = data do arquivo: com ela o navegador guarda a imagem para sempre (o servidor manda cache imutável)
const thumbUrl = (p, t, w, v) => `/api/thumb?${qs({ path: p, t, w, v: v ? Math.round(v).toString(36) : null })}`;

const store = {
  get(k, d) { try { const v = localStorage.getItem('zv:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
  set(k, v) { try { localStorage.setItem('zv:' + k, JSON.stringify(v)); } catch { /* cheio/privado */ } },
};
const prefs = Object.assign({
  view: 'list', sort: 'name', mediaOnly: true, autoplay: true, loop: false,
  subLang: '', audioLang: '', rate: 1, volume: 1, muted: false, quality: 0, previews: true,
  theme: 'dark', accent: 'purple',
}, store.get('prefs', {}));
const savePrefs = () => store.set('prefs', prefs);

// visual original: cinza-escuro liso ou claro, ícones chapados, destaque roxo (o de sempre) ou azul
const THEMES = {
  dark: { label: 'Escuro', meta: '#0f0f10' },
  light: { label: 'Claro', meta: '#ffffff' },
  system: { label: 'Automático', meta: '#0f0f10' },
};
const ACCENTS = {
  purple: { label: 'Roxo', light: ['#6a48f0', '#6a48f0'], dark: ['#7c5cff', '#a18bff'] },
  blue: { label: 'Azul', light: ['#1f5eff', '#1f5eff'], dark: ['#3f7bff', '#7fa8ff'] },
};
const sysLightMQ = matchMedia('(prefers-color-scheme: light)');
const deskMQ = matchMedia('(min-width: 1000px)');
if (!THEMES[prefs.theme]) prefs.theme = 'dark'; // temas antigos (Obsidian, OLED) viram o escuro
if (!ACCENTS[prefs.accent]) prefs.accent = 'purple';
function resolvedTheme() {
  if (prefs.theme === 'system') return sysLightMQ.matches ? 'light' : 'dark';
  return prefs.theme === 'light' ? 'light' : 'dark';
}
function applyAppearance() {
  const th = resolvedTheme();
  const ac = ACCENTS[prefs.accent] || ACCENTS.purple;
  const [c, c2] = ac[th];
  document.documentElement.dataset.theme = th;
  const rs = document.documentElement.style;
  rs.setProperty('--accent', c);
  rs.setProperty('--accent-2', c2);
  rs.setProperty('--accent-fg', '#ffffff');
  rs.setProperty('--accent-soft', `color-mix(in srgb, ${c} ${th === 'light' ? 10 : 18}%, transparent)`);
  const mt = document.querySelector('meta[name="theme-color"]');
  if (mt) mt.content = THEMES[th].meta;
}
applyAppearance();
if (sysLightMQ.addEventListener) sysLightMQ.addEventListener('change', () => { if (prefs.theme === 'system') applyAppearance(); });

function appearanceMenu(back) {
  Sheet.open((b) => {
    Sheet.header(b, 'Aparência e tema', back);
    b.appendChild(el('div', 'sheet-note', 'Personalize o tema e a cor de destaque do Zima Video neste aparelho.'));
    const tg = el('div', 'theme-grid');
    for (const [k, t] of Object.entries(THEMES)) {
      const c = el('button', 'theme-card' + (prefs.theme === k ? ' on' : ''), `<div class="theme-prev t-${k}"></div><span>${esc(t.label)}</span>`);
      c.onclick = () => { prefs.theme = k; savePrefs(); applyAppearance(); appearanceMenu(back); };
      tg.appendChild(c);
    }
    b.appendChild(tg);
    b.appendChild(el('div', 'sheet-title', 'Cor de destaque'));
    const ar = el('div', 'accent-row');
    const curTh = resolvedTheme();
    for (const [k, a] of Object.entries(ACCENTS)) {
      const sw = el('button', 'accent-sw' + (prefs.accent === k ? ' on' : ''), `<i style="background:${a[curTh][0]}"></i><span>${esc(a.label)}</span>`);
      sw.onclick = () => { prefs.accent = k; savePrefs(); applyAppearance(); appearanceMenu(back); };
      ar.appendChild(sw);
    }
    b.appendChild(ar);
  });
}

function tvMenu(back) {
  Sheet.open((b) => {
    Sheet.header(b, 'Usar na TV', back);
    const at = esc(location.host);
    b.appendChild(el('div', 'sheet-note', `<b>Android TV / Google TV</b><br>Na TV, instale o app <b>Downloader</b> pela loja, abra e digite <b>${at}/tv.apk</b>. Ao abrir, o Zima Video acha o NAS sozinho.<br><br>`
      + `<b>Samsung</b> (e outras TVs)<br>Abra o navegador <b>Internet</b> da TV e digite <b>${at}/tv</b>. Salve nos favoritos para não digitar de novo.`));
    Sheet.row(b, { ico: 'eye', label: 'Ver a interface da TV aqui', onClick: () => { Sheet.close(); window.open('/tv', '_blank'); } });
    Sheet.row(b, { ico: 'download', label: 'Baixar o APK para Android TV', onClick: () => { Sheet.close(); location.href = '/zima-video-tv.apk'; } });
  });
}
function shortcutsModal(back) {
  Sheet.open((b) => {
    Sheet.header(b, 'Atalhos de teclado', back);
    const secs = [
      ['Navegação', [
        ['Pesquisar arquivos e pastas', ['/']],
        ['Alternar modo discreto', ['D']],
        ['Botão de emergência (mostrar / voltar)', ['\\']],
        ['Abrir esta ajuda', ['?']],
        ['Fechar janela / sair', ['Esc']],
      ]],
      ['Player de vídeo', [
        ['Reproduzir / pausar', ['Espaço', 'K']],
        ['Voltar / avançar 10s', ['J', 'L']],
        ['Voltar / avançar 5s', ['←', '→']],
        ['Volume', ['↑', '↓']],
        ['Tela cheia / Modo teatro / Mini-player', ['F', 'T', 'I']],
        ['Sem som / Legendas / Girar', ['M', 'C', 'R']],
        ['Favoritar o vídeo', ['S']],
        ['Próximo / anterior na pasta', ['Shift+N', 'Shift+P']],
        ['Velocidade (− / +)', ['<', '>']],
        ['Ir para 0%–90%', ['0–9']],
      ]],
      ['Administrador (seleção)', [
        ['Selecionar tudo na pasta', ['Ctrl+A']],
        ['Renomear selecionado(s)', ['F2']],
        ['Enviar para a lixeira', ['Del']],
      ]],
    ];
    const g = el('div', 'keys-grid');
    for (const [title, rows] of secs) {
      const s = el('div', 'keys-sec');
      s.appendChild(el('h4', '', esc(title)));
      for (const [desc, keys] of rows) {
        s.appendChild(el('div', 'keys-row', `<span>${esc(desc)}</span><span class="keys-k">${keys.map((k) => `<kbd>${esc(k)}</kbd>`).join('')}</span>`));
      }
      g.appendChild(s);
    }
    b.appendChild(g);
  });
}

// bloqueio centralizado de rolagem do body (evita dessincronia entre camadas)
function syncBodyLock() {
  const locked = (typeof P !== 'undefined' && P.state === 'max')
    || (typeof Search !== 'undefined' && Search.open)
    || (typeof Gallery !== 'undefined' && Gallery.open)
    || (typeof Split !== 'undefined' && Split.open)
    || (typeof People !== 'undefined' && People.open)
    || (typeof TagIndex !== 'undefined' && TagIndex.open)
    || (typeof Manager !== 'undefined' && Manager.openPanel)
    || (typeof Compress !== 'undefined' && Compress.openPanel);
  document.body.classList.toggle('lock', !!locked);
}

// atalho (criado pelo organizador) = o próprio vídeo: progresso, favorito e player usam o caminho de verdade
const realPath = (e) => e.link || e.path;
// progresso de reprodução (retomar)
const progress = store.get('progress', {});
let progressDirty = false;
function setProgress(p, t, d) {
  if (!d || !isFinite(d)) return;
  const watched = t > d - Math.min(30, d * 0.05);
  progress[p] = { t: watched ? 0 : Math.round(t), d: Math.round(d), at: Date.now(), w: watched || (progress[p] && progress[p].w) || false };
  progressDirty = true;
}
function flushProgress() {
  if (!progressDirty) return;
  const keys = Object.keys(progress);
  if (keys.length > 500) keys.sort((a, b) => progress[a].at - progress[b].at).slice(0, keys.length - 500).forEach((k) => delete progress[k]);
  store.set('progress', progress); progressDirty = false;
}
setInterval(flushProgress, 5000);
addEventListener('pagehide', () => { P.saveProgress(); flushProgress(); });
document.addEventListener('visibilitychange', () => { if (document.hidden) { P.saveProgress(); flushProgress(); } });

let toastTimer;
function toast(msg, action, fn, ms = 3000) {
  const t = $('#toast');
  t.innerHTML = `<span>${esc(msg)}</span>`;
  if (action) { const b = el('button', '', esc(action)); b.onclick = () => { t.classList.remove('on'); fn(); }; t.appendChild(b); }
  t.classList.add('on');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('on'), ms);
}

async function copyText(text) {
  try { await navigator.clipboard.writeText(text); toast('Link copiado'); }
  catch {
    const ta = el('textarea'); ta.value = text; document.body.appendChild(ta); ta.select();
    try { document.execCommand('copy'); toast('Link copiado'); } catch { toast('Não foi possível copiar'); }
    ta.remove();
  }
}

const UA = navigator.userAgent;
const IS_APPLE = /iPad|iPhone|iPod/.test(UA) || (navigator.platform === 'MacIntel' && navigator.maxTouchPoints > 1) ||
  (/Safari/.test(UA) && !/Chrome|Chromium|Android|Edg/.test(UA));
const IS_TOUCH = matchMedia('(pointer: coarse)').matches;
// Chrome/Edge (PC e Android): o REMUX pode começar exatamente no ponto pedido (os quadros desde o quadro-chave
// anterior chegam com tempo negativo e não são mostrados). Nos outros, começa no quadro-chave.
const REMUX_EXACT = /Chrome\/|Chromium\/|Edg\//.test(UA) && !/Firefox\//.test(UA) && !IS_APPLE;
// navegador embutido em apps Android (WebView), como o do app ZimaOS: "; wv)" ou "Version/4.0 Chrome/…"
// Chrome/Edge no Windows: ao tocar, o vídeo vai para um "plano de hardware" (MPO/DirectComposition) onde
// o driver/Windows aplicam HDR automático e outros ajustes — em alguns monitores a cor muda ao começar.
const IS_WIN_CHROMIUM = /Windows/.test(UA) && /Chrome\/|Edg\//.test(UA) && !/Firefox/.test(UA);
const IS_WEBVIEW = /Android/.test(UA) && (/; wv\)/.test(UA) || /Version\/[\d.]+ Chrome\/[\d.]+ Mobile/.test(UA));

// ===================================================================== camadas + histórico (botão voltar do Android)
// Cada camada (player maximizado, pesquisa, menu) cria uma entrada no histórico. O botão
// "voltar" fecha a camada do topo em vez de sair da página.
const layers = [];
function pushLayer(name, close) {
  layers.push({ name, close });
  history.pushState({ dir: B.path, layer: name }, '', location.href);
}
function closeLayer(name) {
  const top = layers[layers.length - 1];
  if (top && (!name || top.name === name)) goBack();
}
// history.back() é assíncrono: conta os "voltar" pendentes para abrir novas camadas só depois
let pendingBacks = 0;
function goBack() { pendingBacks++; history.back(); }
function whenHistoryIdle(fn) {
  const t0 = Date.now();
  const tick = () => (pendingBacks > 0 && Date.now() - t0 < 1500 ? setTimeout(tick, 16) : fn());
  tick();
}
function dropLayer(name) {
  // remove sem mexer no histórico (ex.: camada fechada por outra ação)
  const i = layers.findIndex((l) => l.name === name);
  if (i >= 0) layers.splice(i, 1);
}
addEventListener('popstate', (e) => {
  if (pendingBacks > 0) pendingBacks--;
  if (layers.length) { const l = layers.pop(); l.close(); return; }
  const st = e.state || {};
  const th = tagFromHash();
  if (st.tag || (!st.dir && th)) { const sys = st.tag ? tagSysOf(st.kind) : th.sys; sys.openView(st.tag || th.name, false); return; }
  B.load(st.dir != null ? st.dir : pathFromHash(), false);
});
// #tag=Nome (Pessoas) ou #label=Nome (Tags)
function tagFromHash() {
  if (location.hash === '#favoritos') return { sys: FavView, name: FavView.NAME };
  const m = /^#(tag|label)=(.*)$/.exec(location.hash);
  try { return m ? { sys: m[1] === 'label' ? Labels : Tags, name: decodeURIComponent(m[2]) } : null; } catch { return null; }
}
function pathFromHash() {
  if (tagFromHash() != null) return '';
  const h = location.hash.replace(/^#\/?/, '');
  try { return decodeURIComponent(h); } catch { return h; }
}

// ===================================================================== bottom sheet
const Sheet = {
  get isOpen() { return !$('#sheet').classList.contains('hidden'); },
  open(render) {
    const body = $('#sheet-body');
    const wasOpen = this.isOpen;
    body.innerHTML = ''; body.className = '';
    render(body);
    $('#sheet').classList.toggle('move-sheet-open', body.classList.contains('move-sheet'));
    if (!wasOpen) {
      $('#sheet').classList.remove('hidden'); $('#sheet-backdrop').classList.remove('hidden');
      pushLayer('sheet', () => Sheet.hide());
    }
  },
  hide() { $('#sheet').classList.add('hidden'); $('#sheet-backdrop').classList.add('hidden'); },
  close() { if (this.isOpen) closeLayer('sheet'); },
  row(parent, { ico, label, value, sel, toggle, on, chevron, danger, onClick }) {
    const r = el('button', 'row' + (sel ? ' sel' : '') + (on ? ' on' : '') + (danger ? ' danger-row' : ''));
    if (toggle) { r.setAttribute('role', 'switch'); r.setAttribute('aria-checked', String(!!on)); }
    r.innerHTML = (ico ? icon(ico) : (sel !== undefined ? `<span class="chk">${icon('check')}</span>` : '')) +
      `<span class="lbl">${esc(label)}</span>` + (value != null ? `<span class="val">${esc(value)}</span>` : '') +
      (toggle ? '<span class="sw" aria-hidden="true"></span>' : '') + (chevron ? icon('right') : '');
    r.onclick = (ev) => {
      onClick && onClick(ev);
      if (toggle) r.setAttribute('aria-checked', String(r.classList.contains('on')));
    };
    parent.appendChild(r);
    return r;
  },
  header(parent, title, back) {
    const h = el('h3');
    if (back) { const b = el('button', 'icon-btn', icon('back')); b.setAttribute('aria-label', 'Voltar'); b.onclick = back; h.appendChild(b); }
    h.appendChild(document.createTextNode(title));
    parent.appendChild(h);
  },
};
$('#sheet-backdrop').onclick = () => Sheet.close();

// ===================================================================== favoritos (guardados no servidor)
const Fav = {
  items: [], set: new Set(),
  apply(r) { this.items = r.items || []; this.set = new Set(this.items.map((i) => i.path)); Side.render(); },
  async load() { try { this.apply(await api('favorites')); } catch { /* sem favoritos */ } },
  // as pessoas de um vídeo mudaram (marcou/desmarcou): os grupos dos favoritos acompanham
  refreshSoon() { if (!this.items.length) return; clearTimeout(this._t); this._t = setTimeout(() => this.load().then(() => { if (B.tagSys === FavView) FavView.renderView(); else if (!B.path && !B.tagView) B.renderFavorites(); }), 600); },
  has(p) { return this.set.has(p); },
  async toggle(p, name) {
    const on = !this.has(p);
    try {
      const r = await fetch(`/api/favorites?${qs({ path: p, on: on ? 1 : 0 })}`, { method: 'POST' });
      const j = await r.json();
      if (!r.ok) throw new Error(j.error || 'Erro');
      this.apply(j);
      toast(on ? `★ ${name || basename(p) || 'Início'} adicionado aos favoritos` : 'Removido dos favoritos');
    } catch (e) { toast('Favoritos: ' + e.message); }
    B.render(); if (Search.open) Search.run(); P.updateFav();
  },
};

// ===================================================================== barra lateral (desktop) e barra inferior (mobile)
const Side = {
  roots: [],
  async init() {
    try { const r = await api('list', { path: '' }); this.roots = B.sorted(r.entries.filter((e) => e.type === 'dir')); } catch { /* ignore */ }
    this.render();
  },
  link(box, ico, label, active, onClick, star = false) {
    const b = el('button', 'side-link' + (active ? ' active' : ''));
    b.innerHTML = (star ? '<svg class="side-star"><use href="#i-star"/></svg>' : icon(ico)) + `<span>${esc(label)}</span>`;
    b.title = label; b.onclick = onClick; box.appendChild(b);
  },
  render() {
    const box = $('#side-body'); if (!box) return;
    box.innerHTML = '';
    const cur = B.path;
    this.link(box, 'home', 'Início', !cur && !B.tagView, () => { if (Search.open) Search.close(true); B.load(''); });
    if (typeof Admin !== 'undefined' && Admin.logged) {
      this.link(box, 'person', 'Reconhecimento facial', false, () => { if (Search.open) Search.close(true); People.show(); });
      this.link(box, 'compress', 'Compressor', false, () => { if (Search.open) Search.close(true); Compress.status(); });
      this.link(box, 'disk', 'Gerenciador', false, () => { if (Search.open) Search.close(true); Manager.show(); });
    }
    if (Fav.items.length) {
      // pastas uma a uma; vídeos e fotos ficam só na página própria (separados por pessoa)
      box.appendChild(el('div', 'side-h', 'Favoritos'));
      const media = Fav.items.filter(isFavMedia);
      if (media.length) this.link(box, 'video', `${media.every((e) => e.type === 'video') ? 'Vídeos favoritos' : 'Favoritos'} (${media.length})`, B.tagSys === FavView, () => FavView.openView(), true);
      for (const f of Fav.items.filter((x) => !isFavMedia(x))) {
        this.link(box, typeIcon(f.type), f.name, f.type === 'dir' && f.path === cur, () => { if (Search.open) Search.close(true); openEntry(f); }, true);
      }
    }
    Tags.sideSection(box);
    Labels.sideSection(box);
    if (this.roots.length) {
      box.appendChild(el('div', 'side-h', 'Pastas'));
      for (const r of this.roots) {
        this.link(box, 'folder', r.name, cur === r.name || cur.startsWith(r.name + '/'), () => { if (Search.open) Search.close(true); B.load(r.name); });
      }
    }
    const mnHome = $('#mn-home');
    if (mnHome) mnHome.classList.toggle('active', !cur && !B.tagView);
  },
};
$('#side-brand').onclick = () => B.load('');
$('#search-pill').onclick = () => Search.show();
$('#side-theme') && ($('#side-theme').onclick = () => appearanceMenu());
$('#side-keys') && ($('#side-keys').onclick = () => shortcutsModal());
$('#btn-theme') && ($('#btn-theme').onclick = () => appearanceMenu());
$('#btn-help') && ($('#btn-help').onclick = () => shortcutsModal());
$('#mn-home') && ($('#mn-home').onclick = () => { if (Search.open) Search.close(true); B.load(''); });
$('#mn-search') && ($('#mn-search').onclick = () => Search.show());
$('#mn-people') && ($('#mn-people').onclick = () => {
  if (typeof Admin !== 'undefined' && Admin.logged && typeof People !== 'undefined') People.show();
  else if (typeof TagIndex !== 'undefined') TagIndex.show(Tags);
});
$('#mn-more') && ($('#mn-more').onclick = () => browserMenu());

// ===================================================================== navegador de arquivos
// ---------- visualizações (contadas no servidor) e filtros por elas
const vN = (e) => (e.views && e.views.n) || 0;
const vLast = (e) => (e.views && e.views.last) || 0;
const seenHere = (e) => { const pr = progress[realPath(e)] || (e.name && B.path != null ? progress[(B.path ? B.path + '/' : '') + e.name] : null); return pr && (pr.w || pr.t > 5); };
const SORT_OPTIONS = [
  ['name', 'Nome (A–Z)'], ['name-desc', 'Nome (Z–A)'], ['date', 'Mais recentes'], ['size', 'Maior tamanho'],
  ['views', 'Mais vistos'], ['views-asc', 'Menos vistos'], ['last', 'Vistos recentemente'], ['last-asc', 'Vistos há mais tempo'],
];
const VIEW_FILTERS = {
  all: ['Todos', () => true],
  unseen: ['Nunca vistos', (e) => !vN(e) && !seenHere(e)],
  seen: ['Já vistos', (e) => vN(e) > 0 || seenHere(e)],
  progress: ['Em andamento', (e) => { const pr = progress[realPath(e) || ((B.path ? B.path + '/' : '') + e.name)]; return !!(pr && pr.t > 5 && !pr.w); }],
  week: ['Últimos 7 dias', (e) => vLast(e) > Date.now() - 7 * 86400000],
  month: ['Há mais de 30 dias', (e) => vN(e) > 0 && vLast(e) < Date.now() - 30 * 86400000],
};
function viewFilter(list) {
  const f = VIEW_FILTERS[prefs.viewFilter];
  if (!f || prefs.viewFilter === 'all') return list;
  // pastas continuam visíveis para dar para navegar; o filtro vale para vídeos e áudios
  return list.filter((e) => e.type === 'dir' || ((e.type === 'video' || e.type === 'audio') && f[1](e)));
}
function setViewFilter(k) { prefs.viewFilter = k; savePrefs(); B.render(); }
function renderViewFilterBar() {
  const qb = $('#quickbar');
  const k = prefs.viewFilter || 'all';
  const hasMedia = B.tagView || B.entries.some((e) => e.type === 'video' || e.type === 'audio');
  if (qb) {
    qb.classList.toggle('hidden', !hasMedia && !B.entries.length);
    const flt = $('#qb-filters');
    if (flt) {
      flt.innerHTML = '';
      const quickKeys = ['all', 'unseen', 'progress', 'seen'];
      if (!quickKeys.includes(k)) quickKeys.push(k);
      for (const fk of quickKeys) {
        if (!VIEW_FILTERS[fk]) continue;
        const btn = el('button', 'qb-chip' + (k === fk ? ' on' : ''), esc(VIEW_FILTERS[fk][0]));
        btn.onclick = () => setViewFilter(fk);
        flt.appendChild(btn);
      }
    }
    const sel = $('#qb-sort-sel');
    if (sel) {
      if (!sel.options.length) {
        for (const [sk, sl] of SORT_OPTIONS) {
          const o = document.createElement('option'); o.value = sk; o.textContent = sl; sel.appendChild(o);
        }
        sel.onchange = () => { prefs.sort = sel.value; savePrefs(); B.render(); };
      }
      sel.value = prefs.sort || 'name';
    }
  }
  const bar = $('#vf-bar');
  if (bar) bar.classList.add('hidden');
}

const B = {
  path: '', entries: [], loadSeq: 0,

  async load(p, push = true) {
    p = (p || '').replace(/^\/+|\/+$/g, '');
    const seq = ++this.loadSeq;
    if (p !== this.path || this.tagView) { Tags.filter.clear(); Labels.filter.clear(); }
    const fromTag = !!this.tagView; this.tagView = null; this.tagSys = null;
    $('#fav-page').classList.add('hidden');
    if (push && (p !== this.path || fromTag)) history.pushState({ dir: p }, '', '#/' + encodeURIComponent(p).replace(/%2F/g, '/'));
    this.path = p;
    this.renderChrome();
    const list = $('#list');
    // cancela o pedido da pasta anterior e as miniaturas que ainda estavam baixando (liberam conexões)
    if (this.ctrl) this.ctrl.abort();
    const ctrl = this.ctrl = new AbortController();
    cancelPendingImages();
    // pasta já visitada: mostra na hora o que estava guardado e atualiza por trás
    const cached = this.cache.get(p);
    if (cached) {
      this.entries = cached.entries; this.loaded = true; this.render();
      window.scrollTo(0, store.get('scroll:' + p, 0));
    }
    const loadT = cached ? null : setTimeout(() => $('#loading').classList.remove('hidden'), 200);
    if (!cached) $('#empty').classList.add('hidden');
    try {
      const r = await api('list', { path: p }, { signal: ctrl.signal });
      if (seq !== this.loadSeq) return;
      const sig = JSON.stringify(r.entries);
      this.remember(p, r.entries, sig);
      if (cached && cached.sig === sig) return; // nada mudou: não redesenha
      this.entries = r.entries;
      this.loaded = true;
      this.render();
      if (!cached) window.scrollTo(0, store.get('scroll:' + p, 0));
    } catch (e) {
      if (seq !== this.loadSeq || e.name === 'AbortError') return;
      if (cached) return; // sem rede: fica com o que estava guardado
      list.innerHTML = '';
      $('#empty').innerHTML = `${icon('info')}${esc(e.message)}<br><br><button class="btn" onclick="B.load('')">Ir para o início</button>`;
      $('#empty').classList.remove('hidden');
    } finally {
      if (loadT) clearTimeout(loadT);
      if (seq === this.loadSeq) $('#loading').classList.add('hidden');
    }
  },

  cache: new Map(),
  remember(p, entries, sig = JSON.stringify(entries)) {
    this.cache.delete(p); this.cache.set(p, { entries, sig, at: Date.now() });
    if (this.cache.size > 40) this.cache.delete(this.cache.keys().next().value);
  },
  // passar o mouse numa pasta já começa a carregar o conteúdo dela
  prefetched: new Map(),
  prefetch(p) {
    const t = this.prefetched.get(p) || 0;
    if (Date.now() - t < 15000) return;
    this.prefetched.set(p, Date.now());
    api('list', { path: p }).then((r) => { if (!this.cache.has(p) || this.cache.get(p).sig !== JSON.stringify(r.entries)) this.remember(p, r.entries); }).catch(() => {});
  },

  renderChrome() {
    const p = this.path;
    $('#btn-up').classList.toggle('hidden', !p);
    $('#btn-view').classList.remove('hidden');
    $('#title').textContent = p ? basename(p) : (deskMQ.matches ? 'Início' : 'Zima Video');
    $('#btn-view').innerHTML = icon(prefs.view === 'grid' ? 'list' : 'grid');
    const crumbs = $('#crumbs');
    crumbs.innerHTML = '';
    const parts = p ? p.split('/') : [];
    const home = el('button', 'crumb' + (parts.length ? '' : ' current'), `${icon('home')}Início`);
    home.onclick = () => this.load('');
    crumbs.appendChild(home);
    parts.forEach((name, i) => {
      const c = el('button', 'crumb' + (i === parts.length - 1 ? ' current' : ''));
      c.textContent = name;
      c.onclick = () => this.load(parts.slice(0, i + 1).join('/'));
      crumbs.appendChild(c);
    });
    requestAnimationFrame(() => { crumbs.scrollLeft = crumbs.scrollWidth; });
    document.title = p ? `${basename(p)} — Zima Video` : 'Zima Video';
    Side.render();
  },

  sorted(entries) {
    const by = {
      name: (a, b) => collator.compare(a.name, b.name),
      'name-desc': (a, b) => collator.compare(b.name, a.name),
      date: (a, b) => b.mtime - a.mtime,
      size: (a, b) => b.size - a.size,
      views: (a, b) => vN(b) - vN(a),
      'views-asc': (a, b) => vN(a) - vN(b),
      last: (a, b) => vLast(b) - vLast(a),
      'last-asc': (a, b) => vLast(a) - vLast(b),
    }[prefs.sort] || ((a, b) => collator.compare(a.name, b.name));
    return entries.slice().sort((a, b) => ((b.type === 'dir') - (a.type === 'dir')) || by(a, b) || collator.compare(a.name, b.name));
  },

  visible() {
    const media = new Set(['dir', 'video', 'audio', 'image']);
    return this.sorted(viewFilter(Labels.applyFilter(Tags.applyFilter(this.entries.filter((e) => !prefs.mediaOnly || media.has(e.type))))));
  },

  render() {
    renderViewFilterBar();
    if (this.tagView) return this.tagSys.renderView();
    Tags.renderFilterBar(); Tags.renderHome(); Labels.renderFilterBar(); Labels.renderHome();
    const list = $('#list');
    list.className = 'list' + (prefs.view === 'grid' ? ' grid' : '');
    list.innerHTML = '';
    const items = this.visible();
    const frag = document.createDocumentFragment();
    for (const e of items) frag.appendChild(renderItem({ ...e, path: (this.path ? this.path + '/' : '') + e.name }));
    list.appendChild(frag);
    $('#empty').classList.toggle('hidden', !!items.length);
    if (!items.length) {
      const hidden = this.entries.length - items.length;
      const vf = prefs.viewFilter && prefs.viewFilter !== 'all' ? VIEW_FILTERS[prefs.viewFilter][0] : null;
      const hasTagF = (Tags.filter && Tags.filter.size) || (Labels.filter && Labels.filter.size);
      if (vf && this.entries.length) {
        $('#empty').innerHTML = `${icon('autoplay')}Nada em “${esc(vf)}” nesta pasta<br><br><button class="btn" onclick="setViewFilter('all')">Mostrar todos</button>`;
      } else if (hasTagF && this.entries.length) {
        $('#empty').innerHTML = `${icon('tag')}Nenhum item corresponde aos filtros selecionados<br><br><button class="btn" onclick="Tags.filter.clear();Labels.filter.clear();B.render()">Limpar filtros</button>`;
      } else {
        $('#empty').innerHTML = `${icon('folder')}Pasta vazia` + (hidden ? `<br><small>${hidden} arquivo(s) oculto(s) pelo filtro "Somente mídia"</small>` : '');
      }
    }
    $('#favorites .list-h') && $('#favorites .list-h').remove();
    this.renderFavorites();
    this.renderContinue();
    if (P.item) markPlaying(P.item.path);
    Admin.afterRender();
    Preview.refresh();
  },

  // Favoritos na tela inicial: só pastas e outros arquivos. Os vídeos e fotos ficam numa página própria
  // (FavView), que precisa ser aberta — a entrada "Vídeos favoritos" é o primeiro item da lista.
  renderFavorites() {
    const sec = $('#favorites');
    const items = this.path ? [] : Fav.items;
    const media = items.filter(isFavMedia);
    const rest = items.filter((e) => !isFavMedia(e));
    sec.classList.toggle('hidden', !items.length);
    const ul = $('#fav-list');
    ul.className = 'list' + (prefs.view === 'grid' ? ' grid' : '');
    ul.innerHTML = '';
    if (!items.length) return;
    const lf = document.createDocumentFragment();
    if (media.length) lf.appendChild(favEntry(media));
    for (const e of rest) lf.appendChild(e.missing ? missingItem(e) : renderItem(e, { showPath: true }));
    ul.appendChild(lf);
    if (this.entries.length) { const h = el('div', 'list-h', 'Pastas e arquivos'); sec.appendChild(h); }
  },

  renderContinue() {
    const sec = $('#continue');
    if (this.path) { sec.classList.add('hidden'); return; }
    const recent = Object.entries(progress).filter(([, v]) => v.t > 5 && !v.w).sort((a, b) => b[1].at - a[1].at).slice(0, 12);
    sec.classList.toggle('hidden', !recent.length);
    const box = $('#continue-list');
    box.innerHTML = '';
    for (const [p, v] of recent) {
      const c = el('div', 'card');
      c.tabIndex = 0; c.setAttribute('role', 'button');
      c.innerHTML = `<div class="thumb" data-pv="${esc(p)}">${icon('video')}<img alt="" loading="lazy"><div class="prog" style="width:${(v.t / v.d) * 100}%"></div>
        <span class="badge">${fmtTime(v.d - v.t)} restantes</span></div><div class="item-name">${esc(stripExt(basename(p)))}</div>`;
      loadThumb($('img', c), p);
      c.onclick = () => P.open({ path: p, name: basename(p), type: 'video' });
      c.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); c.click(); } };
      bindLongPress(c, () => itemMenu({ path: p, name: basename(p), type: 'video' }));
      box.appendChild(c);
    }
  },
};

// miniatura: o servidor devolve uma imagem 1×1 quando ainda está gerando (para não segurar a conexão);
// nesse caso tenta de novo com intervalo crescente, enquanto a miniatura ainda estiver na tela.
// No modo discreto, não baixa nenhuma miniatura (guarda os parâmetros para carregar se o modo for desligado).
function loadThumb(img, p, v, w) {
  if (prefs.discreet) { img._lazyThumb = { p, v, w }; return; }
  delete img._lazyThumb;
  const base = thumbUrl(p, null, w, v); let n = 0;
  img.onload = () => {
    if (img.naturalWidth <= 1) {
      if (++n > 25) { img.remove(); return; }
      clearTimeout(img._retry);
      const retry = () => {
        if (!img.isConnected || prefs.discreet) return;
        const r = img.getBoundingClientRect();
        if (r.bottom < -100 || r.top > innerHeight + 100 || !r.width) { img._retry = setTimeout(retry, 2500); return; }
        img.src = `${base}&r=${n}`;
      };
      const top = img.getBoundingClientRect().top;
      img._retry = setTimeout(retry, Math.min(4000, 500 * n) + Math.max(0, Math.min(400, 400 - (top / innerHeight) * 400)));
      return;
    }
    img.classList.add('ok');
  };
  img.onerror = () => img.remove();
  img.src = base;
}
// ao trocar de pasta: interrompe miniaturas que ainda estavam baixando ou esperando nova tentativa
function cancelPendingImages() {
  document.querySelectorAll('#browser img:not(.ok)').forEach((img) => { clearTimeout(img._retry); img.onload = img.onerror = null; img.removeAttribute('src'); });
}

function typeIcon(t) { return { dir: 'folder', video: 'video', audio: 'audio', image: 'image', subtitle: 'subtitle' }[t] || 'file'; }

const isFavMedia = (e) => e.type === 'video' || e.type === 'image' || e.type === 'audio';
// cartão de um favorito (miniatura + nome); tocar abre com os outros da mesma fileira como "próximo/anterior"
function favCard(e, list) {
  const c = el('div', 'card fav-card');
  c.tabIndex = 0; c.setAttribute('role', 'button');
  const pr = progress[e.path];
  const others = (e.tags || []).length > 1 ? `<div class="fav-also">${e.tags.length} pessoas</div>` : '';
  c.innerHTML = `<div class="thumb"${e.type === 'video' ? ` data-pv="${esc(e.path)}"` : ''}>${icon(typeIcon(e.type))}<img alt="" loading="lazy">`
    + `${pr && pr.d ? `<div class="prog" style="width:${pr.w ? 100 : (pr.t / pr.d) * 100}%"></div><span class="badge">${fmtTime(pr.d)}</span>` : ''}`
    + `<button class="fav-x" title="Remover dos favoritos" aria-label="Remover dos favoritos"><svg class="fav-star"><use href="#i-star"/></svg></button></div>`
    + `<div class="item-name">${esc(e.type === 'video' ? stripExt(e.name) : e.name)}</div>${others}`;
  loadThumb($('img', c), e.path, e.mtime, e.type === 'image' ? 240 : undefined);
  c.onclick = (ev) => {
    if (ev.target.closest('.fav-x')) { ev.stopPropagation(); Fav.toggle(e.path, e.name); return; }
    if (e.type === 'image') openEntry(e); else P.open(e, { siblings: list.filter((x) => x.type === e.type) });
  };
  c.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); c.click(); } };
  bindLongPress(c, () => itemMenu(e));
  return c;
}
function favEntry(media) {
  const n = media.length; const vids = media.every((e) => e.type === 'video');
  const title = vids ? 'Vídeos favoritos' : 'Favoritos';
  const li = el('li', 'item dir fav-entry'); li.tabIndex = 0;
  li.innerHTML = `<div class="thumb">${icon('star')}</div><div class="item-body"><div class="item-name">${title}</div>`
    + `<div class="item-meta">${n} ${vids ? (n > 1 ? 'vídeos' : 'vídeo') : (n > 1 ? 'itens' : 'item')} · separados por pessoa</div></div>`
    + `<svg class="fav-entry-go" aria-hidden="true"><use href="#i-right"/></svg>`;
  li.onclick = () => FavView.openView();
  li.onkeydown = (ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); li.click(); } };
  return li;
}
function missingItem(e) {
  const li = renderItem(e, { showPath: true });
  li.classList.add('missing');
  $('.item-meta', li).textContent = 'não encontrado (movido ou apagado)';
  li.onclick = () => Sheet.open((b) => {
    b.appendChild(el('div', 'sheet-title', esc(e.name)));
    b.appendChild(el('div', 'sheet-note', 'Este item não existe mais no servidor.'));
    Sheet.row(b, { ico: 'close', label: 'Remover dos favoritos', onClick: () => { Sheet.close(); Fav.toggle(e.path, e.name); } });
  });
  return li;
}
function showFavorites() { FavView.openView(); }

// Página "Vídeos favoritos": uma fileira por pessoa (um vídeo com duas pessoas aparece nas duas).
// Funciona como a página de uma pessoa (B.tagView/B.tagSys), então voltar/avançar e o endereço #favoritos funcionam.
const FavView = {
  NAME: '★ favoritos', cfg: { kind: 'fav' },
  openView(_n, push = true) {
    if (Search.open) Search.close(true);
    if (push) history.pushState({ tag: this.NAME, kind: 'fav' }, '', '#favoritos');
    if (B.ctrl) B.ctrl.abort();
    Tags.filter.clear(); Labels.filter.clear();
    B.path = ''; B.tagView = this.NAME; B.tagSys = this; B.entries = []; B.loadSeq++;
    this.renderView();
    scrollTo(0, 0);
    Fav.load().then(() => { if (B.tagSys === this) this.renderView(); });
  },
  renderView() {
    const media = Fav.items.filter(isFavMedia);
    const allVideos = !media.length || media.every((e) => e.type === 'video');
    const title = allVideos ? 'Vídeos favoritos' : 'Favoritos';
    $('#btn-up').classList.remove('hidden');
    $('#btn-view').classList.add('hidden');
    $('#title').textContent = title;
    const crumbs = $('#crumbs'); crumbs.innerHTML = '';
    const home = el('button', 'crumb', `${icon('home')}Início`); home.onclick = () => B.load(''); crumbs.appendChild(home);
    crumbs.appendChild(el('span', 'crumb current', `${icon('star')}${title}`));
    ['#favorites', '#continue', '#tag-home', '#tag-filter', '#label-home', '#label-filter', '#quickbar', '#vf-bar', '#loading'].forEach((x) => $(x).classList.add('hidden'));
    $('#list').innerHTML = '';
    const ok = media.filter((e) => !e.missing);
    const miss = media.filter((e) => e.missing);
    $('#fav-page').classList.remove('hidden');
    const box = $('#fav-groups'); box.innerHTML = '';
    // pessoas: favoritas primeiro, depois quem tem mais favoritos, depois A–Z; "sem pessoa" no fim
    const groups = new Map();
    for (const e of ok) for (const t of (e.tags && e.tags.length ? e.tags : [''])) { if (!groups.has(t)) groups.set(t, []); groups.get(t).push(e); }
    const order = [...groups.keys()].sort((a, b) => (!a) - (!b) || !!(Tags.byName[b] || {}).fav - !!(Tags.byName[a] || {}).fav
      || groups.get(b).length - groups.get(a).length || collator.compare(a, b));
    const frag = document.createDocumentFragment();
    for (const t of order) {
      const list = groups.get(t);
      const g = el('div', 'fav-group');
      const h = el('div', 'fav-gh');
      const tag = t ? Tags.byName[t] : null;
      h.innerHTML = t ? `${Tags.dot(tag || { name: t }, 'tag-dot fav-av')}<b>${esc(t)}</b>${tag && tag.fav ? '<svg class="fav-star"><use href="#i-star"/></svg>' : ''}<small>${list.length}</small>`
        : `<b>Sem pessoa marcada</b><small>${list.length}</small>`;
      if (t) { const all = el('button', 'fav-all', `Todos de ${esc(t.split(' ')[0])}`); all.onclick = () => Tags.openView(t); h.appendChild(all); }
      g.appendChild(h);
      const row = el('div', 'hscroll fav-row');
      for (const e of list) row.appendChild(favCard(e, list));
      g.appendChild(row);
      frag.appendChild(g);
    }
    box.appendChild(frag);
    $('#fav-miss-h').classList.toggle('hidden', !miss.length);
    const mu = $('#fav-miss'); mu.innerHTML = '';
    for (const e of miss) mu.appendChild(missingItem(e));
    $('#empty').classList.toggle('hidden', !!media.length);
    if (!media.length) $('#empty').innerHTML = `${icon('star')}Nenhum favorito ainda<br><small>Toque na estrela ao lado de um item, ou aperte S no player</small>`;
    document.title = `${title} — Zima Video`;
    Side.render(); Admin.afterRender();
  },
};

function renderItem(e, { showPath = false, highlight = null } = {}) {
  const li = el('li', `item ${e.type}`);
  li.dataset.path = e.path;
  li.tabIndex = 0;
  const pr = progress[realPath(e)];
  const ext = e.type !== 'dir' ? extname(e.name) : '';
  let thumb = `<div class="thumb"${e.type === 'video' ? ` data-pv="${esc(e.path)}" data-pvv="${e.mtime ? Math.round(e.mtime).toString(36) : ''}"` : ''}>${icon(typeIcon(e.type))}`;
  if (e.type === 'video' || e.type === 'audio' || e.type === 'image') thumb += '<img alt="" loading="lazy" decoding="async">';
  if (e.type === 'video' && ext) thumb += `<span class="ext">${esc(ext)}</span>`;
  if (pr && pr.d) thumb += pr.w ? '<div class="prog" style="width:100%;opacity:.6"></div>' : `<div class="prog" style="width:${(pr.t / pr.d) * 100}%"></div>`;
  if (e.link) thumb += `<span class="lnk" title="Atalho para ${esc(e.link)}">${icon('link')}</span>`;
  if (pr && pr.d && e.type === 'video') thumb += `<span class="badge">${fmtTime(pr.d)}</span>`;
  thumb += '</div>';
  const meta = [];
  if (e.link) meta.push('atalho');
  if (e.type !== 'dir' && e.size) meta.push(fmtSize(e.size));
  if (e.mtime) meta.push(fmtDate(e.mtime));
  if (vN(e)) meta.push(`${vN(e)} ${vN(e) > 1 ? 'visualizações' : 'visualização'}`);
  if (vLast(e)) meta.push(`visto ${fmtDate(vLast(e))}`);
  else if (pr && pr.w) meta.push('assistido');
  const resumeTxt = pr && !pr.w && pr.t > 5 ? `Parou em ${fmtTime(pr.t)}` : '';
  const rawName = e.type === 'video' ? stripExt(e.name) : e.name;
  let name = highlight ? highlightTerms(rawName, highlight) : esc(rawName);
  if (Fav.has(realPath(e)) && !isFavMedia(e)) name = `<svg class="fav-star"><use href="#i-star"/></svg>` + name; // vídeos e fotos: a estrela é o botão ao lado
  const isFav = Fav.has(realPath(e));
  li._entry = e;
  li.innerHTML = `<span class="sel-box">${icon('check')}</span>${thumb}<div class="item-body"><div class="item-name">${name}</div>` + itemChips(e) +
    (showPath ? `<div class="item-path">&lrm;${esc(dirname(e.path) || 'Início')}&lrm;</div>` : '') +
    `<div class="item-meta">${esc(meta.join(' · '))}</div>` +
    (resumeTxt ? `<div class="item-resume">${esc(resumeTxt)}</div>` : '') +
    `</div>${isFavMedia(e) ? `<button class="icon-btn item-fav${isFav ? ' on' : ''}" aria-label="${isFav ? 'Remover dos favoritos' : 'Favoritar'}" title="${isFav ? 'Remover dos favoritos' : 'Favoritar'}">${icon(isFav ? 'star' : 'star-o')}</button>` : ''}`
    + `<button class="icon-btn item-more" aria-label="Mais opções"><i class="dots"></i></button>`; // pontos em CSS: um ícone SVG por item deixava a rolagem lenta
  const img = $('img', li);
  if (img) {
    if (e.type === 'image') loadThumb(img, e.path, e.mtime, 240);
    else loadThumb(img, e.path, e.mtime);
  }
  li.onclick = (ev) => {
    if (!ev.target.closest('.item-more') && Admin.click(e, li, ev)) { ev.stopPropagation(); return; }
    if (ev.target.closest('.item-more')) { ev.stopPropagation(); return itemMenu(e); }
    if (ev.target.closest('.item-fav')) { ev.stopPropagation(); return Fav.toggle(realPath(e), e.name); }
    openEntry(e);
  };
  li.onkeydown = (ev) => {
    if (ev.target !== li) return;
    if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); li.click(); }
  };
  if (Admin.selecting && Admin.sel.has(e.path)) li.classList.add('selected');
  // segurar: no modo administrador seleciona (como em gerenciadores de arquivos); senão abre o menu
  bindLongPress(li, () => (Admin.logged ? Admin.startSelect(e, li) : itemMenu(e)));
  return li;
}

function highlightTerms(raw, terms) {
  // destaca termos ignorando acentos no texto bruto e escapa cada trecho com segurança (nunca quebra &amp;)
  const plain = norm(raw);
  if (plain.length !== raw.length) return esc(raw);
  const marks = new Array(raw.length).fill(false);
  for (const t of terms) { if (!t) continue; let i = -1; while ((i = plain.indexOf(t, i + 1)) >= 0) for (let k = i; k < i + t.length; k++) marks[k] = true; }
  let out = ''; let i = 0;
  while (i < raw.length) {
    const m = marks[i]; let j = i + 1;
    while (j < raw.length && marks[j] === m) j++;
    const seg = esc(raw.slice(i, j));
    out += m ? `<mark>${seg}</mark>` : seg;
    i = j;
  }
  return out;
}

function bindLongPress(node, fn) {
  let timer = null; let sx = 0; let sy = 0; let fired = false;
  node.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    fired = false; sx = e.clientX; sy = e.clientY;
    timer = setTimeout(() => { fired = true; navigator.vibrate && navigator.vibrate(15); fn(); }, 550);
  });
  const cancel = () => clearTimeout(timer);
  node.addEventListener('pointermove', (e) => { if (Math.hypot(e.clientX - sx, e.clientY - sy) > 10) cancel(); });
  node.addEventListener('pointerup', cancel);
  node.addEventListener('pointercancel', cancel);
  node.addEventListener('click', (e) => { if (fired) { e.stopPropagation(); e.preventDefault(); fired = false; } }, true);
  node.addEventListener('contextmenu', (e) => { e.preventDefault(); if (!fired) { cancel(); fn(); } });
}

function markPlaying(p) {
  document.querySelectorAll('.item.playing').forEach((n) => n.classList.remove('playing'));
  document.querySelectorAll('.item').forEach((n) => { if (n.dataset.path === p) n.classList.add('playing'); });
}

function openEntry(e) {
  if (e.type === 'dir') { if (Search.open) Search.close(true); return B.load(e.path); }
  if (e.type === 'video' || e.type === 'audio') {
    const siblings = Search.open || dirname(e.path) !== B.path ? null : B.visible().filter((x) => x.type === 'video' || x.type === 'audio')
      .map((x) => ({ ...x, path: x.link || (B.path ? B.path + '/' : '') + x.name }));
    return P.open({ ...e, path: realPath(e) }, { siblings });
  }
  if (e.type === 'image') {
    const imgs = Search.open || dirname(e.path) !== B.path ? null : B.visible().filter((x) => x.type === 'image')
      .map((x) => ({ ...x, path: x.link || (B.path ? B.path + '/' : '') + x.name }));
    return Gallery.show({ ...e, path: realPath(e) }, imgs);
  }
  itemMenu(e);
}

function itemMenu(e) {
  Sheet.open((b) => {
    b.appendChild(el('div', 'sheet-title', esc(e.name)));
    if (e.type === 'video' || e.type === 'audio') {
      Sheet.row(b, { ico: 'play', label: 'Reproduzir', onClick: () => { Sheet.close(); openEntry(e); } });
      if (e.type === 'video') Sheet.row(b, { ico: 'split', label: 'Abrir na tela dividida', value: Split.count ? `${Split.count}/4` : null, onClick: () => { Sheet.close(); whenHistoryIdle(() => Split.add({ ...e, path: realPath(e) })); } });
      if (progress[realPath(e)] && progress[realPath(e)].t > 5) {
        Sheet.row(b, { ico: 'replay', label: 'Reproduzir do início', onClick: () => { Sheet.close(); P.open({ ...e, path: realPath(e) }, { from: 0 }); } });
      }
      if (progress[realPath(e)]) {
        Sheet.row(b, { ico: 'close', label: 'Limpar progresso', onClick: () => { delete progress[realPath(e)]; progressDirty = true; flushProgress(); Sheet.close(); B.render(); } });
      } else {
        Sheet.row(b, { ico: 'check', label: 'Marcar como assistido', onClick: () => { progress[realPath(e)] = { t: 0, d: 1, at: Date.now(), w: true }; progressDirty = true; flushProgress(); Sheet.close(); B.render(); } });
      }
    }
    if (e.type === 'dir') Sheet.row(b, { ico: 'folder', label: 'Abrir pasta', onClick: () => { Sheet.close(); if (Search.open) Search.close(true); B.load(e.path); } });
    else if (dirname(e.path) !== B.path || Search.open) {
      Sheet.row(b, { ico: 'folder', label: 'Abrir pasta', onClick: () => { Sheet.close(); if (Search.open) Search.close(true); B.load(dirname(e.path)); } });
    }
    if (e.link) Sheet.row(b, { ico: 'link', label: 'Ir para a pasta do vídeo original', value: basename(dirname(e.link)), onClick: () => { Sheet.close(); if (Search.open) Search.close(true); B.load(dirname(e.link)); } });
    const fav = Fav.has(realPath(e));
    Sheet.row(b, { ico: fav ? 'star' : 'star-o', label: fav ? 'Remover dos favoritos' : 'Adicionar aos favoritos', onClick: () => { Sheet.close(); Fav.toggle(realPath(e), e.name); } });
    if (e.type === 'dir') {
      Sheet.row(b, { ico: 'link', label: 'Copiar link da pasta', onClick: () => { Sheet.close(); copyText(`${location.origin}/#/${encodeURIComponent(e.path).replace(/%2F/g, '/')}`); } });
      Admin.itemRows(b, e);
      return;
    }
    Sheet.row(b, { ico: 'download', label: 'Baixar', onClick: () => { Sheet.close(); location.href = fileUrl(e.path, { download: 1 }); } });
    Sheet.row(b, { ico: 'link', label: 'Copiar link do arquivo', onClick: () => { Sheet.close(); copyText(location.origin + fileUrl(e.path)); } });
    Admin.itemRows(b, e);
    if (e.size) b.appendChild(el('div', 'sheet-note', esc([fmtSize(e.size), e.mtime ? new Date(e.mtime).toLocaleString('pt-BR') : ''].filter(Boolean).join(' · '))));
  });
}

function sortSubMenu(back) {
  Sheet.open((b) => {
    Sheet.header(b, 'Ordenar por', back);
    for (const [k, label] of SORT_OPTIONS) {
      Sheet.row(b, { label, sel: (prefs.sort || 'name') === k, onClick: () => { prefs.sort = k; savePrefs(); Sheet.close(); B.render(); } });
    }
  });
}
function filterSubMenu(back) {
  Sheet.open((b) => {
    Sheet.header(b, 'Mostrar', back);
    for (const [k, [label]] of Object.entries(VIEW_FILTERS)) {
      Sheet.row(b, { label, sel: (prefs.viewFilter || 'all') === k, onClick: () => { Sheet.close(); setViewFilter(k); } });
    }
  });
}
function browserMenu() {
  Sheet.open((b) => {
    if (B.path) {
      const fav = Fav.has(B.path);
      Sheet.row(b, { ico: fav ? 'star' : 'star-o', label: fav ? 'Remover pasta dos favoritos' : 'Favoritar esta pasta', onClick: () => { Sheet.close(); Fav.toggle(B.path); } });
    }
    const curSort = (SORT_OPTIONS.find(([k]) => k === prefs.sort) || SORT_OPTIONS[0])[1];
    const curFilter = (VIEW_FILTERS[prefs.viewFilter || 'all'] || VIEW_FILTERS.all)[0];
    Sheet.header(b, 'Exibição e Aparência');
    Sheet.row(b, { ico: 'sort', label: 'Ordenar por', value: curSort, chevron: true, onClick: () => sortSubMenu(browserMenu) });
    Sheet.row(b, { ico: 'autoplay', label: 'Mostrar', value: curFilter, chevron: true, onClick: () => filterSubMenu(browserMenu) });
    Sheet.row(b, { ico: 'palette', label: 'Aparência e tema', value: `${(THEMES[prefs.theme] || THEMES.dark).label} · ${(ACCENTS[prefs.accent] || ACCENTS.purple).label}`, chevron: true, onClick: () => appearanceMenu(browserMenu) });
    if (typeof Panic !== 'undefined') Sheet.row(b, { ico: 'eye-off', label: 'Botão de emergência', value: Panic.enabled ? 'Ligado' : 'Desligado', chevron: true, onClick: () => Panic.menu(browserMenu) });
    Sheet.row(b, { ico: 'video', label: 'Somente mídia e pastas', toggle: true, on: prefs.mediaOnly, onClick: (ev) => { prefs.mediaOnly = !prefs.mediaOnly; savePrefs(); ev.currentTarget.classList.toggle('on', prefs.mediaOnly); B.render(); } });
    Sheet.row(b, { ico: 'autoplay', label: 'Prévia em vídeo nas miniaturas', toggle: true, on: prefs.previews, onClick: (ev) => { prefs.previews = !prefs.previews; savePrefs(); ev.currentTarget.classList.toggle('on', prefs.previews); if (!prefs.previews) Preview.stop(); else Preview.refresh(); } });
    Sheet.row(b, { ico: prefs.view === 'grid' ? 'list' : 'grid', label: prefs.view === 'grid' ? 'Ver em lista' : 'Ver em grade', onClick: () => { toggleView(); Sheet.close(); } });
    Sheet.row(b, { ico: 'refresh', label: 'Atualizar pasta', onClick: () => { Sheet.close(); B.load(B.path, false); } });
    Sheet.row(b, { ico: 'hq', label: 'Cor estável do vídeo', value: COLOR_MODES[prefs.colorFix || 'off'], chevron: true, onClick: () => colorMenu(browserMenu) });
    Sheet.row(b, { ico: 'video', label: 'Usar na TV', chevron: true, onClick: () => tvMenu(browserMenu) });
    Sheet.row(b, { ico: 'help', label: 'Atalhos de teclado', chevron: true, onClick: () => shortcutsModal(browserMenu) });
    // andamento da preparação de miniaturas/prévias em segundo plano
    const pg = el('div', 'sheet-note hidden'); b.appendChild(pg);
    api('pregen').then((r) => {
      if (r.enabled && r.running && r.total) { pg.textContent = `Preparando miniaturas e prévias em segundo plano: ${r.done} de ${r.total}${r.paused ? ' (em pausa enquanto alguém assiste ou navega)' : ''}`; pg.classList.remove('hidden'); }
    }).catch(() => {});
    if (Tags.list.length) Sheet.row(b, { ico: 'person', label: 'Todas as pessoas (A–Z)', value: String(Tags.list.length), chevron: true, onClick: () => { Sheet.close(); whenHistoryIdle(() => TagIndex.show(Tags)); } });
    if (Labels.list.length) Sheet.row(b, { ico: 'tag', label: 'Todas as tags (A–Z)', value: String(Labels.list.length), chevron: true, onClick: () => { Sheet.close(); whenHistoryIdle(() => TagIndex.show(Labels)); } });
    Admin.menuRows(b);
    Sheet.row(b, { ico: 'search', label: 'Reindexar pesquisa', onClick: async () => { Sheet.close(); toast('Reindexando…'); try { const r = await api('reindex'); toast(`${r.count.toLocaleString('pt-BR')} itens indexados`); } catch (e) { toast(e.message); } } });
  });
}
function toggleView() { prefs.view = prefs.view === 'grid' ? 'list' : 'grid'; savePrefs(); B.renderChrome(); B.render(); }

addEventListener('scroll', () => { if (!Search.open) store.set('scroll:' + B.path, Math.round(scrollY)); }, { passive: true });
$('#btn-up').onclick = () => B.load(B.tagView ? '' : dirname(B.path));
$('#brand').onclick = () => B.load('');
if (deskMQ.addEventListener) deskMQ.addEventListener('change', () => { if (!B.path && !B.tagView) $('#title').textContent = deskMQ.matches ? 'Início' : 'Zima Video'; });
$('#btn-view').onclick = toggleView;
// cor estável: impede o Chromium de mandar o vídeo para o plano de hardware (só promove vídeos 100% opacos e
// sem efeitos), então ele continua sendo desenhado pelo navegador com a mesma cor da página.
//   off = desligado · light = opacidade 99,9% · strong = filtro neutro + opacidade (padrão no Windows: confirmado
//   num monitor HDR em que só a opacidade não bastava)
const COLOR_MODES = { off: 'Desligada', light: 'Leve', strong: 'Forte' };
function setColorMode(m) {
  if (!COLOR_MODES[m]) m = 'off';
  prefs.colorFix = m; savePrefs();
  document.body.classList.toggle('cf-light', m === 'light');
  document.body.classList.toggle('cf-strong', m === 'strong');
}
function colorMenu(back) {
  Sheet.open((b) => {
    Sheet.header(b, 'Cor estável do vídeo', back);
    b.appendChild(el('div', 'sheet-note', 'Em alguns monitores (principalmente com HDR do Windows ligado, no Chrome/Edge) a cor do vídeo muda quando ele começa a tocar — o navegador passa o vídeo para um plano de hardware onde o driver altera as cores. Esta opção mantém o vídeo desenhado pelo navegador, com a cor da página.'));
    for (const [k, label] of Object.entries(COLOR_MODES)) {
      const desc = { off: 'Comportamento padrão do navegador', light: 'Só opacidade 99,9% — mais leve, mas pode não bastar', strong: 'Filtro neutro — recomendado (um pouco mais de GPU)' }[k];
      Sheet.row(b, { label: `${label} — ${desc}`, sel: (prefs.colorFix || 'off') === k, onClick: () => { setColorMode(k); colorMenu(back); } });
    }
    b.appendChild(el('div', 'sheet-note', 'Com a cor estável ligada, realces de vídeo do driver (ex.: RTX Video Super Resolution/HDR da NVIDIA) deixam de ser aplicados.'));
  });
}
setColorMode(prefs.colorFix || (IS_WIN_CHROMIUM ? 'strong' : 'off'));

// modo discreto: esconde e bloqueia o download das miniaturas — a prévia em vídeo continua funcionando
function setDiscreet(on, announce = true) {
  prefs.discreet = on; savePrefs();
  document.body.classList.toggle('discreet', on);
  const b = $('#btn-discreet');
  b.innerHTML = icon(on ? 'eye-off' : 'eye');
  b.classList.toggle('on', on);
  b.title = on ? 'Mostrar miniaturas (D)' : 'Modo discreto: esconder miniaturas (D)';
  if (!on) {
    document.querySelectorAll('img').forEach((img) => {
      if (img._lazyThumb) { const { p, v, w } = img._lazyThumb; loadThumb(img, p, v, w); }
    });
  } else {
    cancelPendingImages();
  }
  if (announce) toast(on ? 'Modo discreto: miniaturas ocultas' : 'Miniaturas visíveis', null, null, 1800);
}
$('#btn-discreet').onclick = () => setDiscreet(!prefs.discreet);
setDiscreet(!!prefs.discreet, false);
$('#btn-menu').onclick = browserMenu;

// ===================================================================== pesquisa
const Search = {
  open: false, scope: 'here', seq: 0, timer: null,
  show() {
    if (this.open) return;
    this.open = true;
    $('#search').classList.remove('hidden');
    $('#scope-here').classList.toggle('hidden', !B.path);
    if (!B.path) this.setScope('all');
    $('#chip-media').classList.toggle('active', prefs.mediaOnly);
    syncBodyLock();
    pushLayer('search', () => this.hide());
    setTimeout(() => $('#search-input').focus(), 50);
    if ($('#search-input').value) this.run();
  },
  hide() { Preview.stop(); Preview.schedule(500); this.open = false; $('#search').classList.add('hidden'); syncBodyLock(); $('#search-input').blur(); },
  close(silent) { if (silent) { dropLayer('search'); this.hide(); history.replaceState({ dir: B.path }, '', location.href); } else closeLayer('search'); },
  setScope(s) {
    this.scope = s;
    document.querySelectorAll('.chip[data-scope]').forEach((c) => c.classList.toggle('active', c.dataset.scope === s));
  },
  async run() {
    const q = $('#search-input').value.trim();
    $('#search-clear').classList.toggle('hidden', !q);
    const res = $('#search-results');
    const seq = ++this.seq;
    if (q.length < 2) { res.innerHTML = ''; $('#search-status').textContent = q ? 'Digite ao menos 2 letras' : ''; return; }
    $('#search-status').textContent = 'Pesquisando…';
    try {
      const r = await api('search', { q, scope: this.scope === 'here' ? B.path : '', media: prefs.mediaOnly ? 1 : 0 });
      if (seq !== this.seq) return;
      const terms = norm(q).split(/\s+/).filter(Boolean);
      res.innerHTML = '';
      const frag = document.createDocumentFragment();
      for (const e of r.results) frag.appendChild(renderItem(e, { showPath: true, highlight: terms }));
      res.appendChild(frag);
      Preview.schedule(600);
      $('#search-status').textContent = r.total ? `${r.total.toLocaleString('pt-BR')} resultado(s)` + (r.total > r.results.length ? ` — mostrando ${r.results.length}` : '') : 'Nada encontrado';
    } catch (e) {
      if (seq === this.seq) $('#search-status').textContent = e.message;
    }
  },
};
$('#btn-search').onclick = () => Search.show();
$('#search-close').onclick = () => Search.close();
$('#search-input').addEventListener('input', () => { clearTimeout(Search.timer); Search.timer = setTimeout(() => Search.run(), 250); });
$('#search-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') { clearTimeout(Search.timer); Search.run(); e.target.blur(); } });
$('#search-clear').onclick = () => { $('#search-input').value = ''; Search.run(); $('#search-input').focus(); };
document.querySelectorAll('.chip[data-scope]').forEach((c) => { c.onclick = () => { Search.setScope(c.dataset.scope); Search.run(); }; });
$('#chip-media').onclick = (e) => { prefs.mediaOnly = !prefs.mediaOnly; savePrefs(); e.currentTarget.classList.toggle('active', prefs.mediaOnly); Search.run(); B.render(); };


// ===================================================================== legendas (renderização própria)
function parseVTT(text) {
  const cues = [];
  const toSec = (t) => { const p = t.trim().replace(',', '.').split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; };
  for (const block of text.replace(/\r/g, '').split(/\n{2,}/)) {
    const lines = block.split('\n');
    const i = lines.findIndex((l) => l.includes('-->'));
    if (i < 0) continue;
    const [a, b] = lines[i].split('-->');
    const start = toSec(a); const end = toSec(b.trim().split(/\s+/)[0]);
    if (!isFinite(start) || !isFinite(end)) continue;
    let html = esc(lines.slice(i + 1).join('\n').replace(/\{\\[^}]*\}/g, ''))
      .replace(/&lt;(\/?)(i|b|u)&gt;/gi, '<$1$2>')
      .replace(/&lt;[^&]*?&gt;/g, '');
    if (html.trim()) cues.push({ start, end, html });
  }
  cues.sort((x, y) => x.start - y.start);
  return cues;
}

// ===================================================================== prévia em vídeo nas miniaturas (estilo YouTube)
// Celular: a miniatura mais centralizada toca sozinha quando a rolagem para.
// Desktop: toca ao passar o mouse.
const previewUrl = (thumb) => `/api/preview?${qs({ path: thumb.dataset.pv, v: thumb.dataset.pvv || null })}`;
const Preview = {
  el: null, cur: null, timer: null, hoverTimer: null, failed: new Set(),
  get enabled() {
    const c = navigator.connection;
    return prefs.previews && !(c && c.saveData) && P.state !== 'max' && !document.hidden;
  },
  video() {
    if (!this.el) {
      const v = document.createElement('video');
      v.className = 'pv'; v.muted = true; v.defaultMuted = true; v.loop = true; v.playsInline = true;
      v.setAttribute('playsinline', ''); v.setAttribute('muted', ''); v.preload = 'auto'; v.disablePictureInPicture = true;
      v.addEventListener('playing', () => v.classList.add('on'));
      v.addEventListener('seeked', () => v.classList.add('on'));
      v.addEventListener('loadedmetadata', () => { if (this.scrubFrac != null) v.currentTime = this.scrubFrac * v.duration * 0.999; });
      v.addEventListener('timeupdate', () => { const bar = v.parentNode && v.parentNode.querySelector('.pv-bar'); if (bar && v.duration) bar.style.width = (v.currentTime / v.duration) * 100 + '%'; });
      v.addEventListener('error', () => { if (this.cur) this.failed.add(this.cur.dataset.pv); this.stop(); });
      this.el = v;
    }
    return this.el;
  },
  // arrastar o dedo na horizontal sobre a miniatura: percorre a prévia na posição do dedo
  scrub(thumb, frac) {
    if (this.cur !== thumb) { this.start(thumb, true); if (this.cur !== thumb) return; }
    const v = this.el;
    this.scrubFrac = frac;
    v.pause();
    if (v.duration) v.currentTime = frac * v.duration * 0.999;
    const bar = thumb.querySelector('.pv-bar'); if (bar) { bar.style.transition = 'none'; bar.style.width = frac * 100 + '%'; }
  },
  endScrub() {
    if (!this.cur) return;
    const bar = this.cur.querySelector('.pv-bar'); if (bar) bar.style.transition = '';
    this.scrubFrac = null;
    this.el.play().catch(() => {});
  },
  warmed: new Set(),
  warm(thumb) {
    // baixa a prévia antes de mostrar: quando o vídeo aparece, já está no cache do navegador
    if (!prefs.previews || this.failed.has(thumb.dataset.pv)) return;
    const url = previewUrl(thumb);
    if (this.warmed.has(url)) return;
    this.warmed.add(url);
    fetch(url).then((r) => (r.ok ? r.blob() : Promise.reject())).catch(() => { this.warmed.delete(url); });
  },
  start(thumb, force = false) {
    if (!thumb || this.cur === thumb || (!this.enabled && !force) || this.failed.has(thumb.dataset.pv)) return;
    this.stop();
    this.cur = thumb;
    const v = this.video();
    v.classList.remove('on');
    thumb.appendChild(v);
    if (!thumb.querySelector('.pv-bar')) thumb.appendChild(el('div', 'pv-bar'));
    thumb.classList.add('previewing');
    v.src = previewUrl(thumb);
    v.play().catch(() => {});
  },
  stop() {
    if (!this.cur) return;
    const v = this.el;
    v.pause(); v.classList.remove('on'); v.removeAttribute('src');
    try { v.load(); } catch { /* ignore */ }
    v.remove();
    this.cur.classList.remove('previewing');
    const bar = this.cur.querySelector('.pv-bar'); if (bar) bar.remove();
    this.cur = null;
  },
  // escolhe a miniatura mais próxima do centro da tela, totalmente visível
  pick() {
    if (!IS_TOUCH || !this.enabled) { if (!this.enabled) this.stop(); return; }
    const scope = Search.open ? $('#search') : document;
    const top = Search.open ? $('.search-bar').getBoundingClientRect().bottom : $('#crumbs').getBoundingClientRect().bottom;
    const bottom = innerHeight - (P.state === 'mini' ? 80 : 0);
    // o ponto-alvo acompanha a rolagem: no topo da página escolhe o primeiro vídeo visível, no fim o último
    const sc = Search.open ? $('#search') : document.scrollingElement;
    const max = sc.scrollHeight - sc.clientHeight;
    const f = max > 40 ? clamp(sc.scrollTop / max, 0, 1) : 0;
    const target = top + (bottom - top) * f;
    let best = null; let bestD = Infinity;
    for (const t of scope.querySelectorAll('.thumb[data-pv]')) {
      if (this.failed.has(t.dataset.pv)) continue;
      const r = t.getBoundingClientRect();
      if (!r.width || r.top < top - 1 || r.bottom > bottom + 1 || r.left < -1 || r.right > innerWidth + 1) continue;
      const d = f === 0 ? r.top - top : f === 1 ? bottom - r.bottom : Math.abs((r.top + r.bottom) / 2 - target);
      if (d < bestD) { bestD = d; best = t; }
    }
    if (best) this.start(best); else this.stop();
  },
  schedule(delay = 450) { clearTimeout(this.timer); this.timer = setTimeout(() => this.pick(), delay); },
  refresh() { if (this.cur && !document.contains(this.cur)) { this.cur = null; } this.schedule(600); },
};
const onScrollPv = () => {
  // rolando: a prévia atual some se sair da tela; a nova começa quando a rolagem para
  if (Preview.cur) { const r = Preview.cur.getBoundingClientRect(); if (r.bottom < 0 || r.top > innerHeight) Preview.stop(); }
  Preview.schedule();
};
addEventListener('scroll', onScrollPv, { passive: true });
(() => {
  let s = null;
  document.addEventListener('pointerdown', (e) => {
    if (e.pointerType === 'mouse') return;
    const t = e.target.closest && e.target.closest('.item .thumb[data-pv]');
    if (!t || !prefs.previews) return;
    s = { t, x: e.clientX, y: e.clientY, id: e.pointerId, on: false };
  }, true);
  document.addEventListener('pointermove', (e) => {
    if (!s || e.pointerId !== s.id) return;
    const dx = e.clientX - s.x; const dy = e.clientY - s.y;
    if (!s.on) {
      if (Math.abs(dy) > 12 && Math.abs(dy) > Math.abs(dx)) { s = null; return; } // é rolagem
      if (Math.abs(dx) < 10) return;
      s.on = true; Preview.suppressClick = true;
      try { s.t.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    }
    const r = s.t.getBoundingClientRect();
    Preview.scrub(s.t, clamp((e.clientX - r.left) / r.width, 0, 1));
  }, true);
  const end = (e) => {
    if (!s || e.pointerId !== s.id) return;
    if (s.on) { Preview.endScrub(); setTimeout(() => { Preview.suppressClick = false; }, 50); }
    s = null;
  };
  document.addEventListener('pointerup', end, true);
  document.addEventListener('pointercancel', end, true);
  document.addEventListener('click', (e) => { if (Preview.suppressClick) { e.stopPropagation(); e.preventDefault(); Preview.suppressClick = false; } }, true);
})();
$('#search').addEventListener('scroll', onScrollPv, { passive: true });
$('#continue-list').addEventListener('scroll', onScrollPv, { passive: true });
addEventListener('resize', () => Preview.schedule());
document.addEventListener('visibilitychange', () => { if (document.hidden) Preview.stop(); else Preview.schedule(); });
// desktop: passar o mouse
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const t = e.target.closest && e.target.closest('.thumb[data-pv]');
  if (!t || t === Preview.cur) return;
  Preview.warm(t);
  clearTimeout(Preview.hoverTimer);
  Preview.hoverTimer = setTimeout(() => Preview.start(t), 350);
});
document.addEventListener('pointerover', (e) => {
  if (e.pointerType !== 'mouse') return;
  const li = e.target.closest && e.target.closest('.item.dir');
  if (li && li.dataset.path) B.prefetch(li.dataset.path);
});
document.addEventListener('pointerout', (e) => {
  if (e.pointerType !== 'mouse') return;
  const t = e.target.closest && e.target.closest('.thumb[data-pv]');
  if (!t || (e.relatedTarget && t.contains(e.relatedTarget))) return;
  clearTimeout(Preview.hoverTimer);
  if (Preview.cur === t) Preview.stop();
});

// ===================================================================== player
const video = $('#video');
const stage = $('#stage');
const player = $('#player');

const VCODEC = { h264: 'avc1.640028', hevc: 'hvc1.1.6.L120.90', vp9: 'vp09.00.40.08', vp8: 'vp8', av1: 'av01.0.08M.08', theora: 'theora' };
const ACODEC = { aac: 'mp4a.40.2', mp3: 'mp4a.6B', opus: 'opus', vorbis: 'vorbis', flac: 'flac', ac3: 'ac-3', eac3: 'ec-3', alac: 'alac' };
const CONTAINER = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg' };
const AUDIO_DIRECT = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs="opus"', webm: 'audio/webm' };
const LANG = { por: 'Português', pt: 'Português', 'pt-br': 'Português (BR)', eng: 'Inglês', en: 'Inglês', spa: 'Espanhol', es: 'Espanhol', jpn: 'Japonês', ja: 'Japonês', fre: 'Francês', fra: 'Francês', fr: 'Francês', ger: 'Alemão', deu: 'Alemão', de: 'Alemão', ita: 'Italiano', it: 'Italiano', kor: 'Coreano', ko: 'Coreano', chi: 'Chinês', zho: 'Chinês', rus: 'Russo', und: '' };
const langName = (l) => (l && (LANG[l.toLowerCase()] ?? l.toUpperCase())) || '';
const isPt = (s) => /(^|[^a-z])(pt|por|pt-br|ptbr|portugu)/i.test(s || '');

function videoPlayable(info, container) {
  const v = info.video;
  if (!v) return true;
  if (v.codec === 'h264' && /10|12|422|444/.test(v.pix_fmt || '')) return false; // High10 etc. não decodificam em navegadores
  const c = VCODEC[v.codec];
  return !!c && video.canPlayType(`${container}; codecs="${c}"`) !== '';
}
function canDirect(item, info, audioIdx) {
  const ext = extname(item.path);
  if (audioIdx > 0 && info.audio.length > 1) return false;
  if (!info.video) {
    const m = AUDIO_DIRECT[ext];
    return !!m && video.canPlayType(m) !== '';
  }
  const container = CONTAINER[ext];
  if (!container) return false;
  if (!videoPlayable(info, container)) return false;
  const a = info.audio[0];
  if (a) {
    const ac = ACODEC[a.codec];
    if (!ac || video.canPlayType(`${container}; codecs="${VCODEC[info.video.codec]},${ac}"`) === '') return false;
  }
  return true;
}

let hlsLib = null;
function loadHls() {
  if (window.Hls) return Promise.resolve(window.Hls);
  if (hlsLib) return hlsLib;
  hlsLib = new Promise((res, rej) => {
    const s = el('script'); s.src = 'vendor/hls.light.min.js';
    s.onload = () => res(window.Hls); s.onerror = () => rej(new Error('Falha ao carregar hls.js'));
    document.head.appendChild(s);
  });
  return hlsLib;
}

// ---------- animação contínua entre player cheio e mini player (FLIP)
// O vídeo encolhe/cresce acompanhando o dedo até a posição exata do mini player.
const Morph = {
  // posição que o vídeo ocupa em um estado, medida aplicando a classe por um instante (sem pintar)
  rectFor(state) {
    const cls = player.className; const st = player.getAttribute('style');
    player.classList.remove('max', 'mini', 'hidden'); player.classList.add(state, 'flip');
    player.style.transform = '';
    const r = stage.getBoundingClientRect();
    player.className = cls; if (st == null) player.removeAttribute('style'); else player.setAttribute('style', st);
    return r;
  },
  // p = 0 → posição "from" (player cheio); p = 1 → posição "to" (mini)
  set(p, from, to) {
    const sx = 1 + (to.width / from.width - 1) * p; const sy = 1 + (to.height / from.height - 1) * p;
    stage.style.transformOrigin = '0 0';
    stage.style.transform = `translate(${(to.left - from.left) * p}px, ${(to.top - from.top) * p}px) scale(${sx}, ${sy})`;
    stage.style.borderRadius = `${10 * p}px`;
    const bgRgb = document.documentElement.dataset.theme === 'light' ? '255,255,255' : '15,15,16';
    player.style.backgroundColor = `rgba(${bgRgb},${(1 - p).toFixed(3)})`;
    const o = String(Math.max(0, 1 - p * 3.5)); const tr = p ? `translateY(${(p * 120).toFixed(1)}px)` : '';
    for (const part of this.detailParts()) { part.style.opacity = o; part.style.transform = tr; }
  },
  // no layout de duas colunas do computador, #details é "display: contents" (sem caixa própria): opacidade e
  // transform nele não têm efeito — sem isso a lista lateral ficava visível e sumia de uma vez (piscava)
  detailParts() {
    const d = $('#details');
    return getComputedStyle(d).display === 'contents' ? [...d.children] : [d];
  },
  clear() {
    stage.style.transform = ''; stage.style.transformOrigin = ''; stage.style.borderRadius = '';
    player.style.backgroundColor = '';
    for (const part of [$('#details'), ...$('#details').children]) { part.style.opacity = ''; part.style.transform = ''; }
  },
  tween(p0, p1, from, to, ms, done) {
    cancelAnimationFrame(this.raf);
    const t0 = performance.now();
    const ease = (x) => 1 - Math.pow(1 - x, 3);
    const step = (now) => {
      const k = Math.min(1, (now - t0) / ms);
      this.set(p0 + (p1 - p0) * ease(k), from, to);
      if (k < 1) this.raf = requestAnimationFrame(step); else done && done();
    };
    this.raf = requestAnimationFrame(step);
  },
};

const P = {
  item: null, info: null, mode: null, offset: 0, pendingAbs: null, audio: 0, quality: 0, hls: null,
  cues: null, subSel: null, siblings: [], state: 'hidden', fs: false, triedModes: [],
  lastSave: 0, loadSeq: 0, wantPlay: true, upnextTimer: null,

  // tempo absoluto (no modo remux o <video> começa do zero a cada seek no servidor)
  // durante um pulo ainda não concluído (REMUX), o tempo é o pedido — assim vários "avançar" seguidos se somam
  time() { if (this.mode === 'remux' && this.pendingAbs != null) return this.pendingAbs; return (this.mode === 'remux' ? this.offset : 0) + (video.currentTime || 0); },
  duration() { return (this.info && this.info.duration) || (isFinite(video.duration) ? video.duration : 0); },

  async open(item, { siblings = null, from = null } = {}) {
    this.saveProgress();
    const seq = ++this.loadSeq;
    this.cancelUpnext();
    if (siblings) this.siblings = siblings;
    else if (!this.siblings.some((s) => s.path === item.path)) { this.siblings = []; this.loadSiblings(item); }
    this.item = item;
    this.watched = 0; this.viewCounted = false; this.lastCT = null;
    this.info = null; this.cues = null; this.subSel = null; this.triedModes = [];
    $('#subs').innerHTML = '';
    clearPreview($('#seek-img')); clearPreview($('#scrub-hint img'));
    if (item.type !== 'audio') Storyboard.load(item); else Storyboard.path = null;
    this.showState('max');
    const title = item.type === 'video' ? stripExt(item.name) : item.name;
    $('#ctrl-title').textContent = title; $('#mini-title').textContent = title; $('#d-title').textContent = title;
    $('#mini-sub').textContent = dirname(item.path) || 'Início';
    $('#d-meta').textContent = 'Carregando…';
    $('#mode-badge').textContent = '';
    this.destroySource();
    spinner(true);
    this.renderDetails();
    this.updateFav();
    markPlaying(item.path);
    try {
      const info = await api('info', { path: item.path });
      if (seq !== this.loadSeq) return;
      this.info = info;
    } catch (e) {
      if (seq !== this.loadSeq) return;
      spinner(false);
      toast('Não foi possível ler o arquivo: ' + e.message, null, null, 5000);
      $('#d-meta').textContent = e.message;
      return;
    }
    const info = this.info;
    this.setPortrait(!!(info.video && info.video.height > info.video.width));
    $('#audio-art').classList.toggle('hidden', !!info.video);
    if (!info.video) {
      const art = $('#audio-art'); art.innerHTML = icon('audio');
      const img = new Image(); img.onload = () => { if (img.naturalWidth > 1) { art.innerHTML = ''; art.appendChild(img); } }; img.src = thumbUrl(item.path, null, 640, item.mtime);
    }
    // faixa de áudio preferida
    this.audio = 0;
    const prefA = prefs.audioLang && info.audio.findIndex((a) => a.lang === prefs.audioLang);
    if (prefA > 0) this.audio = prefA;
    else { const d = info.audio.findIndex((a) => a.default); if (d > 0) this.audio = d; }
    this.quality = 0;
    this.renderMeta();
    // retomar
    const pr = progress[item.path];
    let start = 0;
    if (from != null) start = from;
    else if (pr && pr.t > 10 && !pr.w && pr.t < this.duration() - 10) {
      start = pr.t;
      toast(`Continuando de ${fmtTime(start)}`, 'Do início', () => this.seek(0), 4000);
    }
    this.mode = this.pickMode();
    this.wantPlay = true;
    this.load(start);
    this.autoSubtitle();
    this.setupMediaSession();
    this.updateCC();
  },

  pickMode(skip = []) {
    const order = [];
    if (this.quality === 0 && canDirect(this.item, this.info, this.audio)) order.push('direct');
    if (this.quality === 0 && !IS_APPLE && videoPlayable(this.info, 'video/mp4')) order.push('remux');
    order.push('hls');
    return order.find((m) => !skip.includes(m)) || null;
  },

  destroySource() {
    if (this.hls) { this.hls.destroy(); this.hls = null; }
    video.removeAttribute('src');
    try { video.load(); } catch { /* ignore */ }
  },

  async load(t = 0) {
    const seq = ++this.loadSeq;
    const item = this.item;
    const wasPlaying = this.wantPlay;
    this.pendingAbs = null;
    this.destroySource();
    spinner(true);
    const mode = this.mode;
    this.triedModes.includes(mode) || this.triedModes.push(mode);
    $('#mode-badge').textContent = { direct: '', remux: 'REMUX', hls: this.quality ? `${this.quality}p` : 'CONV' }[mode] || '';
    video.playbackRate = prefs.rate;
    if (mode === 'direct') {
      video.src = fileUrl(item.path);
      this.offset = 0;
      if (t > 0) video.addEventListener('loadedmetadata', () => {
  if (P.info && P.info.video && video.videoWidth) P.setPortrait(video.videoHeight > video.videoWidth); video.currentTime = t; }, { once: true });
    } else if (mode === 'remux') {
      if (REMUX_EXACT || !this.info.video) {
        this.offset = t;
        video.src = `/api/stream?${qs({ path: item.path, t: t.toFixed(3), audio: this.audio, mode: 'remux', exact: 1 })}`;
      } else {
        // o servidor diz onde buscar (s) e onde o vídeo realmente começa (l = deslocamento da linha do tempo).
        // Enquanto o plano não chega, o tempo do player é o ponto pedido (pendingAbs): "avançar" seguidos se
        // somam a partir dele, e não do zero
        this.pendingAbs = t;
        let plan = { s: t, l: t };
        try { plan = await api('remux-plan', { path: item.path, t: t.toFixed(3) }); } catch { /* usa t */ }
        if (seq !== this.loadSeq) return;
        const want = this.pendingAbs; this.pendingAbs = null;
        if (Math.abs(want - t) > 2) return this.load(want); // pediram outro ponto enquanto o plano vinha
        this.offset = plan.l;
        video.src = `/api/stream?${qs({ path: item.path, t: plan.s.toFixed(3), audio: this.audio, mode: 'remux' })}`;
      }
    } else {
      this.offset = 0;
      const src = `/api/hls/index.m3u8?${qs({ path: item.path, h: this.quality, audio: this.audio })}`;
      const nativeHls = video.canPlayType('application/vnd.apple.mpegurl') !== '';
      let Hls = null;
      if (!(IS_APPLE && nativeHls)) { try { Hls = await loadHls(); } catch { /* fallback nativo */ } }
      if (seq !== this.loadSeq) return;
      if (Hls && Hls.isSupported()) {
        const pol = { maxTimeToFirstByteMs: 90000, maxLoadTimeMs: 180000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 } };
        const hls = new Hls({ startPosition: t, maxBufferLength: 40, maxMaxBufferLength: 90, backBufferLength: 60, fragLoadPolicy: { default: pol }, enableWorker: true });
        this.hls = hls;
        hls.on(Hls.Events.ERROR, (_, d) => {
          if (!d.fatal) return;
          if (d.type === Hls.ErrorTypes.MEDIA_ERROR) { hls.recoverMediaError(); return; }
          this.fail('Erro na conversão: ' + (d.details || ''));
        });
        hls.loadSource(src);
        hls.attachMedia(video);
      } else if (nativeHls) {
        video.src = src;
        if (t > 0) video.addEventListener('loadedmetadata', () => { video.currentTime = t; }, { once: true });
      } else return this.fail('Este navegador não suporta HLS');
    }
    if (wasPlaying) video.play().catch(() => { /* autoplay bloqueado → usuário toca no play */ updatePlayBtn(); showControls(); });
  },

  fail(msg) {
    if (!this.item || !this.info) return;
    const t = this.time();
    const next = this.pickMode(this.triedModes);
    if (next) {
      console.warn(`[player] modo ${this.mode} falhou (${msg}), tentando ${next}`);
      this.mode = next;
      this.load(t);
      return;
    }
    spinner(false);
    // conversão recusada porque o NAS já está no limite: explica em vez de "erro de mídia"
    const item = this.item;
    api('load').then((l) => {
      if (this.item !== item) return;
      if (l.transcodes >= l.transcodeMax) toast('O NAS já está convertendo outros vídeos agora. Tente de novo em instantes ou escolha a qualidade Original.', null, null, 7000);
      else toast(msg || 'Não foi possível reproduzir este arquivo', null, null, 6000);
    }).catch(() => toast(msg || 'Não foi possível reproduzir este arquivo', null, null, 6000));
  },

  seek(t) {
    const d = this.duration();
    t = clamp(t, 0, d ? d - 0.25 : Infinity);
    if (this.mode === 'remux') {
      const rel = t - this.offset;
      if (this.pendingAbs != null) this.pendingAbs = t; // o plano do último pulo ainda não chegou: só muda o destino
      else if (rel >= 0 && inBuffered(rel)) { video.currentTime = rel; }
      else { this.wantPlay = !video.paused || this.wantPlay; this.load(t); }
    } else video.currentTime = t;
    this.cancelUpnext();
    updateTime();
  },
  seekBy(dt) { this.seek(this.time() + dt); },

  togglePlay() {
    if (!this.item) return;
    if (video.paused || video.ended) { if (video.ended) this.seek(0); this.wantPlay = true; video.play().catch(() => {}); }
    else { this.wantPlay = false; video.pause(); }
  },

  saveProgress() {
    if (!this.item || !this.info) return;
    const d = this.duration();
    if (d > 30) setProgress(this.item.path, this.time(), d);
  },

  // ---------- estados da janela: max | mini | hidden
  showState(s) {
    const prev = this.state;
    this.state = s;
    player.classList.remove('hidden', 'max', 'mini', 'dragging', 'leaving', 'flip');
    if (this.morphing) player.classList.add('flip');
    player.style.transform = ''; player.style.opacity = '';
    if (s === 'hidden') { player.classList.add('hidden'); syncBodyLock(); Preview.schedule(500); return; }
    player.classList.add(s);
    syncBodyLock();
    if (s === 'max') Preview.stop(); else Preview.schedule(500);
    if (s === 'max' && prev !== 'max') pushLayer('player', () => this.minimize(true));
    if (s === 'max') { player.scrollTop = 0; showControls(); }
  },
  minimize(fromHistory = false, p0 = 0, from = null, to = null) {
    if (this.state !== 'max') return;
    if (this.fs) {
      if (this.fsLayer) { this.fsLayer = false; dropLayer('fs'); } // a entrada extra do histórico é consumida abaixo
      this.exitFullscreen(true);
    }
    if (!fromHistory) { this.pendingMorph = { p0, from, to }; closeLayer('player'); return; }
    const m = this.pendingMorph || {}; this.pendingMorph = null;
    hideControls();
    player.scrollTop = 0;
    from = m.from || stage.getBoundingClientRect(); to = m.to || Morph.rectFor('mini');
    this.morphing = true;
    Morph.tween(m.p0 || 0, 1, from, to, 230, () => {
      Morph.clear(); this.showState('mini'); this.morphing = false;
    });
  },
  maximize() {
    if (this.state !== 'mini') return;
    const from = stage.getBoundingClientRect(); // posição atual do mini (inclusive se arrastado)
    this.morphing = true;
    this.showState('max');
    const to = stage.getBoundingClientRect();
    Morph.set(1, to, from);
    Morph.tween(1, 0, to, from, 260, () => { Morph.clear(); this.morphing = false; player.classList.remove('flip'); });
  },
  close() {
    this.saveProgress(); flushProgress();
    this.loadSeq++;
    this.cancelUpnext();
    if (this.state === 'max') { dropLayer('player'); goBack(); }
    if (this.fs) this.exitFullscreen();
    this.destroySource();
    this.item = null; this.info = null;
    this.showState('hidden');
    markPlaying(null);
    if ('mediaSession' in navigator) navigator.mediaSession.metadata = null;
    B.render();
  },

  // ---------- tela cheia
  // Tela cheia em dois modos:
  //  • "do sistema" (Fullscreen API): esconde as barras do navegador e permite travar a orientação;
  //  • "própria" (CSS): o player ocupa a tela toda sem avisar o sistema.
  // Dentro de apps (WebView do Android, ex.: app ZimaOS) a tela cheia do sistema faz o app girar a
  // tela para deitado e a trava de orientação não existe — vídeo vertical usa a tela cheia própria.
  async enterFullscreen(native = null) {
    this.fs = true;
    player.classList.add('fs');
    this.orient = this.isPortrait() ? 'portrait' : 'landscape';
    this.orientAuto = true; this.lockFailed = false;
    if (native == null) native = !(IS_WEBVIEW && this.orient === 'portrait');
    await this.setNative(native);
    this.lockOrientation();
    $('#btn-fs').innerHTML = icon('fs-exit');
    showControls();
    // plano B: se mesmo assim a tela ficar deitada com vídeo vertical, troca para a tela cheia própria
    clearTimeout(this.fsCheck);
    this.fsCheck = setTimeout(() => {
      if (this.fs && this.nativeFs && IS_TOUCH && this.orient === 'portrait' && screen.orientation &&
          screen.orientation.type.startsWith('landscape')) {
        this.lockLog.push({ why: 'plano B', want: 'portrait', res: 'tela continuou deitada → tela cheia própria' });
        this.setNative(false);
      }
    }, 1500);
  },
  async setNative(on) {
    const de = document.documentElement;
    const inNative = !!(document.fullscreenElement || document.webkitFullscreenElement);
    if (on && !inNative) {
      this.nativeFs = false;
      try {
        if (de.requestFullscreen) { await de.requestFullscreen({ navigationUI: 'hide' }); this.nativeFs = true; }
        else if (de.webkitRequestFullscreen) { de.webkitRequestFullscreen(); this.nativeFs = true; }
      } catch { /* sem tela cheia do sistema (iPhone) → própria */ }
    } else if (!on) {
      this.nativeFs = false;
      if (inNative) { try { if (document.exitFullscreen) await document.exitFullscreen(); else document.webkitExitFullscreen(); } catch { /* ignore */ } }
    }
    // na tela cheia própria o botão voltar do Android sai da tela cheia (na do sistema, o próprio sistema faz isso)
    if (this.fs && !this.nativeFs && !this.fsLayer) { this.fsLayer = true; pushLayer('fs', () => { this.fsLayer = false; this.exitFullscreen(true); }); }
    else if (this.nativeFs && this.fsLayer) { this.fsLayer = false; dropLayer('fs'); }
    this.updateRotateBtn();
  },
  updateRotateBtn() { $('#btn-rotate').classList.toggle('hidden', !(this.fs && (this.canLock() || IS_TOUCH))); },
  exitFullscreen(fromLayer = false) {
    if (this.fsLayer && !fromLayer) {
      const top = layers[layers.length - 1];
      if (top && top.name === 'fs') { closeLayer('fs'); return; }
      this.fsLayer = false; dropLayer('fs');
    }
    clearTimeout(this.fsCheck);
    this.fs = false;
    player.classList.remove('fs');
    stage.classList.remove('zoom');
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    else if (document.webkitFullscreenElement) document.webkitExitFullscreen();
    this.nativeFs = false;
    if (screen.orientation && screen.orientation.unlock) try { screen.orientation.unlock(); } catch { /* ignore */ }
    $('#btn-fs').innerHTML = icon('fs');
    $('#btn-rotate').classList.add('hidden');
  },
  isPortrait() {
    // o navegador já aplica a rotação gravada pelo celular; usa as dimensões exibidas quando disponíveis
    if (video.videoWidth && video.videoHeight) return video.videoHeight > video.videoWidth;
    const v = this.info && this.info.video;
    return !!(v && v.height > v.width);
  },
  setPortrait(on) {
    player.classList.toggle('portrait-video', on);
    if (this.fs && this.orientAuto) { this.orient = on ? 'portrait' : 'landscape'; this.lockOrientation(); }
  },
  canLock() { return !!(this.nativeFs && screen.orientation && screen.orientation.lock); },
  lockOrientation() {
    this.updateRotateBtn();
    if (!this.canLock() || this.lockFailed) return;
    const want = this.orient;
    this.relocks = 0;
    const lock = (why) => { if (this.fs && this.orient === want) this.doLock(want, why); };
    this.doLock(want, 'entrar');
    // O Chrome no Android pode travar a tela em "deitado" por conta própria logo depois que um vídeo
    // entra em tela cheia, desfazendo a nossa trava. Reafirma a orientação desejada em seguida.
    clearTimeout(this.lockT1); clearTimeout(this.lockT2);
    this.lockT1 = setTimeout(() => lock('+0,4s'), 400); this.lockT2 = setTimeout(() => lock('+1,2s'), 1200);
  },
  // registra cada tentativa de travar a orientação (resultado e erro) para o diagnóstico no menu ⚙
  lockLog: [],
  doLock(want, why) {
    const t0 = performance.now();
    const entry = { why, want, res: '…' };
    this.lockLog.push(entry); if (this.lockLog.length > 8) this.lockLog.shift();
    return screen.orientation.lock(want).then(
      () => { entry.res = `ok → ${screen.orientation.type}`; },
      (e) => { entry.res = `ERRO ${e && e.name}: ${e && e.message}`.slice(0, 160); if (e && e.name === 'NotSupportedError') this.lockFailed = true; },
    ).finally(() => { entry.ms = Math.round(performance.now() - t0); });
  },
  rotate() {
    if (!this.fs) return;
    this.orient = this.orient === 'portrait' ? 'landscape' : 'portrait';
    this.orientAuto = false; // escolha manual não é desfeita
    clearTimeout(this.fsCheck);
    if ((IS_WEBVIEW || this.lockFailed || !this.canLock()) && IS_TOUCH) {
      // sem trava de orientação: deitado = tela cheia do sistema (o app/sistema gira), em pé = tela cheia própria
      this.setNative(this.orient === 'landscape').then(() => this.lockOrientation());
    } else this.lockOrientation();
    flash(this.orient === 'portrait' ? 'Vertical' : 'Horizontal');
  },
  toggleFullscreen() { this.fs ? this.exitFullscreen() : this.enterFullscreen(); },

  // ---------- lista "nesta pasta"
  renderDetails() {
    const ul = $('#d-list');
    ul.innerHTML = '';
    const list = this.siblings;
    $('.d-next-h').classList.toggle('hidden', list.length < 2);
    if (list.length >= 2) {
      const frag = document.createDocumentFragment();
      for (const s of list) {
        const li = renderItem(s);
        li.onclick = (ev) => { if (ev.target.closest('.item-more')) return itemMenu(s); this.open(s); };
        frag.appendChild(li);
      }
      ul.appendChild(frag);
    }
    markPlaying(this.item && this.item.path);
    const i = this.index();
    const noNext = i < 0 || i >= list.length - 1;
    const noPrev = i <= 0;
    $('#btn-next').disabled = $('#b-next').disabled = noNext;
    $('#btn-prev').disabled = $('#b-prev').disabled = noPrev;
    $('#d-split') && $('#d-split').classList.toggle('hidden', !this.item || this.item.type !== 'video');
  },
  // aberto pela pesquisa/favoritos: carrega a pasta real do arquivo para "Nesta pasta" e próximo/anterior
  async loadSiblings(item) {
    try {
      const dir = dirname(item.path);
      const r = await api('list', { path: dir });
      if (this.item !== item) return;
      this.siblings = B.sorted(r.entries.filter((x) => x.type === 'video' || x.type === 'audio'))
        .map((x) => ({ ...x, path: x.link || (dir ? dir + '/' : '') + x.name }));
      this.renderDetails();
    } catch { /* sem lista */ }
  },
  updateFav() {
    const b = $('#d-fav'); if (!this.item) return;
    const on = Fav.has(this.item.path);
    b.classList.toggle('on', on);
    b.innerHTML = `${icon(on ? 'star' : 'star-o')}${on ? 'Favorito' : 'Favoritar'}`;
  },
  // visualização: conta depois de 30s realmente assistidos (ou 40% em vídeos curtos), uma vez por abertura
  trackView() {
    const ct = video.currentTime;
    if (!video.paused && this.lastCT != null) { const d = ct - this.lastCT; if (d > 0 && d < 2) this.watched += d; }
    this.lastCT = ct;
    if (this.viewCounted || !this.item || !this.info) return;
    const dur = this.duration() || 0;
    if (this.watched >= Math.max(3, Math.min(30, dur * 0.4))) { this.viewCounted = true; this.countView(); }
  },
  async countView() {
    const item = this.item;
    try {
      const r = await fetch(`/api/views?${qs({ path: item.path })}`, { method: 'POST', headers: { 'X-ZV': '1' } });
      const j = await r.json(); if (!r.ok || !j.views) return;
      const upd = (e) => { if (e && (e.path === item.path || e.link === item.path || (B.path != null && (B.path ? B.path + '/' : '') + e.name === item.path))) e.views = j.views; };
      upd(item); this.siblings.forEach(upd); B.entries.forEach(upd);
      for (const c of B.cache.values()) c.entries.forEach(upd);
      if (this.item === item) this.renderMeta();
      if (P.state !== 'max') B.render();
    } catch { /* sem contagem */ }
  },
  renderMeta() {
    const i = this.info; const parts = [];
    if (this.duration()) parts.push(fmtTime(this.duration()));
    if (i.video) parts.push(`${i.video.width}×${i.video.height}`, i.video.codec.toUpperCase());
    if (i.audio[this.audio]) parts.push(i.audio[this.audio].codec.toUpperCase() + (i.audio[this.audio].channels > 2 ? ` ${i.audio[this.audio].channels}ch` : ''));
    if (this.item.size) parts.push(fmtSize(this.item.size));
    const v = this.item.views;
    if (v && v.n) parts.push(`${v.n} ${v.n > 1 ? 'visualizações' : 'visualização'}${v.last ? ` · visto ${fmtDate(v.last)}` : ''}`);
    $('#d-meta').textContent = parts.join(' · ');
    $('#t-dur').textContent = fmtTime(this.duration());
  },
  index() { return this.item ? this.siblings.findIndex((s) => s.path === this.item.path) : -1; },
  next() { const i = this.index(); if (i >= 0 && i < this.siblings.length - 1) this.open(this.siblings[i + 1]); },
  prev() {
    if (this.time() > 5) return this.seek(0);
    const i = this.index(); if (i > 0) this.open(this.siblings[i - 1]); else this.seek(0);
  },

  // ---------- a seguir (reprodução automática)
  onEnded() {
    this.saveProgress(); flushProgress();
    if (prefs.loop) { this.watched = 0; this.viewCounted = false; this.seek(0); video.play(); return; }
    const i = this.index();
    if (!prefs.autoplay || i < 0 || i >= this.siblings.length - 1) { showControls(true); return; }
    const nx = this.siblings[i + 1];
    let n = 5;
    $('#upnext-title').textContent = stripExt(nx.name);
    $('#upnext-count').textContent = n;
    $('#upnext').classList.remove('hidden');
    this.upnextTimer = setInterval(() => {
      n--; $('#upnext-count').textContent = n;
      if (n <= 0) { this.cancelUpnext(); this.open(nx); }
    }, 1000);
  },
  cancelUpnext() { clearInterval(this.upnextTimer); this.upnextTimer = null; $('#upnext').classList.add('hidden'); },

  // ---------- legendas
  subTracks() {
    if (!this.info) return [];
    const side = (this.info.sidecar || []).map((s) => ({ key: 'f:' + s.path, label: (LANG[(s.label || '').toLowerCase()] ? langName(s.label) : s.label) || s.name, file: s.path, lang: s.label }));
    const emb = this.info.subs.filter((s) => s.text).map((s) => ({
      key: 'e:' + s.index, track: s.index, lang: s.lang,
      label: [langName(s.lang), s.title, s.forced ? 'forçada' : ''].filter(Boolean).join(' — ') || `Faixa ${s.index + 1}`,
    }));
    return side.concat(emb);
  },
  async setSubtitle(tr, remember = true) {
    this.subSel = tr ? tr.key : null;
    this.cues = null;
    $('#subs').innerHTML = '';
    if (remember) { prefs.subLang = tr ? (tr.lang || tr.label || '') : ''; savePrefs(); }
    this.updateCC();
    if (!tr) return;
    const item = this.item;
    const slow = setTimeout(() => toast('Extraindo legenda…', null, null, 8000), 600);
    try {
      const url = tr.file ? `/api/subtitle?${qs({ file: tr.file })}` : `/api/subtitle?${qs({ path: item.path, track: tr.track })}`;
      const r = await fetch(url);
      if (!r.ok) throw new Error('falha ao carregar legenda');
      const cues = parseVTT(await r.text());
      if (this.item !== item || this.subSel !== tr.key) return;
      this.cues = cues;
      clearTimeout(slow); $('#toast').classList.remove('on');
      if (!cues.length) toast('Legenda vazia ou em formato de imagem');
      renderSubs();
    } catch (e) { clearTimeout(slow); toast('Legenda: ' + e.message); }
  },
  autoSubtitle() {
    const tracks = this.subTracks();
    if (!tracks.length) return;
    let tr = null;
    if (prefs.subLang) tr = tracks.find((t) => (t.lang || t.label) === prefs.subLang) || (isPt(prefs.subLang) && tracks.find((t) => isPt(t.lang) || isPt(t.label)));
    if (!tr) { const f = this.info.subs.find((s) => s.text && s.forced && (isPt(s.lang) || !s.lang)); if (f) tr = tracks.find((t) => t.key === 'e:' + f.index); }
    if (tr) this.setSubtitle(tr, false);
  },
  updateCC() {
    const has = this.subTracks().length > 0;
    for (const id of ['#btn-cc', '#b-cc']) {
      const btn = $(id);
      btn.classList.toggle('hidden', !has);
      btn.classList.toggle('on', !!this.subSel);
    }
  },
  toggleCC() {
    const tr = this.subTracks();
    if (!tr.length) return toast('Sem legendas disponíveis');
    if (this.subSel) { this.setSubtitle(null); flash('Legendas desativadas'); }
    else {
      const pick = tr.find((t) => (t.lang || t.label) === prefs.subLang) || tr.find((t) => isPt(t.lang) || isPt(t.label)) || tr[0];
      this.setSubtitle(pick); flash(`Legendas: ${pick.label}`);
    }
  },

  setupMediaSession() {
    if (!('mediaSession' in navigator) || !this.item) return;
    const ms = navigator.mediaSession;
    try {
      ms.metadata = new MediaMetadata({
        title: stripExt(this.item.name), artist: basename(dirname(this.item.path)) || 'Zima Video', album: 'Zima Video',
        artwork: [{ src: thumbUrl(this.item.path, null, 512), sizes: '512x288', type: 'image/jpeg' }],
      });
      const h = {
        play: () => { this.wantPlay = true; video.play(); }, pause: () => { this.wantPlay = false; video.pause(); },
        seekbackward: (d) => this.seekBy(-(d.seekOffset || 10)), seekforward: (d) => this.seekBy(d.seekOffset || 10),
        seekto: (d) => this.seek(d.seekTime), previoustrack: () => this.prev(), nexttrack: () => this.next(),
      };
      for (const [k, fn] of Object.entries(h)) { try { ms.setActionHandler(k, fn); } catch { /* não suportado */ } }
    } catch { /* ignore */ }
  },
};
window.P = P; window.B = B;

function inBuffered(t) {
  const b = video.buffered;
  for (let i = 0; i < b.length; i++) if (t >= b.start(i) && t <= b.end(i) - 0.5) return true;
  return false;
}
function spinner(on) { $('#spinner').classList.toggle('hidden', !on); }

let flashTimer;
function flash(text) {
  const p = $('#info-pill'); p.textContent = text; p.classList.add('on');
  clearTimeout(flashTimer); flashTimer = setTimeout(() => p.classList.remove('on'), 900);
}

// ---------- eventos do <video>
video.addEventListener('waiting', () => spinner(true));
video.addEventListener('seeking', () => spinner(true));
video.addEventListener('playing', () => { spinner(false); updatePlayBtn(); scheduleHide(); });
video.addEventListener('canplay', () => spinner(false));
video.addEventListener('seeked', () => { if (video.readyState >= 3) spinner(false); renderSubs(); });
video.addEventListener('pause', () => { updatePlayBtn(); P.saveProgress(); showControls(true); });
video.addEventListener('play', updatePlayBtn);
video.addEventListener('ended', () => P.onEnded());
video.addEventListener('ratechange', () => { if (!boost.active) { prefs.rate = video.playbackRate; savePrefs(); } });
video.addEventListener('volumechange', () => {
  prefs.volume = video.volume; prefs.muted = video.muted; savePrefs();
  $('#btn-mute').innerHTML = $('#b-mute').innerHTML = icon(video.muted || video.volume === 0 ? 'mute' : 'vol');
  $('#vol').value = video.muted ? 0 : video.volume;
});
video.addEventListener('loadedmetadata', () => {
  if (P.info && P.info.video && P.mode === 'direct' && video.videoWidth === 0) P.fail('vídeo sem imagem');
  $('#t-dur').textContent = fmtTime(P.duration());
});
video.addEventListener('error', () => {
  if (!P.item || !video.getAttribute('src') && !P.hls) return;
  const err = video.error;
  P.fail(err ? `Erro de mídia (${err.code})` : 'Erro de mídia');
});
video.addEventListener('timeupdate', () => {
  updateTime(); renderSubs();
  P.trackView();
  if (Date.now() - P.lastSave > 5000) { P.lastSave = Date.now(); P.saveProgress(); }
  if ('mediaSession' in navigator && navigator.mediaSession.setPositionState && P.duration()) {
    try { navigator.mediaSession.setPositionState({ duration: P.duration(), position: clamp(P.time(), 0, P.duration()), playbackRate: video.playbackRate || 1 }); } catch { /* ignore */ }
  }
});
video.addEventListener('progress', updateBuffer);
video.volume = prefs.volume; video.muted = prefs.muted;

function updatePlayBtn() {
  const paused = video.paused;
  $('#btn-play').innerHTML = icon(paused ? 'play' : 'pause');
  $('#b-play').innerHTML = icon(paused ? 'play' : 'pause');
  $('#mini-play').innerHTML = icon(paused ? 'play' : 'pause');
  if ('mediaSession' in navigator) navigator.mediaSession.playbackState = paused ? 'paused' : 'playing';
}
let scrubbing = false;
function updateTime() {
  const d = P.duration(); const t = P.time();
  if (!scrubbing) {
    const pct = d ? (t / d) * 100 : 0;
    $('#seek-prog').style.width = pct + '%'; $('#seek-knob').style.left = pct + '%';
    $('#mini-prog').style.width = pct + '%';
    $('#t-cur').textContent = fmtTime(t);
    $('#seek').setAttribute('aria-valuenow', String(Math.round(pct)));
  }
}
function updateBuffer() {
  const d = P.duration(); if (!d) return;
  const b = video.buffered; const cur = video.currentTime; let end = 0;
  for (let i = 0; i < b.length; i++) if (b.start(i) <= cur + 1 && b.end(i) > end) end = b.end(i);
  const off = P.mode === 'remux' ? P.offset : 0;
  $('#seek-buf').style.width = clamp(((end + off) / d) * 100, 0, 100) + '%';
}
function renderSubs() {
  const box = $('#subs');
  if (!P.cues) { if (box.innerHTML) box.innerHTML = ''; return; }
  const t = P.time();
  const active = P.cues.filter((c) => c.start <= t && c.end > t);
  const html = active.map((c) => `<span>${c.html}</span>`).join('<br>');
  if (box.innerHTML !== html) box.innerHTML = html;
}

// ---------- visibilidade dos controles
let hideTimer;
function showControls(sticky = false) {
  stage.classList.add('show-ctrl');
  clearTimeout(hideTimer);
  if (!sticky) scheduleHide();
}
function scheduleHide() {
  clearTimeout(hideTimer);
  hideTimer = setTimeout(() => { if (!video.paused && !scrubbing && !$('#sheet').offsetParent) stage.classList.remove('show-ctrl'); }, 3000);
}
function hideControls() { clearTimeout(hideTimer); stage.classList.remove('show-ctrl'); }

// ---------- botões
const onBtn = (id, fn) => $(id).addEventListener('click', (e) => { e.stopPropagation(); fn(e); if (P.state === 'max') showControls(); });
onBtn('#btn-play', () => P.togglePlay());
onBtn('#btn-next', () => P.next());
onBtn('#btn-prev', () => P.prev());
onBtn('#btn-min', () => P.minimize());
onBtn('#btn-fs', () => P.toggleFullscreen());
onBtn('#btn-rotate', () => P.rotate());
onBtn('#btn-settings', () => settingsMenu());
onBtn('#btn-cc', () => P.toggleCC());
onBtn('#btn-mute', () => { video.muted = !video.muted; if (!video.muted && video.volume === 0) video.volume = 1; });
onBtn('#btn-pip', () => togglePiP());
// controles da barra inferior (desktop)
onBtn('#b-play', () => P.togglePlay());
onBtn('#b-prev', () => P.prev());
onBtn('#b-next', () => P.next());
onBtn('#b-mute', () => { video.muted = !video.muted; if (!video.muted && video.volume === 0) video.volume = 1; });
onBtn('#b-cc', () => P.toggleCC());
onBtn('#b-settings', () => settingsMenu());
onBtn('#b-theater', () => toggleTheater());
// modo teatro: o vídeo ocupa toda a área da janela (sem tela cheia do sistema); lembrado entre sessões
function toggleTheater(on = !prefs.theater) {
  prefs.theater = on; savePrefs();
  player.classList.toggle('theater', on);
  $('#b-theater').innerHTML = icon(on ? 'theater-exit' : 'theater');
  $('#b-theater').title = on ? 'Sair do modo teatro (t)' : 'Modo teatro (t)';
  player.scrollTop = 0;
}
toggleTheater(!!prefs.theater);
$('#vol').addEventListener('input', (e) => { video.volume = +e.target.value; video.muted = video.volume === 0; });
$('#vol').addEventListener('pointerdown', (e) => e.stopPropagation());
$('#mini-play').onclick = (e) => { e.stopPropagation(); P.togglePlay(); };
$('#mini-close').onclick = (e) => { e.stopPropagation(); P.close(); };
$('#upnext-cancel').onclick = (e) => { e.stopPropagation(); P.cancelUpnext(); showControls(true); };
$('#upnext-go').onclick = (e) => { e.stopPropagation(); const i = P.index(); P.cancelUpnext(); if (i >= 0) P.open(P.siblings[i + 1]); };
$('#d-download').onclick = () => P.item && (location.href = fileUrl(P.item.path, { download: 1 }));
$('#d-fav').onclick = () => P.item && Fav.toggle(P.item.path, P.item.name);
$('#d-split') && ($('#d-split').onclick = () => {
  if (!P.item) return;
  const it = P.item; const at = P.time();
  P.close(); whenHistoryIdle(() => Split.add(it, at));
});
$('#d-link').onclick = () => P.item && copyText(location.origin + fileUrl(P.item.path));
$('#d-folder').onclick = () => { if (!P.item) return; const d = dirname(P.item.path); P.minimize(); setTimeout(() => B.load(d), 50); };
if (!(document.pictureInPictureEnabled || video.webkitSupportsPresentationMode)) $('#btn-pip').classList.add('hidden');

async function togglePiP() {
  try {
    if (document.pictureInPictureElement) await document.exitPictureInPicture();
    else if (video.requestPictureInPicture) await video.requestPictureInPicture();
    else if (video.webkitSetPresentationMode) video.webkitSetPresentationMode(video.webkitPresentationMode === 'picture-in-picture' ? 'inline' : 'picture-in-picture');
  } catch (e) { toast('Picture-in-picture indisponível'); }
}

// se a tela girar para a orientação errada durante a tela cheia, trava de volta (no máximo 3 vezes)
if (screen.orientation && screen.orientation.addEventListener) {
  screen.orientation.addEventListener('change', () => {
    if (!P.fs || !P.canLock() || P.lockFailed || !P.orient) return;
    if (!screen.orientation.type.startsWith(P.orient) && (P.relocks = (P.relocks || 0) + 1) <= 3) {
      P.doLock(P.orient, `girou p/ ${screen.orientation.type}`);
    }
  });
}
document.addEventListener('fullscreenchange', () => {
  if (document.fullscreenElement && P.fs && P.canLock() && !P.lockFailed && P.orient) P.doLock(P.orient, 'fullscreenchange');
});
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement && P.fs && P.nativeFs) P.exitFullscreen(); });
document.addEventListener('webkitfullscreenchange', () => { if (!document.webkitFullscreenElement && P.fs && P.nativeFs) P.exitFullscreen(); });

// ---------- menu de configurações do player
function settingsMenu() {
  if (!P.item || !P.info) return;
  const info = P.info;
  const modeShort = { direct: 'Direto', remux: 'Remux', hls: 'Convertido' }[P.mode] || '';
  const diag = () => Sheet.open((b) => {
    Sheet.header(b, 'Avançado / Diagnóstico', main);
    const modeTxt = { direct: 'Reprodução direta (arquivo original)', remux: 'Remux: vídeo original, áudio convertido', hls: 'Convertendo no servidor (ffmpeg)' }[P.mode];
    b.appendChild(el('div', 'sheet-note', `${esc(modeTxt || '')}<br>${esc(info.format)} · ${info.video ? esc(info.video.codec) + ' ' + info.video.width + '×' + info.video.height : 'áudio'}${info.audio[P.audio] ? ' · ' + esc(info.audio[P.audio].codec) : ''}${info.bitrate ? ' · ' + Math.round(info.bitrate / 1000) + ' kb/s' : ''}`));
    if (info.video) {
      const so = screen.orientation ? screen.orientation.type : '?';
      b.appendChild(el('div', 'sheet-note', `Exibido: ${video.videoWidth}×${video.videoHeight}${info.video.rotation ? ` (rotação ${info.video.rotation}°)` : ''} · ${P.isPortrait() ? 'vertical' : 'horizontal'}` +
        (P.fs ? ` · tela cheia: pedida ${P.orient === 'portrait' ? 'em pé' : 'deitada'}, atual ${so}${P.canLock() ? '' : ' (sem trava)'}` : '')));
      if (P.lockLog.length || IS_WEBVIEW) {
        const chrome = (/Chrome\/(\d+)/.exec(navigator.userAgent) || [])[1];
        const fsEl = document.fullscreenElement ? document.fullscreenElement.tagName.toLowerCase() : 'nenhum';
        b.appendChild(el('div', 'sheet-note', esc(`Chrome ${chrome || '?'}${IS_WEBVIEW ? ' (navegador de app/WebView)' : ''} · tela cheia ${P.fs ? (P.nativeFs ? 'do sistema' : 'própria') : '-'} · fullscreen: ${fsEl} · ${isSecureContext ? 'https' : 'http'}`) + '<br>' +
          P.lockLog.map((l) => esc(`${l.why}: ${l.want} → ${l.res}${l.ms != null ? ` (${l.ms}ms)` : ''}`)).join('<br>')));
      }
    }
    if (P.mode !== 'hls') Sheet.row(b, { ico: 'refresh', label: 'Problemas? Forçar conversão', onClick: () => { Sheet.close(); const t = P.time(); P.mode = 'hls'; P.load(t); } });
  });
  const main = () => Sheet.open((b) => {
    const qLabel = P.quality ? `${P.quality}p` : (info.video ? `Original (${Math.min(info.video.width, info.video.height)}p)` : 'Original');
    const tr = P.subTracks().find((t) => t.key === P.subSel);
    if (info.video) Sheet.row(b, { ico: 'hq', label: 'Qualidade', value: qLabel, chevron: true, onClick: quality });
    Sheet.row(b, { ico: 'speed', label: 'Velocidade', value: video.playbackRate === 1 ? 'Normal' : `${video.playbackRate}x`, chevron: true, onClick: speed });
    if (P.subTracks().length) Sheet.row(b, { ico: 'subtitle', label: 'Legendas', value: tr ? tr.label : 'Desativadas', chevron: true, onClick: subs });
    if (info.audio.length > 1) {
      const a = info.audio[P.audio];
      Sheet.row(b, { ico: 'audio', label: 'Faixa de áudio', value: audioLabel(a), chevron: true, onClick: audio });
    }
    Sheet.row(b, { ico: 'autoplay', label: 'Reprodução automática', toggle: true, on: prefs.autoplay, onClick: (e) => { prefs.autoplay = !prefs.autoplay; savePrefs(); e.currentTarget.classList.toggle('on', prefs.autoplay); } });
    Sheet.row(b, { ico: 'hq', label: 'Cor estável', value: COLOR_MODES[prefs.colorFix || 'off'], chevron: true, onClick: () => colorMenu(main) });
    Sheet.row(b, { ico: 'repeat', label: 'Repetir', toggle: true, on: prefs.loop, onClick: (e) => { prefs.loop = !prefs.loop; savePrefs(); e.currentTarget.classList.toggle('on', prefs.loop); } });
    if (info.video) Sheet.row(b, { ico: 'split', label: 'Abrir na tela dividida', onClick: () => {
      Sheet.close(); const it = P.item; const at = P.time();
      whenHistoryIdle(() => { P.close(); whenHistoryIdle(() => Split.add(it, at)); });
    } });
    if (!$('#btn-pip').classList.contains('hidden')) Sheet.row(b, { ico: 'pip', label: 'Picture-in-picture', onClick: () => { Sheet.close(); togglePiP(); } });
    Sheet.row(b, { ico: 'info', label: 'Avançado / Diagnóstico', value: modeShort, chevron: true, onClick: diag });
  });
  const audioLabel = (a) => a ? ([langName(a.lang), a.title].filter(Boolean).join(' — ') || `Faixa ${a.index + 1}`) + ` (${a.codec}${a.channels ? ' ' + a.channels + 'ch' : ''})` : '';
  const quality = () => Sheet.open((b) => {
    Sheet.header(b, 'Qualidade', main);
    const h = Math.min(info.video.width, info.video.height);
    Sheet.row(b, { label: `Original (${h}p)`, sel: P.quality === 0, onClick: () => setQ(0) });
    for (const q of [1080, 720, 480, 360]) if (q < h - 20 || (q <= h && P.mode !== 'direct')) Sheet.row(b, { label: `${q}p`, value: 'convertido', sel: P.quality === q, onClick: () => setQ(q) });
    b.appendChild(el('div', 'sheet-note', 'Qualidades menores convertem o vídeo no servidor — útil para assistir pela internet móvel.'));
  });
  const setQ = (q) => {
    Sheet.close();
    if (q === P.quality) return;
    const t = P.time(); P.quality = q; P.triedModes = []; P.mode = P.pickMode(); P.load(t);
    flash(q ? `${q}p` : 'Qualidade original');
  };
  const speed = () => Sheet.open((b) => {
    Sheet.header(b, 'Velocidade', main);
    for (const r of [0.25, 0.5, 0.75, 1, 1.25, 1.5, 1.75, 2, 2.5, 3]) {
      Sheet.row(b, { label: r === 1 ? 'Normal' : `${r}x`, sel: video.playbackRate === r, onClick: () => { video.playbackRate = r; Sheet.close(); flash(`${r}x`); } });
    }
  });
  const subs = () => Sheet.open((b) => {
    Sheet.header(b, 'Legendas', main);
    Sheet.row(b, { label: 'Desativadas', sel: !P.subSel, onClick: () => { Sheet.close(); P.setSubtitle(null); } });
    for (const t of P.subTracks()) Sheet.row(b, { label: t.label, value: t.file ? 'arquivo' : 'embutida', sel: P.subSel === t.key, onClick: () => { Sheet.close(); P.setSubtitle(t); } });
    const img = info.subs.filter((s) => !s.text).length;
    if (img) b.appendChild(el('div', 'sheet-note', `${img} legenda(s) em imagem (PGS/VobSub) não suportada(s).`));
  });
  const audio = () => Sheet.open((b) => {
    Sheet.header(b, 'Faixa de áudio', main);
    info.audio.forEach((a, i) => Sheet.row(b, {
      label: audioLabel(a), sel: P.audio === i,
      onClick: () => {
        Sheet.close();
        if (i === P.audio) return;
        prefs.audioLang = a.lang || ''; savePrefs();
        const t = P.time(); P.audio = i; P.triedModes = []; P.mode = P.pickMode(); P.load(t); P.renderMeta();
        flash(audioLabel(a));
      },
    }));
  });
  main();
}

// ===================================================================== gestos estilo YouTube
//  • toque: mostra/oculta controles          • 2 toques nas laterais: ±10s (toques extras acumulam)
//  • segurar: 2x enquanto segurar             • arrastar na horizontal: busca com prévia
//  • arrastar p/ baixo: minimiza (ou sai da tela cheia)    • arrastar p/ cima: tela cheia
//  • pinça (tela cheia): zoom para preencher  • mini player: arrastar p/ cima maximiza, p/ o lado fecha
const SKIP = 10;
const boost = { active: false, prevRate: 1 };
const g = { id: null, sx: 0, sy: 0, st: 0, axis: null, longTimer: null, pointers: new Map(), pinch0: 0, scrubT: 0 };
let tapTimer = null; let lastTap = { t: 0, x: 0, side: null }; let chain = { side: null, until: 0, total: 0 };
let rippleTimer;

function sideOf(x) {
  const r = stage.getBoundingClientRect(); const f = (x - r.left) / r.width;
  return f < 0.38 ? 'L' : f > 0.62 ? 'R' : 'C';
}
function doSkip(side) {
  const dir = side === 'L' ? -1 : 1;
  if (chain.side !== side || Date.now() > chain.until) chain.total = 0;
  chain.side = side; chain.total += SKIP; chain.until = Date.now() + 800;
  P.seekBy(dir * SKIP);
  const rp = side === 'L' ? $('#ripple-l') : $('#ripple-r');
  const other = side === 'L' ? $('#ripple-r') : $('#ripple-l');
  other.classList.remove('on');
  $('span', rp).textContent = `${chain.total} segundos`;
  rp.classList.remove('on'); void rp.offsetWidth; rp.classList.add('on');
  clearTimeout(rippleTimer);
  rippleTimer = setTimeout(() => { rp.classList.remove('on'); }, 750);
  hideControls();
}

function handleTap(x) {
  const now = Date.now();
  const side = sideOf(x);
  // corrente de toques: depois de um duplo toque, cada toque extra no mesmo lado soma mais 10s
  if (side !== 'C' && chain.side === side && now < chain.until) { clearTimeout(tapTimer); doSkip(side); lastTap = { t: now, side }; return; }
  if (now - lastTap.t < 300 && lastTap.side === side) {
    clearTimeout(tapTimer);
    lastTap = { t: 0, side: null };
    if (side === 'C') { P.toggleFullscreen(); return; }
    doSkip(side);
    return;
  }
  lastTap = { t: now, side };
  clearTimeout(tapTimer);
  tapTimer = setTimeout(() => {
    if (stage.classList.contains('show-ctrl')) hideControls(); else showControls();
  }, 260);
}

function startBoost() {
  if (video.paused || boost.active) return;
  boost.active = true; boost.prevRate = video.playbackRate;
  video.playbackRate = Math.max(2, boost.prevRate * 2 > 3 ? 3 : 2);
  $('#speed-pill').innerHTML = `${video.playbackRate}x ${icon('ff')}`;
  $('#speed-pill').classList.add('on');
  hideControls();
  navigator.vibrate && navigator.vibrate(10);
}
function stopBoost() {
  if (!boost.active) return;
  video.playbackRate = boost.prevRate; boost.active = false;
  $('#speed-pill').classList.remove('on');
}

function scrubSecondsPerPx() {
  const w = stage.getBoundingClientRect().width; const d = P.duration() || 600;
  return clamp(d / (w * 3), 0.1, 6);
}
// storyboard: folhas com miniaturas do vídeo todo (geradas pelo servidor). Quando prontas, a prévia
// da barra de progresso é só um recorte da folha — instantânea, sem pedir nada ao servidor.
const Storyboard = {
  meta: null, path: null, tries: 0, timer: null,
  load(item) {
    clearTimeout(this.timer); this.meta = null; this.path = item.path; this.tries = 0;
    this.ask();
  },
  async ask() {
    const p = this.path; if (!p) return;
    try {
      const m = await api('storyboard', { path: p });
      if (this.path !== p) return;
      if (m.ready) {
        this.meta = m;
        for (let n = 1; n <= m.sheets; n++) { const im = new Image(); im.src = this.url(n); } // pré-carrega
        return;
      }
      if (!m.failed && ++this.tries < 8) this.timer = setTimeout(() => this.ask(), Math.min(15000, 2000 * this.tries));
    } catch { /* fica com a prévia quadro a quadro */ }
  },
  url(n) { return `/api/storyboard?${qs({ path: this.path, n, v: this.meta && this.meta.v })}`; },
  // desenha o quadro do tempo t num elemento (recorte da folha via background-position)
  paint(tile, t) {
    const m = this.meta;
    const i = Math.max(0, Math.min(m.count - 1, Math.floor(t / m.interval)));
    const per = m.cols * m.rows; const sheet = Math.floor(i / per) + 1; const k = i % per;
    const col = k % m.cols; const row = Math.floor(k / m.cols);
    tile.style.backgroundImage = `url("${this.url(sheet)}")`;
    tile.style.backgroundSize = `${m.cols * 100}% ${m.rows * 100}%`;
    tile.style.backgroundPosition = `${(col / (m.cols - 1)) * 100}% ${(row / (m.rows - 1)) * 100}%`;
  },
};
function setPreview(img, t) {
  // miniatura do frame na posição (arredondada a 5s, com throttle). A chave inclui o arquivo,
  // então nunca sobra imagem do vídeo anterior; cada <img> tem seu próprio estado.
  if (!P.item || !P.info || !P.info.video) { clearPreview(img); return; }
  const tile = img.parentNode && img.parentNode.querySelector('.sb-tile');
  if (tile && Storyboard.meta && Storyboard.path === P.item.path) {
    tile.classList.add('on'); img.classList.add('sb-hide');
    Storyboard.paint(tile, t);
    return;
  }
  if (tile) { tile.classList.remove('on'); img.classList.remove('sb-hide'); }
  const r = Math.round(t / 5) * 5;
  const key = `${P.item.path}|${r}`;
  if (img.dataset.want === key) return;
  img.dataset.want = key;
  clearTimeout(img._pvTimer);
  img._pvTimer = setTimeout(() => {
    const url = thumbUrl(P.item.path, r, 240);
    const pre = new Image();
    pre.onload = () => { if (img.dataset.want === key && pre.naturalWidth > 1) img.src = url; else if (pre.naturalWidth <= 1) delete img.dataset.want; };
    pre.src = url;
  }, 90);
}
function clearPreview(img) {
  clearTimeout(img._pvTimer); delete img.dataset.want; img.removeAttribute('src');
  const tile = img.parentNode && img.parentNode.querySelector('.sb-tile');
  if (tile) { tile.classList.remove('on'); tile.style.backgroundImage = ''; img.classList.remove('sb-hide'); }
}

stage.addEventListener('pointerdown', (e) => {
  if (e.pointerType !== 'mouse') stage.classList.remove('bar-hover'); // prévia de mouse não sobra em gestos de toque
  if (P.state !== 'max' || !P.item) return;
  if (e.target.closest('button, input, .seek, .upnext')) return;
  g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (g.pointers.size === 2) { // pinça
    clearTimeout(g.longTimer); stopBoost();
    const [a, b] = [...g.pointers.values()]; g.pinch0 = Math.hypot(a.x - b.x, a.y - b.y); g.axis = 'pinch';
    return;
  }
  if (e.pointerType === 'mouse') {
    if (e.button !== 0) return;
    g.id = e.pointerId; g.axis = 'mouse'; return;
  }
  g.id = e.pointerId; g.sx = e.clientX; g.sy = e.clientY; g.st = Date.now(); g.axis = null;
  try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  clearTimeout(g.longTimer);
  g.longTimer = setTimeout(() => { if (!g.axis) { g.axis = 'boost'; startBoost(); } }, 450);
});

stage.addEventListener('pointermove', (e) => {
  if (P.state !== 'max') return;
  if (e.pointerType === 'mouse' && !e.buttons) { showControls(); return; }
  if (g.pointers.has(e.pointerId)) g.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
  if (g.axis === 'pinch' && g.pointers.size === 2) {
    const [a, b] = [...g.pointers.values()]; const d = Math.hypot(a.x - b.x, a.y - b.y);
    if (P.fs && Math.abs(d - g.pinch0) > 50) {
      const zoom = d > g.pinch0; stage.classList.toggle('zoom', zoom); flash(zoom ? 'Zoom para preencher' : 'Tamanho original'); g.axis = 'pinch-done';
    }
    return;
  }
  if (e.pointerId !== g.id || g.axis === 'mouse') return;
  const dx = e.clientX - g.sx; const dy = e.clientY - g.sy;
  if (!g.axis) {
    if (Math.hypot(dx, dy) < 12) return;
    clearTimeout(g.longTimer);
    g.axis = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v';
    if (g.axis === 'h') {
      scrubbing = true; g.scrubT = P.time(); stage.classList.add('scrubbing'); hideControls();
      $('#scrub-hint').classList.remove('hidden');
    } else if (!P.fs && dy > 0) {
      player.classList.add('dragging'); hideControls();
      g.from = stage.getBoundingClientRect(); g.to = Morph.rectFor('mini');
    }
  }
  if (g.axis === 'h') {
    const t = clamp(g.scrubT + dx * scrubSecondsPerPx(), 0, P.duration());
    g.scrubTo = t;
    const pct = P.duration() ? (t / P.duration()) * 100 : 0;
    $('#seek-prog').style.width = pct + '%'; $('#seek-knob').style.left = pct + '%';
    const diff = t - g.scrubT;
    $('#scrub-hint span').textContent = `${fmtTime(t)}  (${diff >= 0 ? '+' : '−'}${fmtTime(Math.abs(diff))})`;
    setPreview($('#scrub-hint img'), t);
  } else if (g.axis === 'v' && !P.fs && g.from) {
    g.p = clamp(dy / Math.max(120, g.to.top - g.from.top), 0, 1);
    Morph.set(g.p, g.from, g.to);
  }
});

function endGesture(e, cancelled) {
  if (g.pointers.has(e.pointerId)) g.pointers.delete(e.pointerId);
  if (g.axis && g.axis.startsWith('pinch')) { if (!g.pointers.size) g.axis = null; return; }
  if (e.pointerId !== g.id) return;
  clearTimeout(g.longTimer);
  const dx = e.clientX - g.sx; const dy = e.clientY - g.sy; const dt = Math.max(1, Date.now() - g.st);
  const axis = g.axis; g.id = null; g.axis = null;
  if (axis === 'mouse') return;
  if (axis === 'boost') { stopBoost(); return; }
  if (axis === 'h') {
    scrubbing = false; stage.classList.remove('scrubbing'); $('#scrub-hint').classList.add('hidden');
    if (!cancelled && g.scrubTo != null) P.seek(g.scrubTo);
    g.scrubTo = null;
    return;
  }
  if (axis === 'v') {
    const vy = dy / dt; // px/ms
    if (P.fs) { if (dy > 60 || vy > 0.5) P.exitFullscreen(); return; }
    const from = g.from; const to = g.to; const p = g.p || 0; g.from = g.to = null; g.p = 0;
    player.classList.remove('dragging');
    if (!from) { if (dy < -50 || vy < -0.5) P.enterFullscreen(); return; }
    if (!cancelled && (p > 0.3 || vy > 0.5)) P.minimize(false, p, from, to);
    else Morph.tween(p, 0, from, to, 180, () => Morph.clear());
    return;
  }
  if (!cancelled && !axis) handleTap(e.clientX);
}
stage.addEventListener('pointerup', (e) => endGesture(e, false));
stage.addEventListener('pointercancel', (e) => endGesture(e, true));
stage.addEventListener('contextmenu', (e) => e.preventDefault());

// mouse (desktop): clique = play/pause, duplo clique = tela cheia (laterais = pular)
stage.addEventListener('click', (e) => {
  if (!IS_TOUCH && P.state === 'max' && !e.target.closest('button, input, .seek, .upnext') && e.pointerType !== 'touch') {
    const side = sideOf(e.clientX);
    if (e.detail === 1) { clearTimeout(tapTimer); tapTimer = setTimeout(() => { P.togglePlay(); flash(video.paused ? 'Pausado' : 'Reproduzindo'); }, 220); }
    else if (e.detail === 2) { clearTimeout(tapTimer); side === 'C' ? P.toggleFullscreen() : doSkip(side); }
    else if (e.detail > 2 && side !== 'C') doSkip(side);
  }
});
stage.addEventListener('pointerleave', (e) => { if (e.pointerType === 'mouse' && !video.paused) hideControls(); });

// ---------- barra de progresso (arrastar com prévia do frame)
const seekEl = $('#seek');
let seekDrag = false;
function seekTip(clientX) {
  const r = $('.seek-track').getBoundingClientRect();
  const f = clamp((clientX - r.left) / r.width, 0, 1);
  const t = f * P.duration();
  const tip = $('#seek-tip');
  const half = Math.max(tip.offsetWidth / 2, P.fs ? 110 : (IS_TOUCH ? 64 : 88));
  tip.style.left = clamp(clientX - r.left, half, Math.max(half, r.width - half)) + 'px';
  $('#seek-time').textContent = fmtTime(t);
  setPreview($('#seek-img'), t);
  return f;
}
seekEl.addEventListener('pointermove', (e) => {
  if (e.pointerType !== 'mouse' || seekDrag || !P.duration()) return;
  stage.classList.add('bar-hover');
  $('#seek-hover').style.width = seekTip(e.clientX) * 100 + '%';
});
seekEl.addEventListener('pointerleave', () => stage.classList.remove('bar-hover'));
function seekAt(clientX) {
  const r = $('.seek-track').getBoundingClientRect();
  const f = clamp((clientX - r.left) / r.width, 0, 1);
  const t = f * P.duration();
  $('#seek-prog').style.width = f * 100 + '%'; $('#seek-knob').style.left = f * 100 + '%';
  const tip = $('#seek-tip');
  const half = Math.max(tip.offsetWidth / 2, P.fs ? 110 : (IS_TOUCH ? 64 : 88));
  tip.style.left = clamp(clientX - r.left, half, Math.max(half, r.width - half)) + 'px';
  $('#seek-time').textContent = fmtTime(t);
  $('#t-cur').textContent = fmtTime(t);
  setPreview($('#seek-img'), t);
  return t;
}
seekEl.addEventListener('pointerdown', (e) => {
  if (!P.duration()) return;
  e.stopPropagation(); seekDrag = true; scrubbing = true;
  try { seekEl.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  stage.classList.add('scrubbing', 'bar-drag'); showControls(true);
  seekAt(e.clientX);
});
seekEl.addEventListener('pointermove', (e) => { if (seekDrag) seekAt(e.clientX); });
const seekEnd = (e, apply) => {
  if (!seekDrag) return;
  seekDrag = false; scrubbing = false;
  stage.classList.remove('scrubbing', 'bar-drag');
  if (apply) P.seek(seekAt(e.clientX));
  scheduleHide();
};
seekEl.addEventListener('pointerup', (e) => seekEnd(e, true));
seekEl.addEventListener('pointercancel', (e) => seekEnd(e, false));

// ---------- mini player: tocar = maximizar; arrastar p/ cima = maximizar; p/ o lado = fechar
(() => {
  let sx = 0, sy = 0, id = null, axis = null, st = 0;
  player.addEventListener('pointerdown', (e) => {
    if (P.state !== 'mini' || e.target.closest('button')) return;
    id = e.pointerId; sx = e.clientX; sy = e.clientY; axis = null; st = Date.now();
    try { player.setPointerCapture(e.pointerId); } catch { /* ignore */ }
  });
  player.addEventListener('pointermove', (e) => {
    if (e.pointerId !== id) return;
    const dx = e.clientX - sx, dy = e.clientY - sy;
    if (!axis && Math.hypot(dx, dy) > 8) { axis = Math.abs(dx) > Math.abs(dy) ? 'h' : 'v'; player.classList.add('dragging'); }
    if (axis === 'h') { player.style.transform = `translateX(${dx}px)`; player.style.opacity = String(clamp(1 - Math.abs(dx) / 300, 0.2, 1)); }
    if (axis === 'v') player.style.transform = `translateY(${Math.min(0, dy)}px)`;
  });
  const end = (e) => {
    if (e.pointerId !== id) return;
    id = null;
    const dx = e.clientX - sx, dy = e.clientY - sy, v = Math.abs(dx) / Math.max(1, Date.now() - st);
    player.classList.remove('dragging');
    if (!axis) { P.maximize(); return; }
    if (axis === 'h' && (Math.abs(dx) > 120 || v > 0.6)) {
      player.classList.add('leaving'); player.style.transform = `translateX(${Math.sign(dx) * innerWidth}px)`; player.style.opacity = '0';
      setTimeout(() => P.close(), 180); return;
    }
    if (axis === 'v' && dy < -40) { P.maximize(); player.style.transform = ''; return; }
    player.classList.add('leaving'); player.style.transform = ''; player.style.opacity = '';
    setTimeout(() => player.classList.remove('leaving'), 220);
  };
  player.addEventListener('pointerup', end);
  player.addEventListener('pointercancel', end);
})();

// ---------- teclado (estilo YouTube + Escape unificado)
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') {
    if (Sheet.isOpen) { e.preventDefault(); e.stopImmediatePropagation(); Sheet.close(); return; }
    const fz = document.querySelector('.fz:not(.hidden)');
    if (fz) { e.preventDefault(); e.stopImmediatePropagation(); const cl = fz.querySelector('.fz-x'); if (cl) cl.click(); else closeLayer('facezoom'); return; }
    if (typeof Compress !== 'undefined' && Compress.openPanel) { e.preventDefault(); e.stopImmediatePropagation(); Compress.close(); return; }
    if (typeof Manager !== 'undefined' && Manager.openPanel && layers.length && layers[layers.length - 1].name === 'manager') { e.preventDefault(); e.stopImmediatePropagation(); Manager.close(); return; }
    if (Search.open) { e.preventDefault(); e.stopImmediatePropagation(); Search.close(); return; }
    if (typeof TagIndex !== 'undefined' && TagIndex.open) { e.preventDefault(); e.stopImmediatePropagation(); TagIndex.close(); return; }
    if (typeof People !== 'undefined' && People.open) { e.preventDefault(); e.stopImmediatePropagation(); People.close(); return; }
  }
  if (e.target.matches('input, textarea, select, [contenteditable="true"]')) return;
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.key === '?' && !Sheet.isOpen) { e.preventDefault(); shortcutsModal(); return; }
  if (Sheet.isOpen || (typeof Compress !== 'undefined' && Compress.openPanel) || (typeof Manager !== 'undefined' && Manager.openPanel && P.state !== 'max')) return;
  if (e.key === '/' && P.state !== 'max' && !Gallery.open) { e.preventDefault(); Search.show(); return; }
  if ((e.key === 'd' || e.key === 'D') && P.state !== 'max' && !Gallery.open && !Split.open) { e.preventDefault(); setDiscreet(!prefs.discreet); return; }
  if (!P.item) return;
  const k = e.key;
  const handled = {
    ' ': () => P.togglePlay(), k: () => P.togglePlay(), K: () => P.togglePlay(),
    j: () => doSkip('L'), l: () => doSkip('R'), J: () => doSkip('L'), L: () => doSkip('R'),
    ArrowLeft: () => { P.seekBy(-5); flash('−5s'); }, ArrowRight: () => { P.seekBy(5); flash('+5s'); },
    ArrowUp: () => { video.muted = false; video.volume = clamp(video.volume + 0.05, 0, 1); flash(`Volume ${Math.round(video.volume * 100)}%`); },
    ArrowDown: () => { video.volume = clamp(video.volume - 0.05, 0, 1); flash(`Volume ${Math.round(video.volume * 100)}%`); },
    f: () => P.toggleFullscreen(), F: () => P.toggleFullscreen(), r: () => P.rotate(),
    t: () => toggleTheater(), T: () => toggleTheater(),
    s: () => P.item && Fav.toggle(P.item.path, P.item.name), S: () => P.item && Fav.toggle(P.item.path, P.item.name),
    m: () => { video.muted = !video.muted; flash(video.muted ? 'Sem som' : 'Som ativado'); }, M: () => { video.muted = !video.muted; },
    c: () => P.toggleCC(), C: () => P.toggleCC(),
    i: () => (P.state === 'max' ? P.minimize() : P.maximize()), I: () => (P.state === 'max' ? P.minimize() : P.maximize()),
    N: () => P.next(), P: () => P.prev(),
    '>': () => { video.playbackRate = Math.min(3, video.playbackRate + 0.25); flash(`${video.playbackRate}x`); },
    '<': () => { video.playbackRate = Math.max(0.25, video.playbackRate - 0.25); flash(`${video.playbackRate}x`); },
    Home: () => P.seek(0), End: () => P.seek(P.duration() - 1),
    ',': () => { if (video.paused) P.seek(P.time() - 1 / 30); }, '.': () => { if (video.paused) P.seek(P.time() + 1 / 30); },
    Escape: () => { if (P.fs) P.exitFullscreen(); },
  }[k];
  if (handled) { e.preventDefault(); handled(); if (P.state === 'max' && !'jlJL'.includes(k)) showControls(); return; }
  if (/^[0-9]$/.test(k)) { P.seek((P.duration() * +k) / 10); showControls(); }
});

// ===================================================================== dicas dos botões (desktop)
{
  const hints = { 'btn-play': 'Reproduzir/pausar (k)', 'btn-fs': 'Tela cheia (f)', 'btn-mute': 'Sem som (m)', 'btn-cc': 'Legendas (c)',
    'btn-min': 'Minimizar (i)', 'btn-next': 'Próximo (Shift+N)', 'btn-prev': 'Anterior (Shift+P)', 'btn-settings': 'Configurações', 'btn-rotate': 'Girar (r)',
    'b-play': 'Reproduzir/pausar (k)', 'b-prev': 'Anterior (Shift+P)', 'b-next': 'Próximo (Shift+N)', 'b-mute': 'Sem som (m)',
    'b-cc': 'Legendas (c)', 'b-settings': 'Configurações', 'b-theater': 'Modo teatro (t)' };
  document.querySelectorAll('button[aria-label]').forEach((b) => { if (!b.title) b.title = hints[b.id] || b.getAttribute('aria-label'); });
}

// ===================================================================== início
// espera os outros scripts (galeria, tela dividida, administrador/tags) antes de desenhar a lista
addEventListener('DOMContentLoaded', () => {
  const favLoaded = Fav.load();
  Side.init();
  B.load(pathFromHash(), false).then(async () => {
    const th = tagFromHash();
    if (th) { history.replaceState({ tag: th.name, kind: th.sys.cfg.kind }, '', location.href); th.sys.openView(th.name, false); return; }
    history.replaceState({ dir: B.path }, '', location.href);
    await favLoaded; B.render();
  });
});
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.getRegistrations().then(() => {});
