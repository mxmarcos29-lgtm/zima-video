'use strict';
/* Zima Video — Gerenciador de arquivos: Espaço (por pessoa, pasta e tag), Duplicatas e Organizar em pastas de
   cada pessoa. As contas e as mudanças são feitas no servidor (manager.js); aqui é só a tela. */

const Manager = (() => {
  const TABS = [['space', 'Espaço'], ['dups', 'Duplicatas'], ['org', 'Organizar']];
  let panel = null; let openFlag = false; let tab = 'space'; let timer = null; let seq = 0;
  const n1 = (n, one, many) => `${n.toLocaleString('pt-BR')} ${n === 1 ? one : many}`;
  const size = (b) => (b ? fmtSize(b) : '0 B');
  const post = (what, action, body) => apiPost(`manager/${what}`, { action }, body);

  function ensurePanel() {
    if (panel) return;
    panel = el('div', 'cz-panel mg-panel hidden');
    panel.setAttribute('role', 'dialog'); panel.setAttribute('aria-modal', 'true'); panel.setAttribute('aria-label', 'Gerenciador de arquivos');
    panel.innerHTML = `<div class="cz-top"><button class="icon-btn cz-back" aria-label="Fechar">${icon('back')}</button><div class="cz-top-t">Gerenciador</div>
      <div class="cz-tabs" role="tablist">${TABS.map(([k, l]) => `<button class="cz-tab" data-tab="${k}" role="tab">${l}</button>`).join('')}</div></div>
      <div class="cz-scroll"><div class="cz-inner" id="mg-body"></div></div>`;
    document.body.appendChild(panel);
    $('.cz-back', panel).onclick = () => close();
    panel.querySelectorAll('.cz-tab').forEach((b) => { b.onclick = () => go(b.dataset.tab); });
  }
  function show(t) {
    Admin.need(() => {
      const f = () => {
        ensurePanel(); const was = openFlag; openFlag = true;
        panel.classList.remove('hidden'); document.body.classList.add('mg-open'); syncBodyLock();
        if (!was) pushLayer('manager', hide);
        go(t || tab);
      };
      if (Sheet.isOpen) { Sheet.close(); whenHistoryIdle(f); } else f();
    });
  }
  function hide() { openFlag = false; seq++; clearTimeout(timer); panel.classList.add('hidden'); document.body.classList.remove('mg-open'); syncBodyLock(); }
  function close() { if (openFlag) closeLayer('manager'); }
  function go(t) {
    tab = t; seq++; clearTimeout(timer);
    panel.querySelectorAll('.cz-tab').forEach((b) => { const on = b.dataset.tab === t; b.classList.toggle('on', on); b.setAttribute('aria-selected', String(on)); });
    const body = $('#mg-body'); body.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
    $('.cz-scroll', panel).scrollTop = 0;
    ({ space: Space, dups: Dups, org: Org })[t].draw(body);
  }
  const later = (ms, fn) => { clearTimeout(timer); const my = seq; timer = setTimeout(() => { if (my === seq && openFlag) fn(); }, ms); };
  function problem(body, e, retry) {
    body.innerHTML = `<div class="cz-box"><div class="pp-note">${esc(e.message)}</div><div class="pp-actions"><button class="btn">Tentar de novo</button></div></div>`;
    $('.btn', body).onclick = retry;
  }
  const bar = (done, total) => `<div class="pp-progress"><div style="width:${total ? Math.min(100, (done / total) * 100) : 0}%"></div></div>`;
  // abre o vídeo por cima do painel: "voltar" fecha o player e o painel continua onde estava
  const play = (e) => openEntry({ ...e, path: e.path });
  function confirm(title, note, label, fn, ico = 'delete', danger = true) {
    Sheet.open((b) => {
      Sheet.header(b, title); b.appendChild(el('div', 'sheet-note', note));
      Sheet.row(b, { ico, label, danger, onClick: () => { Sheet.close(); whenHistoryIdle(fn); } });
      Sheet.row(b, { ico: 'close', label: 'Cancelar', onClick: () => Sheet.close() });
    });
  }
  async function reloadLists() {
    await Promise.all([Fav.load(), Tags.load(), Labels.load()]);
    if (B.tagView) B.tagSys.openView(B.tagView, false); else B.load(B.path, false);
  }

  // ===================================================================== espaço
  const Space = {
    view: 'people', q: '', dir: '', open: null, sel: new Map(), data: null, max: 60,
    async ask(path, params, body) {
      // biblioteca grande: a primeira leitura dos tamanhos demora um pouco e mostra o andamento
      const my = seq;
      for (;;) {
        const r = await api(path, params); if (my !== seq) return null;
        if (r.ready) return r;
        body.innerHTML = `<div class="cz-box"><div class="cz-big">Lendo o tamanho dos arquivos…</div>${bar(r.done, r.total)}<div class="pp-note">${r.total ? `${r.done.toLocaleString('pt-BR')} de ${r.total.toLocaleString('pt-BR')}` : 'Preparando'}</div></div>`;
        await new Promise((s) => setTimeout(s, 700)); if (my !== seq) return null;
      }
    },
    async draw(body, fresh) {
      let d; try { d = await this.ask('manager/space', fresh ? { fresh: 1 } : {}, body); } catch (e) { problem(body, e, () => go('space')); return; }
      if (!d) return;
      this.data = d; body.innerHTML = '';
      const k = el('div', 'cz-kpis');
      k.innerHTML = `<div class="cz-kpi"><small>Biblioteca</small><b>${esc(size(d.total.size))}</b><span>${n1(d.total.videos, 'vídeo', 'vídeos')}</span></div>
        <div class="cz-kpi"><small>Livre em disco</small><b>${esc(size(d.disks.reduce((a, x) => a + x.free, 0)))}</b><span>${n1(d.disks.length, 'disco', 'discos')}</span></div>
        <button class="cz-kpi mg-k" data-go="trash"><small>Na Lixeira</small><b>${esc(size(d.trash.size))}</b><span>${d.trash.count ? 'Toque para abrir' : 'Vazia'}</span></button>`;
      $('[data-go=trash]', k).onclick = () => Admin.trash();
      body.appendChild(k);
      if (d.disks.length) {
        const box = el('div', 'cz-box mg-disks');
        for (const x of d.disks) {
          const p = x.total ? ((x.total - x.free) / x.total) * 100 : 0;
          box.appendChild(el('div', 'mg-disk', `<div class="mg-line"><b>${esc(x.name)}</b><span>${esc(size(x.total - x.free))} de ${esc(size(x.total))} em uso</span></div>
            <div class="cz-meter" role="img" aria-label="${Math.round(p)}% em uso"><div class="cz-meter-keep" style="width:${p}%"></div></div>${p >= 90 ? '<div class="mg-warn">Quase cheio</div>' : ''}`));
        }
        body.appendChild(box);
      }
      const seg = el('div', 'mg-seg');
      for (const [v, l] of [['people', 'Pessoas'], ['labels', 'Tags'], ['dirs', 'Pastas']]) {
        const b = el('button', 'chip' + (this.view === v ? ' active' : ''), l);
        b.onclick = () => { this.view = v; this.open = null; this.dir = ''; this.q = ''; this.max = 60; seg.querySelectorAll('.chip').forEach((c) => c.classList.toggle('active', c === b)); this.main(); };
        seg.appendChild(b);
      }
      body.append(seg, this.box = el('div', 'mg-main')); this.main();
    },
    main() {
      this.sel.clear();
      if (this.view === 'dirs') return this.folder(this.dir);
      if (this.open !== null) return this.files(this.open);
      this.tags();
    },
    tags() {
      const people = this.view === 'people'; const sys = people ? Tags : Labels; const d = this.data[this.view]; const box = this.box;
      box.innerHTML = '';
      const rows = [...d.list.map((x) => ({ ...x, key: x.name })), ...(d.none.count ? [{ ...d.none, key: '', name: people ? 'Sem pessoa marcada' : 'Sem tag' }] : [])];
      if (d.list.length > 12) {
        const f = el('div', 'move-search', `${icon('search')}<input type="search" placeholder="${people ? 'Procurar pessoa…' : 'Procurar tag…'}">`);
        const inp = $('input', f); inp.value = this.q; inp.oninput = () => { this.q = inp.value; list(); }; box.appendChild(f);
      }
      if (people && d.list.length) box.appendChild(el('div', 'pp-note mg-gap', 'Um vídeo com duas pessoas conta para as duas, então a soma pode passar do total da biblioteca.'));
      const ul = el('div', 'mg-bars'); box.appendChild(ul);
      const top = Math.max(1, ...rows.map((r) => r.size));
      const list = () => {
        ul.innerHTML = ''; const q = norm(this.q.trim()); const l = rows.filter((r) => !q || norm(r.name).includes(q));
        for (const r of l.slice(0, this.max)) {
          const only = r.only != null && r.only !== r.size ? ` · ${size(r.only)} só com esta ${people ? 'pessoa' : 'tag'}` : '';
          ul.appendChild(this.bar(r.key ? sys.dot(sys.byName[r.name] || { name: r.name }, 'tag-dot mg-dot') : '<span class="mg-dot mg-none"></span>', r.name, r.size, top, n1(r.count, 'arquivo', 'arquivos') + only, () => { this.open = r.key; this.files(r.key); }));
        }
        if (l.length > this.max) { const m = el('button', 'btn mg-more', `Mostrar mais ${Math.min(100, l.length - this.max)}`); m.onclick = () => { this.max += 100; list(); }; ul.appendChild(m); }
        if (!l.length) ul.appendChild(el('div', 'cz-box pp-note', q ? 'Nada encontrado.' : people ? 'Nenhuma pessoa marcada ainda.' : 'Nenhuma tag ainda.'));
      };
      list();
    },
    bar(lead, name, bytes, top, sub, onClick) {
      const b = el('button', 'mg-bar', `${lead}<div class="mg-bb"><div class="mg-line"><b>${esc(name)}</b><span>${esc(size(bytes))}</span></div>
        <div class="mg-track"><i style="width:${Math.max(0.5, (bytes / top) * 100)}%"></i></div><small>${esc(sub)}</small></div>${icon('right')}`);
      b.onclick = onClick; return b;
    },
    async files(tag) {
      const box = this.box; box.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
      const kind = this.view; let r; const my = seq;
      try { r = await this.ask('manager/items', tag ? { kind, tag } : { kind }, box); } catch (e) { return problem(box, e, () => this.files(tag)); }
      if (!r || my !== seq || this.open !== tag || this.view !== kind) return;
      box.innerHTML = '';
      const h = el('div', 'mg-crumb'); const b = el('button', 'btn', `${icon('back')}${kind === 'people' ? 'Pessoas' : 'Tags'}`);
      b.onclick = () => { this.open = null; this.main(); };
      h.append(b, el('div', 'mg-ct', `<b>${esc(tag || (kind === 'people' ? 'Sem pessoa marcada' : 'Sem tag'))}</b><span>${n1(r.count, 'arquivo', 'arquivos')} · ${esc(size(r.size))}</span>`));
      box.appendChild(h); this.rows(box, r);
    },
    async folder(dir) {
      const box = this.box; const my = seq; let r;
      try { r = await this.ask('manager/folder', { path: dir }, box); } catch (e) { return problem(box, e, () => this.folder(dir)); }
      if (!r || my !== seq || this.view !== 'dirs') return;
      this.dir = dir; this.sel.clear(); box.innerHTML = '';
      const h = el('div', 'mg-crumb');
      if (dir) { const b = el('button', 'btn', `${icon('back')}${esc(basename(dirname(dir)) || 'Início')}`); b.onclick = () => this.folder(dirname(dir)); h.appendChild(b); }
      h.appendChild(el('div', 'mg-ct', `<b>${esc(basename(dir) || 'Todas as pastas')}</b><span>${n1(r.count, 'arquivo', 'arquivos')} · ${esc(size(r.size))}</span>`));
      if (dir) { const o = el('button', 'btn', 'Abrir no app'); o.onclick = () => { close(); whenHistoryIdle(() => B.load(dir)); }; h.appendChild(o); }
      box.appendChild(h);
      const ul = el('div', 'mg-bars'); const top = Math.max(1, ...r.dirs.map((x) => x.size));
      for (const x of r.dirs) ul.appendChild(this.bar(`<span class="mg-fi">${icon('folder')}</span>`, x.name, x.size, top, n1(x.count, 'arquivo', 'arquivos'), () => this.folder(x.path)));
      box.appendChild(ul);
      if (r.files.count) { box.appendChild(el('div', 'cz-t mg-gap', 'Arquivos nesta pasta')); this.rows(box, r.files); }
    },
    // arquivos do maior para o menor, com seleção para excluir, mover ou comprimir
    rows(box, r) {
      const act = el('div', 'mg-act hidden'); const ul = el('div', 'mg-files'); let shown = 0;
      const upd = () => {
        const s = [...this.sel.values()]; act.classList.toggle('hidden', !s.length);
        act.innerHTML = `<b>${n1(s.length, 'selecionado', 'selecionados')} · ${esc(size(s.reduce((a, x) => a + x.size, 0)))}</b>`;
        const add = (ico, l, fn, cls = '') => { const b = el('button', 'btn ' + cls, icon(ico) + l); b.onclick = fn; act.appendChild(b); };
        if (s.some((x) => x.type === 'video')) add('compress', 'Comprimir', () => { close(); whenHistoryIdle(() => Compress.open(s.filter((x) => x.type === 'video').map((x) => x.path))); });
        add('move', 'Mover', () => Admin.move(s)); add('delete', 'Excluir', () => Admin.remove(s), 'danger');
      };
      const more = () => {
        const old = $('.mg-more', ul); if (old) old.remove();
        for (const e of r.items.slice(shown, shown + 60)) {
          const li = el('div', 'mg-file' + (this.sel.has(e.path) ? ' on' : ''), `<input type="checkbox" aria-label="Selecionar ${esc(e.name)}"><button class="mg-th" aria-label="Abrir ${esc(e.name)}">${icon(typeIcon(e.type))}<img alt="" loading="lazy"></button>
            <div class="mg-fb"><b>${esc(e.name)}</b><small>${esc(dirname(e.path))}</small></div><span class="mg-sz">${esc(size(e.size))}</span>`);
          const c = $('input', li); c.onchange = () => { if (c.checked) this.sel.set(e.path, e); else this.sel.delete(e.path); li.classList.toggle('on', c.checked); upd(); };
          $('.mg-fb', li).onclick = () => { c.checked = !c.checked; c.onchange(); };
          $('.mg-th', li).onclick = () => play(e);
          if (e.type !== 'file' && e.type !== 'subtitle') loadThumb($('img', li), e.path, e.mtime, 240);
          ul.appendChild(li);
        }
        shown += 60;
        if (shown < r.items.length) { const m = el('button', 'btn mg-more', 'Mostrar mais'); m.onclick = more; ul.appendChild(m); }
        else if (r.count > r.items.length) ul.appendChild(el('div', 'pp-note mg-gap', `Mostrando os ${r.items.length} maiores de ${r.count.toLocaleString('pt-BR')}.`));
      };
      more(); box.append(act, ul);
      if (!r.count) ul.appendChild(el('div', 'pp-note', 'Nenhum arquivo.'));
    },
  };

  // ===================================================================== duplicatas
  const Dups = {
    shortcut: store.get('dupShortcut', false), tag: '',
    async draw(body, given) {
      const my = seq; let d = given;
      if (!d) { try { d = await api('manager/dups', this.tag ? { tag: this.tag } : {}); } catch (e) { if (my === seq) problem(body, e, () => go('dups')); return; } }
      if (my !== seq || !openFlag) return;
      body.innerHTML = '';
      const head = el('div', 'cz-box'); body.appendChild(head);
      if (d.running) {
        head.innerHTML = `<div class="cz-big">${esc(d.stage)}…</div>${bar(d.done, d.total)}<div class="pp-note">${d.total ? `${d.done.toLocaleString('pt-BR')} de ${d.total.toLocaleString('pt-BR')}. ` : ''}${d.waiting ? 'Em pausa enquanto alguém assiste a um vídeo.' : 'Pode fechar esta tela: a busca continua no NAS.'}</div><div class="pp-actions"><button class="btn">Parar</button></div>`;
        $('.btn', head).onclick = async (ev) => { ev.target.disabled = true; try { await post('dups', 'stop', {}); } catch (e) { toast(e.message); } };
        later(1200, () => this.draw(body)); return;
      }
      head.innerHTML = `<div class="cz-big">${!d.at ? 'Encontre vídeos repetidos' : d.groups.length ? `${size(d.waste)} em arquivos repetidos` : 'Nenhuma duplicata encontrada'}</div>
        <div class="pp-note">Acha cópias idênticas e também o mesmo vídeo em outra qualidade ou formato, mesmo com nomes diferentes. O que você apagar vai para a Lixeira, e o vídeo que fica herda pessoas, tags, favorito e visualizações.${d.at ? ` Última busca: ${esc(fmtDate(d.at))}.` : ''}</div>
        ${d.error ? `<div class="cz-err">A última busca parou com erro: ${esc(d.error)}</div>` : ''}<div class="pp-actions"></div>`;
      const acts = $('.pp-actions', head);
      const scan = el('button', 'btn' + (d.groups.length ? '' : ' primary'), `${icon('search')}${d.at ? 'Procurar de novo' : 'Procurar duplicatas'}`);
      scan.onclick = async () => { scan.disabled = true; try { await post('dups', 'scan', {}); go('dups'); } catch (e) { toast(e.message); scan.disabled = false; } };
      acts.appendChild(scan);
      if (d.equal && d.equal.files) {
        const all = el('button', 'btn primary', `${icon('delete')}Apagar as ${d.equal.files.toLocaleString('pt-BR')} cópias idênticas (${size(d.equal.size)})`);
        if (d.equal.files === 1) all.innerHTML = `${icon('delete')}Apagar a cópia idêntica (${size(d.equal.size)})`;
        all.onclick = () => confirm('Apagar as cópias idênticas?', `${n1(d.equal.files, 'arquivo vai', 'arquivos vão')} para a Lixeira. De cada grupo${this.tag ? ` com ${esc(this.tag)}` : ''} fica um. O espaço só é liberado quando a Lixeira for esvaziada.`, 'Mover para a Lixeira', () => this.resolve(body, { allEqual: true }));
        acts.appendChild(all);
      }
      if (d.ignored) { const f = el('button', 'btn', 'Rever os que marquei como diferentes'); f.onclick = async () => { try { await post('dups', 'forget-ignored', {}); toast('Voltam a aparecer na próxima busca'); go('dups'); } catch (e) { toast(e.message); } }; acts.appendChild(f); }
      // filtro por pessoa
      if (d.people && d.people.length) {
        const f = el('div', 'mg-seg mg-who');
        const chip = (tag, html) => { const b = el('button', 'chip' + (this.tag === tag ? ' active' : ''), html); b.onclick = () => { this.tag = tag; go('dups'); }; f.appendChild(b); };
        chip('', 'Todas as pessoas'); for (const x of d.people.slice(0, 60)) chip(x.name, `${esc(x.name)} <small>${x.count}</small>`);
        body.appendChild(f);
      }
      if (!d.groups.length) { if (this.tag) body.appendChild(el('div', 'cz-box pp-note', `Nenhuma duplicata com ${esc(this.tag)}.`)); return; }
      const c = el('label', 'cz-check', `<input type="checkbox"${this.shortcut ? ' checked' : ''}> <span>Deixar um atalho no lugar do que for apagado, quando estiver em outra pasta</span>`);
      $('input', c).onchange = (e) => { this.shortcut = e.target.checked; store.set('dupShortcut', this.shortcut); };
      head.appendChild(c);
      for (const g of d.groups) body.appendChild(this.group(body, g));
      if (d.more) body.appendChild(el('div', 'pp-note mg-gap', `Mais ${n1(d.more, 'grupo aparece', 'grupos aparecem')} depois que você resolver estes.`));
    },
    group(body, g) {
      const box = el('div', 'cz-box mg-group'); const eq = g.kind === 'igual';
      // cópias idênticas já vêm com a sugestão marcada; nos parecidos quem decide é a pessoa
      const out = new Set(eq ? g.items.slice(1).map((x) => x.path) : []);
      box.appendChild(el('div', 'mg-gh', `<b>${eq ? 'Cópias idênticas' : 'Mesmo vídeo, qualidade diferente'}</b><span${!eq && g.who === 'other' ? ' class="mg-diff"' : ''}>${eq ? 'conteúdo igual' : g.who === 'other' ? 'pessoas diferentes marcadas: confira' : g.who === 'same' ? 'mesma pessoa · confira antes de apagar' : 'confira antes de apagar'}</span>`));
      const btn = el('button', 'btn danger');
      const upd = () => {
        const rm = g.items.filter((x) => out.has(x.path)); btn.disabled = !rm.length;
        btn.innerHTML = rm.length ? `${icon('delete')}Apagar ${rm.length > 1 ? rm.length + ' arquivos' : '1 arquivo'} (${size(rm.reduce((a, x) => a + x.size, 0))})` : 'Escolha qual apagar';
        box.querySelectorAll('.mg-dup').forEach((n, i) => {
          const o = out.has(g.items[i].path); n.classList.toggle('out', o);
          const t = $('.mg-keep', n); t.textContent = o ? 'Apagar' : 'Fica'; t.setAttribute('aria-pressed', String(o));
        });
      };
      g.items.forEach((x, i) => {
        const res = x.height ? `${x.width}×${x.height}` : ''; const chips = [...(x.tags || []), ...(x.labels || [])];
        const n = el('div', 'mg-dup', `<button class="mg-th" aria-label="Abrir ${esc(x.name)}">${icon(typeIcon(x.type))}<img alt="" loading="lazy">${x.duration ? `<span class="badge">${fmtTime(x.duration)}</span>` : ''}</button>
          <div class="mg-fb"><b>${esc(x.name)}</b><small>${esc(dirname(x.path))}</small><small>${esc([size(x.size), res, (x.codec || '').toUpperCase(), fmtDate(x.mtime)].filter(Boolean).join(' · '))}${!eq && !i ? ' · <em>melhor qualidade</em>' : ''}</small>${chips.length || x.fav ? `<small>${esc([x.fav ? '★ favorito' : '', ...chips].filter(Boolean).join(', '))}</small>` : ''}</div>
          <button class="btn mg-keep"></button>`);
        $('.mg-th', n).onclick = () => play(x);
        $('.mg-keep', n).onclick = () => {
          if (out.has(x.path)) out.delete(x.path);
          else if (out.size < g.items.length - 1) out.add(x.path);
          else if (g.items.length === 2) { out.clear(); out.add(x.path); } // com dois, escolher um troca o outro
          else return toast('Pelo menos um precisa ficar');
          upd();
        };
        loadThumb($('img', n), x.path, x.mtime, 240);
        box.appendChild(n);
      });
      const a = el('div', 'pp-actions'); a.appendChild(btn);
      btn.onclick = () => { const keep = g.items.find((x) => !out.has(x.path)).path; this.resolve(body, { items: [{ keep, remove: [...out] }] }, box); };
      const no = el('button', 'btn', 'Não são duplicatas');
      no.onclick = async () => { no.disabled = true; try { await post('dups', 'ignore', { paths: g.items.map((x) => x.path) }); box.remove(); toast('Não aparecem mais juntos'); } catch (e) { toast(e.message); no.disabled = false; } };
      a.appendChild(no); box.appendChild(a); upd();
      return box;
    },
    async resolve(body, req, box) {
      const my = seq; if (box) box.classList.add('mg-busy');
      try {
        const r = await post('dups', 'resolve', { ...req, shortcut: this.shortcut, tag: this.tag });
        if (r.errors && r.errors.length) toast(r.errors.slice(0, 2).join(' · '), null, null, 6000);
        else toast(`${n1(r.deleted, 'arquivo na Lixeira', 'arquivos na Lixeira')} (${size(r.freed)})${r.links ? ` · ${n1(r.links, 'atalho criado', 'atalhos criados')}` : ''}`);
        reloadLists();
        const y = $('.cz-scroll', panel).scrollTop;
        if (my === seq) { await this.draw(body, r); $('.cz-scroll', panel).scrollTop = y; }
      } catch (e) { toast(e.message, null, null, 5000); if (box) box.classList.remove('mg-busy'); }
    },
  };

  // ===================================================================== organizar em pastas
  const Org = {
    cfg: null, plan: null, seen: null, found: null,
    async draw(body) {
      const my = seq; let s;
      try { s = await api('manager/organize'); } catch (e) { if (my === seq) problem(body, e, () => go('org')); return; }
      if (my !== seq || !openFlag) return;
      if (s.running) {
        this.seen = 'run'; const undo = s.what === 'desfazer';
        body.innerHTML = `<div class="cz-box"><div class="cz-big">${undo ? 'Devolvendo os arquivos…' : 'Organizando…'}</div>${bar(s.done, s.total)}<div class="pp-note">${s.done.toLocaleString('pt-BR')} de ${s.total.toLocaleString('pt-BR')}. Pode fechar esta tela: continua no NAS.</div><div class="pp-actions"><button class="btn">Parar</button></div></div>`;
        $('.btn', body).onclick = async (ev) => { ev.target.disabled = true; try { await post('organize', 'stop', {}); } catch (e) { toast(e.message); } };
        later(800, () => this.draw(body)); return;
      }
      if (this.seen === 'run') { this.seen = s; this.plan = null; this.found = null; await sync(); reloadLists(); if (my !== seq) return; }
      if (!this.cfg) this.cfg = s.cfg || { base: '', scope: '', rule: 'mais', shortcuts: true, skip: [] };
      this.cfg = { existing: true, mark: true, off: [], neu: [], ...this.cfg };
      body.innerHTML = '';
      if (this.seen && s.error) body.appendChild(el('div', 'cz-box mg-gapb', `<div class="cz-big">Parou com erro</div><div class="cz-err">${esc(s.error)}</div>`));
      else if (this.seen && s.result) {
        const r = s.result; const t = r.kind === 'desfazer' ? `${n1(r.moved, 'arquivo devolvido', 'arquivos devolvidos')} ao lugar de antes` : `${n1(r.moved, 'arquivo organizado', 'arquivos organizados')}${r.links ? ` e ${n1(r.links, 'atalho criado', 'atalhos criados')}` : ''}${r.marks ? `. ${n1(r.marks, 'vídeo marcado', 'vídeos marcados')} com a pessoa da pasta` : ''}`;
        body.appendChild(el('div', 'cz-box mg-gapb', `<div class="cz-big">${r.stopped ? 'Parado: ' : ''}${t}</div>${r.failed ? `<div class="cz-err">${n1(r.failed, 'arquivo ficou', 'arquivos ficaram')} como estava: ${r.errors.slice(0, 5).map(esc).join('<br>')}</div>` : ''}`));
      }
      if (s.last) {
        const l = s.last;
        const u = el('div', 'cz-box mg-gapb mg-undo', `<div><b>Última organização: ${esc(fmtDate(l.at))}</b><div class="pp-note">${n1(l.moves, 'arquivo', 'arquivos')} e ${n1(l.links, 'atalho', 'atalhos')} em ${esc(l.base)}${l.marks ? ` · ${n1(l.marks, 'marcação', 'marcações')} de pessoa` : ''}</div></div>`);
        const b = el('button', 'btn', `${icon('replay')}Desfazer`);
        b.onclick = () => confirm('Desfazer a última organização?', 'Os arquivos voltam para as pastas de antes e saem os atalhos e as marcações de pessoa criados nela. As outras pessoas, tags e visualizações continuam.', 'Desfazer', () => this.act(body, 'undo', { id: l.id }), 'replay', false);
        u.appendChild(b); body.appendChild(u);
      }
      const form = el('div', 'cz-box'); body.append(form, this.out = el('div', 'mg-plan')); this.form(form, body);
      if (this.plan) this.preview(body);
    },
    form(f, body) {
      const c = this.cfg; f.innerHTML = '';
      const changed = () => { this.plan = null; this.out.innerHTML = ''; this.form(f, body); };
      f.appendChild(el('div', 'pp-note mg-gapb', 'Cada vídeo vai para a pasta da pessoa marcada nele. Com mais de uma pessoa, o vídeo fica na pasta de uma e as outras ganham um atalho, que abre o mesmo vídeo sem ocupar espaço. Você vê a prévia antes, e dá para desfazer.'));
      const pick = (title, val, empty, fn) => { const b = el('button', 'mg-pick', `<small>${title}</small><b>${esc(val || empty)}</b>${icon('right')}`); b.onclick = fn; f.appendChild(b); };
      pick('Onde ficam as pastas das pessoas', c.base, 'Escolher pasta…', () => pickDir('Onde ficam as pastas das pessoas', c.base || B.path, false, (p) => { c.base = p; changed(); }));
      pick('Quais vídeos organizar', c.scope, 'Toda a biblioteca', () => pickDir('Quais vídeos organizar', c.scope, true, (p) => { c.scope = p; changed(); }));
      pick('Pessoas que ficam de fora', c.skip.length > 3 ? n1(c.skip.length, 'pessoa', 'pessoas') : c.skip.join(', '), 'Nenhuma', () => skipSheet(c, changed));
      f.appendChild(this.dirs = el('div', 'mg-have')); this.have(body, changed);
      const g = el('div', 'cz-g', '<div class="cz-t">Vídeo com mais de uma pessoa fica na pasta de</div>'); const o = el('div', 'cz-opts');
      for (const [k, t, d] of [['mais', 'Quem tem mais vídeos', 'Menos pastas pequenas'], ['fav', 'Pessoa favorita primeiro', 'Sem favorita, vale quem tem mais vídeos']]) {
        const b = el('button', 'cz-o' + (c.rule === k ? ' on' : ''), `<b>${t}</b><small>${d}</small>`); b.onclick = () => { c.rule = k; changed(); }; o.appendChild(b);
      }
      g.appendChild(o); f.appendChild(g);
      const ck = el('label', 'cz-check', `<input type="checkbox"${c.shortcuts ? ' checked' : ''}> <span>Criar atalhos nas pastas das outras pessoas</span>`);
      $('input', ck).onchange = (e) => { c.shortcuts = e.target.checked; changed(); }; f.appendChild(ck);
      const a = el('div', 'pp-actions'); const b = el('button', 'btn primary', 'Ver prévia'); b.disabled = !c.base;
      b.onclick = async () => {
        const my = seq; b.disabled = true; b.textContent = 'Preparando a prévia…';
        try { const p = await post('organize', 'plan', c); if (my !== seq) return; this.plan = p; this.preview(body); this.out.scrollIntoView({ behavior: 'smooth', block: 'start' }); } catch (e) { toast(e.message, null, null, 5000); }
        b.disabled = false; b.textContent = 'Ver prévia';
      };
      a.appendChild(b); f.appendChild(a);
    },
    // pastas que já são de uma pessoa (pelo nome) e as vizinhas que talvez sejam
    async have(body, changed) {
      const c = this.cfg; const box = this.dirs;
      if (!this.found || this.found.base !== c.base) {
        box.innerHTML = '<div class="pp-note">Procurando pastas que já são de pessoas…</div>'; let r;
        try { r = await post('organize', 'detect', { base: c.base }); } catch (e) { box.innerHTML = `<div class="cz-err">${esc(e.message)}</div>`; return; }
        if (box !== this.dirs || !box.isConnected) return;
        this.found = { ...r, base: c.base };
        if (!c.base && r.suggest) { c.base = r.suggest; this.found = null; changed(); return; } // onde já há mais pastas de pessoas
      }
      const d = this.found; box.innerHTML = '';
      const on = d.known.filter((x) => !c.off.includes(x.path)); const neu = d.maybe.filter((x) => c.neu.includes(x.path));
      const check = (key, html) => { const l = el('label', 'cz-check', `<input type="checkbox"${c[key] ? ' checked' : ''}> <span>${html}</span>`); $('input', l).onchange = (e) => { c[key] = e.target.checked; changed(); }; box.appendChild(l); };
      if (!d.known.length && !d.maybe.length) return;
      box.appendChild(el('div', 'cz-t', 'Pastas que já existem'));
      check('existing', 'Aproveitar as pastas que já são de uma pessoa: o que está nelas não sai do lugar, e os vídeos novos dela vão para lá');
      if (!c.existing) return;
      const sum = (l, k) => l.reduce((a, x) => a + x[k], 0);
      const row = (t, sub, fn) => { const b = el('button', 'mg-pick', `<b>${t}</b><small>${sub}</small>${icon('right')}`); b.onclick = fn; box.appendChild(b); };
      if (d.known.length) row(`${n1(on.length, 'pasta reconhecida', 'pastas reconhecidas')}`, `${n1(sum(on, 'files'), 'vídeo já separado', 'vídeos já separados')}${sum(on, 'unmarked') ? `, ${sum(on, 'unmarked').toLocaleString('pt-BR')} sem a pessoa marcada` : ''}. Toque para conferir`,
        () => folderSheet('Pastas reconhecidas', 'Desligue as que não são da pessoa.', d.known, (x) => `${x.people.join(' e ')} · ${n1(x.files, 'vídeo', 'vídeos')}`, new Set(on.map((x) => x.path)), (s) => { c.off = d.known.filter((x) => !s.has(x.path)).map((x) => x.path); changed(); }));
      if (d.maybe.length) row(neu.length ? `${n1(neu.length, 'pasta nova', 'pastas novas')} de pessoa` : `${n1(d.maybe.length, 'pasta', 'pastas')} ${d.maybe.length === 1 ? 'pode' : 'podem'} ser de pessoas que ainda não estão no app`, neu.length ? neu.slice(0, 4).map((x) => esc(x.name)).join(', ') + (neu.length > 4 ? '…' : '') : 'Toque para escolher quais são',
        () => folderSheet('Quais são de pessoas?', 'Ligue as pastas que têm o nome de uma pessoa. Ela é criada no app com esse nome.', d.maybe, (x) => `${n1(x.files, 'vídeo', 'vídeos')} · ${dirname(x.path)}`, new Set(neu.map((x) => x.path)), (s) => { c.neu = [...s]; changed(); }));
      if (sum(on, 'unmarked') || neu.length) check('mark', 'Marcar a pessoa da pasta nos vídeos que ainda não têm');
    },
    preview(body) {
      const p = this.plan; const out = this.out; out.innerHTML = '';
      const nothing = !p.moves && !p.links && !p.drop && !p.marks;
      const k = el('div', 'cz-kpis', `<div class="cz-kpi"><small>Vídeos a mover</small><b>${p.moves.toLocaleString('pt-BR')}</b><span>${esc(size(p.size))}</span></div>
        <div class="cz-kpi"><small>Atalhos a criar</small><b>${p.links.toLocaleString('pt-BR')}</b><span>não ocupam espaço</span></div>
        <div class="cz-kpi"><small>Já no lugar certo</small><b>${p.stay.toLocaleString('pt-BR')}</b><span>${n1(p.people.length, 'pessoa', 'pessoas')}</span></div>`);
      out.appendChild(k);
      const notes = [];
      if (!p.canLink && this.cfg.shortcuts) notes.push('<b>Este disco não aceita atalhos</b> (comum em discos formatados para Windows, como exFAT). Os vídeos com mais de uma pessoa ficam só na pasta principal, mas continuam aparecendo na página de cada pessoa no app.');
      if (p.kept) notes.push(`${n1(p.kept, 'vídeo já está', 'vídeos já estão')} separado${p.kept === 1 ? '' : 's'} em outras pastas de pessoas e não ${p.kept === 1 ? 'sai' : 'saem'} do lugar.`);
      if (p.marks) notes.push(`${n1(p.marks, 'vídeo ganha', 'vídeos ganham')} a marcação da pessoa da pasta${p.newPeople ? `, com ${n1(p.newPeople, 'pessoa nova', 'pessoas novas')} no app` : ''}.`);
      if (p.otherDisk) notes.push(`${n1(p.otherDisk, 'vídeo está', 'vídeos estão')} em outro disco e não ${p.otherDisk === 1 ? 'será movido' : 'serão movidos'}. Para organizar esses, escolha uma pasta naquele disco.`);
      if (p.noPerson) notes.push(`${n1(p.noPerson, 'arquivo sem pessoa marcada fica', 'arquivos sem pessoa marcada ficam')} onde ${p.noPerson === 1 ? 'está' : 'estão'}.`);
      if (p.subs) notes.push(`${n1(p.subs, 'legenda vai', 'legendas vão')} junto com o vídeo.`);
      if (p.drop) notes.push(`${n1(p.drop, 'atalho antigo que não vale mais será retirado', 'atalhos antigos que não valem mais serão retirados')}.`);
      if (notes.length) out.appendChild(el('div', 'cz-box mg-gapb pp-note', notes.map((n) => `<p>${n}</p>`).join('')));
      if (nothing) { out.appendChild(el('div', 'cz-box', '<div class="cz-big">Tudo já está organizado</div>')); return; }
      const go1 = el('button', 'btn primary', `Organizar ${n1(p.moves, 'vídeo', 'vídeos')}`);
      if (!p.moves) go1.textContent = !p.marks ? 'Atualizar os atalhos' : p.links || p.drop ? 'Marcar pessoas e atualizar atalhos' : `Marcar pessoas em ${n1(p.marks, 'vídeo', 'vídeos')}`;
      go1.onclick = () => confirm('Organizar agora?', `${esc([p.moves ? `${n1(p.moves, 'vídeo vai', 'vídeos vão')} para as pastas das pessoas` : '', p.links ? n1(p.links, 'atalho criado', 'atalhos criados') : '', p.marks ? `${n1(p.marks, 'vídeo marcado', 'vídeos marcados')} com a pessoa da pasta` : ''].filter(Boolean).join(', ') || 'Atalhos antigos saem')}. Dá para desfazer depois.`, 'Organizar', () => this.act(body, 'apply', { id: p.id }), 'move', false);
      const bar1 = el('div', 'pp-actions mg-gapb'); bar1.appendChild(go1); out.appendChild(bar1);
      const box = el('div', 'cz-box mg-gapb', '<div class="cz-t">Pastas</div>'); const ul = el('div', 'mg-ppl');
      for (const x of p.people.slice(0, 200)) ul.appendChild(el('div', 'mg-pp', `${Tags.dot(Tags.byName[x.name] || { name: x.name }, 'tag-dot mg-dot')}<b title="${esc(x.folder)}">${esc(x.name)}<small>${esc(x.folder)}</small></b><span>${[x.moves ? n1(x.moves, 'vídeo entra', 'vídeos entram') : '', x.links ? n1(x.links, 'atalho', 'atalhos') : '', x.stay ? `${x.stay} já lá` : ''].filter(Boolean).join(' · ')}</span>`));
      box.appendChild(ul); out.appendChild(box);
      const ex = el('div', 'cz-box', `<div class="cz-t">Como vai ficar${p.sample.length < p.moves ? ` (primeiros ${p.sample.length})` : ''}</div>`); const L = el('div', 'mg-sample');
      for (const x of p.sample) L.appendChild(el('div', 'mg-s', `<b>${esc(basename(x.to))}</b><small>${x.from === x.to ? 'fica em' : `${esc(dirname(x.from))} →`} <em>${esc(dirname(x.to))}</em></small>${x.links.map((l) => `<small>${icon('link')}atalho em ${esc(dirname(l))}</small>`).join('')}`));
      if (p.sample.length) { ex.appendChild(L); out.appendChild(ex); }
      if (p.markSample.length) {
        const mk = el('div', 'cz-box mg-gap', `<div class="cz-t">Pessoas que serão marcadas${p.markSample.length < p.marks ? ` (primeiros ${p.markSample.length})` : ''}</div>`); const M = el('div', 'mg-sample');
        for (const x of p.markSample) M.appendChild(el('div', 'mg-s', `<b>${esc(basename(x.path))}</b><small>${esc(dirname(x.path))} · <em>${esc(x.people.join(', '))}</em></small>`));
        mk.appendChild(M); out.appendChild(mk);
      }
    },
    async act(body, action, req) { try { this.seen = 'run'; await post('organize', action, req); go('org'); } catch (e) { this.seen = null; toast(e.message, null, null, 5000); } },
  };
  // lista de pastas com liga/desliga
  function folderSheet(title, note, items, sub, on, done) {
    Sheet.open((b) => {
      Sheet.header(b, title); b.appendChild(el('div', 'sheet-note', note));
      Sheet.row(b, { ico: 'check', label: 'Pronto', onClick: () => { Sheet.close(); done(on); } }).classList.add('pp-pick-row');
      for (const x of items) {
        const r = Sheet.row(b, { label: basename(x.path), toggle: true, on: on.has(x.path), onClick: () => { const v = !on.has(x.path); if (v) on.add(x.path); else on.delete(x.path); r.classList.toggle('on', v); } });
        r.title = x.path; $('.lbl', r).appendChild(el('small', 'mg-sub', esc(sub(x))));
      }
    });
  }
  // escolher uma pasta (navegando); `all` permite escolher a biblioteca inteira
  async function pickDir(title, cur, all, done) {
    let dirs = [];
    try { dirs = B.sorted((await api('list', { path: cur })).entries.filter((x) => x.type === 'dir')); } catch (e) { if (cur) return pickDir(title, '', all, done); toast(e.message); return; }
    Sheet.open((b) => {
      Sheet.header(b, cur ? basename(cur) : title, cur ? () => pickDir(title, dirname(cur), all, done) : null);
      if (cur) b.appendChild(el('div', 'sheet-note', esc(cur)));
      if (cur || all) Sheet.row(b, { ico: 'check', label: cur ? `Usar “${basename(cur)}”` : 'Toda a biblioteca', onClick: () => { Sheet.close(); done(cur); } }).classList.add('pp-pick-row');
      if (cur && !all) Sheet.row(b, { ico: 'add', label: 'Criar uma pasta aqui…', onClick: () => Admin.prompt('Nova pasta', 'Pessoas', async (name) => { try { const r = await apiPost('fs', { action: 'mkdir' }, { path: cur, name }); done(r.path); toast(`Pasta “${name}” criada`); } catch (e) { toast(e.message); } }) });
      for (const d of dirs) Sheet.row(b, { ico: 'folder', label: d.name, chevron: true, onClick: () => pickDir(title, (cur ? cur + '/' : '') + d.name, all, done) });
      if (!dirs.length) b.appendChild(el('div', 'sheet-note', 'Sem subpastas.'));
    });
  }
  function skipSheet(c, changed) {
    Sheet.open((b) => {
      Sheet.header(b, 'Pessoas que ficam de fora'); b.appendChild(el('div', 'sheet-note', 'Não ganham pasta nem atalhos. Vídeos só com elas ficam onde estão.'));
      const set = new Set(c.skip);
      const ok = Sheet.row(b, { ico: 'check', label: 'Pronto', onClick: () => { c.skip = [...set]; Sheet.close(); changed(); } }); ok.classList.add('pp-pick-row');
      for (const t of [...Tags.list].sort((x, y) => collator.compare(x.name, y.name))) {
        const r = Sheet.row(b, { label: t.name, toggle: true, on: set.has(t.name), onClick: () => { const on = !set.has(t.name); if (on) set.add(t.name); else set.delete(t.name); r.classList.toggle('on', on); } });
      }
    });
  }

  // o "continuar assistindo" fica em cada aparelho: acompanha os vídeos que o organizador mudou de pasta
  async function sync() {
    try {
      const r = await api('manager/moves', { since: store.get('movesAt', 0) });
      for (const pairs of r.steps) { const mine = pairs.filter(([a]) => progress[a] || (P.item && P.item.path === a)); if (mine.length) Admin.migrate(mine); }
      store.set('movesAt', r.at);
    } catch { /* tenta na próxima abertura */ }
  }
  addEventListener('DOMContentLoaded', () => sync());

  return { show, close, sync, refresh() { if (openFlag && tab === 'space') { const v = Space; v.sel.clear(); seq++; const b = $('#mg-body'); v.draw(b); } }, get openPanel() { return openFlag; } };
})();
