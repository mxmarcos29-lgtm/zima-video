'use strict';
/* Zima Video — página com todas as pessoas (ou todas as tags) em ordem alfabética, com índice de letras na
   lateral. Pessoas aparecem com a foto do rosto; favoritas ficam no topo. */

const TagIndex = (() => {
  let root = null; let open = false; let q = ''; let kind = 'all'; let sys = null;
  const letterOf = (name) => { const c = norm(name.trim()).charAt(0).toUpperCase(); return /[A-Z]/.test(c) ? c : '#'; };
  const LETTERS = ['#', ...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'];

  function build() {
    root = el('div', 'tagsp hidden');
    root.setAttribute('role', 'dialog');
    root.setAttribute('aria-modal', 'true');
    root.setAttribute('aria-label', 'Todas as pessoas e tags');
    root.innerHTML = `
      <div class="tp-bar">
        <button class="icon-btn tp-close" aria-label="Voltar">${icon('back')}</button>
        <div class="tp-title"></div>
        <div class="move-search tp-search">${icon('search')}<input type="search" maxlength="40" autocomplete="off"></div>
        <div class="chips tp-kinds"></div>
      </div>
      <div class="tp-list"></div>
      <nav class="tp-index" aria-label="Ir para a letra"></nav>
      <div class="tp-bubble hidden"></div>`;
    document.body.appendChild(root);
    $('.tp-close', root).onclick = () => close();
    const inp = $('.tp-search input', root);
    inp.addEventListener('input', () => { q = inp.value; renderList(); root.scrollTop = 0; });
    bindIndex($('.tp-index', root));
  }

  async function show(which = Tags) {
    if (!root) build();
    const W = which.cfg.w;
    if (sys !== which) kind = 'all';
    sys = which; open = true; q = ''; $('.tp-search input', root).value = '';
    $('.tp-title', root).textContent = W.Many;
    $('.tp-search input', root).placeholder = `Buscar ${W.one}…`;
    root.classList.toggle('tp-people', sys.cfg.kind === 'people');
    const kinds = [['all', W.All.split(' ')[0]], ['fav', 'Favoritas']];
    if (sys.cfg.kind === 'people' && Admin.logged) kinds.push(['off', 'Sem reconhecimento']);
    const kb = $('.tp-kinds', root); kb.innerHTML = '';
    for (const [k, label] of kinds) {
      const c = el('button', 'chip', label); c.dataset.k = k;
      c.onclick = () => { kind = k; renderList(); root.scrollTop = 0; };
      kb.appendChild(c);
    }
    root.classList.remove('hidden');
    syncBodyLock();
    pushLayer('tagsall', hide);
    renderList();
    await sys.load(); // lista atualizada (contagens)
    if (open) renderList();
    if (!IS_TOUCH) setTimeout(() => $('.tp-search input', root).focus(), 60);
  }
  function hide() { open = false; root.classList.add('hidden'); syncBodyLock(); }
  function close() { if (open) closeLayer('tagsall'); }

  async function toggleFav(t) {
    try { sys.apply(await apiPost('tags', sys.p({ action: 'edit' }), { name: t.name, fav: !t.fav })); renderList(); } catch (e) { toast(e.message); }
  }
  // nomes de Pessoas que não estão no reconhecimento facial: talvez sejam assuntos (Tags)
  function reviewOff() {
    const off = Tags.list.filter((t) => !t.person);
    const pick = new Set();
    Sheet.open((b) => {
      Sheet.header(b, 'Fora do reconhecimento facial');
      b.appendChild(el('div', 'sheet-note', 'Estes nomes estão em Pessoas, mas não são usados no reconhecimento facial. Marque os que são pessoas de verdade para o reconhecimento aprender com eles, ou mova para Tags os que são assuntos (viagem, show, lugar…).'));
      const box = el('div', 'tp-review');
      for (const t of off) {
        const r = el('button', 'row tag-row off');
        r.innerHTML = `<span class="tri"></span>${Tags.dot(t)}<span class="lbl">${esc(t.name)}</span><span class="val">${t.count}</span>`;
        r.onclick = () => { if (pick.has(t.name)) pick.delete(t.name); else pick.add(t.name); r.classList.toggle('on', pick.has(t.name)); r.classList.toggle('off', !pick.has(t.name)); };
        box.appendChild(r);
      }
      b.appendChild(box);
      const bar = el('div', 'move-actions');
      const toLabels = el('button', 'btn', `${icon('tag')}Mover para Tags`);
      toLabels.onclick = () => { if (!pick.size) return toast('Marque os nomes primeiro'); Sheet.close(); Tags.moveTo([...pick], () => renderList()).then(() => renderList()); };
      const asPerson = el('button', 'btn primary', `${icon('person')}São pessoas`);
      asPerson.onclick = async () => {
        if (!pick.size) return toast('Marque os nomes primeiro');
        try { let r; for (const n of pick) r = await apiPost('tags', { action: 'edit' }, { name: n, person: true }); if (r) Tags.apply(r); Sheet.close(); toast(`${pick.size} nome(s) no reconhecimento facial`); renderList(); } catch (e) { toast(e.message); }
      };
      bar.append(toLabels, asPerson); b.appendChild(bar);
    });
  }

  function renderList() {
    root.querySelectorAll('.tp-kinds .chip').forEach((c) => c.classList.toggle('active', c.dataset.k === kind));
    const list = $('.tp-list', root); list.innerHTML = '';
    const W = sys.cfg.w; const people = sys.cfg.kind === 'people';
    const ql = sys.key(q);
    const tags = sys.list.filter((t) => (kind === 'all' || (kind === 'fav' && t.fav) || (kind === 'off' && !t.person))
      && (!ql || sys.key(t.name).includes(ql) || (t.aliases || []).some((a) => sys.key(a).includes(ql))));
    // aviso: nomes em Pessoas fora do reconhecimento facial
    const offN = people && Admin.logged ? sys.list.filter((t) => !t.person).length : 0;
    if (offN && kind === 'all' && !q) {
      const w = el('div', 'tp-warn', `<span>${offN} nome(s) em Pessoas não estão no reconhecimento facial. Se forem assuntos, mova para Tags.</span>`);
      const rb = el('button', 'btn', 'Revisar'); rb.onclick = reviewOff; w.appendChild(rb);
      list.appendChild(w);
    }
    // favoritas no topo, em destaque (com o rosto, quando é pessoa)
    const favs = kind === 'all' && !q ? tags.filter((t) => t.fav) : [];
    if (favs.length) {
      const sec = el('section', 'tp-favs');
      sec.appendChild(el('h3', 'tp-letter', `${icon('star')}Favoritas`));
      const row = el('div', 'tp-fav-row');
      for (const t of favs) {
        const c = el('button', 'tp-fav');
        c.innerHTML = `${sys.dot(t, 'tp-fav-av')}<span>${esc(t.name)}</span><small>${t.count}</small>`;
        c.onclick = () => { close(); whenHistoryIdle(() => sys.openView(t.name)); };
        row.appendChild(c);
      }
      sec.appendChild(row); list.appendChild(sec);
    }
    // grupos por letra inicial (já vem em ordem alfabética)
    const groups = new Map();
    for (const t of tags) { const l = letterOf(t.name); if (!groups.has(l)) groups.set(l, []); groups.get(l).push(t); }
    const order = LETTERS.filter((l) => groups.has(l));
    for (const l of order) {
      const sec = el('section', 'tp-sec'); sec.dataset.letter = l;
      sec.appendChild(el('h3', 'tp-letter', l));
      for (const t of groups.get(l)) {
        const r = el('div', 'tp-row' + (t.count ? '' : ' empty'));
        r.setAttribute('role', 'button'); r.tabIndex = 0; r.style.cursor = 'pointer';
        const alias = ql && !sys.key(t.name).includes(ql) ? (t.aliases || []).find((a) => sys.key(a).includes(ql)) : null;
        r.innerHTML = `${people ? sys.dot(t, 'tp-av') : sys.dot(t)}<span class="tp-name">${esc(t.name)}${alias ? `<small> · ${esc(alias)}</small>` : ''}</span>`
          + `${people && !t.person && Admin.logged ? `<span class="tp-off" title="Não é usado no reconhecimento facial (só pelo nome)">fora do reconhecimento</span>` : ''}<span class="tp-count">${t.count}</span>`;
        r.onclick = () => { close(); whenHistoryIdle(() => sys.openView(t.name)); };
        r.onkeydown = (ev) => { if (ev.target === r && (ev.key === 'Enter' || ev.key === ' ')) { ev.preventDefault(); r.click(); } };
        if (Admin.logged) {
          const st = el('button', 'icon-btn tp-star' + (t.fav ? ' on' : ''), `<svg><use href="#i-${t.fav ? 'star' : 'star-o'}"/></svg>`);
          st.title = t.fav ? 'Tirar das favoritas' : 'Favoritar'; st.setAttribute('aria-label', st.title);
          st.onclick = (ev) => { ev.stopPropagation(); toggleFav(t); };
          const more = el('button', 'icon-btn tp-more', icon('more')); more.title = 'Cor, renomear, juntar, excluir…'; more.setAttribute('aria-label', more.title);
          more.onclick = (ev) => { ev.stopPropagation(); sys.manage(t, null); };
          r.append(st, more);
        } else if (t.fav) r.insertAdjacentHTML('beforeend', '<svg class="fav-star"><use href="#i-star"/></svg>');
        sec.appendChild(r);
      }
      list.appendChild(sec);
    }
    if (!order.length) list.appendChild(el('div', 'empty', `${icon(sys.cfg.ico)}${q || kind !== 'all' ? `Nenhuma ${W.one} encontrada` : `Nenhuma ${W.one} ainda`}`));
    else list.appendChild(el('div', 'tp-foot', `${tags.length} ${tags.length === 1 ? W.one : W.many}`));
    // índice: letras com tags ficam ativas
    const idx = $('.tp-index', root); idx.innerHTML = '';
    for (const l of LETTERS) { const b = el('span', 'tp-l' + (groups.has(l) ? '' : ' off'), l); b.dataset.letter = l; idx.appendChild(b); }
    idx.classList.toggle('hidden', order.length < 2);
    root.style.setProperty('--tp-bar', `${$('.tp-bar', root).offsetHeight}px`);
  }

  // ir até a letra: toque ou arraste o dedo/mouse sobre o índice
  function jump(l) {
    const secs = [...root.querySelectorAll('.tp-sec')];
    if (!secs.length) return;
    // letra sem tags: vai para a próxima que existe (ou a última)
    const i = LETTERS.indexOf(l);
    const target = secs.find((s) => LETTERS.indexOf(s.dataset.letter) >= i) || secs[secs.length - 1];
    const bar = $('.tp-bar', root).offsetHeight;
    root.scrollTop = target.offsetTop - bar;
    const bub = $('.tp-bubble', root); bub.textContent = target.dataset.letter; bub.classList.remove('hidden');
  }
  function bindIndex(idx) {
    let active = false;
    const at = (ev) => {
      const r = idx.getBoundingClientRect();
      const y = Math.min(r.bottom - 1, Math.max(r.top, ev.clientY));
      const items = [...idx.children];
      const k = Math.floor(((y - r.top) / r.height) * items.length);
      return items[Math.min(items.length - 1, Math.max(0, k))].dataset.letter;
    };
    idx.addEventListener('pointerdown', (ev) => { active = true; idx.setPointerCapture(ev.pointerId); idx.classList.add('on'); jump(at(ev)); ev.preventDefault(); });
    idx.addEventListener('pointermove', (ev) => { if (active) jump(at(ev)); });
    const end = () => { active = false; idx.classList.remove('on'); setTimeout(() => { if (!active) $('.tp-bubble', root).classList.add('hidden'); }, 450); };
    idx.addEventListener('pointerup', end); idx.addEventListener('pointercancel', end);
  }

  return { show, close, refresh: () => { if (open) renderList(); }, get open() { return open; } };
})();
