/* Zima Video TV: interface para controle remoto (setas, OK e Voltar), servida em /tv.
   Roda no navegador da TV Samsung, no app de Android TV (que só abre esta página) e em outras TVs.
   ES5 de propósito: TVs de 2017/2018 usam Chromium 47/56 e não entendem async, "=>" em tudo, "?." etc. */
(function () {
  'use strict';
  // ================================================================ utilidades
  function $(s) { return document.querySelector(s); }
  function el(tag, cls, html) { var e = document.createElement(tag); if (cls) e.className = cls; if (html != null) e.innerHTML = html; return e; }
  function esc(s) { return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) { return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]; }); }
  function icon(n) { return '<svg><use xlink:href="#i-' + n + '" href="#i-' + n + '"></use></svg>'; }
  function qs(o) {
    return Object.keys(o).filter(function (k) { return o[k] != null && o[k] !== ''; })
      .map(function (k) { return encodeURIComponent(k) + '=' + encodeURIComponent(o[k]); }).join('&');
  }
  function api(name, o, post) {
    var opt = { credentials: 'same-origin' };
    if (post) { opt.method = 'POST'; opt.headers = { 'X-ZV': '1' }; }
    return fetch('/api/' + name + (o ? '?' + qs(o) : ''), opt).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (j) {
        if (r.ok) return j;
        var e = new Error(j.error || 'Erro ' + r.status); e.status = r.status; throw e;
      });
    });
  }
  function base(p) { return p.split('/').pop(); }
  function dirOf(p) { return p.split('/').slice(0, -1).join('/'); }
  function extOf(p) { var m = /\.([^./]+)$/.exec(p); return m ? m[1].toLowerCase() : ''; }
  function noExt(n) { return n.replace(/\.[^.\/]{1,5}$/, ''); }
  function norm(s) { return s.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase(); }
  function clamp(v, a, b) { return Math.max(a, Math.min(b, v)); }
  function two(n) { return n < 10 ? '0' + n : String(n); }
  function hms(t) {
    t = Math.max(0, Math.floor(t || 0)); var h = Math.floor(t / 3600); var m = Math.floor(t / 60) % 60;
    return (h ? h + ':' + two(m) : m) + ':' + two(t % 60);
  }
  function plural(n, um, varios) { return n + ' ' + (n === 1 ? um : varios); }
  var collator = window.Intl && Intl.Collator ? new Intl.Collator('pt-BR', { numeric: true, sensitivity: 'base' }) : null;
  function byName(a, b) { return collator ? collator.compare(a.name, b.name) : a.name.localeCompare(b.name); }
  var store = {
    get: function (k, d) { try { var v = localStorage.getItem('zv:' + k); return v == null ? d : JSON.parse(v); } catch (e) { return d; } },
    set: function (k, v) { try { localStorage.setItem('zv:' + k, JSON.stringify(v)); } catch (e) { /* cheio */ } }
  };
  var tv = store.get('tv', {}); // ajustes desta TV
  function saveTv() { store.set('tv', tv); }
  function look() { document.documentElement.className = tv.accent === 'blue' ? 'blue' : ''; }
  look();
  var toastT = null;
  function toast(m, ms) { var t = $('#toast'); t.textContent = m; t.classList.add('on'); clearTimeout(toastT); toastT = setTimeout(function () { t.classList.remove('on'); }, ms || 3500); }

  // progresso: mesmo formato do app (se a TV também abrir o app normal, os dois se entendem)
  var progress = store.get('progress', {});
  function setProgress(p, t, d) {
    if (!d || !isFinite(d) || d <= 30) return;
    var w = t > d - Math.min(30, d * 0.05);
    progress[p] = { t: w ? 0 : Math.round(t), d: Math.round(d), at: Date.now(), w: w || !!(progress[p] && progress[p].w) };
    var ks = Object.keys(progress);
    if (ks.length > 500) ks.sort(function (a, b) { return progress[a].at - progress[b].at; }).slice(0, ks.length - 500).forEach(function (k) { delete progress[k]; });
    store.set('progress', progress);
  }
  // arquivos que o administrador moveu ou renomeou: o "continuar assistindo" acompanha
  function syncMoves() {
    return api('manager/moves', { since: store.get('movesAt', 0) }).then(function (r) {
      (r.steps || []).forEach(function (pairs) {
        var moved = {};
        Object.keys(progress).forEach(function (k) {
          pairs.some(function (ab) {
            if (k !== ab[0] && k.indexOf(ab[0] + '/') !== 0) return false;
            moved[ab[1] + k.slice(ab[0].length)] = progress[k]; delete progress[k]; return true;
          });
        });
        Object.keys(moved).forEach(function (k) { progress[k] = moved[k]; });
      });
      store.set('progress', progress); store.set('movesAt', r.at);
    }).catch(function () { /* fica para a próxima */ });
  }

  // favoritos (no NAS, iguais em todos os aparelhos)
  var favs = {}; var favItems = [];
  function gotFavs(r) { favs = {}; favItems = (r.items || []).filter(function (i) { return !i.missing; }); favItems.forEach(function (i) { favs[i.path] = 1; }); }
  function loadFavs() { return api('favorites').then(gotFavs).catch(function () { /* sem favoritos */ }); }
  function toggleFav(p) {
    var on = !favs[p];
    return api('favorites', { path: p, on: on ? 1 : 0 }, true).then(function (r) { gotFavs(r); toast(on ? 'Adicionado aos favoritos' : 'Removido dos favoritos'); return on; })
      .catch(function (e) { toast(e.message); return !on; });
  }

  // ================================================================ camadas (telas) e botão Voltar
  // Cada tela aberta é uma entrada no histórico: o Voltar da TV, do navegador e do app chegam todos por "popstate".
  var stack = []; // { el, p (posição no histórico), kind, focus, close() }
  var afterPop = null;
  var slot = null; // posição do histórico a reaproveitar (troca de seção pelo menu)
  function top() { return stack[stack.length - 1]; }
  function push(layer) {
    var t = top(); if (t) t.focus = cur && t.el.contains(cur) ? cur : t.focus;
    leaveRail();
    layer.p = slot != null ? slot : t ? t.p + 1 : 0;
    try { if (slot != null) slot = null; else if (t) history.pushState({ p: layer.p }, ''); else history.replaceState({ p: 0 }, ''); } catch (e) { /* segue sem histórico */ }
    stack.push(layer);
    if (layer.kind === 'view' && t) t.el.classList.add('hidden');
    return layer;
  }
  function pop() {
    var l = stack.pop(); var t = top();
    if (l.close) l.close();
    if (l.kind === 'view') l.el.parentNode.removeChild(l.el);
    t.el.classList.remove('hidden');
    if (t.show) t.show();
    if (t.focus && document.contains(t.focus)) focus(t.focus); else focusFirst(t);
    drawRail();
    var f = afterPop; afterPop = null; if (f) f();
  }
  function back(then) { afterPop = then || null; if (stack.length > 1) history.back(); }
  window.addEventListener('popstate', function (e) {
    var p = e.state && typeof e.state.p === 'number' ? e.state.p : 0;
    if (p < top().p && stack.length > 1) pop();
    if (p !== top().p) history.go(top().p - p); // trocar de seção pelo menu deixa posições vazias: pula por elas
  });
  // o app de Android pergunta aqui o que fazer com o Voltar: 1 = resolvido, 0 = já está na tela inicial
  window.zvBack = function () {
    if (rail) { if (stack.length < 2) { leaveRail(); return 0; } leaveRail(); return 1; }
    if (stack.length < 2) return 0;
    if (top().key && top().key('back')) return 1;
    back(); return 1;
  };

  // ================================================================ foco e setas
  var cur = null; var rail = false; var mouse = false;
  function focus(e, quiet) {
    if (!e) return;
    if (cur && cur !== e) cur.classList.remove('on');
    cur = e; e.classList.add('on');
    try { e.focus({ preventScroll: true }); } catch (x) { /* segue */ }
    if (!quiet) reveal(e);
    var t = top(); if (t && t.more && up(e, '.grid')) t.more(); // seta segurada: carrega o próximo trecho antes de chegar no fim
  }
  function focusFirst(l) { var e = l.el.querySelector('.scroll .f') || l.el.querySelector('.f'); if (e) focus(e); else if (cur) { cur.classList.remove('on'); cur = null; } }
  function glide(box, prop, to) {
    to = Math.max(0, Math.round(to));
    if (box['_' + prop] === to) return;
    box['_' + prop] = to;
    var from = box[prop]; var t0 = Date.now();
    (function step() {
      if (box['_' + prop] !== to) return;
      var k = Math.min(1, (Date.now() - t0) / 150);
      box[prop] = from + (to - from) * (1 - Math.pow(1 - k, 3));
      if (k < 1) requestAnimationFrame(step); else { box['_' + prop] = null; lazy(); }
    })();
  }
  function up(e, sel) { while (e && e.nodeType === 1) { if (e.matches(sel)) return e; e = e.parentNode; } return null; }
  // traz o item focado para dentro da tela, com folga para mostrar que há mais itens
  function reveal(e) {
    var h = up(e, '.hrow'); var r = e.getBoundingClientRect(); var b;
    if (h) {
      b = h.getBoundingClientRect(); var pad = b.width * 0.12;
      if (r.right > b.right - pad) glide(h, 'scrollLeft', h.scrollLeft + r.right - b.right + pad);
      else if (r.left < b.left + pad) glide(h, 'scrollLeft', h.scrollLeft + r.left - b.left - pad);
    }
    var s = up(e, '.scroll') || up(e, '#panel-box');
    if (!s) return;
    b = s.getBoundingClientRect();
    var row = up(e, '.row'); var q = row ? row.getBoundingClientRect() : r;
    var m = b.height * 0.06;
    if (q.top < b.top + m) glide(s, 'scrollTop', s.scrollTop + q.top - b.top - m);
    else if (q.bottom > b.bottom - m) glide(s, 'scrollTop', s.scrollTop + q.bottom - b.bottom + m);
  }
  function each(list, fn) { for (var i = 0; i < list.length; i++) fn(list[i], i); }
  function candidates(root) {
    var out = []; var g = cur && up(cur, '.grid');
    // pastas enormes: só os vizinhos na grade (medir milhares de cartões a cada seta travaria a TV)
    if (g && g.children.length > 150) {
      var i = Array.prototype.indexOf.call(g.children, cur);
      for (var k = Math.max(0, i - 14); k < Math.min(g.children.length, i + 15); k++) out.push(g.children[k]);
      each(root.querySelectorAll('.f'), function (e) { if (e.parentNode !== g) out.push(e); });
      return out;
    }
    each(root.querySelectorAll('.f'), function (e) { out.push(e); });
    return out;
  }
  function move(dir) {
    var root = rail ? $('#rail') : top().el;
    if (!cur || !root.contains(cur)) { focusFirst(top()); return true; }
    var a = cur.getBoundingClientRect(); var acx = (a.left + a.right) / 2; var acy = (a.top + a.bottom) / 2;
    var row = up(cur, '.hrow'); var horiz = dir === 'left' || dir === 'right';
    var best = null; var score = Infinity;
    candidates(root).forEach(function (e) {
      if (e === cur) return;
      var erow = up(e, '.hrow');
      if (horiz && row && erow !== row) return;
      if (!horiz && row && erow === row && !row.classList.contains('wrap')) return;
      var b = e.getBoundingClientRect(); if (!b.width) return;
      var cx = (b.left + b.right) / 2; var cy = (b.top + b.bottom) / 2; var s;
      if (horiz) {
        if (dir === 'left' ? cx >= acx - 2 : cx <= acx + 2) return;
        var over = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top);
        s = Math.abs(cx - acx) + (over > Math.min(a.height, b.height) * 0.3 ? 0 : 5000 + Math.abs(cy - acy) * 3);
        if (s >= 5000 && !up(e, '.find')) return; // fora da linha só vale entre o teclado da busca e os resultados
        if (s >= 5000 && up(e, '.kb') === up(cur, '.kb')) return;
      } else {
        if (dir === 'up' ? cy >= acy - 2 || b.bottom > a.bottom - 2 : cy <= acy + 2 || b.top < a.top + 2) return;
        if (erow && (cx < 0 || cx > window.innerWidth)) return;
        if (up(cur, '.find') && up(e, '.kb') !== up(cur, '.kb')) return;
        s = (dir === 'up' ? acy - cy : cy - acy) * 20 + Math.abs(cx - acx);
      }
      if (s < score) { score = s; best = e; }
    });
    if (best) { focus(best); return true; }
    if (rail) { if (dir === 'right') leaveRail(true); return true; }
    if (dir === 'left' && top().kind === 'view') { enterRail(); return true; }
    return false;
  }

  // ---------- teclas
  var KEY = { 37: 'left', 38: 'up', 39: 'right', 40: 'down', 13: 'ok', 23: 'ok', 32: 'ok',
    27: 'back', 8: 'back', 10009: 'back', 461: 'back', // 10009 = Samsung, 461 = LG
    415: 'play', 250: 'play', 19: 'pause', 10252: 'playpause', 179: 'playpause', 413: 'stop', 178: 'stop',
    417: 'ff', 228: 'ff', 412: 'rw', 227: 'rw', 10233: 'next', 176: 'next', 425: 'next', 10232: 'prev', 177: 'prev', 424: 'prev',
    93: 'menu', 403: 'hide' };
  var okAt = 0; var hold = null; var sawUp = !!tv.keyup; // esta TV avisa quando a tecla é solta?
  function press(k, repeat) {
    var t = top();
    if (t.kind === 'cover') { back(); return true; }
    if (k === 'hide') { Cover.show(); return true; }
    if (k === 'back') { if (!window.zvBack()) exitApp(); return true; }
    if (!rail && t.key && t.key(k, repeat)) return true;
    if (k === 'left' || k === 'right' || k === 'up' || k === 'down') { move(k); return true; }
    if (k === 'menu') { if (cur && cur.onhold) cur.onhold(); return true; }
    return false;
  }
  window.zvKey = function (k) { press(k, false); }; // teclas de mídia vindas do app de Android
  function exitApp() { try { window.tizen.application.getCurrentApplication().exit(); } catch (e) { try { window.close(); } catch (x) { /* só o navegador fecha */ } } }
  document.addEventListener('keydown', function (e) {
    var k = KEY[e.keyCode]; mouse = false;
    var t = top();
    if (t && t.type && !e.ctrlKey && !e.altKey && !e.metaKey && t.type(e)) { e.preventDefault(); return; } // teclado de verdade na busca
    if (!k) return;
    e.preventDefault();
    if (rail && !$('#rail').contains(cur) && k !== 'back') { focus($('.ri.sel') || $('.ri')); return; } // o ponteiro abriu o menu e a pessoa voltou para as setas
    if (k !== 'ok') { press(k, e.repeat); return; }
    okAt = Date.now();
    if (hold || e.repeat) return;
    // OK curto abre; OK segurado mostra as opções do item
    var target = cur; var h = { t: target };
    hold = h;
    h.timer = setTimeout(function () {
      h.done = true;
      if (!sawUp) { hold = null; act(target); return; } // TV que não avisa quando a tecla é solta: vale como OK normal
      if (cur === target && target && target.onhold && top().kind !== 'cover') target.onhold(); else act(target);
    }, 600);
  });
  document.addEventListener('keyup', function (e) {
    if (!sawUp) { sawUp = true; tv.keyup = 1; saveTv(); }
    if (KEY[e.keyCode] !== 'ok') return;
    e.preventDefault();
    var h = hold; hold = null; if (!h) return;
    clearTimeout(h.timer); if (!h.done) act(h.t);
  });
  function act(target) {
    if (top().kind === 'cover') { back(); return; }
    if (!rail && top().key && top().key('ok')) return;
    if (target && target === cur && target.onact) target.onact();
  }
  // ponteiro (navegador da Samsung, controles com mouse): passar por cima foca, clicar abre
  function usable(e) { return e && (rail || up(e, '#rail') || top().el.contains(e)) ? e : null; }
  var mx = null; var my = null;
  document.addEventListener('mousemove', function (e) {
    // o navegador inventa movimentos (ex.: um no canto 0,0 ao desenhar a tela): só vale quando a posição muda de verdade
    var moved = mx !== null && (e.clientX !== mx || e.clientY !== my); mx = e.clientX; my = e.clientY; if (!moved) return;
    mouse = true; edge(e.clientX, e.clientY);
    var f = usable(up(e.target, '.f'));
    if (top().mouse) top().mouse(e);
    if (up(e.target, '#rail')) { if (!rail && top().kind === 'view') enterRail(); } else if (rail) leaveRail(true);
    if (f && f !== cur) focus(f, true);
  });
  document.addEventListener('click', function (e) {
    e.preventDefault();
    if (e.detail === 0 && Date.now() - okAt < 1500) return; // clique criado pelo teclado: o OK já foi tratado
    if (top().kind === 'cover') { back(); return; }
    var f = usable(up(e.target, '.f'));
    if (f) { focus(f, true); if (f.onact) f.onact(e); } else if (top().click) top().click(e);
  });
  // "navegação por links" da Samsung: a própria TV move o foco e manda o clique, sem repassar as setas à página
  document.addEventListener('focusin', function (e) {
    var f = usable(up(e.target, '.f')); if (!f || f === cur) return;
    if (up(f, '#rail') && !rail) { if (top().kind !== 'view') return; enterRail(); } else if (rail && !up(f, '#rail')) leaveRail();
    if (top().kind === 'player') Player.ui();
    focus(f);
  });
  document.addEventListener('contextmenu', function (e) { e.preventDefault(); var f = usable(up(e.target, '.f')); if (mouse && f && f.onhold) { focus(f, true); f.onhold(); } });
  document.addEventListener('wheel', function (e) { var s = scroller(); if (s) { s.scrollTop += e.deltaY > 0 ? 160 : -160; lazy(); } });
  function scroller() { var t = top(); return t.kind === 'panel' ? $('#panel-box') : t.el.querySelector('.scroll'); }
  // com ponteiro não há rolagem: encostar na borda da lista rola sozinho
  var edgeT = null;
  function edge(x, y) {
    clearInterval(edgeT); edgeT = null;
    var t = top(); if (!t || (t.kind !== 'view' && t.kind !== 'panel') || rail) return;
    var s = scroller(); if (!s) return;
    var W = window.innerWidth; var H = window.innerHeight; var b = s.getBoundingClientRect(); var dx = 0; var dy = 0; var h = null;
    if (y > H * 0.93) dy = 1; else if (y > b.top && y < b.top + H * 0.05 && s.scrollTop > 0) dy = -1;
    if (!dy) {
      var under = document.elementFromPoint(x, y); h = under && (up(under, '.hrow') || (up(under, '.row') && up(under, '.row').querySelector('.hrow')));
      if (h) dx = x > W * 0.95 ? 1 : x < b.left + W * 0.03 && h.scrollLeft > 0 ? -1 : 0;
    }
    if (dx || dy) edgeT = setInterval(function () { if (dy) s.scrollTop += dy * H * 0.012; else h.scrollLeft += dx * W * 0.01; lazy(); }, 16);
  }

  // ================================================================ menu lateral
  var SECTIONS = [['home', 'home', 'Início'], ['search', 'search', 'Buscar'], ['people', 'person', 'Pessoas'], ['tags', 'tag', 'Tags'],
    ['folders', 'folder', 'Pastas'], ['favorites', 'star', 'Favoritos'], ['settings', 'settings', 'Ajustes'], ['cover', 'eye-off', 'Esconder tela']];
  SECTIONS.forEach(function (s) {
    var b = el('button', 'ri f', icon(s[1]) + '<span>' + s[2] + '</span>'); b.setAttribute('data-s', s[0]); b.setAttribute('aria-label', s[2]);
    b.onact = function () { section(s[0]); }; $('#rail').appendChild(b);
  });
  function curSection() { for (var i = stack.length - 1; i >= 0; i--) if (stack[i].section) return stack[i].section; return 'home'; }
  function drawRail() { var c = curSection(); each(document.querySelectorAll('.ri'), function (b) { b.classList.toggle('sel', b.getAttribute('data-s') === c); }); }
  function enterRail() {
    if (cur && top().el.contains(cur)) top().focus = cur;
    rail = true; $('#rail').classList.add('open'); drawRail(); if (!mouse) focus($('.ri.sel'));
  }
  function leaveRail(refocus) {
    if (!rail) return;
    rail = false; $('#rail').classList.remove('open');
    if (cur) { cur.classList.remove('on'); cur = null; }
    if (refocus) { var t = top(); if (t.focus && document.contains(t.focus)) focus(t.focus, mouse); else if (!mouse) focusFirst(t); }
  }
  function section(id) {
    if (id === 'cover') { leaveRail(); Cover.show(); return; }
    if (id === curSection() && stack.length < 3) { leaveRail(true); return; }
    leaveRail();
    // fica sempre "Início → seção": o Voltar não passeia por todas as visitadas
    var here = top().p;
    if (id === 'home') { while (stack.length > 2) drop(); if (stack.length > 1) { top().p = here; back(); } return; }
    while (stack.length > 1) drop();
    if (here > 0) slot = here;
    ({ search: searchView, people: peopleView, tags: tagsView, folders: function () { folderView(''); }, favorites: favoritesView, settings: settingsView }[id])();
  }
  function drop() { var l = stack.pop(); if (l.close) l.close(); if (l.kind === 'view') l.el.parentNode.removeChild(l.el); }

  // ================================================================ telas
  function view(title, sectionId) {
    var v = el('div', 'view'); var h = el('div', 'head');
    var t = el('h1', '', esc(title)); var s = el('small'); h.appendChild(t); h.appendChild(s); h.appendChild(el('div', 'sp'));
    v.appendChild(h); var sc = el('div', 'scroll'); v.appendChild(sc); $('#main').appendChild(v);
    var l = push({ el: v, kind: 'view', section: sectionId });
    if (cur) { cur.classList.remove('on'); cur = null; }
    l.head = h; l.sub = s; l.body = sc; l.alive = function () { return stack.indexOf(l) >= 0; };
    sc.appendChild(el('div', 'load', '<i></i>'));
    drawRail();
    return l;
  }
  function pill(ico, label, fn) { var b = el('button', 'pill f', (ico ? icon(ico) : '') + '<span>' + esc(label) + '</span>'); b.onact = fn; return b; }
  function message(l, text, label, fn) {
    l.body.innerHTML = ''; var m = el('div', 'msg', esc(text) + '<br>');
    if (label) m.appendChild(pill('refresh', label, fn));
    l.body.appendChild(m); if (top() === l && !rail) { if (label) focus(m.querySelector('.f')); else focusFirst(l); }
  }
  function failed(l, again) { return function (e) { if (l.alive()) message(l, e.message === 'Failed to fetch' ? 'O NAS não respondeu. Veja se ele está ligado e na mesma rede da TV.' : e.message, 'Tentar de novo', again); }; }

  // miniaturas: só as que estão perto da tela são pedidas ao NAS
  function lazy() {
    var t = top(); if (!t || t.kind !== 'view') return;
    var W = window.innerWidth; var H = window.innerHeight;
    each(t.el.querySelectorAll('img[data-src]'), function (im) {
      var r = im.parentNode.getBoundingClientRect(); if (r.top > H * 1.6 || r.bottom < -H * 0.6 || r.left > W * 1.5 || r.right < -W * 0.5) return;
      var u = im.getAttribute('data-src'); im.removeAttribute('data-src'); loadImg(im, u, 0);
    });
    if (t.more) t.more();
  }
  function loadImg(im, u, n) {
    im.onload = function () {
      if (im.naturalWidth > 1) { im.classList.add('ok'); return; }
      if (n < 12) setTimeout(function () { if (document.contains(im)) loadImg(im, u, n + 1); }, Math.min(8000, 1200 + 700 * n)); // 1×1 = ainda gerando
    };
    im.onerror = function () { if (im.parentNode) im.parentNode.removeChild(im); };
    im.src = u + (n ? '&_=' + n : '');
  }
  function img(u) { return '<img alt="" data-src="' + esc(u) + '">'; }
  function hue(s) { var h = 0; for (var i = 0; i < s.length; i++) h = (h * 31 + s.charCodeAt(i)) % 360; return h; }

  // cartão de um item { path, name, type, link }; list = onde ele está (para "próximo vídeo")
  function real(it) { return it.link || it.path; }
  function card(it, list) {
    var b = el('button', 'c f' + (it.type === 'dir' ? ' dir' : '')); var pr = progress[real(it)]; var h = '<span class="th">';
    h += icon({ dir: 'folder', audio: 'audio', image: 'image' }[it.type] || 'video');
    if (it.type !== 'dir') h += img('/api/thumb?' + qs({ path: real(it), w: 480, v: it.mtime ? Math.round(it.mtime) : null }));
    if (favs[it.path]) h += '<span class="st">' + icon('star') + '</span>';
    if (pr && pr.t > 5 && pr.d) h += '<span class="pg"><i style="width:' + clamp(pr.t / pr.d * 100, 2, 100) + '%"></i></span>';
    b.innerHTML = h + '</span><span class="nm">' + esc(it.type === 'dir' ? it.name : noExt(it.name)) + '</span>';
    b.setAttribute('aria-label', it.name);
    b.onact = function () { openItem(it, list); };
    b.onhold = function () { itemMenu(it, list, b); };
    return b;
  }
  function openItem(it, list) {
    if (it.type === 'dir') folderView(it.path);
    else if (it.type === 'image') Photo.open(it, list || [it]);
    else Player.open(it, (list || [it]).filter(function (x) { return x.type === 'video' || x.type === 'audio'; }));
  }
  function itemMenu(it, list, b) {
    var o = [];
    if (it.type === 'video' || it.type === 'audio') {
      if (progress[real(it)] && progress[real(it)].t > 10) o.push({ ico: 'replay', label: 'Assistir do começo', fn: function () { progress[real(it)].t = 0; openItem(it, list); } });
      if (progress[real(it)]) o.push({ ico: 'check', label: 'Tirar de "Continuar assistindo"', fn: function () { delete progress[real(it)]; store.set('progress', progress); redraw(); } });
    }
    o.push({ ico: favs[it.path] ? 'star-o' : 'star', label: favs[it.path] ? 'Remover dos favoritos' : 'Adicionar aos favoritos', fn: function () { toggleFav(it.path).then(redraw); } });
    if (it.type !== 'dir' && !b.inFolder) o.push({ ico: 'folder', label: 'Abrir a pasta do vídeo', fn: function () { folderView(dirOf(real(it))); } });
    (it.tags || []).slice(0, 5).forEach(function (t) { o.push({ ico: 'person', label: t, fn: function () { tagView(t, 'people'); } }); });
    panel(it.type === 'dir' ? it.name : noExt(it.name), o);
  }
  function redraw() { var t = top(); if (t.render) t.render(); }

  // grade que cresce aos poucos: pastas com milhares de vídeos não travam a TV
  function fillGrid(l, box, items, inFolder) {
    var n = 0; var g = el('div', 'grid'); box.appendChild(g);
    function more() {
      if (n >= items.length) return;
      if (n && g.getBoundingClientRect().bottom > window.innerHeight * 2.2) return;
      var f = document.createDocumentFragment();
      items.slice(n, n + 48).forEach(function (it) { var c = card(it, items); c.inFolder = inFolder; f.appendChild(c); });
      n = Math.min(items.length, n + 48); g.appendChild(f); lazy();
    }
    l.more = more; more();
    l.showItem = function (path) { // volta do player no vídeo em que parou, mesmo que não seja o que foi aberto
      for (var i = 0; i < items.length; i++) if (items[i].path === path) {
        while (n <= i) { var f = document.createDocumentFragment(); items.slice(n, n + 48).forEach(function (it) { var c = card(it, items); c.inFolder = inFolder; f.appendChild(c); }); n = Math.min(items.length, n + 48); g.appendChild(f); }
        return g.children[i];
      }
      return null;
    };
  }
  var SORTS = [['name', 'Nome'], ['date', 'Mais recentes'], ['views', 'Mais vistos'], ['size', 'Maiores']];
  function sortItems(items, s) {
    return items.slice().sort(function (a, b) {
      var d = (b.type === 'dir') - (a.type === 'dir'); if (d) return d;
      if (s === 'date') d = (b.mtime || 0) - (a.mtime || 0);
      else if (s === 'size') d = (b.size || 0) - (a.size || 0);
      else if (s === 'views') d = ((b.views && b.views.n) || 0) - ((a.views && a.views.n) || 0);
      return d || byName(a, b);
    });
  }
  function shuffled(a) { a = a.slice(); for (var i = a.length - 1; i > 0; i--) { var j = Math.floor(Math.random() * (i + 1)); var x = a[i]; a[i] = a[j]; a[j] = x; } return a; }

  // tela com uma lista de itens (pasta, pessoa, tag, favoritos)
  function listView(title, sectionId, load, opt) {
    opt = opt || {}; var l = view(title, sectionId); var items = [];
    var sortB = pill('sort', '', function () {
      panel('Ordenar por', SORTS.map(function (s) { return { label: s[1], on: (tv.sort || 'name') === s[0], fn: function () { tv.sort = s[0]; saveTv(); l.render(sortB); } }; }));
    });
    var shuf = pill('shuffle', 'Aleatório', function () { var v = shuffled(playable()); Player.open(v[0], v, { start: true }); });
    var bs = (opt.pills || []).concat([shuf, sortB]); bs.forEach(function (b) { l.head.appendChild(b); });
    function playable() { return items.filter(function (i) { return i.type === 'video' || i.type === 'audio'; }); }
    l.render = function (stay) {
      var s = SORTS.filter(function (x) { return x[0] === (tv.sort || 'name'); })[0] || SORTS[0];
      sortB.querySelector('span').textContent = s[1];
      var sorted = opt.keep ? items : sortItems(items, s[0]); items = sorted;
      sortB.classList.toggle('hidden', !!opt.keep || items.length < 2); shuf.classList.toggle('hidden', playable().length < 2);
      var v = items.filter(function (i) { return i.type !== 'dir'; }).length; var d = items.length - v;
      l.sub.textContent = [d ? plural(d, 'pasta', 'pastas') : '', v ? plural(v, 'arquivo', 'arquivos') : ''].filter(Boolean).join(', ');
      var at = !stay && cur && l.el.contains(cur) && up(cur, '.grid') ? Array.prototype.indexOf.call(cur.parentNode.children, cur) : -1; var y = l.body.scrollTop;
      if (!items.length) { message(l, opt.empty || 'Nada por aqui.'); return; }
      l.body.innerHTML = ''; fillGrid(l, l.body, items, opt.folder); l.body.scrollTop = at >= 0 ? y : 0;
      if (top() !== l || rail) { l.focus = null; return; }
      if (stay) focus(stay); else { var g = l.body.querySelector('.grid'); focus(g.children[Math.max(0, Math.min(at, g.children.length - 1))]); }
      lazy();
    };
    function go() {
      l.body.innerHTML = '<div class="load"><i></i></div>';
      load().then(function (r) { if (!l.alive()) return; items = r; l.render(); }).catch(failed(l, go));
    }
    l.show = function () { // de volta do player: atualiza barras e estrelas
      if (opt.live) { load().then(function (r) { if (l.alive() && top() === l && r.length !== items.length) { items = r; l.render(); } }); }
      refreshMarks(l); if (Player.last && l.showItem) { var e = l.showItem(Player.last); Player.last = null; if (e) l.focus = e; }
    };
    l.marks = function () { return items; };
    go(); return l;
  }
  function refreshMarks(l) {
    var items = l.marks && l.marks(); var g = l.el.querySelector('.grid'); if (!items || !g) return;
    each(g.children, function (c, i) {
      var it = items[i]; if (!it) return; var th = c.querySelector('.th'); var pr = progress[real(it)]; var pg = th.querySelector('.pg'); var st = th.querySelector('.st');
      var on = pr && pr.t > 5 && pr.d;
      if (on && !pg) { pg = el('span', 'pg', '<i></i>'); th.appendChild(pg); } else if (!on && pg) th.removeChild(pg);
      if (on) pg.firstChild.style.width = clamp(pr.t / pr.d * 100, 2, 100) + '%';
      if (favs[it.path] && !st) th.appendChild(el('span', 'st', icon('star'))); else if (!favs[it.path] && st) th.removeChild(st);
    });
  }

  function listFolder(path) {
    return api('list', { path: path }).then(function (r) {
      return r.entries.filter(function (e) { return e.type === 'dir' || e.type === 'video' || e.type === 'audio' || e.type === 'image'; })
        .map(function (e) { e.path = (r.path ? r.path + '/' : '') + e.name; return e; });
    });
  }
  function folderView(path) {
    listView(path ? base(path) : 'Pastas', path ? null : 'folders', function () { return listFolder(path); }, { folder: true, empty: 'Esta pasta não tem vídeos, músicas ou fotos.' });
  }
  function favoritesView() { listView('Favoritos', 'favorites', function () { return loadFavs().then(function () { return favItems; }); }, { keep: true, live: true, empty: 'Nenhum favorito ainda. Segure o OK em cima de um vídeo ou pasta para adicionar.' }); }
  function tagView(name, kind) {
    listView(name, null, function () { return api('tags', { tag: name, kind: kind === 'labels' ? 'labels' : null }).then(function (r) { return r.items; }); }, { empty: 'Nenhum vídeo marcado.' });
  }

  function personCard(t) {
    var b = el('button', 'c pp f', '<span class="th" style="background:hsl(' + hue(t.name) + ',32%,34%)"><b>' + esc(t.name.charAt(0).toUpperCase()) + '</b>'
      + (t.face ? img('/api/avatar?' + qs({ tag: t.name, f: t.face })) : '') + '</span><span class="nm">' + esc(t.name) + '<small>' + plural(t.count, 'vídeo', 'vídeos') + '</small></span>');
    b.onact = function () { tagView(t.name, 'people'); }; return b;
  }
  function tagChip(t) {
    var b = el('button', 'c tg f', '<i style="background:' + esc(t.color) + '"></i>' + esc(t.name) + '<small>' + t.count + '</small>');
    b.onact = function () { tagView(t.name, 'labels'); }; return b;
  }
  function getTags(kind) {
    return api('tags', { kind: kind === 'labels' ? 'labels' : null }).then(function (r) {
      return r.tags.filter(function (t) { return t.count; }).sort(function (a, b) { return (b.fav ? 1 : 0) - (a.fav ? 1 : 0) || byName(a, b); });
    });
  }
  function setView(title, id, kind, make, empty) {
    var l = view(title, id);
    (function go() {
      l.body.innerHTML = '<div class="load"><i></i></div>';
      getTags(kind).then(function (ts) {
        if (!l.alive()) return; if (!ts.length) { message(l, empty); return; }
        l.sub.textContent = String(ts.length); l.body.innerHTML = ''; var g = el('div', 'grid'); ts.forEach(function (t) { g.appendChild(make(t)); }); l.body.appendChild(g);
        if (top() === l && !rail) focusFirst(l); lazy();
      }).catch(failed(l, go));
    })();
  }
  function peopleView() { setView('Pessoas', 'people', 'people', personCard, 'Nenhuma pessoa cadastrada. Cadastre pelo app no computador ou no celular.'); }
  function tagsView() { setView('Tags', 'tags', 'labels', tagChip, 'Nenhuma tag criada. Crie pelo app no computador ou no celular.'); }

  // ---------- início
  function homeView() {
    var l = view('Início', 'home'); var data = null;
    function row(title, cards, key) {
      if (!cards.length) return null;
      var r = el('div', 'row', '<h3>' + title + '</h3>'); r.setAttribute('data-k', key); var h = el('div', 'hrow'); cards.forEach(function (c) { h.appendChild(c); }); r.appendChild(h); return r;
    }
    function watching() {
      return Object.keys(progress).filter(function (p) { return progress[p].t > 10; }).sort(function (a, b) { return progress[b].at - progress[a].at; }).slice(0, 20)
        .map(function (p) { return { path: p, name: base(p), type: /^(mp3|m4a|m4b|aac|flac|wav|ogg|oga|opus|wma|mka)$/.test(extOf(p)) ? 'audio' : 'video' }; });
    }
    l.render = function () {
      if (!data) return;
      // guarda a linha e a posição do foco para não pular quando a tela é refeita
      var fr = l.focus && up(l.focus, '.row'); if (cur && l.el.contains(cur)) fr = up(cur, '.row');
      var fk = fr && fr.getAttribute('data-k'); var fi = fr ? Array.prototype.indexOf.call(fr.querySelector('.hrow').children, cur && fr.contains(cur) ? cur : l.focus) : 0;
      var pos = {}; each(l.body.querySelectorAll('.row'), function (r) { pos[r.getAttribute('data-k')] = r.querySelector('.hrow').scrollLeft; }); var y = l.body.scrollTop;
      l.body.innerHTML = '';
      var w = watching(); var fv = favItems.slice(0, 30);
      [row('Continuar assistindo', w.map(function (i) { return card(i, [i]); }), 'w'), row('Favoritos', fv.map(function (i) { return card(i, fv); }), 'f'),
        row('Pessoas', data.people.slice(0, 40).map(personCard), 'p'), row('Tags', data.labels.slice(0, 40).map(tagChip), 't'),
        row('Pastas', data.root.map(function (i) { return card(i, data.root); }), 'd')].forEach(function (r) { if (r) l.body.appendChild(r); });
      if (!l.body.children.length) { message(l, 'Ainda não há vídeos na pasta do NAS.', 'Atualizar', go); return; }
      each(l.body.querySelectorAll('.row'), function (r) { r.querySelector('.hrow').scrollLeft = pos[r.getAttribute('data-k')] || 0; }); l.body.scrollTop = y;
      var same = fk && l.body.querySelector('.row[data-k="' + fk + '"] .hrow'); var f = (same || l.body.querySelector('.hrow')); f = f.children[clamp(fi, 0, f.children.length - 1)];
      l.focus = f; if (top() === l && !rail) focus(f); lazy();
    };
    function go() {
      l.body.innerHTML = '<div class="load"><i></i></div>';
      Promise.all([api('list', { path: '' }).then(function () { return listFolder(''); }), getTags('people').catch(function () { return []; }), getTags('labels').catch(function () { return []; }), loadFavs(), syncMoves()])
        .then(function (r) { data = { root: sortItems(r[0], 'name'), people: r[1], labels: r[2] }; l.render(); }).catch(failed(l, go));
    }
    l.show = function () { l.render(); };
    go();
  }

  // ---------- busca
  function searchView() {
    var l = view('Buscar', 'search'); var q = ''; var seq = 0; var timer = null; var names = null;
    l.body.innerHTML = '';
    var f = el('div', 'find'); l.el.appendChild(f); l.el.removeChild(l.body); l.body.className = 'scroll';
    var kb = el('div', 'kb'); f.appendChild(kb); f.appendChild(l.body);
    var box = el('div', 'q'); kb.appendChild(box);
    function key(label, cls, fn, name) { var b = el('button', 'k f ' + (cls || ''), label); if (name) b.setAttribute('aria-label', name); b.onact = fn; kb.appendChild(b); return b; }
    var first = null;
    'abcdefghijklmnopqrstuvwxyz1234567890'.split('').forEach(function (c) { var b = key(c, '', function () { set(q + c); }); first = first || b; });
    key('Espaço', 'w2', function () { set(q + ' '); }); key('Apagar', 'w2', function () { set(q.slice(0, -1)); }); key('Limpar', 'w2', function () { set(''); });
    function set(v) { q = v.replace(/^\s+/, ''); draw(); clearTimeout(timer); timer = setTimeout(run, 350); }
    function draw() { box.textContent = q ? q + '▏' : 'Nome do vídeo, pasta ou pessoa'; box.className = 'q' + (q ? '' : ' ph'); }
    function run() {
      var my = ++seq; var t = q.trim(); l.more = null; l.marks = null;
      if (!t) { l.body.innerHTML = ''; l.sub.textContent = ''; return; }
      if (!names) names = Promise.all([getTags('people').catch(function () { return []; }), getTags('labels').catch(function () { return []; })]);
      Promise.all([api('search', { q: t }), names]).then(function (r) {
        if (my !== seq || !l.alive()) return;
        var words = norm(t).split(/\s+/); function hit(x) { return words.every(function (w) { return norm(x.name).indexOf(w) >= 0 || (x.aliases || []).some(function (a) { return norm(a).indexOf(w) >= 0; }); }); }
        var people = r[1][0].filter(hit).slice(0, 12); var labels = r[1][1].filter(hit).slice(0, 12); var items = r[0].results;
        l.body.innerHTML = ''; l.body.scrollTop = 0; l.sub.textContent = r[0].total ? plural(r[0].total, 'resultado', 'resultados') : '';
        if (people.length || labels.length) {
          var g = el('div', 'grid'); people.forEach(function (p) { g.appendChild(personCard(p)); }); if (people.length) l.body.appendChild(g);
          var g2 = el('div', 'grid'); labels.forEach(function (p) { g2.appendChild(tagChip(p)); }); if (labels.length) l.body.appendChild(g2);
        }
        if (items.length) { fillGrid(l, l.body, items); l.marks = null; } else if (!people.length && !labels.length) l.body.innerHTML = '<div class="msg">Nada encontrado para "' + esc(t) + '".</div>';
        lazy();
      }).catch(function (e) { if (my === seq && l.alive()) l.body.innerHTML = '<div class="msg">' + esc(e.message) + '</div>'; });
    }
    l.type = function (e) { // teclado de verdade (ou o do celular ligado à TV)
      if (e.keyCode === 8 && q) { set(q.slice(0, -1)); return true; }
      if (e.keyCode === 32) { set(q + ' '); return true; }
      if (e.key && e.key.length === 1 && /\S/.test(e.key)) { set(q + e.key.toLowerCase()); return true; }
      return false;
    };
    draw(); focus(first);
  }

  // ---------- ajustes
  function settingsView() {
    var l = view('Ajustes', 'settings');
    function opt(label, hint, val, fn) { return { label: label, hint: hint, val: val, fn: fn }; }
    l.render = function () {
      var at = cur && l.el.contains(cur) ? Array.prototype.indexOf.call(cur.parentNode.children, cur) : 0;
      l.body.innerHTML = ''; var s = el('div', 'set');
      [opt('Tocar o próximo sozinho', 'Ao terminar um vídeo, começa o seguinte da lista', tv.autonext === false ? 'Não' : 'Sim', function () { tv.autonext = tv.autonext === false; }),
        opt('Pulo das setas', 'Quanto avança ou volta a cada toque durante o vídeo', (tv.step || 10) + ' s', function () { tv.step = { 10: 15, 15: 30, 30: 5, 5: 10 }[tv.step || 10]; }),
        opt('Tamanho da legenda', '', tv.subs === 'g' ? 'Grande' : tv.subs === 'p' ? 'Pequena' : 'Normal', function () { tv.subs = tv.subs === 'g' ? 'p' : tv.subs === 'p' ? '' : 'g'; }),
        opt('Cor de destaque', '', tv.accent === 'blue' ? 'Azul' : 'Roxo', function () { tv.accent = tv.accent === 'blue' ? 'purple' : 'blue'; look(); })
      ].concat(window.ZimaTV ? [opt('Trocar o endereço do NAS', location.host, 'Trocar', function () { window.ZimaTV.changeServer(); })] : []).forEach(function (o) {
        var b = el('button', 'op f', '<div>' + esc(o.label) + (o.hint ? '<small>' + esc(o.hint) + '</small>' : '') + '</div><em>' + esc(o.val) + '</em>');
        b.onact = function () { o.fn(); saveTv(); l.render(); }; s.appendChild(b);
      });
      l.body.appendChild(s); if (top() === l && !rail) focus(s.children[at]);
    };
    l.render();
  }

  // ---------- painel de opções (à direita)
  function panel(title, options) {
    var box = $('#panel-box'); box.innerHTML = '<h3>' + esc(title) + '</h3>'; box.scrollTop = 0; $('#panel').classList.remove('hidden');
    var l = push({ el: $('#panel'), kind: 'panel', close: function () { $('#panel').classList.add('hidden'); }, click: function () { back(); },
      key: function (k) { if (k === 'left' || k === 'right') return true; return false; } });
    var sel = null;
    options.forEach(function (o) {
      var b = el('button', 'op f', (o.ico ? icon(o.ico) : '') + '<div>' + esc(o.label) + (o.hint ? '<small>' + esc(o.hint) + '</small>' : '') + '</div>' + (o.val != null ? '<em>' + esc(o.val) + '</em>' : o.on ? icon('check') : ''));
      b.onact = function () { back(o.fn); }; box.appendChild(b); if (o.on) sel = b;
    });
    focus(sel || l.el.querySelector('.f'));
  }

  // ---------- foto
  var Photo = {
    open: function (it, list) {
      this.list = list.filter(function (x) { return x.type === 'image'; }); this.i = this.list.indexOf(it); var self = this;
      $('#photo').classList.remove('hidden'); this.draw();
      push({ el: $('#photo'), kind: 'photo', close: function () { $('#photo').classList.add('hidden'); $('#photo img').removeAttribute('src'); Player.last = self.list[self.i].path; },
        key: function (k) { if (k === 'right' || k === 'next' || k === 'ok') { self.go(1); return true; } if (k === 'left' || k === 'prev') { self.go(-1); return true; } return k === 'up' || k === 'down'; }, click: function () { self.go(1); } });
    },
    go: function (d) { var n = this.i + d; if (n < 0 || n >= this.list.length) return; this.i = n; this.draw(); },
    draw: function () { var it = this.list[this.i]; $('#photo img').src = '/api/file?' + qs({ path: real(it) }); $('#photo-t').textContent = (this.i + 1) + ' de ' + this.list.length + '   ' + noExt(it.name); }
  };

  // ---------- esconder a tela (equivale ao botão de emergência): relógio num fundo preto, qualquer tecla volta
  var Cover = {
    show: function () {
      if (top().kind === 'cover') return;
      var c = $('#clock'); function tick() { var d = new Date(); c.textContent = two(d.getHours()) + ':' + two(d.getMinutes()); }
      tick(); var t = setInterval(tick, 5000); Player.pause(); $('#cover').classList.remove('hidden');
      push({ el: $('#cover'), kind: 'cover', close: function () { clearInterval(t); $('#cover').classList.add('hidden'); } });
    }
  };

  // ================================================================ player
  var video = $('#video');
  var VC = { h264: 'avc1.640028', hevc: 'hvc1.1.6.L120.90', vp9: 'vp09.00.40.08', vp8: 'vp8', av1: 'av01.0.08M.08', theora: 'theora' };
  var AC = { aac: 'mp4a.40.2', mp3: 'mp4a.6B', opus: 'opus', vorbis: 'vorbis', flac: 'flac', ac3: 'ac-3', eac3: 'ec-3', alac: 'alac' };
  var BOX = { mp4: 'video/mp4', m4v: 'video/mp4', mov: 'video/mp4', webm: 'video/webm', ogv: 'video/ogg' };
  var AUD = { mp3: 'audio/mpeg', m4a: 'audio/mp4', m4b: 'audio/mp4', aac: 'audio/aac', flac: 'audio/flac', wav: 'audio/wav', ogg: 'audio/ogg', oga: 'audio/ogg', opus: 'audio/ogg; codecs="opus"', webm: 'audio/webm' };
  var LANG = { por: 'Português', pt: 'Português', 'pt-br': 'Português (BR)', eng: 'Inglês', en: 'Inglês', spa: 'Espanhol', es: 'Espanhol', jpn: 'Japonês', ja: 'Japonês', fre: 'Francês', fra: 'Francês', fr: 'Francês', ger: 'Alemão', deu: 'Alemão', de: 'Alemão', ita: 'Italiano', it: 'Italiano', kor: 'Coreano', ko: 'Coreano', chi: 'Chinês', zho: 'Chinês', rus: 'Russo', und: '' };
  function lang(l) { if (!l) return ''; var k = String(l).toLowerCase(); return LANG[k] != null ? LANG[k] : String(l).toUpperCase(); }
  function isPt(s) { return /(^|[^a-z])(pt|por|pt-br|ptbr|portugu)/i.test(s || ''); }
  function can(t) { return video.canPlayType(t) !== ''; }
  function vOk(info, box) {
    var v = info.video; if (!v) return true;
    if (v.codec === 'h264' && /10|12|422|444/.test(v.pix_fmt || '')) return false;
    if (v.height > 1088 || v.width > 2000) { // 4K: "avc1.640028" responde sim em TVs que só vão até 1080p; pergunta pelo nível de verdade
      if (v.codec === 'h264') return can(box + '; codecs="avc1.640033"');
    }
    return !!VC[v.codec] && can(box + '; codecs="' + VC[v.codec] + '"');
  }
  function directOk(path, info, audio) {
    if (audio > 0 && info.audio.length > 1) return false;
    var x = extOf(path); if (!info.video) return !!AUD[x] && can(AUD[x]);
    if (!BOX[x] || !vOk(info, BOX[x])) return false;
    var a = info.audio[0]; return !a || (!!AC[a.codec] && can(BOX[x] + '; codecs="' + VC[info.video.codec] + ',' + AC[a.codec] + '"'));
  }
  function loadHls() {
    if (window.Hls) return Promise.resolve(window.Hls);
    return new Promise(function (ok, no) { var s = el('script'); s.src = '/vendor/hls.light.min.js'; s.onload = function () { ok(window.Hls); }; s.onerror = no; document.head.appendChild(s); });
  }
  function parseVTT(text) {
    function sec(t) { var p = t.trim().replace(',', '.').split(':').map(Number); return p.length === 3 ? p[0] * 3600 + p[1] * 60 + p[2] : p[0] * 60 + p[1]; }
    var out = [];
    text.replace(/\r/g, '').split(/\n{2,}/).forEach(function (b) {
      var ls = b.split('\n'); var i = 0; while (i < ls.length && ls[i].indexOf('-->') < 0) i++; if (i >= ls.length) return;
      var ab = ls[i].split('-->'); var s = sec(ab[0]); var e = sec(ab[1].trim().split(/\s+/)[0]); if (!isFinite(s) || !isFinite(e)) return;
      var h = esc(ls.slice(i + 1).join('\n').replace(/\{\\[^}]*\}/g, '')).replace(/&lt;(\/?)(i|b|u)&gt;/gi, '<$1$2>').replace(/&lt;[^&]*?&gt;/g, '');
      if (h.trim()) out.push({ s: s, e: e, h: h.replace(/\n/g, '<br>') });
    });
    return out;
  }

  var Player = {
    item: null, list: [], info: null, mode: null, offset: 0, seq: 0, last: null, hls: null,
    open: function (it, list, opt) {
      if (!it) return;
      this.last = null; this.list = list && list.length ? list : [it];
      $('#player').classList.remove('hidden');
      var self = this;
      if (top().kind !== 'player') push({ el: $('#player'), kind: 'player', close: function () { self.stop(); }, key: function (k, r) { return self.key(k, r); },
        mouse: function () { self.ui(); }, click: function () { self.toggle(); self.ui(); }, show: function () { self.ui(); } });
      this.start(it, opt);
    },
    start: function (it, opt) {
      this.save(); this.unload(); this.noNext(); clearTimeout(this.sbT);
      var self = this; var my = ++this.seq; var path = real(it);
      this.item = it; this.path = path; this.info = null; this.sb = null; this.cues = null; this.subKey = null; this.audio = 0; this.quality = 0; this.tried = []; this.want = true; this.target = null; this.watched = 0; this.counted = false; this.err = false;
      $('#subs').innerHTML = ''; $('#p-title').textContent = noExt(it.name); $('#p-sub').textContent = base(dirOf(it.path)); $('#subs').style.fontSize = tv.subs === 'g' ? '4rem' : tv.subs === 'p' ? '2.3rem' : '';
      $('#art').classList.toggle('hidden', it.type !== 'audio');
      if (it.type === 'audio') { var a = $('#art'); a.innerHTML = icon('audio') + '<img alt="">'; var im = a.querySelector('img'); im.onerror = function () { im.style.display = 'none'; }; im.src = '/api/thumb?' + qs({ path: path, w: 640 }); }
      var pr = progress[path]; var t = !(opt && opt.start) && pr && pr.t > 10 ? pr.t : 0; this.offset = 0; this.pending = t;
      this.spin(true); this.buttons(); this.tick(); focus($('#bar')); this.ui();
      api('info', { path: path }).then(function (info) {
        if (my !== self.seq) return;
        info.audio = info.audio || []; info.subs = info.subs || []; self.info = info;
        for (var i = 0; i < info.audio.length; i++) if (tv.audio && (info.audio[i].lang || '') === tv.audio) { self.audio = i; break; }
        self.mode = self.pick(); self.buttons(); self.autoSub();
        if (t) toast('Continuando de ' + hms(t));
        self.load(t);
        if (info.video && self.item.type === 'video') self.askBoard(0);
      }).catch(function (e) {
        if (my !== self.seq) return;
        if (e.status === 404 && progress[path]) { delete progress[path]; store.set('progress', progress); }
        self.spin(false); self.err = true; toast(e.status === 404 ? 'Este vídeo não está mais no NAS' : e.message, 6000);
      });
    },
    pick: function () {
      var o = []; var self = this;
      if (!this.quality && directOk(this.path, this.info, this.audio)) o.push('direct');
      if (!this.quality && vOk(this.info, 'video/mp4')) o.push('remux');
      o.push('hls');
      return o.filter(function (m) { return self.tried.indexOf(m) < 0; })[0] || null;
    },
    unload: function () { clearTimeout(this.dog); if (this.hls) { this.hls.destroy(); this.hls = null; } if (video.getAttribute('src')) { video.removeAttribute('src'); try { video.load(); } catch (e) { /* ignora */ } } },
    load: function (t) {
      var self = this; var my = ++this.seq; var mode = this.mode; var path = this.path;
      this.unload(); this.spin(true); this.pending = null; if (this.tried.indexOf(mode) < 0) this.tried.push(mode);
      function at() { if (t > 0) { var f = function () { video.removeEventListener('loadedmetadata', f); if (my === self.seq) video.currentTime = t; }; video.addEventListener('loadedmetadata', f); } }
      function go() {
        video.playbackRate = self.rate || 1; if (self.want) self.play();
        // nada apareceu depois de um bom tempo: tenta o próximo jeito em vez de ficar numa tela preta
        clearTimeout(self.dog); self.dog = setTimeout(function () { if (my === self.seq && video.readyState < 2) self.fail('Demorou demais para abrir'); }, mode === 'hls' ? 90000 : 30000);
      }
      this.offset = 0;
      if (mode === 'direct') { at(); video.src = '/api/file?' + qs({ path: path }); go(); }
      else if (mode === 'remux') {
        if (!this.info.video) { this.offset = t; video.src = '/api/stream?' + qs({ path: path, t: t.toFixed(3), audio: this.audio, mode: 'remux', exact: 1 }); go(); return; }
        this.pending = t;
        api('remux-plan', { path: path, t: t.toFixed(3) }).catch(function () { return { s: t, l: t }; }).then(function (pl) {
          if (my !== self.seq) return;
          var w = self.pending; self.pending = null; if (Math.abs(w - t) > 2) { self.load(w); return; }
          self.offset = pl.l; video.src = '/api/stream?' + qs({ path: path, t: pl.s.toFixed(3), audio: self.audio, mode: 'remux' }); go();
        });
      } else {
        this.pending = t; var src = '/api/hls/index.m3u8?' + qs({ path: path, h: this.quality, audio: this.audio });
        loadHls().catch(function () { return null; }).then(function (H) {
          if (my !== self.seq) return; self.pending = null;
          if (H && H.isSupported()) {
            var pol = { maxTimeToFirstByteMs: 90000, maxLoadTimeMs: 180000, timeoutRetry: { maxNumRetry: 2, retryDelayMs: 0, maxRetryDelayMs: 0 }, errorRetry: { maxNumRetry: 4, retryDelayMs: 1000, maxRetryDelayMs: 8000 } };
            // memória de TV é pequena: guarda menos vídeo adiante e atrás que no computador
            var h = self.hls = new H({ startPosition: t, maxBufferLength: 30, maxMaxBufferLength: 45, maxBufferSize: 40000000, backBufferLength: 20, fragLoadPolicy: { default: pol } });
            var fixes = 0;
            h.on(H.Events.ERROR, function (_, d) { if (!d.fatal || my !== self.seq) return; if (d.type === H.ErrorTypes.MEDIA_ERROR && fixes++ < 3) h.recoverMediaError(); else self.fail('Erro na conversão'); });
            h.loadSource(src); h.attachMedia(video); go();
          } else if (can('application/vnd.apple.mpegurl')) { at(); video.src = src; go(); } else self.fail('Esta TV não toca vídeo convertido');
        });
      }
    },
    fail: function (msg) {
      if (!this.info) return;
      var t = this.time(); var n = this.pick(); var self = this; var it = this.item;
      if (n) { this.mode = n; this.load(t); return; }
      this.unload(); this.spin(false); this.err = true; this.ui();
      api('load').catch(function () { return {}; }).then(function (l) { if (self.item === it) toast(l.transcodes >= l.transcodeMax ? 'O NAS já está convertendo outros vídeos. Tente de novo em instantes.' : msg || 'Não foi possível abrir este vídeo', 7000); });
    },
    play: function () { this.want = true; try { var p = video.play(); if (p && p.catch) p.catch(function () { Player.buttons(); }); } catch (e) { /* ignora */ } },
    pause: function () { this.want = false; if (this.item) { video.pause(); this.save(); } },
    toggle: function () {
      if (!this.info) return;
      if (this.err) { this.err = false; this.tried = []; this.mode = this.pick(); this.want = true; this.load(this.time()); return; }
      if (video.ended) { this.seek(0); this.play(); } else if (video.paused) this.play(); else this.pause();
    },
    time: function () { return this.pending != null ? this.pending : this.offset + (video.currentTime || 0); },
    dur: function () { return (this.info && this.info.duration) || (isFinite(video.duration) ? video.duration : 0); },
    seek: function (t) {
      var d = this.dur(); t = clamp(t, 0, d ? d - 0.25 : t); this.noNext();
      if (this.pending != null) { this.pending = t; return; }
      if (this.mode !== 'remux') { try { video.currentTime = t; } catch (e) { /* ainda sem dados */ } return; }
      var r = t - this.offset; for (var i = 0; i < video.buffered.length; i++) if (r >= video.buffered.start(i) && r <= video.buffered.end(i) - 0.5) { video.currentTime = r; return; }
      this.load(t);
    },
    // setas: vai somando enquanto a pessoa aperta (ou segura) e só pula quando ela para
    nudge: function (dir, repeat) {
      if (!this.info || !this.dur()) return;
      var self = this; this.reps = repeat ? (this.reps || 0) + 1 : 0;
      var step = (tv.step || 10) * (this.reps > 25 ? 6 : this.reps > 8 ? 3 : 1);
      this.target = clamp((this.target != null ? this.target : this.time()) + dir * step, 0, this.dur() - 1);
      this.preview(this.target); this.tick(); this.ui();
      clearTimeout(this.seekT); this.seekT = setTimeout(function () { self.commit(); }, 450);
    },
    commit: function () { clearTimeout(this.seekT); if (this.target == null) return; var t = this.target; this.target = null; $('#shot').classList.add('hidden'); this.seek(t); this.tick(); },
    preview: function (t) {
      var s = $('#shot'); var d = this.dur(); s.classList.remove('hidden'); $('#shot-t').textContent = hms(t);
      var W = $('#bar').getBoundingClientRect(); var half = s.offsetWidth / 2; s.style.left = clamp(W.left + W.width * t / d, W.left + half, W.right - half) + 'px';
      var m = this.sb; s.classList.toggle('nopic', !m); if (!m) return;
      var i = clamp(Math.floor(t / m.interval), 0, m.count - 1); var per = m.cols * m.rows; var k = i % per; var im = $('#shot-img');
      im.style.backgroundImage = 'url("' + this.board(Math.floor(i / per) + 1) + '")'; im.style.backgroundSize = m.cols * 100 + '% ' + m.rows * 100 + '%';
      im.style.backgroundPosition = (k % m.cols) / (m.cols - 1) * 100 + '% ' + Math.floor(k / m.cols) / (m.rows - 1) * 100 + '%';
    },
    board: function (n) { return '/api/storyboard?' + qs({ path: this.path, n: n, v: this.sb.v }); },
    askBoard: function (n) {
      var self = this; var p = this.path;
      api('storyboard', { path: p }).then(function (m) {
        if (self.path !== p) return;
        if (m.ready) { self.sb = m; var im = new Image(); im.src = self.board(1); } else if (!m.failed && n < 6) self.sbT = setTimeout(function () { if (self.path === p) self.askBoard(n + 1); }, 4000 * (n + 1));
      }).catch(function () { /* sem prévia: mostra só o tempo */ });
    },
    index: function () { for (var i = 0; i < this.list.length; i++) if (this.list[i].path === this.item.path) return i; return -1; },
    step: function (d) { var i = this.index() + d; if (i < 0 || i >= this.list.length) { toast(d > 0 ? 'Este é o último da lista' : 'Este é o primeiro da lista'); return; } this.start(this.list[i]); },
    save: function () { if (this.item && this.info && this.time() > 0) setProgress(this.path, this.time(), this.dur()); },
    stop: function () {
      this.commit0(); this.save(); this.seq++; clearTimeout(this.sbT); clearTimeout(this.uiT); this.noNext(); this.unload(); this.last = this.item && this.item.path; this.item = null; this.info = null; this.want = false;
      $('#player').className = 'hidden'; $('#subs').innerHTML = ''; $('#shot').classList.add('hidden');
    },
    commit0: function () { clearTimeout(this.seekT); this.target = null; },
    // ---------- fim do vídeo
    ended: function () {
      this.save(); var i = this.index(); var self = this;
      if (tv.autonext === false || i < 0 || i >= this.list.length - 1) { this.ui(); return; }
      var n = 5; $('#un-t').textContent = noExt(this.list[i + 1].name); $('#un-n').textContent = n; $('#upnext').classList.remove('hidden'); $('#player').classList.remove('ui'); focus($('#un-go'));
      this.nextT = setInterval(function () { n--; $('#un-n').textContent = n; if (n <= 0 && top().kind === 'player') self.step(1); }, 1000);
    },
    noNext: function () { clearInterval(this.nextT); if (!$('#upnext').classList.contains('hidden')) { $('#upnext').classList.add('hidden'); if (this.item) { focus($('#bar')); this.ui(); } } },
    // ---------- controles na tela
    ui: function () {
      var self = this; if (!$('#upnext').classList.contains('hidden')) return;
      $('#player').classList.add('ui'); clearTimeout(this.uiT); this.uiT = setTimeout(function () { self.hide(); }, 4500);
    },
    shown: function () { return $('#player').classList.contains('ui'); },
    hide: function () { if (!this.item || video.paused || this.target != null || top().kind !== 'player') return; $('#player').classList.remove('ui'); focus($('#bar')); },
    key: function (k, repeat) {
      if (!$('#upnext').classList.contains('hidden')) { if (k !== 'back') return false; this.noNext(); return true; } // Voltar cancela o "a seguir"
      var was = this.shown(); var onBar = cur === $('#bar') || !cur;
      if (k === 'back') { if (was && !video.paused && this.info && !this.err && !onBar) { $('#player').classList.remove('ui'); focus($('#bar')); return true; } return false; }
      if (k === 'play') { this.play(); this.ui(); return true; }
      if (k === 'pause') { this.pause(); this.ui(); return true; }
      if (k === 'playpause') { this.toggle(); this.ui(); return true; }
      if (k === 'stop') { back(); return true; }
      if (k === 'ff' || k === 'rw') { this.nudge(k === 'ff' ? 1 : -1, repeat); return true; }
      if (k === 'next' || k === 'prev') { this.step(k === 'next' ? 1 : -1); return true; }
      if ((k === 'left' || k === 'right') && (!was || onBar)) { focus($('#bar')); this.nudge(k === 'right' ? 1 : -1, repeat); return true; }
      if (k === 'ok' && (!was || onBar)) { if (this.target != null) this.commit(); else this.toggle(); this.ui(); return true; }
      this.ui();
      if (k === 'down' && (!was || onBar)) { focus($('#btns .f')); return true; }
      if (k === 'up' && !was) { focus($('#bar')); return true; }
      return false;
    },
    spin: function (on) { clearTimeout(this.spinT); if (!on) $('#spin').classList.add('hidden'); else this.spinT = setTimeout(function () { $('#spin').classList.remove('hidden'); }, 350); },
    buttons: function () {
      var self = this; var box = $('#btns'); var at = cur && box.contains(cur) ? cur.getAttribute('data-b') : null; box.innerHTML = '';
      function add(id, ico, label, fn, text) { var b = el('button', 'pb f', icon(ico) + (text ? '<span>' + esc(text) + '</span>' : '')); b.setAttribute('data-b', id); b.setAttribute('aria-label', label); b.onact = function () { self.ui(); fn(); }; box.appendChild(b); }
      var playing = this.want && !video.ended;
      add('play', playing ? 'pause' : 'play', playing ? 'Pausar' : 'Tocar', function () { self.toggle(); });
      if (this.list.length > 1) { add('prev', 'prev', 'Anterior', function () { self.step(-1); }); add('next', 'next', 'Próximo', function () { self.step(1); }); }
      add('restart', 'replay', 'Voltar ao começo', function () { self.seek(0); });
      box.appendChild(el('div', 'sp'));
      if (this.subs().length) add('subs', 'subtitle', 'Legendas', function () { self.subMenu(); }, this.subKey ? 'Legenda' : 'Legenda desligada');
      if (this.info && this.info.audio.length > 1) add('audio', 'vol', 'Áudio', function () { self.audioMenu(); }, 'Áudio');
      add('q', 'hq', 'Qualidade', function () { self.qMenu(); }, this.quality ? this.quality + 'p' : 'Original');
      add('speed', 'speed', 'Velocidade', function () { self.speedMenu(); }, (this.rate || 1) + 'x');
      if (this.item) add('fav', favs[this.item.path] ? 'star' : 'star-o', 'Favorito', function () { toggleFav(self.item.path).then(function () { self.buttons(); }); });
      if (at) { var b = box.querySelector('[data-b="' + at + '"]'); if (b) focus(b); }
    },
    tick: function () {
      var d = this.dur(); var t = this.target != null ? this.target : this.time(); var p = d ? clamp(t / d * 100, 0, 100) : 0;
      $('#bar-on').style.width = p + '%'; $('#bar-dot').style.left = p + '%'; $('#t-now').textContent = hms(t); $('#t-end').textContent = d ? hms(d) : '';
      var b = 0; try { for (var i = 0; i < video.buffered.length; i++) if (video.buffered.start(i) <= video.currentTime + 1) b = Math.max(b, video.buffered.end(i)); } catch (e) { /* sem dados */ }
      $('#bar-buf').style.width = d ? clamp((b + this.offset) / d * 100, 0, 100) + '%' : 0;
      if (!this.cues) return;
      var now = this.time(); var h = ''; for (var k = 0; k < this.cues.length; k++) { var c = this.cues[k]; if (now >= c.s && now <= c.e) h += (h ? '<br>' : '') + c.h; }
      if (h !== this.subHtml) { this.subHtml = h; $('#subs').innerHTML = h ? '<span>' + h + '</span>' : ''; }
    },
    // ---------- opções
    again: function () { var t = this.time(); this.tried = []; this.err = false; this.mode = this.pick(); this.want = true; this.load(t); this.buttons(); },
    subs: function () {
      if (!this.info) return [];
      return (this.info.sidecar || []).map(function (s) { return { k: 'f:' + s.path, file: s.path, lang: s.label, label: lang(s.label) && LANG[String(s.label).toLowerCase()] ? lang(s.label) : s.label || s.name }; })
        .concat(this.info.subs.filter(function (s) { return s.text; }).map(function (s) { return { k: 'e:' + s.index, track: s.index, lang: s.lang, forced: s.forced, label: [lang(s.lang), s.title, s.forced ? 'forçada' : ''].filter(Boolean).join(', ') || 'Faixa ' + (s.index + 1) }; }));
    },
    autoSub: function () {
      var a = this.subs(); var s = null; if (!a.length) return;
      if (tv.subLang) s = a.filter(function (x) { return (x.lang || x.label) === tv.subLang; })[0] || (isPt(tv.subLang) && a.filter(function (x) { return isPt(x.lang) || isPt(x.label); })[0]);
      if (!s) s = a.filter(function (x) { return x.forced && (isPt(x.lang) || !x.lang); })[0]; if (s) this.setSub(s);
    },
    setSub: function (s) {
      var self = this; this.cues = null; this.subHtml = ''; $('#subs').innerHTML = ''; this.subKey = s ? s.k : null; this.buttons(); if (!s) return;
      var p = this.path; var slow = setTimeout(function () { toast('Abrindo a legenda', 8000); }, 900);
      fetch('/api/subtitle?' + qs(s.file ? { file: s.file } : { path: p, track: s.track }), { credentials: 'same-origin' }).then(function (r) { if (!r.ok) throw new Error('Não foi possível abrir a legenda'); return r.text(); })
        .then(function (t) { if (self.path !== p || self.subKey !== s.k) return; self.cues = parseVTT(t); if (!self.cues.length) toast('Legenda vazia ou em formato de imagem'); })
        .catch(function (e) { toast(e.message); }).then(function () { clearTimeout(slow); });
    },
    subMenu: function () {
      var self = this;
      panel('Legendas', [{ label: 'Desligada', on: !this.subKey, fn: function () { tv.subLang = ''; saveTv(); self.setSub(null); } }].concat(this.subs().map(function (s) { return { label: s.label, on: self.subKey === s.k, fn: function () { tv.subLang = s.lang || s.label; saveTv(); self.setSub(s); } }; })));
    },
    audioMenu: function () {
      var self = this;
      panel('Áudio', this.info.audio.map(function (a, i) { return { label: [lang(a.lang), a.title].filter(Boolean).join(', ') || 'Faixa ' + (i + 1), hint: (a.codec || '').toUpperCase(), on: self.audio === i, fn: function () { tv.audio = a.lang || ''; saveTv(); self.audio = i; self.again(); } }; }));
    },
    qMenu: function () {
      var self = this; var h = (this.info && this.info.video && this.info.video.height) || 0;
      panel('Qualidade', [0, 1080, 720, 480].filter(function (q) { return !q || !h || q <= Math.max(h, 480); }).map(function (q) { return { label: q ? q + 'p' : 'Original', hint: q ? 'O NAS converte enquanto toca. Use se a TV engasgar' : 'O arquivo como ele é', on: self.quality === q, fn: function () { self.quality = q; self.again(); } }; }));
    },
    speedMenu: function () { var self = this; panel('Velocidade', [0.5, 0.75, 1, 1.25, 1.5, 2].map(function (r) { return { label: r + 'x', on: (self.rate || 1) === r, fn: function () { self.rate = r; video.playbackRate = r; self.buttons(); } }; })); }
  };
  $('#bar').onact = function (e) { if (!e) return; var r = this.getBoundingClientRect(); Player.seek((e.clientX - r.left) / r.width * Player.dur()); Player.ui(); };
  $('#un-go').onact = function () { Player.step(1); };
  $('#un-no').onact = function () { Player.noNext(); };
  video.addEventListener('playing', function () { Player.spin(false); Player.want = true; Player.buttons(); Player.ui(); });
  video.addEventListener('canplay', function () { Player.spin(false); });
  video.addEventListener('seeked', function () { Player.spin(false); });
  video.addEventListener('waiting', function () { if (Player.item) Player.spin(true); });
  video.addEventListener('pause', function () { if (Player.item) { Player.buttons(); Player.ui(); } });
  video.addEventListener('ended', function () { if (Player.item) Player.ended(); });
  video.addEventListener('error', function () { if (Player.item && !Player.hls && video.getAttribute('src')) Player.fail('Não foi possível abrir este vídeo'); });
  setInterval(function () { if (Player.item) Player.tick(); }, 250);
  setInterval(function () {
    if (!Player.item || !Player.info || video.paused) return;
    if (video.readyState > 2) Player.watched += 1;
    // som sem imagem: a TV aceitou o arquivo mas não decodifica o vídeo
    if (Player.watched === 4 && Player.info.video && video.videoWidth === 0 && !Player.err) { Player.fail('A TV não conseguiu mostrar a imagem'); return; }
    if (Math.round(Player.watched) % 5 === 0) Player.save();
    var d = Player.dur();
    if (!Player.counted && Player.watched >= Math.min(30, d * 0.4 || 30)) { Player.counted = true; api('views', { path: Player.path }, true).catch(function () { /* só estatística */ }); }
  }, 1000);
  function leaving() { Player.save(); }
  window.addEventListener('pagehide', leaving);
  document.addEventListener('visibilitychange', function () { if (document.hidden) Player.pause(); });
  // teclas de mídia do controle no navegador da Samsung moderna
  try { ['MediaPlay', 'MediaPause', 'MediaPlayPause', 'MediaStop', 'MediaFastForward', 'MediaRewind', 'MediaTrackPrevious', 'MediaTrackNext', 'ColorF0Red'].forEach(function (k) { window.tizen.tvinputdevice.registerKey(k); }); } catch (e) { /* não é app Tizen */ }

  // recarregou a página no meio do caminho: o histórico antigo não vale mais
  homeView();
})();
