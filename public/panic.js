'use strict';
/* global prefs, savePrefs, Sheet, el, esc, icon, toast, P, Preview, IS_TOUCH */
// ===================================================================== botão de emergência
// Um botão flutuante (dá para arrastar) que mostra na hora um site escolhido, por cima de tudo, e pausa os vídeos.
// O site fica carregado escondido desde que o app abre, para aparecer sem demora. Apertar de novo volta ao app.
// Configuração por aparelho (prefs): panic (liga/desliga), panicUrl, panicPos {x, y} (frações da tela).
const Panic = (() => {
  const DEFAULT_URL = 'https://pt.wikipedia.org/wiki/Wikip%C3%A9dia:P%C3%A1gina_principal';
  const KEY_HINT = '\\';
  let shown = false; let frame = null; let loadedUrl = ''; let saved = null;

  const url = () => prefs.panicUrl || DEFAULT_URL;
  const enabled = () => prefs.panic !== false;

  // camada do site (fica montada e invisível: assim já está carregada e desenhada quando o botão é apertado)
  const layer = el('div', 'panic-layer');
  layer.setAttribute('aria-hidden', 'true');
  document.body.appendChild(layer);

  function mountFrame() {
    if (!enabled()) { if (frame) { frame.remove(); frame = null; loadedUrl = ''; } return; }
    if (frame && loadedUrl === url()) return;
    if (frame) frame.remove();
    frame = document.createElement('iframe');
    frame.className = 'panic-frame';
    frame.title = 'Site';
    // sem "allow-top-navigation": o site não consegue tirar o app da aba; sem referer: o site não vê o endereço do NAS
    frame.setAttribute('sandbox', 'allow-scripts allow-same-origin allow-forms allow-popups allow-popups-to-escape-sandbox');
    frame.referrerPolicy = 'no-referrer';
    frame.allow = 'fullscreen';
    frame.src = url();
    loadedUrl = url();
    layer.appendChild(frame);
  }

  // ---------- botão flutuante
  const btn = el('button', 'panic-btn', icon('eye-off'));
  btn.setAttribute('aria-label', 'Botão de emergência');
  btn.title = `Botão de emergência (${KEY_HINT})`;
  document.body.appendChild(btn);

  const SIZE = 48; const MARGIN = 10;
  function place() {
    const pos = prefs.panicPos || { x: 1, y: 0.62 };
    const w = innerWidth; const h = innerHeight;
    const x = Math.min(Math.max(MARGIN, pos.x * w - SIZE / 2), w - SIZE - MARGIN);
    const y = Math.min(Math.max(MARGIN, pos.y * h - SIZE / 2), h - SIZE - MARGIN);
    btn.style.left = `${x}px`; btn.style.top = `${y}px`;
  }
  addEventListener('resize', place);

  // arrastar (mais de 6px) muda o lugar; toque/clique simples aciona
  let drag = null;
  btn.addEventListener('pointerdown', (e) => {
    if (e.button !== 0) return;
    const r = btn.getBoundingClientRect();
    drag = { id: e.pointerId, sx: e.clientX, sy: e.clientY, dx: e.clientX - r.left, dy: e.clientY - r.top, moved: false };
    btn.setPointerCapture(e.pointerId);
  });
  btn.addEventListener('pointermove', (e) => {
    if (!drag || e.pointerId !== drag.id) return;
    if (!drag.moved && Math.hypot(e.clientX - drag.sx, e.clientY - drag.sy) < 6) return;
    drag.moved = true; btn.classList.add('dragging');
    const x = Math.min(Math.max(MARGIN, e.clientX - drag.dx), innerWidth - SIZE - MARGIN);
    const y = Math.min(Math.max(MARGIN, e.clientY - drag.dy), innerHeight - SIZE - MARGIN);
    btn.style.left = `${x}px`; btn.style.top = `${y}px`;
  });
  const endDrag = (e, cancel) => {
    if (!drag || e.pointerId !== drag.id) return;
    const d = drag; drag = null; btn.classList.remove('dragging');
    if (d.moved) {
      const r = btn.getBoundingClientRect();
      prefs.panicPos = { x: +((r.left + SIZE / 2) / innerWidth).toFixed(4), y: +((r.top + SIZE / 2) / innerHeight).toFixed(4) };
      savePrefs();
    } else if (!cancel) toggle();
  };
  btn.addEventListener('pointerup', (e) => endDrag(e, false));
  btn.addEventListener('pointercancel', (e) => endDrag(e, true));
  btn.addEventListener('click', (e) => { if (e.detail === 0) toggle(); }); // teclado (Enter/Espaço no botão)

  // ---------- mostrar / voltar
  function stopMedia() {
    try { P.wantPlay = false; } catch { /* player ainda não existe */ }
    document.querySelectorAll('video, audio').forEach((m) => { try { m.pause(); } catch { /* ignore */ } });
    try { Preview.stop(); } catch { /* ignore */ }
    try { if (P.fs) P.exitFullscreen(); } catch { /* ignore */ }
    if (document.fullscreenElement && document.exitFullscreen) document.exitFullscreen().catch(() => {});
  }

  // a aba também se disfarça: título e ícone do site
  function disguise(on) {
    const icons = [...document.querySelectorAll('link[rel~="icon"]')];
    const meta = document.querySelector('meta[name="theme-color"]');
    if (on) {
      saved = { title: document.title, icons: icons.map((l) => l.href), meta: meta ? meta.content : '' };
      let host = '';
      try { const u = new URL(url()); host = u.hostname.replace(/^www\./, ''); icons.forEach((l) => { l.href = `${u.origin}/favicon.ico`; }); } catch { /* ignore */ }
      document.title = host || 'Nova guia';
      if (meta) meta.content = '#ffffff';
    } else if (saved) {
      document.title = saved.title;
      icons.forEach((l, i) => { if (saved.icons[i]) l.href = saved.icons[i]; });
      if (meta && saved.meta) meta.content = saved.meta;
      saved = null;
    }
  }

  function show() {
    if (shown) return;
    mountFrame();
    stopMedia();
    shown = true;
    layer.classList.add('on'); layer.removeAttribute('aria-hidden');
    btn.classList.add('on');
    document.body.classList.add('panic-on');
    disguise(true);
  }
  function hide() {
    if (!shown) return;
    shown = false;
    layer.classList.remove('on'); layer.setAttribute('aria-hidden', 'true');
    btn.classList.remove('on');
    document.body.classList.remove('panic-on');
    disguise(false);
  }
  function toggle() { if (shown) hide(); else show(); }

  function apply(mount = true) {
    btn.classList.toggle('hidden', !enabled());
    if (!enabled()) hide();
    if (mount) mountFrame();
    place();
  }

  // tecla \ (fora de campos de texto). Com o site na frente e o foco dentro dele, a tecla vai para o site: use o botão.
  document.addEventListener('keydown', (e) => {
    if (!enabled() || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key !== '\\' && e.key !== '|') return;
    if (e.target.matches && e.target.matches('input, textarea, select, [contenteditable="true"]')) return;
    e.preventDefault(); e.stopImmediatePropagation();
    toggle();
  }, true);

  // ---------- configuração
  function normalize(v) {
    v = String(v || '').trim();
    if (!v) return '';
    if (!/^https?:\/\//i.test(v)) v = 'https://' + v;
    const u = new URL(v); // lança se for inválido
    if (u.protocol !== 'https:' && u.protocol !== 'http:') throw new Error('protocolo');
    return u.href;
  }

  function menu(back) {
    Sheet.open((b) => {
      Sheet.header(b, 'Botão de emergência', back);
      Sheet.row(b, { ico: 'eye-off', label: 'Mostrar o botão', toggle: true, on: enabled(), onClick: (ev) => {
        prefs.panic = !enabled(); savePrefs(); ev.currentTarget.classList.toggle('on', enabled()); apply();
      } });
      const f = el('div', 'panic-form');
      const lab = el('label', 'rn-field');
      lab.appendChild(el('span', '', 'Site'));
      const inp = el('input'); inp.type = 'url'; inp.inputMode = 'url'; inp.autocomplete = 'off'; inp.spellcheck = false;
      inp.placeholder = 'ex.: g1.globo.com'; inp.value = prefs.panicUrl || '';
      lab.appendChild(inp); f.appendChild(lab);
      const save = el('button', 'btn primary', 'Salvar');
      const doSave = () => {
        let v;
        try { v = normalize(inp.value); } catch { toast('Endereço inválido'); inp.focus(); return; }
        prefs.panicUrl = v; savePrefs(); mountFrame();
        inp.value = v; toast(v ? 'Site salvo — já está carregando em segundo plano' : 'Voltou para o site padrão (Wikipédia)');
      };
      save.onclick = doSave;
      inp.addEventListener('keydown', (e) => { if (e.key === 'Enter') { e.preventDefault(); doSave(); } });
      f.appendChild(save); b.appendChild(f);
      b.appendChild(el('div', 'sheet-note', `Em branco = Wikipédia. Site atual: <b>${esc(url().replace(/^https?:\/\//, '').slice(0, 60))}</b>`));
      Sheet.row(b, { ico: 'play', label: 'Testar agora', onClick: () => { Sheet.close(); setTimeout(show, 250); } });
      Sheet.row(b, { ico: 'refresh', label: 'Voltar o botão para o lugar padrão', onClick: () => { delete prefs.panicPos; savePrefs(); place(); toast('Botão no lugar padrão'); } });
      b.appendChild(el('div', 'sheet-note', `Aperte o botão${IS_TOUCH ? '' : ` (ou a tecla <b>${KEY_HINT}</b>)`} para mostrar o site na hora; aperte de novo para voltar. Os vídeos são pausados. Arraste o botão para onde preferir.<br><br>`
        + 'Alguns sites (Google, YouTube, Instagram, bancos) não deixam ser abertos dentro de outro site e aparecem em branco ou com erro. Nesse caso, escolha outro: Wikipédia, sites de notícia e de clima costumam funcionar.'));
    });
  }

  apply(false);
  // carrega o site só depois que o app terminou de abrir (não disputa a rede com a lista e as miniaturas)
  if (document.readyState === 'complete') setTimeout(mountFrame, 1500);
  else addEventListener('load', () => setTimeout(mountFrame, 1500));

  return { show, hide, toggle, menu, get shown() { return shown; }, get enabled() { return enabled(); } };
})();
