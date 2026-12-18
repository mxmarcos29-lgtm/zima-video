'use strict';
/* Zima Video — Compressor: painel dedicado com abas Configurar lote e Fila ativa.
   Deixa vídeos menores sem bagunçar a organização (mesmo nome, pasta, data, tags, rostos e visualizações;
   o original vai para a Lixeira). Trabalho feito pelo ajudante no PC ou pelo NAS. */

const Compress = (() => {
  const PRESETS = [
    ['h264', 'Compatível (H.264)', 'Toca em qualquer aparelho. Economia menor.'],
    ['h265', 'Economia (H.265)', 'Bem menor. Toca na maioria dos celulares, PCs e TVs atuais.'],
    ['av1', 'Máxima economia (AV1)', 'O menor de todos. Aparelhos antigos podem não tocar direto.'],
  ];
  const QUAL = [
    ['alta', 'Visualmente igual', 'VMAF 95 — sem diferença perceptível (recomendado)'],
    ['equilibrada', 'Equilibrada', 'VMAF 93 — diferença só olhando de perto'],
    ['economica', 'Econômica', 'VMAF 90 — menor ainda; ótima para celular'],
  ];
  const RES = [[0, 'Manter'], [1080, 'Até 1080p'], [720, 'Até 720p']];
  const WHERE = [
    ['auto', 'Automático', 'No PC (ajudante). NAS só assume se nenhum PC aparecer por 3 dias'],
    ['pc', 'Só no PC', 'Espera o ajudante do PC'],
    ['nas', 'No NAS', 'Mais lento e usa vários GB de RAM do NAS'],
  ];
  const opts = Object.assign({ preset: 'h265', quality: 'alta', maxh: 0, where: 'auto', trash: true, measure: false, force: false }, store.get('compressOpts', {}));
  if (opts.minSave == null) opts.minSave = 10;
  if (!opts.q2) { opts.measure = true; opts.q2 = 1; }
  const saveOpts = () => store.set('compressOpts', opts);

  let panel = null;
  let openFlag = false;
  let activeTab = 'queue';
  let curPaths = [];
  let timer = null;

  function ensurePanel() {
    if (panel) return panel;
    panel = el('div', 'cz-panel hidden');
    panel.setAttribute('role', 'dialog');
    panel.setAttribute('aria-modal', 'true');
    panel.setAttribute('aria-label', 'Compressor de vídeos');
    panel.innerHTML = `
      <div class="cz-top">
        <button class="icon-btn cz-back" aria-label="Fechar">${icon('back')}</button>
        <div class="cz-top-t">Compressor</div>
        <div class="cz-tabs" role="tablist">
          <button class="cz-tab" data-tab="config" role="tab">Configurar lote</button>
          <button class="cz-tab" data-tab="queue" role="tab">Fila ativa</button>
        </div>
      </div>
      <div class="cz-scroll"><div class="cz-inner" id="cz-body"></div></div>`;
    document.body.appendChild(panel);
    $('.cz-back', panel).onclick = () => close();
    panel.querySelectorAll('.cz-tab').forEach((btn) => {
      btn.onclick = () => switchTab(btn.dataset.tab);
    });
    return panel;
  }

  function showPanel(tab) {
    ensurePanel();
    const wasOpen = openFlag;
    openFlag = true;
    panel.classList.remove('hidden');
    syncBodyLock();
    if (!wasOpen) pushLayer('compress', hide);
    switchTab(tab);
  }

  function hide() {
    openFlag = false;
    clearInterval(timer); timer = null;
    if (panel) panel.classList.add('hidden');
    syncBodyLock();
  }

  function close() {
    if (openFlag) closeLayer('compress');
  }

  function switchTab(tab) {
    activeTab = tab;
    clearInterval(timer); timer = null;
    panel.querySelectorAll('.cz-tab').forEach((b) => {
      const on = b.dataset.tab === tab;
      b.classList.toggle('on', on);
      b.setAttribute('aria-selected', String(on));
    });
    const body = $('#cz-body', panel);
    body.innerHTML = '';
    if (tab === 'config') renderConfig(body);
    else renderQueue(body);
  }

  // ---------- aba 1: configurar lote
  function renderConfig(body) {
    const paths = curPaths.length ? curPaths : [B.path].filter(Boolean);
    if (!paths.length) {
      body.appendChild(el('div', 'cz-box', `
        <div class="cz-big">Escolha uma pasta ou vídeos primeiro</div>
        <p class="pp-note" style="margin-top:6px">Navegue até uma pasta (ou selecione vídeos no modo administrador) e use “Comprimir…” para estimar a economia.</p>
      `));
      return;
    }

    let seq = 0;
    const layout = el('div', 'cz-layout');
    const left = el('div', 'cz-box');
    const right = el('div', 'cz-box cz-summary');
    layout.append(left, right);
    body.appendChild(layout);

    left.appendChild(el('div', 'pp-note', 'A versão menor fica no mesmo lugar, com o mesmo nome e a mesma data — tags, rostos, visualizações e favoritos continuam valendo. O original vai para a Lixeira.'));

    const group = (title, items, key, render) => {
      const g = el('div', 'cz-g'); g.appendChild(el('div', 'cz-t', title));
      const row = el('div', 'cz-opts');
      for (const it of items) {
        const btn = el('button', 'cz-o' + (opts[key] === it[0] ? ' on' : ''), render(it));
        btn.onclick = () => {
          opts[key] = it[0]; saveOpts();
          row.querySelectorAll('.cz-o').forEach((x) => x.classList.toggle('on', x === btn));
          if (key !== 'where') estimate();
        };
        row.appendChild(btn);
      }
      g.appendChild(row); return g;
    };

    left.appendChild(group('1. Formato de vídeo', PRESETS, 'preset', (p) => `<b>${p[1]}</b><small>${p[2]}</small>`));
    left.appendChild(group('2. Qualidade visual', QUAL, 'quality', (p) => `<b>${p[1]}</b><small>${p[2]}</small>`));

    const ms = el('label', 'cz-check', `<input type="checkbox"${opts.measure ? ' checked' : ''}> <span><b>Medir a qualidade antes (VMAF, só no PC)</b> — testa trechos de cada vídeo e escolhe o ajuste mais econômico mantendo o nível. Recomendado. <b>Mais lento.</b></span>`);
    $('input', ms).onchange = (e) => { opts.measure = e.target.checked; saveOpts(); };
    left.appendChild(ms);

    const fc = el('label', 'cz-check', `<input type="checkbox"${opts.force ? ' checked' : ''}> <span><b>Comprimir mesmo se não atingir o padrão</b> — não pula vídeos que já parecem compactos ou diminuiriam pouco. O original só é trocado se ficar menor.</span>`);
    $('input', fc).onchange = (e) => { opts.force = e.target.checked; saveOpts(); estimate(); };
    left.appendChild(fc);

    const msv = el('div', 'cz-g cz-min', `<div class="cz-t">Economia mínima para trocar o original: <b class="cz-minv"></b></div>
      <input type="range" min="0" max="40" step="1" value="${opts.minSave}">
      <div class="pp-note cz-minh"></div>`);
    const rng = $('input', msv);
    const showMin = () => {
      const n = +rng.value;
      $('.cz-minv', msv).textContent = n ? `${n}%` : 'qualquer redução';
      $('.cz-minh', msv).textContent = opts.force ? 'Com “Comprimir mesmo se não atingir o padrão”, basta ficar menor que o original.'
        : n ? `Vídeos que diminuiriam menos de ${n}% são pulados e o original fica.` : 'Comprime sempre que o arquivo ficar menor que o original.';
      msv.classList.toggle('off', !!opts.force);
    };
    rng.oninput = () => { opts.minSave = +rng.value; showMin(); };
    rng.onchange = () => { saveOpts(); estimate(); };
    $('input', fc).addEventListener('change', showMin);
    showMin();
    left.appendChild(msv);

    left.appendChild(group('3. Resolução máxima', RES, 'maxh', (p) => `<b>${p[1]}</b>`));
    left.appendChild(group('4. Onde comprimir', WHERE, 'where', (p) => `<b>${p[1]}</b><small>${p[2]}</small>`));

    const tr = el('label', 'cz-check', `<input type="checkbox"${opts.trash ? ' checked' : ''}> <span>Guardar o original na Lixeira (recomendado — o espaço é liberado ao esvaziar a lixeira)</span>`);
    $('input', tr).onchange = (e) => { opts.trash = e.target.checked; saveOpts(); };
    left.appendChild(tr);

    // coluna direita: resumo visual + ação principal
    const out = el('div', 'cz-est', '<div class="loading"><div class="spinner"></div></div>');
    const go = el('button', 'btn primary cz-go', 'Comprimir'); go.disabled = true;
    go.onclick = async () => {
      go.disabled = true;
      try {
        const r = await apiPost('compress', { action: 'add' }, { paths, ...opts });
        toast(`${r.added} vídeo(s) na fila de compressão`);
        switchTab('queue');
      } catch (e) { toast(e.message); go.disabled = false; }
    };
    right.append(out, go);

    async function estimate() {
      const my = ++seq;
      out.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
      go.disabled = true;
      try {
        const est = await apiPost('compress', { action: 'estimate' }, {
          paths, preset: opts.preset, maxh: opts.maxh, quality: opts.quality, force: opts.force, minSave: opts.minSave,
        });
        if (my !== seq || !out.isConnected) return;
        const save = Math.max(0, est.size - est.est);
        const pct = est.size ? Math.round((save * 100) / est.size) : 0;
        const keepPct = Math.max(0, 100 - pct);
        out.innerHTML = est.todo
          ? `<div class="cz-t">Estimativa do lote</div>
             <div class="cz-big">${est.todo} vídeo(s): ${fmtSize(est.size)} → ~${fmtSize(est.est)}</div>
             <div class="cz-save">economia estimada ~${fmtSize(save)} (${pct}%)</div>
             <div class="cz-meter" aria-hidden="true"><div class="cz-meter-keep" style="width:${keepPct}%"></div><div class="cz-meter-save" style="width:${pct}%"></div></div>
             ${est.skipped ? `<div class="pp-note" style="margin-top:8px">${est.skipped} já estão compactos e serão pulados.</div>` : ''}
             ${est.excluded ? `<div class="pp-note">${est.excluded} vídeo(s) em pastas excluídas ficam de fora.</div>` : ''}
             <div class="pp-note" style="margin-top:6px">A estimativa é aproximada. Se um vídeo não ficar menor, o original é mantido.</div>`
          : `<div class="pp-note">${est.count ? 'Todos os vídeos escolhidos já estão compactos — nada a comprimir com este formato.' : est.excluded ? `Os ${est.excluded} vídeo(s) escolhidos estão em pastas excluídas da compressão.` : 'Nenhum vídeo encontrado.'}</div>`;
        if (est.items && est.items.length) {
          const list = el('div', 'cz-list');
          for (const x of est.items.slice(0, 60)) {
            list.appendChild(el('div', 'cz-li' + (x.skip ? ' skip' : ''), `<span>${esc(stripExt(x.name))}</span><small>${x.skip ? esc(x.skip) : `${fmtSize(x.size)} → ~${fmtSize(x.est)}`}${x.codec ? ` · ${esc(x.codec)} ${x.height || ''}p` : ''}</small>`));
          }
          out.appendChild(list);
        }
        go.textContent = est.todo ? `Comprimir ${est.todo} vídeo(s)` : 'Comprimir';
        go.disabled = !est.todo;
      } catch (e) {
        if (my === seq) out.innerHTML = `<div class="pp-note">${esc(e.message)}</div>`;
      }
    }
    estimate();
  }

  // ---------- aba 2: fila ativa
  function renderQueue(body) {
    const content = el('div');
    content.innerHTML = '<div class="loading"><div class="spinner"></div></div>';
    body.appendChild(content);

    const draw = async () => {
      let s;
      try { s = await api('compress'); }
      catch (e) {
        if (!content.isConnected) return;
        content.innerHTML = `<div class="cz-box"><div class="pp-note">Erro ao consultar a fila: ${esc(e.message)}</div><div class="pp-actions"><button class="btn" id="cz-retry-load">Tentar novamente</button></div></div>`;
        const rb = $('#cz-retry-load', content);
        if (rb) rb.onclick = draw;
        return;
      }
      if (!content.isConnected || activeTab !== 'queue') { clearInterval(timer); timer = null; return; }
      content.innerHTML = '';

      // KPIs de resumo
      const kpis = el('div', 'cz-kpis');
      kpis.innerHTML = `
        <div class="cz-kpi good"><small>Espaço economizado</small><b>${esc(fmtSize(s.saved) || '0 B')}</b></div>
        <div class="cz-kpi"><small>Comprimindo agora</small><b>${s.working || 0}</b></div>
        <div class="cz-kpi"><small>Na fila</small><b>${s.queued || 0}</b></div>
        <div class="cz-kpi"><small>Ajudante do PC</small><b style="color:${s.pc ? 'var(--success)' : 'var(--muted)'}">${s.pc ? 'Online' : 'Offline'}</b></div>
      `;
      content.appendChild(kpis);

      // Capacidades dos PCs + atalhos
      const topCard = el('div', 'cz-box');
      topCard.style.marginBottom = '14px';
      const acts = el('div', 'pp-actions');
      acts.style.marginTop = '0';
      if (B.path) {
        const curBtn = el('button', 'btn primary', `${icon('add')}Comprimir pasta atual`);
        curBtn.onclick = () => { curPaths = [B.path]; switchTab('config'); };
        acts.appendChild(curBtn);
      }
      const excl = el('button', 'btn', `${icon('folder')}Pastas excluídas`);
      excl.onclick = () => { People.excludedSheet('compress'); };
      acts.appendChild(excl);
      const trashBtn = el('button', 'btn', `${icon('delete')}Lixeira`);
      trashBtn.onclick = () => { close(); whenHistoryIdle(() => Admin.trash()); };
      acts.appendChild(trashBtn);
      if (s.queued || s.working) {
        const cancelAll = el('button', 'btn danger', 'Cancelar tudo…');
        cancelAll.onclick = () => {
          Sheet.open((b) => {
            Sheet.header(b, 'Cancelar toda a fila de compressão?');
            b.appendChild(el('div', 'sheet-note', `${(s.queued || 0) + (s.working || 0)} vídeo(s) em andamento ou aguardando serão cancelados.`));
            Sheet.row(b, { ico: 'close', label: 'Sim, cancelar tudo', danger: true, onClick: async () => { Sheet.close(); await apiPost('compress', { action: 'cancel' }, { all: true }); draw(); } });
            Sheet.row(b, { ico: 'back', label: 'Voltar', onClick: () => Sheet.close() });
          });
        };
        acts.appendChild(cancelAll);
      }
      const failed = s.items.filter((i) => i.status === 'failed' || i.status === 'cancelled');
      if (failed.length) {
        const r = el('button', 'btn', `Tentar de novo (${failed.length})`);
        r.onclick = async () => { await apiPost('compress', { action: 'retry' }, { ids: failed.map((i) => i.id) }); draw(); };
        acts.appendChild(r);
      }
      if (s.items.some((i) => !['queued', 'working'].includes(i.status))) {
        const c = el('button', 'btn', 'Limpar concluídos');
        c.onclick = async () => { await apiPost('compress', { action: 'clear' }, {}); draw(); };
        acts.appendChild(c);
      }
      topCard.appendChild(acts);

      for (const pc of s.pcs || []) {
        const names = { av1: 'AV1', hevc: 'H.265', h264: 'H.264' };
        const parts = Object.entries(pc.caps || {}).map(([c, x]) => (x.enc ? `${names[c]} ✓ ${esc(x.label || '')}` : `<span class="cz-no" title="${esc(x.error || '')}">${names[c]} ✗</span>`));
        const row = el('div', 'pp-sub cz-pc', `<b>${esc(pc.name)}</b>${pc.online ? '' : ' (desligado)'}: ${parts.join(' · ')}`);
        row.style.marginTop = '10px';
        const errs = Object.entries(pc.caps || {}).filter(([, x]) => !x.enc && x.error);
        if (errs.length) row.appendChild(el('div', 'cz-err', errs.map(([c, x]) => `${names[c]}: ${esc(x.error)}`).join('<br>')));
        topCard.appendChild(row);
      }
      if (s.queued && !s.pc && s.items.some((i) => i.status === 'queued' && i.where === 'pc')) {
        topCard.appendChild(el('div', 'pp-note', 'Há vídeos esperando o ajudante do PC. Abra o Zima Video Ajudante no PC (nível Médio ou Máximo) para começar.'));
      }
      if (s.items.some((i) => i.status === 'queued' && i.preset === 'av1' && i.where !== 'pc') && !s.nasAv1 && !s.pc) {
        topCard.appendChild(el('div', 'pp-note', 'O NAS não tem codificador de AV1: os vídeos em AV1 esperam o ajudante do PC.'));
      }
      content.appendChild(topCard);

      // Fila de itens
      const list = el('div', 'cz-q');
      const label = { queued: 'na fila', working: 'comprimindo', done: 'pronto', skipped: 'mantido', failed: 'erro', cancelled: 'cancelado' };
      for (const i of s.items) {
        const stCls = ['queued', 'working', 'done', 'skipped', 'failed', 'cancelled'].includes(i.status) ? i.status : '';
        const row = el('div', `cz-qi ${stCls}`);
        const fmt = (PRESETS.find((p) => p[0] === i.preset) || [, i.preset])[1] + (i.quality ? ` · ${(QUAL.find((x) => x[0] === i.quality) || [, ''])[1]}` : '');
        let info = '';
        const pctNum = Math.max(0, Math.min(100, Number(i.pct) || 0));
        if (i.status === 'working') info = `${i.stage === 'medindo qualidade' ? 'medindo a qualidade · ' : ''}${pctNum}%${i.speed ? ` · ${esc(i.speed)}` : ''} · ${esc(i.by || '')}`;
        else if (i.status === 'done') info = `${fmtSize(i.origSize)} → ${fmtSize(i.newSize)} (−${Math.round((1 - i.newSize / i.origSize) * 100)}%)${i.vmaf ? ` · VMAF ${esc(i.vmaf)}` : ''}${i.enc ? ` · ${esc(i.enc)}` : ''}`;
        else if (i.status === 'skipped') info = esc(i.note || 'não ficou menor');
        else if (i.status === 'failed') info = esc(i.error || '');
        else if (i.status === 'cancelled') info = esc(i.note || 'cancelado');
        else info = `${fmtSize(i.origSize)} → ~${fmtSize(i.est)} · ${i.where === 'pc' ? 'no PC' : i.where === 'nas' ? 'no NAS' : 'PC ou NAS'}`;
        if (['done', 'skipped', 'failed'].includes(i.status) && i.by) info += ` · ${i.by === 'NAS' ? 'no NAS' : `no PC “${esc(i.by)}”`}${i.finished ? ` · ${fmtDate(i.finished)}` : ''}`;
        row.innerHTML = `<div class="cz-qn"><span>${esc(stripExt(i.name))}</span><b>${esc(label[i.status] || i.status)}</b></div><div class="cz-qm">${esc(fmt)} · ${info}</div>${i.status === 'working' ? `<div class="pp-progress"><div style="width:${pctNum}%"></div></div>` : ''}`;
        if (['queued', 'working'].includes(i.status)) {
          const x = el('button', 'icon-btn cz-x', icon('close')); x.title = 'Cancelar'; x.setAttribute('aria-label', 'Cancelar vídeo');
          x.onclick = async () => { await apiPost('compress', { action: 'cancel' }, { ids: [i.id] }); draw(); };
          row.appendChild(x);
        }
        list.appendChild(row);
      }
      if (!s.items.length) list.appendChild(el('div', 'cz-box pp-note', 'Nenhum vídeo na fila. Use “Comprimir…” no menu ⋮ de uma pasta, de um vídeo, ou na barra de seleção.'));
      content.appendChild(list);
    };

    draw();
    clearInterval(timer);
    timer = setInterval(draw, 3000);
  }

  function open(paths) {
    Admin.need(() => {
      curPaths = paths && paths.length ? paths : [B.path].filter(Boolean);
      if (!curPaths.length) { toast('Escolha uma pasta ou vídeos'); return; }
      if (Sheet.isOpen) { Sheet.close(); whenHistoryIdle(() => showPanel('config')); }
      else showPanel('config');
    });
  }

  function status() {
    Admin.need(() => {
      curPaths = [B.path].filter(Boolean);
      if (Sheet.isOpen) { Sheet.close(); whenHistoryIdle(() => showPanel('queue')); }
      else showPanel('queue');
    });
  }

  return { open, status, close, get openPanel() { return openFlag; } };
})();
