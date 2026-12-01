// The printed face of Silk Board: every space (colour band, name, price, icon), the corners and
// the two card slots, drawn onto a square canvas that the scene uses as the board texture. Also
// the other canvas artwork the scene and page use: the title plaque, icons, card backs, die faces.
// Everything is drawn in a palette: a cream day board, or a slate-blue night board printed in
// cream and marigold, chosen by the site's light or dark theme.

import { GROUPS, SPACES, money, type Space } from '../board';
import { BOARD, CARD_D, CARD_W, CORNER, FRAMES, PILES, SIDE } from './layout';

export const TERRA = '#b8492f';
export const MARIGOLD = '#f0a422';
export const LEAF = '#3f8f4e';

/** The colours a board face, its cards and dice are printed in. */
export interface Palette {
  /** Paper of the spaces, and of the centre (with a lighter glow behind the plaque). */
  face: string; centre: string; glow: string;
  /** Rules between spaces. */
  line: string;
  /** Names, small print and prices. */
  ink: string; inkSoft: string; price: string;
  /** The centre's double rule. */
  ruleA: string; ruleB: string;
  /** Corner backgrounds, by space index. */
  corners: Record<number, string>;
  /** Card slot fill and dashes, and the two decks' label colours (Kismat, Lottery). */
  slotFill: string; slotStroke: string; deckInk: [string, string];
  /** Card backs: each deck's colours (light, deep), the card's border paper and the foil. */
  decks: [[string, string], [string, string]]; cardPaper: string; foil: string;
  /**
   * Dice: body, the line round each face, and pips (ordinary and the red 1 and 4), each pip a
   * gradient (light, deep). Each table's dice are the colour that stands out most on its board.
   */
  die: string; dieEdge: string; pip: [string, string]; pipRed: [string, string];
  /**
   * Outline drawn around names and prices in their own colour, in texture pixels: it thickens
   * the strokes so type survives being shrunk on screen. Dark type on light paper thins out
   * more than light type on dark, so the day board needs more.
   */
  weight: number;
  /** The metro lines' strip, the same for every line (a steel rail): light and dark ends of its gradient. */
  rail: [string, string];
  /** True for the height map: colour bands and strips are left flat (black), only print is raised. */
  relief?: boolean;
}

/** The day board: cream paper, dark brown ink. */
export const DAY: Palette = {
  face: '#f8efdc', centre: '#f2e5ca', glow: '#faf3e5', line: '#5e3d2b',
  ink: '#2b170d', inkSoft: '#5f4231', price: '#4b2a19',
  ruleA: 'rgba(184,73,47,.6)', ruleB: 'rgba(240,164,34,.75)',
  corners: { 0: '#fbe0a6', 10: '#f3c9b3', 20: '#d5eacb', 30: '#f6cfb0' },
  slotFill: 'rgba(110,70,40,.06)', slotStroke: 'rgba(110,70,40,.45)', deckInk: [TERRA, LEAF],
  decks: [['#c9553a', '#8f3320'], ['#4c9d5a', '#2a6b37']], cardPaper: '#fbf3e4', foil: MARIGOLD,
  die: '#c42630', dieEdge: '#7d1219', pip: ['#ffffff', '#efe6d8'], pipRed: ['#ffffff', '#efe6d8'],
  weight: 6,
  rail: ['#b9c0c8', '#6f7882'],
};

/** The night board: deep slate-blue paper printed in cream and marigold, like the city after dark. */
export const NIGHT: Palette = {
  face: '#1e2633', centre: '#18202b', glow: '#253043', line: '#5b6880',
  ink: '#fbf3e6', inkSoft: '#d9ccb4', price: '#f8cd7c',
  ruleA: 'rgba(240,120,80,.55)', ruleB: 'rgba(245,197,111,.6)',
  corners: { 0: '#3d3220', 10: '#3d2824', 20: '#20372b', 30: '#3d2c1f' },
  slotFill: 'rgba(245,197,111,.06)', slotStroke: 'rgba(245,197,111,.5)', deckInk: ['#ff8a62', '#74cc84'],
  decks: [['#8e2f1f', '#4d160c'], ['#25603a', '#0f3320']], cardPaper: '#16120f', foil: '#e8b65a',
  die: '#fffaf0', dieEdge: '#c9b99a', pip: ['#3a2a20', '#0d0805'], pipRed: ['#e0412e', '#9a1f12'],
  weight: 3,
  rail: ['#e3e7ec', '#9aa3ad'],
};

/**
 * The board's relief, not a look: everything printed is white (raised) on black paper. Drawn
 * with the same code as the faces, it becomes the bump map that embosses the print.
 */
export const RELIEF: Palette = {
  face: '#000', centre: '#000', glow: '#000', line: '#9a9a9a',
  ink: '#fff', inkSoft: '#e6e6e6', price: '#fff',
  ruleA: '#bbb', ruleB: '#888',
  corners: { 0: '#000', 10: '#000', 20: '#000', 30: '#000' },
  slotFill: 'rgba(0,0,0,0)', slotStroke: '#aaa', deckInk: ['#fff', '#fff'],
  decks: [['#000', '#000'], ['#000', '#000']], cardPaper: '#000', foil: '#fff',
  die: '#000', dieEdge: '#000', pip: ['#fff', '#fff'], pipRed: ['#fff', '#fff'],
  weight: 4, relief: true, rail: ['#000', '#000'],
};

/** The palette being drawn; icons read it too. */
let P: Palette = DAY;

/** Font stacks; the page loads Manrope and Fraunces before the face is drawn. */
export const SANS = '"Manrope Variable", Manrope, "Segoe UI", system-ui, sans-serif';
export const SERIF = '"Fraunces Variable", Fraunces, Georgia, serif';
/** Roman inscriptional capitals, for lettering cut in stone. */
export const CARVED = '"Cinzel Variable", Cinzel, "Trajan Pro", Georgia, serif';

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

/** Sets the largest font up to `size` (texture pixels, in steps of 2, at least 24) at which `text` fits on one line within `maxW`. */
function fitFont(g: G, text: string, maxW: number, size: number, weight: number, fam = SANS) {
  let s = size;
  do { g.font = `${weight} ${s}px ${fam}`; s -= 2; } while (g.measureText(text).width > maxW && s >= 24);
}

/**
 * Where long one-word place names break naturally (Bomman·ahalli, Rajaji·nagar): a word may split
 * before one of these endings, with a hyphen, when that lets the name be printed larger.
 */
const ENDINGS = ['HALLI', 'NAGAR', 'GUDI', 'SHANKARI', 'MANGALA', 'WARAM', 'FIELD', 'HANKA'];

/** `text` with one word split before a natural ending ("BOMMANA- HALLI"), for each such word. */
function broken(text: string): string[] {
  const words = text.split(' ');
  return words.flatMap((w, k) => ENDINGS.filter((e) => w.endsWith(e) && w.length - e.length >= 3)
    .map((e) => [...words.slice(0, k), `${w.slice(0, -e.length)}-`, e, ...words.slice(k + 1)].join(' ')));
}

/**
 * Wraps text to `maxW` in at most two lines, shrinking the font until every line fits. A long
 * word may break at a natural ending (see `broken`) if the name then fits at a larger size.
 */
function fitText(g: G, text: string, maxW: number, size: number, weight: number, fam = SANS, minSize = 22) {
  const options = [text, ...broken(text)];
  for (let s = size; s >= minSize; s -= 2) {
    g.font = `${weight} ${s}px ${fam}`;
    for (const option of options) {
      const lines = wrapLines(g, option, maxW);
      // A hyphen must end its line: "BOMMANA- HALLI" on one line is never printed.
      if (lines.length <= 2 && lines.every((l) => !l.includes('- ') && g.measureText(l).width <= maxW)) return { lines, size: s };
    }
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

/** The backdrop of a side space, drawn upright with its inner edge at the top: paper, and the colour band or metro strip. */
function drawSpaceBack(g: G, sp: Space, w: number, h: number) {
  const top = -h / 2, left = -w / 2;
  g.fillStyle = P.face; g.fillRect(left, top, w, h);
  if (sp.kind === 'locality') {
    const col = GROUPS[sp.group!].colour, bandH = h * BAND;
    const grad = g.createLinearGradient(0, top, 0, top + bandH);
    grad.addColorStop(0, shade(col, 0.06)); grad.addColorStop(1, shade(col, -0.04));
    if (!P.relief) {
      g.fillStyle = grad; g.fillRect(left, top, w, bandH);
      g.fillStyle = 'rgba(255,255,255,.22)'; g.fillRect(left, top, w, bandH * 0.18);
    }
    g.fillStyle = P.line; g.fillRect(left, top + bandH - 3, w, 6);
  } else if (sp.kind === 'metro' && !P.relief) {
    // One steel rail for every line: each line's colour is on its train icon.
    const grad = g.createLinearGradient(0, top, 0, top + h * STRIP);
    grad.addColorStop(0, P.rail[0]); grad.addColorStop(1, P.rail[1]);
    g.fillStyle = grad; g.fillRect(left, top, w, h * STRIP);
  }
}

/** The backdrop of a corner: its colour, and for Majestic the arrow showing which way play goes (it stays put when labels turn). */
function drawCornerBack(g: G, i: number, s: number) {
  g.fillStyle = P.corners[i]; g.fillRect(-s / 2, -s / 2, s, s);
  if (i === 0) { g.save(); g.translate(-s * 0.3, s * 0.3); g.rotate(-Math.PI / 4); g.scale(0.55, 0.55); ICONS.arrow(g, 170); g.restore(); }
}

// ---- Labels: what is printed on each space, drawn as tiles the scene can turn ----

/** Shares of a side space's depth taken by a locality's colour band and a metro line's strip, at its inner end. */
export const BAND = 0.2;
export const STRIP = 0.05;

/**
 * The part of space `i` its label covers, in world units: its centre and its size along x and
 * z. It leaves out the colour band or strip, so a label can turn without covering them.
 */
export function labelArea(i: number): { x: number; z: number; ex: number; ez: number } {
  const f = FRAMES[i];
  if (f.corner) return { x: f.x, z: f.z, ex: f.sx, ez: f.sz };
  const k = SPACES[i].kind;
  const cut = k === 'locality' ? BAND : k === 'metro' ? STRIP : 0;
  const depth = CORNER * (1 - cut);
  // Shift outward by half the cut, along the outward normal.
  const off = (CORNER * cut) / 2;
  return f.nx === 0
    ? { x: f.x, z: f.z + f.nz * off, ex: f.sx, ez: depth }
    : { x: f.x + f.nx * off, z: f.z, ex: depth, ez: f.sz };
}

/** Where one label layout sits in the atlas, in pixels. */
export interface Tile { x: number; y: number; w: number; h: number }

/** Each space's two label layouts: tall (read along the space's depth) and wide (read across it). */
export interface LabelAtlas { width: number; height: number; tiles: { tall: Tile; wide: Tile }[] }

/** Texture pixels per world unit, the same density as the board face. */
const LPX = PX;
/** Gap around each tile, so mipmaps do not bleed one label into the next. */
const PAD = 12;

/** Packs every label layout into one atlas, row by row: the layout is fixed, so it is computed once. */
export const ATLAS: LabelAtlas = (() => {
  const W = 4096;
  const tiles: { tall: Tile; wide: Tile }[] = [];
  let x = 0, y = 0, rowH = 0;
  const place = (w: number, h: number): Tile => {
    if (x + w + PAD * 2 > W) { x = 0; y += rowH; rowH = 0; }
    const t = { x: x + PAD, y: y + PAD, w, h };
    x += w + PAD * 2;
    rowH = Math.max(rowH, h + PAD * 2);
    return t;
  };
  for (let i = 0; i < 40; i++) {
    const a = labelArea(i);
    const long = Math.round(Math.max(a.ex, a.ez) * LPX), short = Math.round(Math.min(a.ex, a.ez) * LPX);
    const tall = place(short, long);
    // A corner is square, so one layout serves both ways.
    tiles.push({ tall, wide: FRAMES[i].corner ? tall : place(long, short) });
  }
  return { width: W, height: y + rowH, tiles };
})();

const CORNER_TEXT: Record<number, { title: string; kicker: string }> = {
  0: { title: 'Majestic', kicker: 'Collect ₹2 Cr salary' },
  10: { title: 'Silk Board', kicker: 'Stuck or passing by' },
  20: { title: 'Cubbon Park', kicker: 'Rest a while' },
  30: { title: 'Stuck in traffic', kicker: 'Go to Silk Board' },
};

// Type sizes are in texture pixels (a side space's label is about 337 × 426 to 337 × 532), as
// large as each space allows: names wrap to two lines and every line shrinks only as far as it
// must to fit, because the board is seen small and at a slant, where small type blurs first.
/** One label, centred on the origin in a `w` × `h` tile; `w > h` is the wide layout. */
function drawLabel(g: G, i: number, w: number, h: number) {
  const sp = SPACES[i];
  g.textAlign = 'center'; g.textBaseline = 'middle';
  const wide = w > h;
  if (FRAMES[i].corner) {
    const c = CORNER_TEXT[i];
    // Upright, a corner's title has only the square's width (at 45° it had the diagonal), so it shrinks to fit.
    g.fillStyle = P.ink;
    let size = 92;
    do { g.font = `700 ${size}px ${SERIF}`; size -= 2; } while (g.measureText(c.title).width > w * 0.9 && size > 40);
    inked(g, c.title, 0, i === 0 ? -20 : 40);
    g.fillStyle = P.inkSoft;
    size = 38;
    do { g.font = `800 ${size}px ${SANS}`; size -= 1; } while (g.measureText(c.kicker.toUpperCase()).width > w * 0.86 && size > 22);
    inked(g, c.kicker.toUpperCase(), 0, i === 0 ? 62 : 122);
    if (i !== 0) { g.save(); g.translate(0, -100); ICONS[iconOf(sp)](g, 160); g.restore(); }
    return;
  }
  if (sp.kind === 'locality') {
    g.fillStyle = P.ink;
    const t = fitText(g, sp.name.toUpperCase(), w * 0.9, 76, 800, SANS, 36);
    drawLines(g, t.lines, 0, wide ? -h * 0.13 : -h * 0.2, t.size, 1.04);
    g.fillStyle = P.price;
    fitFont(g, money(sp.price!), w * 0.9, 70, 800);
    inked(g, money(sp.price!), 0, wide ? h * 0.27 : h * 0.33);
    return;
  }
  let foot = '';
  if (sp.kind === 'metro' || sp.kind === 'utility') foot = money(sp.price!);
  if (sp.kind === 'tax') foot = sp.taxRate ? `${money(sp.tax!)} or ${Math.round(sp.taxRate * 100)}%` : `Pay ${money(sp.tax!)}`;
  if (sp.kind === 'card') foot = 'Draw a card';
  const sub = sp.kind === 'utility' ? (sp.slug === 'bescom' ? 'Electricity' : 'Water') : sp.kind === 'metro' ? 'Namma Metro' : '';
  const isCard = sp.kind === 'card';
  // Wide: the icon on the left, the words stacked on the right. Tall: words above and below the icon.
  const cx = wide ? w * 0.14 : 0, textW = wide ? w * 0.62 : w * 0.88;
  g.fillStyle = P.ink;
  const t = fitText(g, sp.name.toUpperCase(), textW, 68, 800, SANS, 32);
  const nameY = wide ? -h * 0.24 : -h / 2 + h * (t.lines.length > 1 ? 0.16 : 0.135);
  drawLines(g, t.lines, cx, nameY, t.size, 1.06);
  const subY = nameY + (t.lines.length - 1) * t.size * 0.53 + t.size * 0.5 + 30;
  if (sub) { g.fillStyle = P.inkSoft; fitFont(g, sub, textW, 40, 700); inked(g, sub, cx, subY); }
  g.save();
  if (wide) g.translate(-w * 0.3, 0); else g.translate(0, -h / 2 + h * 0.59);
  ICONS[iconOf(sp)](g, wide ? h * 0.56 : w * 0.46, sp.line);
  g.restore();
  g.textAlign = 'center'; g.textBaseline = 'middle';
  g.fillStyle = isCard ? P.inkSoft : P.price;
  fitFont(g, foot, textW, isCard ? 46 : 64, 800);
  inked(g, foot, cx, wide ? h * 0.32 : h / 2 - h * 0.1);
}

/**
 * Draws every label, both layouts, into the atlas in `pal`, on a transparent ground.
 * @param scale - canvas pixels per atlas pixel: 0.5 draws the whole atlas at half size (the
 *   relief map), with tiles at the same relative places.
 */
export function drawLabels(pal: Palette, into?: HTMLCanvasElement, scale = 1): HTMLCanvasElement {
  const was = P;
  P = pal;
  const cv = into ?? document.createElement('canvas');
  cv.width = Math.round(ATLAS.width * scale); cv.height = Math.round(ATLAS.height * scale);
  const g = cv.getContext('2d')!;
  g.clearRect(0, 0, cv.width, cv.height);
  if (pal.relief) { g.fillStyle = '#000'; g.fillRect(0, 0, cv.width, cv.height); }
  g.scale(scale, scale);
  ATLAS.tiles.forEach((t, i) => {
    for (const tile of t.tall === t.wide ? [t.tall] : [t.tall, t.wide]) {
      g.save();
      g.beginPath(); g.rect(tile.x - PAD / 2, tile.y - PAD / 2, tile.w + PAD, tile.h + PAD); g.clip();
      g.translate(tile.x + tile.w / 2, tile.y + tile.h / 2);
      drawLabel(g, i, tile.w, tile.h);
      g.restore();
    }
  });
  P = was;
  return cv;
}

/**
 * Draws the board face in `pal`: paper, colour bands, corners, rules and card slots. What is
 * printed on each space is drawn separately (`drawLabels`), so the scene can turn it to the reader.
 * @param scale - canvas pixels per face pixel: the canvas is `FACE_PX * scale` square.
 */
export function drawBoardFace(pal: Palette, into?: HTMLCanvasElement, scale = 1): HTMLCanvasElement {
  P = pal;
  const cv = into ?? document.createElement('canvas');
  cv.width = cv.height = Math.round(FACE_PX * scale);
  const S = FACE_PX;
  const g = cv.getContext('2d')!;
  g.scale(scale, scale);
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
  // The title is not printed: it stands on the board as a carved stone plaque (see `drawPlaque`).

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
    if (f.corner) drawCornerBack(g, i, CORNER * PX);
    else { g.rotate(f.rot); drawSpaceBack(g, SPACES[i], SIDE * PX, CORNER * PX); }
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
 * One face of a die in `pal`, 256 × 256, with large pips and a line round the face so the
 * cube's edges read even from overhead: red with white pips on the cream day board, ivory with
 * black pips (the 1 and 4 red, as on Indian dice) on the slate night board.
 */
export function drawDieFace(v: number, pal: Palette, into?: HTMLCanvasElement): HTMLCanvasElement {
  const cv = into ?? document.createElement('canvas');
  cv.width = cv.height = 256;
  const g = cv.getContext('2d')!;
  g.fillStyle = pal.die; g.fillRect(0, 0, 256, 256);
  g.strokeStyle = pal.dieEdge; g.lineWidth = 10;
  g.beginPath(); g.roundRect(14, 14, 228, 228, 34); g.stroke();
  const red = v === 1 || v === 4;
  for (const [x, y] of PIP[v]) {
    const cx = 128 + x * 66, cy = 128 + y * 66, r = v === 1 ? 42 : 30;
    const rg = g.createRadialGradient(cx - r * 0.3, cy - r * 0.3, 2, cx, cy, r);
    const [c0, c1] = red ? pal.pipRed : pal.pip;
    rg.addColorStop(0, c0); rg.addColorStop(1, c1);
    g.fillStyle = rg; g.beginPath(); g.arc(cx, cy, r, 0, 7); g.fill();
  }
  return cv;
}

/** Procedural value noise; see `valueNoise`. */
export interface ValueNoise {
  /** A pseudo-random value in [0, 1) for each integer lattice point. */
  hash(x: number, y: number): number;
  /** Smoothly interpolated lattice values, in [0, 1). */
  noise(x: number, y: number): number;
  /** `octaves` of noise at doubling frequency and halving weight, in [0, 1). */
  fbm(x: number, y: number, octaves?: number): number;
}

/**
 * Value noise for the procedural stone and wood. The textures sample the same few hundred
 * thousand lattice points millions of times, so lattice values are memoised in a `size` ×
 * `size` grid (points outside it are computed each time); the values are the same either way.
 */
export function valueNoise(size = 640): ValueNoise {
  const grid = new Float64Array(size * size).fill(-1);
  const raw = (x: number, y: number) => { const v = Math.sin(x * 127.1 + y * 311.7) * 43758.5453; return v - Math.floor(v); };
  const hash = (x: number, y: number) => {
    if (x >= size || y >= size || x < 0 || y < 0) return raw(x, y);
    const i = y * size + x;
    let v = grid[i];
    if (v < 0) v = grid[i] = raw(x, y);
    return v;
  };
  const noise = (x: number, y: number) => {
    const xi = Math.floor(x), yi = Math.floor(y), xf = x - xi, yf = y - yi;
    const u = xf * xf * (3 - 2 * xf), v = yf * yf * (3 - 2 * yf);
    const a = hash(xi, yi), b = hash(xi + 1, yi), c = hash(xi, yi + 1), d = hash(xi + 1, yi + 1);
    return a + (b - a) * u + (c - a) * v + (a - b - c + d) * u * v;
  };
  const fbm = (x: number, y: number, octaves = 5) => { let t = 0, amp = 0.5, f = 1; for (let k = 0; k < octaves; k++) { t += amp * noise(x * f, y * f); amp *= 0.5; f *= 2; } return t; };
  return { hash, noise, fbm };
}

// ---- The title plaque ----

/** Plaque texture size in pixels; its 8 : 3 shape matches the stone (5.4 × 2.0 world units). */
export const PLAQUE_W = 2048;
export const PLAQUE_H = 768;

/** Paints `text` letter by letter, centred on `x`, with `spacing` pixels between letters (canvas letterSpacing is not everywhere yet). */
function spaced(g: G, text: string, x: number, spacing: number, paint: (ch: string, cx: number) => void) {
  const widths = [...text].map((ch) => g.measureText(ch).width);
  const total = widths.reduce((a, w) => a + w, 0) + spacing * (text.length - 1);
  let cx = x - total / 2;
  [...text].forEach((ch, k) => { paint(ch, cx + widths[k] / 2); cx += widths[k] + spacing; });
}

/**
 * The stone plaque in the centre of the board: "NAMMA BENGALURU" over "SILK BOARD", cut in
 * Roman capitals like a city street sign. By day white marble with dark-filled letters; by night
 * polished black granite with gold leaf, like a foundation stone. With `relief`, the height map
 * instead: stone white, letters black and softened at the edges, so they read as cut in.
 */
export function drawPlaque(night: boolean, relief = false, into?: HTMLCanvasElement): HTMLCanvasElement {
  const cv = into ?? document.createElement('canvas');
  cv.width = PLAQUE_W; cv.height = PLAQUE_H;
  const g = cv.getContext('2d')!;
  const W = PLAQUE_W, H = PLAQUE_H;
  if (relief) { g.fillStyle = '#fff'; g.fillRect(0, 0, W, H); }
  else {
    // The stone: veins or speckles drawn small and scaled up, which keeps them soft and the drawing fast.
    const sw = 512, sh = 192;
    const small = document.createElement('canvas');
    small.width = sw; small.height = sh;
    const sg = small.getContext('2d')!;
    const img = sg.createImageData(sw, sh);
    const { hash, fbm } = valueNoise();
    for (let y = 0; y < sh; y++) for (let x = 0; x < sw; x++) {
      const u = x / sw * 8, v = y / sh * 3;
      const o = (y * sw + x) * 4;
      let r: number, gg: number, bb: number;
      if (night) {
        const n = fbm(u * 3, v * 3);
        const k = 16 + n * 16;
        const h = hash(x, y);
        r = gg = k; bb = k + 3;
        if (h > 0.985) { r = gg = bb = 70 + n * 60; }
        if (h > 0.997) { r = 170; gg = 140; bb = 80; }
      } else {
        const n = fbm(u, v);
        const vein = Math.pow(1 - Math.abs(Math.sin((u * 1.3 + v * 0.7 + n * 3.2) * Math.PI)), 14);
        const fine = Math.pow(1 - Math.abs(Math.sin((u * 3.1 - v * 1.9 + n * 5) * Math.PI)), 30) * 0.5;
        const k = Math.min(1, vein * 0.5 + fine);
        r = 238 - k * 60 - n * 10; gg = 236 - k * 52 - n * 10; bb = 232 - k * 36 - n * 6;
      }
      img.data[o] = r; img.data[o + 1] = gg; img.data[o + 2] = bb; img.data[o + 3] = 255;
    }
    sg.putImageData(img, 0, 0);
    g.imageSmoothingQuality = 'high';
    g.drawImage(small, 0, 0, W, H);
  }
  // Ink: the colour the cuts are filled with. Relief: black, blurred a little so the cuts have sloped walls.
  const ink = relief ? '#000' : night ? (() => {
    const gold = g.createLinearGradient(0, 120, 0, H - 120);
    gold.addColorStop(0, '#f6dc8e'); gold.addColorStop(0.5, '#d2a04a'); gold.addColorStop(1, '#f0cd78');
    return gold;
  })() : '#2b2724';
  if (relief) g.filter = 'blur(3px)';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  // A cut rule inside the edge, like a sign's border.
  g.strokeStyle = ink; g.lineWidth = 6;
  g.strokeRect(56, 56, W - 112, H - 112);
  const cut = (text: string, size: number, weight: number, y: number, spacing: number) => {
    g.font = `${weight} ${size}px ${CARVED}`;
    spaced(g, text, W / 2, spacing, (ch, cx) => {
      if (!relief) {
        // The lower lip of each cut catches the light; the fill sits a touch above it.
        g.fillStyle = night ? 'rgba(255,255,255,.08)' : 'rgba(255,255,255,.75)';
        g.fillText(ch, cx + 2, y + 3);
      }
      g.fillStyle = ink;
      g.fillText(ch, cx, y);
    });
  };
  cut('NAMMA BENGALURU', 92, 600, 210, 26);
  // The name is as large as the plaque allows, with the wide spacing of carved capitals.
  let size = 330;
  g.font = `700 ${size}px ${CARVED}`;
  const width = (sz: number) => { g.font = `700 ${sz}px ${CARVED}`; return [...'SILK BOARD'].reduce((a, ch) => a + g.measureText(ch).width, 0) + sz * 0.12 * 9; };
  while (width(size) > W - 260 && size > 120) size -= 6;
  cut('SILK BOARD', size, 700, 470, size * 0.12);
  // The area's pincode in the corner, as street signs carry a number.
  g.font = `600 44px ${CARVED}`;
  g.fillStyle = ink;
  spaced(g, '560 068', W - 250, 6, (ch, cx) => g.fillText(ch, cx, H - 118));
  g.filter = 'none';
  return cv;
}
