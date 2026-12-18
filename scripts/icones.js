// Zima Video — gera os ícones "vidro" do app (símbolos <symbol> em public/index.html).
// Cada ícone tem uma forma sólida atrás (cor de destaque), uma forma de vidro na frente (que mostra a de trás
// desfocada) e detalhes brancos. As cores vêm de variáveis CSS (--g-back, --g-front, --g-thin, --g-line,
// --g-blur-o, --g-mark), então o mesmo ícone serve para os temas, as cores e o player.
//
//   node scripts/icones.js        reescreve os símbolos e os recortes em public/index.html
'use strict';
const fs = require('fs');
const path = require('path');
const FILE = path.join(__dirname, '..', 'public', 'index.html');

const R = (x, y, w, h, r = 0) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${r}"/>`;
const C = (cx, cy, r) => `<circle cx="${cx}" cy="${cy}" r="${r}"/>`;
const P = (d, t = '') => `<path d="${d}"${t ? ` transform="${t}"` : ''}/>`;
// barra de pontas redondas de (x1,y1) a (x2,y2)
function B(x1, y1, x2, y2, w) {
  const cx = (x1 + x2) / 2; const cy = (y1 + y2) / 2;
  const L = Math.hypot(x2 - x1, y2 - y1); const a = (Math.atan2(y2 - y1, x2 - x1) * 180) / Math.PI;
  const f = (n) => +n.toFixed(2);
  return `<rect x="${f(cx - L / 2 - w / 2)}" y="${f(cy - w / 2)}" width="${f(L + w)}" height="${w}" rx="${w / 2}" transform="rotate(${f(a)} ${f(cx)} ${f(cy)})"/>`;
}
// espelha na horizontal (cada forma recebe a transformação; <g> não é permitido dentro de <clipPath>)
const mirror = (s) => s.replace(/<(rect|circle|path)([^>]*?)(\/>)/g, (m, tag, attrs, end) => {
  if (/transform="/.test(attrs)) return `<${tag}${attrs.replace(/transform="([^"]*)"/, 'transform="matrix(-1 0 0 1 48 0) $1"')}${end}`;
  return `<${tag}${attrs} transform="matrix(-1 0 0 1 48 0)"${end}`;
});
const M = (d) => P(d, 'scale(2)'); // caminho do Material (24×24) em 48×48

// [trás, frente, detalhes brancos, traço fino?]
const PLAY = 'M13 9.3c0-2.6 2.8-4.2 5-2.8l21 13.2c2.1 1.3 2.1 4.3 0 5.6L18 38.5c-2.2 1.4-5-.2-5-2.8z';
const FF_A = 'M4 13.5c0-2 2.2-3.2 3.9-2.1l14.6 10.5c1.4 1 1.4 3.2 0 4.2L7.9 36.6C6.2 37.7 4 36.5 4 34.5z';
const FF_B = 'M20 13.5c0-2 2.2-3.2 3.9-2.1l14.6 10.5c1.4 1 1.4 3.2 0 4.2L23.9 36.6c-1.7 1.1-3.9-.1-3.9-2.1z';
const NEXT = 'M8 11.5c0-2.4 2.6-3.8 4.6-2.6l20.6 12.5c1.9 1.2 1.9 4 0 5.2L12.6 39.1C10.6 40.3 8 38.9 8 36.5z';
const SPEAKER = 'M5 19a3 3 0 0 1 3-3h6l9.4-8.2c1.3-1.1 3.3-.2 3.3 1.5v29.4c0 1.7-2 2.6-3.3 1.5L14 32H8a3 3 0 0 1-3-3z';
const STAR = 'M22 6l5 10.4 11.4 1.6-8.3 8 2 11.3L22 32l-10.1 5.3 2-11.3-8.3-8 11.4-1.6z';
const FOLDER_TAB = 'M7 10a3 3 0 0 1 3-3h10l4 4h14a3 3 0 0 1 3 3v8H7z';
const MAT = {
  replay: 'M12 5V1L7 6l5 5V7c3.31 0 6 2.69 6 6s-2.69 6-6 6-6-2.69-6-6H4c0 4.42 3.58 8 8 8s8-3.58 8-8-3.58-8-8-8z',
  repeat: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
  refresh: 'M17.65 6.35A7.958 7.958 0 0 0 12 4c-4.42 0-7.99 3.58-7.99 8s3.57 8 7.99 8c3.73 0 6.84-2.55 7.73-6h-2.08A5.99 5.99 0 0 1 12 18c-3.31 0-6-2.69-6-6s2.69-6 6-6c1.66 0 3.14.69 4.22 1.78L13 11h7V4l-2.35 2.35z',
  gear: 'M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.488.488 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.484.484 0 0 0-.48-.41h-3.84c-.24 0-.43.17-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96c-.22-.08-.47 0-.59.22L2.74 8.87c-.12.21-.08.47.12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32c.12-.22.07-.47-.12-.61l-2.01-1.58z',
};
const D = {
  // navegação e arquivos
  home: [C(35, 13, 8), P('M24 8 6 22v18a3 3 0 0 0 3 3h30a3 3 0 0 0 3-3V22z'), R(20, 30, 8, 13, 2)],
  folder: [P(FOLDER_TAB), R(4, 16, 40, 26, 6), ''],
  video: [P('M30 19 44 11v26l-14-8z'), R(4, 12, 32, 24, 7), P('M16 19v10l8-5z')],
  audio: [C(34, 34, 9), R(6, 6, 30, 30, 9), P('M18 28.5a3.5 3.5 0 1 1-2-3.2V13l10-2v4l-8 1.6z')],
  image: [C(34, 13, 8), R(4, 10, 36, 30, 8), P('M10 34l8-10 6 7 4-4 6 7z')],
  file: [P('M26 4h8l8 8v14H26z'), R(6, 8, 28, 36, 7), R(12, 24, 16, 3, 1.5) + R(12, 31, 11, 3, 1.5)],
  person: [C(33, 13, 7) + P('M21 33c0-6.6 5.4-11 12-11s12 4.4 12 11v2H21z'), C(18, 19, 8) + P('M3 41c0-7.7 6.7-13 15-13s15 5.3 15 13v2H3z'), ''],
  star: [C(34, 14, 10), P(STAR), ''],
  'star-o': ['', P(STAR), ''],
  search: [B(29, 29, 38, 38, 7), C(20, 20, 14), ''],
  settings: [C(34, 17, 10), R(3, 15, 34, 18, 9), C(12, 24, 6)],
  gear: [C(37, 11, 8), M(MAT.gear), C(24, 24, 6)],
  palette: [C(35, 33, 9), P('M24 5C12.4 5 4 13.2 4 23.5S12.6 43 22 43c3 0 3.6-2.2 2.4-4-1.3-2-.2-4.5 2.6-4.5H32c6.6 0 11-4.4 11-10C43 13 34.6 5 24 5z'), C(14, 22, 2.6) + C(20, 14, 2.6) + C(29, 14, 2.6)],
  help: [C(34, 34, 9), C(22, 22, 17), P('M17.5 18a4.6 4.6 0 0 1 9 1.2c0 3-4.5 3.4-4.5 6.3h0', '') + C(22, 31, 2)],
  info: [C(35, 13, 9), C(22, 26, 17), R(20, 24, 4, 11, 2) + C(22, 18.5, 2.4)],
  eye: [C(24, 24, 9), P('M3 24C8 14 15.5 9 24 9s16 5 21 15c-5 10-12.5 15-21 15S8 34 3 24z'), C(24, 24, 4)],
  'eye-off': [B(8, 8, 40, 40, 6), P('M3 24C8 14 15.5 9 24 9s16 5 21 15c-5 10-12.5 15-21 15S8 34 3 24z'), ''],
  grid: [R(25, 4, 19, 19, 5) + R(4, 25, 19, 19, 5), R(13, 13, 22, 22, 6), ''],
  list: [R(4, 8, 10, 10, 3) + R(4, 30, 10, 10, 3), R(10, 10, 34, 28, 7), R(17, 16, 20, 3, 1.5) + R(17, 23, 20, 3, 1.5) + R(17, 30, 13, 3, 1.5)],
  compress: [R(20, 4, 24, 18, 5), R(4, 16, 30, 26, 7), P('M17.6 20h2.8v7.6l2.6-2.6 2 2-6 6-6-6 2-2 2.6 2.6z')],
  tag: [C(36, 12, 8), P('M4 8a4 4 0 0 1 4-4h14l20 20-18 18L4 22z'), C(13, 13, 3.2)],
  more: [C(24, 9, 4.5), C(24, 24, 5.5) + C(24, 39, 4.5), ''],
  sort: [R(6, 8, 36, 7, 3.5), R(6, 20, 26, 7, 3.5) + R(6, 32, 16, 7, 3.5), '', true],
  // ações
  edit: [C(36, 12, 8) + R(22, 38, 20, 5, 2.5), P('M29.2 7.6a4.5 4.5 0 0 1 6.4 0l4.8 4.8a4.5 4.5 0 0 1 0 6.4L17.6 41.6 6 44l2.4-11.6z'), ''],
  delete: [R(7, 7, 34, 6, 3) + R(18, 3, 12, 7, 3), P('M9.5 11h29l-2.6 28.4a5 5 0 0 1-5 4.6H17.1a5 5 0 0 1-5-4.6z'), R(18.5, 19, 3.2, 17, 1.6) + R(26.3, 19, 3.2, 17, 1.6)],
  move: [P(FOLDER_TAB), R(4, 16, 40, 26, 6), R(13, 27.5, 15, 4, 2) + P('M25 22.5l8 7-8 7z')],
  lock: [P('M13 22v-6a11 11 0 0 1 22 0v6h-5.5v-6a5.5 5.5 0 0 0-11 0v6z'), R(7, 19, 34, 25, 8), C(24, 30, 3.4) + R(22.4, 30, 3.2, 8, 1.6)],
  download: [R(6, 36, 36, 7, 3.5), P('M19 5h10v16h8.5c1.8 0 2.7 2.2 1.4 3.4L25.4 37.9c-.8.8-2 .8-2.8 0L9.1 24.4C7.8 23.2 8.7 21 10.5 21H19z'), ''],
  link: [`<rect x="3" y="16" width="25" height="16" rx="8" transform="rotate(-35 24 24)"/>`, `<rect x="20" y="16" width="25" height="16" rx="8" transform="rotate(-35 24 24)"/>`, ''],
  add: [C(36, 12, 8), B(24, 9, 24, 39, 8) + B(9, 24, 39, 24, 8), '', true],
  check: [C(37, 12, 8), B(10, 25, 19, 34, 7) + B(19, 34, 38, 14, 7), '', true],
  close: [C(24, 24, 9), B(12, 12, 36, 36, 7) + B(36, 12, 12, 36, 7), '', true],
  back: [C(36, 13, 7), B(9, 24, 39, 24, 7) + B(9, 24, 21, 12, 7) + B(9, 24, 21, 36, 7), '', true],
  right: [C(13, 36, 6), B(18, 11, 31, 24, 7) + B(31, 24, 18, 37, 7), '', true],
  down: [C(37, 12, 6), B(11, 18, 24, 31, 7) + B(24, 31, 37, 18, 7), '', true],
  refresh: [C(24, 24, 7), M(MAT.refresh), '', true],
  replay: [C(24, 26, 7), M(MAT.replay), '', true],
  repeat: [C(24, 24, 7), M(MAT.repeat), '', true],
  rotate: [R(25, 4, 19, 19, 6), `<rect x="8" y="10" width="22" height="32" rx="6" transform="rotate(-20 19 26)"/>`, ''],
  split: [R(4, 4, 18, 18, 5) + R(26, 4, 18, 18, 5), R(4, 18, 40, 26, 7), R(22.5, 23, 3, 16, 1.5)],
  // player
  play: [C(36, 36, 9), P(PLAY), ''],
  pause: [C(37, 11, 8), R(10, 8, 11, 32, 4) + R(27, 8, 11, 32, 4), ''],
  next: [R(33, 9, 7, 30, 3.5), P(NEXT), ''],
  prev: [mirror(R(33, 9, 7, 30, 3.5)), mirror(P(NEXT)), ''],
  ff: [P(FF_A), P(FF_B), ''],
  rw: [mirror(P(FF_A)), mirror(P(FF_B)), ''],
  fs: [R(16, 16, 16, 16, 4), P('M6 18v-7a5 5 0 0 1 5-5h7v6h-6v6z') + P('M30 6h7a5 5 0 0 1 5 5v7h-6v-6h-6z') + P('M6 30v7a5 5 0 0 0 5 5h7v-6h-6v-6z') + P('M42 30v7a5 5 0 0 1-5 5h-7v-6h6v-6z'), '', true],
  'fs-exit': [R(17, 17, 14, 14, 4), P('M12 6h6v7a5 5 0 0 1-5 5H6v-6h6z') + P('M30 6h6v6h6v6h-7a5 5 0 0 1-5-5z') + P('M6 30h7a5 5 0 0 1 5 5v7h-6v-6H6z') + P('M30 35a5 5 0 0 1 5-5h7v6h-6v6h-6z'), '', true],
  vol: [C(33, 24, 10), P(SPEAKER), ''],
  mute: [B(33, 18, 43, 30, 5) + B(43, 18, 33, 30, 5), P(SPEAKER), ''],
  subtitle: [R(26, 4, 18, 12, 5), R(4, 10, 38, 30, 8), R(10, 24, 8, 4, 2) + R(21, 24, 15, 4, 2) + R(10, 31, 15, 4, 2) + R(28, 31, 8, 4, 2)],
  pip: [R(23, 23, 19, 14, 4), R(4, 8, 40, 32, 8), ''],
  hq: [C(37, 11, 8), R(4, 10, 40, 30, 8), `<text x="24" y="30.5" text-anchor="middle" font-size="14" font-weight="800" font-family="system-ui,sans-serif">HQ</text>`],
  autoplay: [C(36, 12, 9), C(22, 26, 18), P('M17 18.5v15l12-7.5z')],
  speed: [C(37, 10, 8), P('M4 34a20 20 0 0 1 40 0v2a4 4 0 0 1-4 4H8a4 4 0 0 1-4-4z'), B(24, 34, 32, 22, 4) + C(24, 34, 4)],
  theater: [C(37, 11, 8), R(4, 13, 40, 24, 7), ''],
  'theater-exit': [R(12, 15, 24, 18, 4), R(4, 8, 40, 32, 8), ''],
  avatar: [C(32, 15, 9), C(21.5, 27, 14.5), ''],
};
// "help": o ponto de interrogação é um traço
D.help[2] = `<path d="M17.5 18a4.6 4.6 0 0 1 9 1.2c0 3-4.5 3.4-4.5 6.3" fill="none" stroke-width="3" stroke-linecap="round" style="stroke:var(--g-mark,#fff)"/>${C(22, 31, 2)}`;

function symbol(k, [back, front, extra, thin]) {
  const id = k === 'avatar' ? 'g-avatar' : `i-${k}`;
  return `  <symbol id="${id}" viewBox="0 0 48 48">`
    + (back ? `<g style="fill:var(--g-back)">${back}</g>` : '')
    + `<g clip-path="url(#gc-${k})"><g style="fill:var(${thin ? '--g-thin' : '--g-front'})">${front}</g>`
    + (back ? `<g filter="url(#g-blur)" style="fill:var(--g-back);opacity:var(--g-blur-o)">${back}</g>` : '') + '</g>'
    + `<g style="fill:none;stroke:var(--g-line);stroke-width:1">${front}</g>`
    + (extra ? `<g style="fill:var(--g-mark,#fff)">${extra}</g>` : '') + '</symbol>';
}

let html = fs.readFileSync(FILE, 'utf8');
const start = html.indexOf('<svg width="0" height="0" style="position:absolute" aria-hidden="true">');
const end = html.indexOf('</svg>', start);
if (start < 0 || end < 0) throw new Error('sprite de ícones não encontrado em index.html');
const defs = `  <defs id="g-defs"><filter id="g-blur" x="-30%" y="-30%" width="160%" height="160%"><feGaussianBlur stdDeviation="2.6"/></filter>`
  + Object.entries(D).map(([k, v]) => `<clipPath id="gc-${k}">${v[1]}</clipPath>`).join('') + '</defs>\n';
const head = '<svg width="0" height="0" style="position:absolute" aria-hidden="true">\n';
html = html.slice(0, start) + head + defs + Object.entries(D).map(([k, v]) => symbol(k, v)).join('\n') + '\n' + html.slice(end);
fs.writeFileSync(FILE, html);
console.log(`${Object.keys(D).length} ícones gravados em public/index.html`);
