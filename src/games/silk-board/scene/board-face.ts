// The printed face of Silk Board: every space (colour band, name, price, icon), the corners, the
// title and the two card slots, drawn onto a square canvas that the scene uses as the board
// texture. Also the small canvas artwork the scene and page share: icons, card backs, die faces.
// Everything is drawn in a palette: a cream day board, or a slate-blue night board printed in
// cream and marigold, chosen by the site's light or dark theme.

import { GROUPS, SPACES, money, type Space } from '../board';
import { BOARD, CARD_D, CARD_W, CORNER, FRAMES, PILES, SIDE } from './layout';

export const TERRA = '#b8492f';
export const MARIGOLD = '#f0a422';
export const LEAF = '#3f8f4e';

/** The colours a board face, its cards and dice are printed in. */
export interface Palette {
  /** Paper of the spaces, and of the centre (with a lighter glow behind the title). */
  face: string; centre: string; glow: string;
  /** Rules between spaces. */
  line: string;
  /** Names, small print and prices. */
  ink: string; inkSoft: string; price: string;
  /** Title gradient, top to bottom, and its shadow or glow. */
  titleTop: string; titleBottom: string; titleShadow: string;
  /** The centre's double rule. */
  ruleA: string; ruleB: string;
  /** Corner backgrounds, by space index. */
  corners: Record<number, string>;
  /** Card slot fill and dashes, and the two decks' label colours (Kismat, Lottery). */
  slotFill: string; slotStroke: string; deckInk: [string, string];
  /** Card backs: each deck's colours (light, deep), the card's border paper and the foil. */
  decks: [[string, string], [string, string]]; cardPaper: string; foil: string;
  /** Dice: body and pips (ordinary and the red 1 and 4), each pip a gradient (light, deep). */
  die: string; pip: [string, string]; pipRed: [string, string];
  /**
   * Outline drawn around names and prices in their own colour, in texture pixels: it thickens
   * the strokes so type survives being shrunk on screen. Dark type on light paper thins out
   * more than light type on dark, so the day board needs more.
   */
  weight: number;
  /** True for the height map: colour bands and strips are left flat (black), only print is raised. */
  relief?: boolean;
}

/** The day board: cream paper, dark brown ink. */
export const DAY: Palette = {
  face: '#f8efdc', centre: '#f2e5ca', glow: '#faf3e5', line: '#5e3d2b',
  ink: '#2b170d', inkSoft: '#5f4231', price: '#4b2a19',
  titleTop: '#c9573a', titleBottom: '#9a3722', titleShadow: 'rgba(120,40,20,.25)',
  ruleA: 'rgba(184,73,47,.6)', ruleB: 'rgba(240,164,34,.75)',
  corners: { 0: '#fbe0a6', 10: '#f3c9b3', 20: '#d5eacb', 30: '#f6cfb0' },
  slotFill: 'rgba(110,70,40,.06)', slotStroke: 'rgba(110,70,40,.45)', deckInk: [TERRA, LEAF],
  decks: [['#c9553a', '#8f3320'], ['#4c9d5a', '#2a6b37']], cardPaper: '#fbf3e4', foil: MARIGOLD,
  die: '#fbf5ea', pip: ['#5a3a2a', '#24150e'], pipRed: ['#d4553a', '#8f2a18'],
  weight: 5,
};

/** The night board: deep slate-blue paper printed in cream and marigold, like the city after dark. */
export const NIGHT: Palette = {
  face: '#1e2633', centre: '#18202b', glow: '#253043', line: '#5b6880',
  ink: '#f6ecda', inkSoft: '#c2b49c', price: '#f5c56f',
  titleTop: '#ff9a68', titleBottom: '#e2603c', titleShadow: 'rgba(255,140,80,.45)',
  ruleA: 'rgba(240,120,80,.55)', ruleB: 'rgba(245,197,111,.6)',
  corners: { 0: '#3d3220', 10: '#3d2824', 20: '#20372b', 30: '#3d2c1f' },
  slotFill: 'rgba(245,197,111,.06)', slotStroke: 'rgba(245,197,111,.5)', deckInk: ['#ff8a62', '#74cc84'],
  decks: [['#8e2f1f', '#4d160c'], ['#25603a', '#0f3320']], cardPaper: '#16120f', foil: '#e8b65a',
  die: '#26211d', pip: ['#f7d796', '#c99a45'], pipRed: ['#ff8a62', '#c2452a'],
  weight: 2,
};

/**
 * The board's relief, not a look: everything printed is white (raised) on black paper. Drawn
 * with the same code as the faces, it becomes the bump map that embosses the print.
 */
export const RELIEF: Palette = {
  face: '#000', centre: '#000', glow: '#000', line: '#9a9a9a',
  ink: '#fff', inkSoft: '#e6e6e6', price: '#fff',
  titleTop: '#fff', titleBottom: '#fff', titleShadow: 'rgba(0,0,0,0)',
  ruleA: '#bbb', ruleB: '#888',
  corners: { 0: '#000', 10: '#000', 20: '#000', 30: '#000' },
  slotFill: 'rgba(0,0,0,0)', slotStroke: '#aaa', deckInk: ['#fff', '#fff'],
  decks: [['#000', '#000'], ['#000', '#000']], cardPaper: '#000', foil: '#fff',
  die: '#000', pip: ['#fff', '#fff'], pipRed: ['#fff', '#fff'],
  weight: 4, relief: true,
};

/** The palette being drawn; icons read it too. */
let P: Palette = DAY;

/** Font stacks; the page loads Manrope and Fraunces before the face is drawn. */
export const SANS = '"Manrope Variable", Manrope, "Segoe UI", system-ui, sans-serif';
export const SERIF = '"Fraunces Variable", Fraunces, Georgia, serif';

type G = CanvasRenderingContext2D;

function rr(g: G, x: number, y: number, w: number, h: number, r: number | number[]) { g.beginPath(); g.roundRect(x, y, w, h, r); }

function wrapLines(g: G, text: string, maxW: number): string[] {
  const lines: string[] = [];
  let cur = '';
  for (const w of text.split(' ')) {
    const t = cur ? `${cur} ${w}` : w;
    if (g.measureText(t).width <= maxW || !cur) cur = t;
    else { lines.push(cur); cur = w; }
  }
  if (cur) lines.push(cur);
  return lines;
}

/** Wraps text to `maxW` in at most two lines, shrinking the font until every line fits. */
function fitText(g: G, text: string, maxW: number, size: number, weight: number, fam = SANS, minSize = 22) {
  for (let s = size; s >= minSize; s -= 2) {
    g.font = `${weight} ${s}px ${fam}`;
    const lines = wrapLines(g, text, maxW);
    if (lines.length <= 2 && lines.every((l) => g.measureText(l).width <= maxW)) return { lines, size: s };
  }
  g.font = `${weight} ${minSize}px ${fam}`;
  return { lines: wrapLines(g, text, maxW), size: minSize };
}

/** Fills `text` in the current fill colour, outlined in the same colour by the palette's weight. */
function inked(g: G, text: string, x: number, y: number) {
  g.lineJoin = 'round';
  g.lineWidth = P.weight;
  g.strokeStyle = g.fillStyle;
  g.strokeText(text, x, y);
  g.fillText(text, x, y);
}

function drawLines(g: G, lines: string[], cx: number, cy: number, size: number, lh = 1.12) {
  const total = (lines.length - 1) * size * lh;
  lines.forEach((l, k) => inked(g, l, cx, cy - total / 2 + k * size * lh));
}

/** `hex` lighter (amt > 0) or darker, by moving its HSL lightness. */
export function shade(hex: string, amt: number): string {
  const n = parseInt(hex.slice(1), 16);
  let r = (n >> 16) / 255, gr = ((n >> 8) & 255) / 255, b = (n & 255) / 255;
  const max = Math.max(r, gr, b), min = Math.min(r, gr, b);
  let h = 0, s = 0;
  let l = (max + min) / 2;
  if (max !== min) {
    const d = max - min;
    s = l > 0.5 ? d / (2 - max - min) : d / (max + min);
    h = max === r ? (gr - b) / d + (gr < b ? 6 : 0) : max === gr ? (b - r) / d + 2 : (r - gr) / d + 4;
    h /= 6;
  }
  l = Math.min(1, Math.max(0, l + amt));
  const f = (p: number, qq: number, t: number) => {
    if (t < 0) t += 1; if (t > 1) t -= 1;
    if (t < 1 / 6) return p + (qq - p) * 6 * t;
    if (t < 1 / 2) return qq;
    if (t < 2 / 3) return p + (qq - p) * (2 / 3 - t) * 6;
    return p;
  };
  if (s === 0) r = gr = b = l;
  else { const qq = l < 0.5 ? l * (1 + s) : l + s - l * s, p = 2 * l - qq; r = f(p, qq, h + 1 / 3); gr = f(p, qq, h); b = f(p, qq, h - 1 / 3); }
  return '#' + [r, gr, b].map((v) => Math.round(v * 255).toString(16).padStart(2, '0')).join('');
}

/** Icons drawn centred on the origin in a box of size `s`. */
export const ICONS: Record<string, (g: G, s: number, colour?: string) => void> = {
  train(g, s, colour = P.ink) {
    const w = s * 0.62, h = s * 0.78;
    g.fillStyle = colour; rr(g, -w / 2, -h / 2, w, h * 0.86, w * 0.26); g.fill();
    g.fillStyle = 'rgba(255,255,255,.18)'; rr(g, -w / 2, -h / 2, w, h * 0.3, [w * 0.26, w * 0.26, 0, 0]); g.fill();
    g.fillStyle = '#fdf6e8'; rr(g, -w * 0.36, -h * 0.36, w * 0.72, h * 0.3, w * 0.08); g.fill();
    g.fillStyle = '#fff3c4'; g.beginPath(); g.arc(-w * 0.24, h * 0.14, s * 0.055, 0, 7); g.arc(w * 0.24, h * 0.14, s * 0.055, 0, 7); g.fill();
    g.strokeStyle = P.ink; g.lineWidth = s * 0.05; g.lineCap = 'round';
    g.beginPath(); g.moveTo(-w * 0.28, h * 0.4); g.lineTo(-w * 0.46, h * 0.56); g.moveTo(w * 0.28, h * 0.4); g.lineTo(w * 0.46, h * 0.56); g.stroke();
    g.beginPath(); g.moveTo(-w * 0.6, h * 0.56); g.lineTo(w * 0.6, h * 0.56); g.stroke();
  },
  bolt(g, s) {
    g.fillStyle = MARIGOLD; g.strokeStyle = '#9c5a06'; g.lineWidth = s * 0.035; g.lineJoin = 'round';
    g.beginPath();
    const p = [[0.1, -0.5], [-0.3, 0.06], [-0.02, 0.06], [-0.12, 0.5], [0.3, -0.08], [0.02, -0.08], [0.16, -0.5]];
    p.forEach(([x, y], k) => (k ? g.lineTo(x * s, y * s) : g.moveTo(x * s, y * s)));
    g.closePath(); g.fill(); g.stroke();
  },
  drop(g, s) {
    g.fillStyle = '#3f8fd0'; g.beginPath();
    g.moveTo(0, -s * 0.48); g.bezierCurveTo(s * 0.18, -s * 0.2, s * 0.34, -s * 0.02, s * 0.34, s * 0.16);
    g.arc(0, s * 0.16, s * 0.34, 0, Math.PI); g.bezierCurveTo(-s * 0.34, -s * 0.02, -s * 0.18, -s * 0.2, 0, -s * 0.48); g.fill();
    g.fillStyle = 'rgba(255,255,255,.65)'; g.beginPath(); g.ellipse(-s * 0.13, s * 0.14, s * 0.06, s * 0.12, 0.4, 0, 7); g.fill();
  },
  rupee(g, s) {
    g.fillStyle = MARIGOLD; g.beginPath(); g.arc(0, 0, s * 0.42, 0, 7); g.fill();
    g.strokeStyle = '#a8650c'; g.lineWidth = s * 0.04; g.beginPath(); g.arc(0, 0, s * 0.34, 0, 7); g.stroke();
    g.fillStyle = '#7a3f05'; g.font = `800 ${s * 0.5}px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle'; g.fillText('₹', 0, s * 0.03);
  },
  cone(g, s) {
    g.fillStyle = '#e8692e'; g.beginPath(); g.moveTo(0, -s * 0.46); g.lineTo(s * 0.26, s * 0.32); g.lineTo(-s * 0.26, s * 0.32); g.closePath(); g.fill();
    g.fillStyle = '#fff6e6';
    g.beginPath(); g.moveTo(-s * 0.105, -s * 0.14); g.lineTo(s * 0.105, -s * 0.14); g.lineTo(s * 0.145, -s * 0.02); g.lineTo(-s * 0.145, -s * 0.02); g.fill();
    g.beginPath(); g.moveTo(-s * 0.18, s * 0.08); g.lineTo(s * 0.18, s * 0.08); g.lineTo(s * 0.215, s * 0.19); g.lineTo(-s * 0.215, s * 0.19); g.fill();
    g.fillStyle = P.ink; rr(g, -s * 0.4, s * 0.32, s * 0.8, s * 0.1, s * 0.03); g.fill();
  },
  sparkle(g, s) {
    g.save(); g.rotate(-0.12);
    g.fillStyle = TERRA; rr(g, -s * 0.3, -s * 0.42, s * 0.6, s * 0.84, s * 0.08); g.fill();
    g.strokeStyle = '#f8e3c4'; g.lineWidth = s * 0.03; rr(g, -s * 0.24, -s * 0.36, s * 0.48, s * 0.72, s * 0.05); g.stroke();
    g.fillStyle = MARIGOLD; g.beginPath();
    for (let k = 0; k < 8; k++) { const r = k % 2 ? s * 0.07 : s * 0.22; const a = k * Math.PI / 4 - Math.PI / 2; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.closePath(); g.fill(); g.restore();
  },
  ticket(g, s) {
    g.save(); g.rotate(-0.18);
    const w = s * 0.84, h = s * 0.5;
    g.fillStyle = LEAF; g.beginPath(); g.moveTo(-w / 2, -h / 2); g.lineTo(w / 2, -h / 2); g.lineTo(w / 2, -h * 0.14);
    g.arc(w / 2, 0, h * 0.14, -Math.PI / 2, Math.PI / 2, true); g.lineTo(w / 2, h / 2); g.lineTo(-w / 2, h / 2); g.lineTo(-w / 2, h * 0.14);
    g.arc(-w / 2, 0, h * 0.14, Math.PI / 2, -Math.PI / 2, true); g.closePath(); g.fill();
    g.setLineDash([s * 0.04, s * 0.035]); g.strokeStyle = '#d9efd9'; g.lineWidth = s * 0.025;
    g.beginPath(); g.moveTo(w * 0.2, -h * 0.4); g.lineTo(w * 0.2, h * 0.4); g.stroke(); g.setLineDash([]);
    g.fillStyle = '#fff6df'; g.font = `800 ${s * 0.2}px ${SANS}`; g.textAlign = 'center'; g.textBaseline = 'middle';
    g.fillText('7 7 7', -w * 0.1, s * 0.01); g.restore();
  },
  arrow(g, s) {
    g.fillStyle = TERRA; g.beginPath();
    g.moveTo(-s * 0.5, 0); g.lineTo(-s * 0.12, -s * 0.3); g.lineTo(-s * 0.12, -s * 0.12); g.lineTo(s * 0.5, -s * 0.12);
    g.lineTo(s * 0.5, s * 0.12); g.lineTo(-s * 0.12, s * 0.12); g.lineTo(-s * 0.12, s * 0.3); g.closePath(); g.fill();
  },
  barrier(g, s) {
    g.fillStyle = P.ink; g.fillRect(-s * 0.4, -s * 0.05, s * 0.06, s * 0.45); g.fillRect(s * 0.34, -s * 0.05, s * 0.06, s * 0.45);
    g.save(); rr(g, -s * 0.5, -s * 0.2, s, s * 0.22, s * 0.04); g.clip();
    g.fillStyle = '#fff6e6'; g.fillRect(-s * 0.5, -s * 0.2, s, s * 0.22);
    g.fillStyle = TERRA;
    for (let k = -6; k < 6; k++) { g.beginPath(); g.moveTo(k * s * 0.16, -s * 0.2); g.lineTo(k * s * 0.16 + s * 0.08, -s * 0.2); g.lineTo(k * s * 0.16 + s * 0.3, s * 0.02); g.lineTo(k * s * 0.16 + s * 0.22, s * 0.02); g.fill(); }
    g.restore();
    g.fillStyle = MARIGOLD; g.beginPath(); g.arc(-s * 0.37, -s * 0.3, s * 0.06, 0, 7); g.arc(s * 0.37, -s * 0.3, s * 0.06, 0, 7); g.fill();
  },
  tree(g, s) {
    g.fillStyle = '#7a4a2a'; rr(g, -s * 0.05, s * 0.05, s * 0.1, s * 0.4, s * 0.03); g.fill();
    g.fillStyle = LEAF; g.beginPath(); g.arc(0, -s * 0.14, s * 0.3, 0, 7); g.arc(-s * 0.22, s * 0.02, s * 0.2, 0, 7); g.arc(s * 0.22, s * 0.02, s * 0.2, 0, 7); g.fill();
    g.fillStyle = '#5fb06c'; g.beginPath(); g.arc(-s * 0.08, -s * 0.24, s * 0.12, 0, 7); g.fill();
  },
  signal(g, s) {
    g.fillStyle = P.ink; rr(g, -s * 0.17, -s * 0.48, s * 0.34, s * 0.8, s * 0.1); g.fill();
    g.fillRect(-s * 0.03, s * 0.3, s * 0.06, s * 0.18);
    ['#e0413a', '#6b4a1c', '#3a5a32'].forEach((c, k) => { g.fillStyle = c; g.beginPath(); g.arc(0, -s * 0.33 + k * s * 0.24, s * 0.085, 0, 7); g.fill(); });
    g.fillStyle = 'rgba(255,120,100,.35)'; g.beginPath(); g.arc(0, -s * 0.33, s * 0.15, 0, 7); g.fill();
  },
  home(g, s, colour = P.ink) {
    g.fillStyle = colour; g.beginPath(); g.moveTo(-s * 0.34, s * 0.04); g.lineTo(0, -s * 0.3); g.lineTo(s * 0.34, s * 0.04); g.lineTo(s * 0.34, s * 0.36); g.lineTo(-s * 0.34, s * 0.36); g.closePath(); g.fill();
    g.fillStyle = '#fffaf1'; g.fillRect(-s * 0.09, s * 0.12, s * 0.18, s * 0.24);
  },
};

/** The icon a space shows, by name in `ICONS`. */
export function iconOf(sp: Space): string {
  if (sp.kind === 'metro') return 'train';
  if (sp.kind === 'utility') return sp.slug === 'bescom' ? 'bolt' : 'drop';
  if (sp.kind === 'tax') return sp.slug === 'property-tax' ? 'rupee' : 'cone';
  if (sp.kind === 'card') return sp.deck === 'kismat' ? 'sparkle' : 'ticket';
  return ({ start: 'arrow', jail: 'barrier', park: 'tree', 'go-to-jail': 'signal' } as Record<string, string>)[sp.kind] ?? 'home';
}

/** A space's icon as a PNG data URL, for the page's cards and lists. Cached per space. */
const iconUrls = new Map<number, string>();
export function iconUrl(i: number): string {
  let url = iconUrls.get(i);
  if (url) return url;
  const sp = SPACES[i];
  const cv = document.createElement('canvas');
  cv.width = cv.height = 120;
  const g = cv.getContext('2d')!;
  g.translate(60, 60);
  const was = P;
  // Icons sit on a cream tile on the page in either theme.
  P = DAY;
  ICONS[iconOf(sp)](g, 96, sp.line ?? (sp.group !== undefined ? GROUPS[sp.group].colour : undefined));
  P = was;
  url = cv.toDataURL();
  iconUrls.set(i, url);
  return url;
}

// ---- The board face ----

/** Texture size in pixels: 4096 keeps the smallest names sharp when the camera zooms to a space. */
export const FACE_PX = 4096;
const PX = FACE_PX / BOARD;

// Type sizes are in texture pixels (a side space is about 337 × 532), as large as the longest
// names allow: the home view shows the board at a slant, and small type blurs first.
function drawSpace(g: G, sp: Space, w: number, h: number) {
  const top = -h / 2, left = -w / 2;
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = P.face; g.fillRect(left, top, w, h);
  const maxW = w * 0.88;
  if (sp.kind === 'locality') {
    const col = GROUPS[sp.group!].colour, bandH = h * 0.2;
    const grad = g.createLinearGradient(0, top, 0, top + bandH);
    grad.addColorStop(0, shade(col, 0.06)); grad.addColorStop(1, shade(col, -0.04));
    if (!P.relief) {
      g.fillStyle = grad; g.fillRect(left, top, w, bandH);
      g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(left, top, w, bandH * 0.18);
    }
    g.fillStyle = P.line; g.fillRect(left, top + bandH - 3, w, 6);
    g.fillStyle = P.ink;
    const t = fitText(g, sp.name.toUpperCase(), maxW, 66, 800, SANS, 34);
    drawLines(g, t.lines, 0, top + bandH + h * 0.22, t.size, 1.06);
    g.fillStyle = P.price; g.font = `800 60px ${SANS}`; inked(g, money(sp.price!), 0, h / 2 - h * 0.11);
    return;
  }
  let foot = '';
  if (sp.kind === 'metro' || sp.kind === 'utility') foot = money(sp.price!);
  if (sp.kind === 'tax') foot = `Pay ${money(sp.tax!)}`;
  if (sp.kind === 'card') foot = 'Draw a card';
  if (sp.kind === 'metro' && !P.relief) { g.fillStyle = sp.line!; g.fillRect(left, top, w, h * 0.05); }
  g.fillStyle = P.ink;
  const t = fitText(g, sp.name.toUpperCase(), maxW, 60, 800, SANS, 34);
  const nameY = top + h * (t.lines.length > 1 ? 0.16 : 0.135);
  drawLines(g, t.lines, 0, nameY, t.size, 1.06);
  const subY = nameY + (t.lines.length - 1) * t.size * 0.53 + t.size * 0.5 + 30;
  const sub = sp.kind === 'utility' ? (sp.slug === 'bescom' ? 'Electricity' : 'Water') : sp.kind === 'metro' ? 'Namma Metro' : '';
  if (sub) { g.fillStyle = P.inkSoft; g.font = `700 36px ${SANS}`; inked(g, sub, 0, subY); }
  g.save(); g.translate(0, top + h * 0.59); ICONS[iconOf(sp)](g, w * 0.46, sp.line); g.restore();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const isCard = sp.kind === 'card';
  g.fillStyle = isCard ? P.inkSoft : P.price; g.font = `800 ${isCard ? 40 : 56}px ${SANS}`;
  inked(g, foot, 0, h / 2 - h * 0.1);
}

const CORNER_TEXT: Record<number, { title: string; kicker: string }> = {
  0: { title: 'Majestic', kicker: 'Collect ₹2 Cr salary' },
  10: { title: 'Silk Board', kicker: 'Stuck or passing by' },
  20: { title: 'Cubbon Park', kicker: 'Rest a while' },
  30: { title: 'Stuck in traffic', kicker: 'Go to Silk Board' },
};

function drawCorner(g: G, i: number, s: number) {
  const c = CORNER_TEXT[i];
  g.fillStyle = P.corners[i]; g.fillRect(-s / 2, -s / 2, s, s);
  g.save(); g.rotate(FRAMES[i].rot);
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = P.ink; g.font = `700 ${i === 30 ? 76 : 92}px ${SERIF}`;
  inked(g, c.title, 0, 6);
  g.fillStyle = P.inkSoft; g.font = `800 38px ${SANS}`; g.letterSpacing = '2px';
  inked(g, c.kicker.toUpperCase(), 0, 88); g.letterSpacing = '0px';
  g.save(); g.translate(0, -125);
  // The start arrow points along the bottom row, the way play goes, so it undoes the corner's turn.
  if (i === 0) g.rotate(-FRAMES[0].rot);
  ICONS[iconOf(SPACES[i])](g, 170); g.restore();
  g.restore();
}

/** Draws the whole board face in `pal`. Takes about 100 ms on a laptop, so it runs once per theme. */
export function drawBoardFace(pal: Palette, into?: HTMLCanvasElement): HTMLCanvasElement {
  P = pal;
  const cv = into ?? document.createElement('canvas');
  cv.width = cv.height = FACE_PX;
  const S = FACE_PX;
  const g = cv.getContext('2d')!;
  g.fillStyle = P.face; g.fillRect(0, 0, S, S);
  const c0 = CORNER * PX, c1 = S - CORNER * PX, cm = S / 2;
  const rg = g.createRadialGradient(cm, cm * 0.9, 100, cm, cm, (c1 - c0) * 0.75);
  rg.addColorStop(0, P.glow); rg.addColorStop(1, P.centre);
  g.fillStyle = rg; g.fillRect(c0, c0, c1 - c0, c1 - c0);
  // Faint cloverleaf: the junction's flyover loops.
  g.save(); g.translate(cm, cm - 0.25 * PX);
  g.strokeStyle = 'rgba(240,164,34,.16)'; g.lineWidth = 14;
  for (let k = 0; k < 4; k++) { const a = k * Math.PI / 2 + Math.PI / 4; g.beginPath(); g.arc(Math.cos(a) * 560, Math.sin(a) * 560, 470, 0, 7); g.stroke(); }
  g.strokeStyle = 'rgba(184,73,47,.10)'; g.lineWidth = 8; g.setLineDash([36, 28]);
  g.beginPath(); g.arc(0, 0, 1250, 0, 7); g.stroke(); g.setLineDash([]);
  g.restore();
  g.strokeStyle = P.ruleA; g.lineWidth = 6; g.strokeRect(c0 + 70, c0 + 70, c1 - c0 - 140, c1 - c0 - 140);
  g.strokeStyle = P.ruleB; g.lineWidth = 3; g.strokeRect(c0 + 90, c0 + 90, c1 - c0 - 180, c1 - c0 - 180);
  g.fillStyle = 'rgba(184,73,47,.5)';
  for (const [x, y] of [[c0 + 70, c0 + 70], [c1 - 70, c0 + 70], [c0 + 70, c1 - 70], [c1 - 70, c1 - 70]]) { g.beginPath(); g.arc(x, y, 16, 0, 7); g.fill(); }

  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = P.inkSoft; g.font = `800 64px ${SANS}`; g.letterSpacing = '22px';
  g.fillText('NAMMA BENGALURU', cm + 11, 1130); g.letterSpacing = '0px';
  g.save();
  g.shadowColor = P.titleShadow; g.shadowBlur = 24; g.shadowOffsetY = 10;
  const tg = g.createLinearGradient(0, 1300, 0, 1700); tg.addColorStop(0, P.titleTop); tg.addColorStop(1, P.titleBottom);
  g.fillStyle = tg; g.font = `700 400px ${SERIF}`; g.fillText('Silk Board', cm, 1480);
  g.restore();
  g.fillStyle = MARIGOLD; g.fillRect(cm - 520, 1745, 400, 10); g.fillRect(cm + 120, 1745, 400, 10);
  g.beginPath(); g.moveTo(cm, 1720); g.lineTo(cm + 30, 1750); g.lineTo(cm, 1780); g.lineTo(cm - 30, 1750); g.fill();
  g.fillStyle = P.inkSoft; g.font = `600 70px ${SANS}`; g.fillText('Buy · Build · Beat the traffic', cm, 1880);

  PILES.forEach((pile, k) => {
    g.save(); g.translate((pile.x + BOARD / 2) * PX, (pile.z + BOARD / 2) * PX); g.rotate(-pile.yaw);
    const w = (CARD_W + 0.16) * PX, h = (CARD_D + 0.16) * PX;
    g.fillStyle = P.slotFill; rr(g, -w / 2, -h / 2, w, h, 40); g.fill();
    g.setLineDash([30, 22]); g.strokeStyle = P.slotStroke; g.lineWidth = 7; rr(g, -w / 2, -h / 2, w, h, 40); g.stroke(); g.setLineDash([]);
    g.fillStyle = P.deckInk[k]; g.font = `800 58px ${SANS}`; g.letterSpacing = '14px';
    g.fillText(k === 0 ? 'KISMAT' : 'LOTTERY', 7, h / 2 + 80); g.letterSpacing = '0px';
    g.restore();
  });

  for (let i = 0; i < 40; i++) {
    const f = FRAMES[i];
    g.save(); g.translate((f.x + BOARD / 2) * PX, (f.z + BOARD / 2) * PX);
    if (f.corner) drawCorner(g, i, CORNER * PX);
    else { g.rotate(f.rot); drawSpace(g, SPACES[i], SIDE * PX, CORNER * PX); }
    g.restore();
  }
  g.strokeStyle = P.line; g.lineWidth = 6;
  g.strokeRect(c0, c0, c1 - c0, c1 - c0);
  g.beginPath();
  for (let k = 0; k <= 9; k++) {
    const p = c0 + k * SIDE * PX;
    g.moveTo(p, 0); g.lineTo(p, c0); g.moveTo(p, c1); g.lineTo(p, S);
    g.moveTo(0, p); g.lineTo(c0, p); g.moveTo(c1, p); g.lineTo(S, p);
  }
  g.stroke();
  g.lineWidth = 16; g.strokeRect(8, 8, S - 16, S - 16);
  return cv;
}

/** The back of a deck's cards (0 Kismat, 1 Lottery) in `pal`, 768 × 512. */
export function drawCardBack(deck: 0 | 1, pal: Palette, into?: HTMLCanvasElement): HTMLCanvasElement {
  const was = P;
  P = pal;
  const cv = into ?? document.createElement('canvas');
  cv.width = 768; cv.height = 512;
  const g = cv.getContext('2d')!;
  const [main, deep] = P.decks[deck];
  const grad = g.createLinearGradient(0, 0, 768, 512); grad.addColorStop(0, main); grad.addColorStop(1, deep);
  g.fillStyle = P.cardPaper; g.fillRect(0, 0, 768, 512);
  g.fillStyle = grad; rr(g, 22, 22, 724, 468, 34); g.fill();
  g.strokeStyle = P.foil; g.globalAlpha = 0.8; g.lineWidth = 5; rr(g, 46, 46, 676, 420, 24); g.stroke();
  g.globalAlpha = 0.45; g.lineWidth = 3;
  for (let k = 0; k < 6; k++) { g.beginPath(); g.arc(384, 256, 40 + k * 34, 0, 7); g.stroke(); }
  g.globalAlpha = 1;
  g.save(); g.translate(384, 200);
  if (deck === 0) {
    g.fillStyle = P.foil; g.beginPath();
    for (let k = 0; k < 16; k++) { const r = k % 2 ? 26 : 72; const a = k * Math.PI / 8 - Math.PI / 2; g.lineTo(Math.cos(a) * r, Math.sin(a) * r); }
    g.closePath(); g.fill();
  } else ICONS.ticket(g, 190);
  g.restore();
  g.fillStyle = pal === NIGHT ? P.foil : '#fbf3e4'; g.textAlign = 'center'; g.textBaseline = 'middle';
  g.font = `700 84px ${SERIF}`; g.fillText(deck === 0 ? 'Kismat' : 'Lottery', 384, 360);
  P = was;
  return cv;
}

const PIP: Record<number, [number, number][]> = {
  1: [[0, 0]], 2: [[-1, -1], [1, 1]], 3: [[-1, -1], [0, 0], [1, 1]], 4: [[-1, -1], [1, -1], [-1, 1], [1, 1]],
  5: [[-1, -1], [1, -1], [0, 0], [-1, 1], [1, 1]], 6: [[-1, -1], [1, -1], [-1, 0], [1, 0], [-1, 1], [1, 1]],
};

/**
 * One face of a die in `pal`, 256 × 256, with red pips for the 1 and 4 as on Indian dice: ivory
 * with dark pips by day, ebony with gold by night.
 */
export function drawDieFace(v: number, pal: Palette, into?: HTMLCanvasElement): HTMLCanvasElement {
  const cv = into ?? document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  g.fillStyle = pal.die; g.fillRect(0, 0, 256, 256);
  const red = v === 1 || v === 4;
  for (const [x, y] of PIP[v]) {
    const cx = 128 + x * 62, cy = 128 + y * 62, r = v === 1 ? 34 : 24;
    const rg = g.createRadialGradient(cx - r * 0.3, cy - r * 0.3, 2, cx, cy, r);
    const [c0, c1] = red ? pal.pipRed : pal.pip;
    rg.addColorStop(0, c0); rg.addColorStop(1, c1);
    g.fillStyle = rg; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill();
  }
  return cv;
}
