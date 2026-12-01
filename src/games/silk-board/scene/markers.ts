// The scene's markers for who owns what and where each token is: an owner plate on every owned
// space (an enamel tag in the owner's colour over the space's printed price, with their token's
// portrait and the rent a visit costs instead), and a pin floating over every token at the same size on
// screen at any zoom, the player to move marked in marigold with a ring on the ground.
//
// The scene owns this module: it passes the token holders in `setPlayers`, the board in
// `setPlates`, calls `arrange` while the printed labels turn (plates sit on their price lines),
// and `update` before every frame it draws.

import * as THREE from 'three';
import { FRAMES } from './layout';
import { labelArea } from './board-face';
import type { BoardLabels } from './labels';

/** The marigold that marks the player to move, on pins and on the ground. */
const ACTIVE = '#f0a422';
/** How far a pin floats above its token's middle, in pin heights (as `Sprite.center.y`, so negative). */
const LIFT = -0.32;
const at = new THREE.Vector3();
/** Pin diameters on screen, in CSS pixels: everyone, and the player to move. */
const PIN_PX = 30, ACTIVE_PX = 36;
/**
 * Depth offset for markers lying on the board: the face's relief puts its surface a little above
 * y = 0, so a flat layer must be pulled towards the camera to show over it.
 */
const LIFTED = { polygonOffset: true, polygonOffsetFactor: -3, polygonOffsetUnits: -3 } as const;

/** What one plate shows, for redrawing only when it changes. */
interface PlateLook { owner: number; mortgaged: boolean; rent: string }

/** An owner plate: its mesh and its artwork for the label's two layouts. */
interface Plate { mesh: THREE.Mesh; tall: THREE.CanvasTexture; wide: THREE.CanvasTexture }

/**
 * A plate's size in world units for a label `across` long along its text: nearly the label's
 * width, and deep enough for a portrait a phone can make out (the price line it covers is about
 * a sixth of a tall label's depth; the plate takes a little more, short of the name above).
 */
function plateSize(across: number, wide: boolean): [number, number] {
  return [across * (wide ? 0.9 : 0.92), wide ? 0.3 : 0.34];
}

/** Draws plate artwork into `tex`'s canvas: enamel in the owner's colour, their portrait, and the rent. */
function drawPlateFace(tex: THREE.CanvasTexture, look: PlateLook, colours: string[], img: HTMLImageElement) {
  const cv = tex.image as HTMLCanvasElement;
  const W = cv.width, H = cv.height, g = cv.getContext('2d')!;
  g.clearRect(0, 0, W, H);
  const fill = look.mortgaged ? '#77736c' : colours[look.owner];
  const edge = look.mortgaged ? '#4f4c47' : darker(fill);
  const r = H * 0.3;
  g.beginPath(); g.roundRect(4, 4, W - 8, H - 8, r);
  g.fillStyle = fill; g.fill();
  if (look.mortgaged) {
    g.save(); g.clip();
    g.strokeStyle = 'rgba(255,255,255,.4)'; g.lineWidth = 8;
    for (let x = -H; x < W; x += 22) { g.beginPath(); g.moveTo(x, H); g.lineTo(x + H, 0); g.stroke(); }
    g.restore();
  }
  g.beginPath(); g.roundRect(4, 4, W - 8, H - 8, r);
  g.lineWidth = 7; g.strokeStyle = edge; g.stroke();
  const m = H * 0.4;
  medal(g, img, 8 + m, H / 2, m, '#d7b25a', 5, look.mortgaged ? 0.55 : 1);
  const text = look.mortgaged ? 'Mortgaged' : look.rent;
  const left = 16 + m * 2, room = W - left - 12;
  g.fillStyle = '#fff';
  g.textAlign = 'center'; g.textBaseline = 'middle';
  let size = Math.round(H * 0.56);
  g.font = `800 ${size}px Manrope, system-ui, sans-serif`;
  while (size > 14 && g.measureText(text).width > room) { size -= 1; g.font = `800 ${size}px Manrope, system-ui, sans-serif`; }
  g.lineWidth = 5; g.strokeStyle = 'rgba(0,0,0,.3)'; g.lineJoin = 'round';
  g.strokeText(text, left + room / 2, H / 2 + 1);
  g.fillText(text, left + room / 2, H / 2 + 1);
  tex.needsUpdate = true;
}

/** A loaded portrait; drawing waits for `complete`. */
const portraits = new Map<string, HTMLImageElement>();
function portrait(url: string, loaded: () => void): HTMLImageElement {
  let img = portraits.get(url);
  if (!img) {
    img = new Image();
    img.decoding = 'async';
    img.src = url;
    portraits.set(url, img);
  }
  if (!img.complete) img.addEventListener('load', loaded, { once: true });
  return img;
}

/** A darker shade of CSS colour `hex`, for the enamel's edge. */
function darker(hex: string, by = 0.45): string {
  const c = new THREE.Color(hex).multiplyScalar(1 - by);
  return `#${c.getHexString()}`;
}

/** A canvas texture as the board's other printed textures are set up. */
function texture(cv: HTMLCanvasElement, anisotropy: number): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = anisotropy;
  return t;
}

/** Draws a round portrait medal centred at (x, y) with radius `r`: a cream disc with a `rim` ring. */
function medal(g: CanvasRenderingContext2D, img: HTMLImageElement, x: number, y: number, r: number, rim: string, rimWidth: number, alpha = 1) {
  g.save();
  g.beginPath(); g.arc(x, y, r, 0, Math.PI * 2);
  g.fillStyle = '#fff6e0'; g.fill();
  g.lineWidth = rimWidth; g.strokeStyle = rim; g.stroke();
  if (img.complete && img.naturalWidth) {
    g.globalAlpha = alpha;
    g.beginPath(); g.arc(x, y, r - rimWidth / 2, 0, Math.PI * 2); g.clip();
    // The pictures show the token on a round base with some margin; a little zoom fills the disc.
    const s = (r - rimWidth / 2) * 2.3;
    g.drawImage(img, x - s / 2, y - s / 2, s, s);
  }
  g.restore();
}

export class Markers {
  private plates: (Plate | null)[] = Array(40).fill(null);
  private looks: (PlateLook | null)[] = Array(40).fill(null);
  private colours: string[] = [];
  private urls: string[] = [];
  private pins: { sprite: THREE.Sprite; holder: THREE.Group; cv: HTMLCanvasElement; tex: THREE.CanvasTexture; active: boolean }[] = [];
  private ground: THREE.Mesh;
  private active = -1;
  /** The last board passed to `setPlates`, redrawn when a portrait finishes loading. */
  private last: { owner: ArrayLike<number>; mortgaged: ArrayLike<number>; rents: readonly string[] } | null = null;
  /** Whether pins show at all. */
  pinsOn = true;

  constructor(private scene: THREE.Scene, private anisotropy: number, private changed: () => void) {
    const ring = new THREE.RingGeometry(0.34, 0.42, 48).rotateX(-Math.PI / 2);
    this.ground = new THREE.Mesh(ring, new THREE.MeshBasicMaterial({ color: ACTIVE, transparent: true, opacity: 0.95, depthWrite: false, toneMapped: false }));
    this.ground.position.y = 0.004;
    this.ground.renderOrder = 2.5;
    this.ground.visible = false;
  }

  /**
   * One pin per token, attached to its holder so it follows every hop; `urls` are the players'
   * portraits and `colours` their CSS colours. `heights` are the tokens' heights in the
   * holder's units, where the pin is anchored.
   */
  setPlayers(holders: THREE.Group[], urls: string[], colours: string[], heights: number[]) {
    for (const p of this.pins) { p.sprite.removeFromParent(); p.tex.dispose(); (p.sprite.material as THREE.SpriteMaterial).dispose(); }
    this.ground.removeFromParent();
    this.urls = urls;
    this.colours = colours;
    this.pins = holders.map((holder, k) => {
      const cv = document.createElement('canvas');
      cv.width = 128; cv.height = 152;
      const tex = texture(cv, this.anisotropy);
      const sprite = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, sizeAttenuation: false, depthTest: false, depthWrite: false, toneMapped: false, transparent: true }));
      // Anchored at the token's middle, with the picture lifted a fixed share of its own height
      // above it: the lift stays the same on screen from any angle and at any zoom.
      sprite.center.set(0.5, LIFT);
      sprite.position.y = heights[k] * 0.5;
      sprite.renderOrder = 10;
      holder.add(sprite);
      const pin = { sprite, holder, cv, tex, active: false };
      this.drawPin(k, pin);
      return pin;
    });
    // Plates redraw with the new players' portraits.
    this.looks.fill(null);
    if (this.last) this.setPlates(this.last.owner, this.last.mortgaged, this.last.rents);
    this.setActive(this.active);
  }

  private drawPin(k: number, pin: Markers['pins'][number]) {
    const g = pin.cv.getContext('2d')!;
    const ring = pin.active ? ACTIVE : this.colours[k];
    g.clearRect(0, 0, 128, 152);
    // The pointer down to the token.
    g.fillStyle = ring;
    g.beginPath(); g.moveTo(44, 108); g.lineTo(64, 150); g.lineTo(84, 108); g.closePath(); g.fill();
    g.save();
    g.shadowColor = 'rgba(0,0,0,.45)'; g.shadowBlur = 8; g.shadowOffsetY = 3;
    g.beginPath(); g.arc(64, 62, 58, 0, Math.PI * 2); g.fillStyle = ring; g.fill();
    g.restore();
    const img = portrait(this.urls[k], () => { this.drawPin(k, pin); this.changed(); });
    medal(g, img, 64, 62, 50, darker(ring, 0.25), 3);
    pin.tex.needsUpdate = true;
  }

  /** Marks player `p` (-1 for nobody) as the one to move: a marigold pin, a little larger, and a ring on the ground. */
  setActive(p: number) {
    this.active = p;
    this.pins.forEach((pin, k) => {
      if (pin.active !== (k === p)) { pin.active = k === p; this.drawPin(k, pin); }
    });
    const pin = this.pins[p];
    if (pin) { pin.holder.add(this.ground); this.ground.visible = true; }
    else { this.ground.removeFromParent(); this.ground.visible = false; }
    this.changed();
  }

  /**
   * Before each frame: keeps every pin its size on screen whatever the zoom, and fans out the
   * pins of tokens on the same space side by side, smaller the bigger the crowd, so every
   * portrait stays in view. A fan near the screen's edge shifts inward, and a
   * pin near the top comes down over its token rather than leave the screen.
   */
  /** @param spaces - the space each player's token stands on (or is passing over). */
  update(camera: THREE.PerspectiveCamera, width: number, height: number, spaces: readonly number[]) {
    // A sprite that ignores distance is sized in view units at depth 1: projected, it spans
    // scale × P[1][1] × height / 2 pixels.
    const unit = 2 / (camera.projectionMatrix.elements[5] * height);
    const shown: { k: number; x: number; y: number }[] = [];
    this.pins.forEach((pin, k) => {
      const visible = this.pinsOn && pin.holder.visible;
      pin.sprite.visible = visible;
      if (!visible) return;
      const v = pin.sprite.getWorldPosition(at).project(camera);
      shown.push({ k, x: (v.x + 1) / 2 * width, y: (1 - v.y) / 2 * height });
    });
    // Crowds: the pins of tokens on the same space.
    const bySpace = new Map<number, typeof shown>();
    for (const s of shown) bySpace.set(spaces[s.k], [...(bySpace.get(spaces[s.k]) ?? []), s]);
    const crowds = [...bySpace.values()];
    for (const crowd of crowds) {
      const n = crowd.length;
      const base = n >= 5 ? 22 : n >= 3 ? 25 : n === 2 ? 27 : PIN_PX;
      crowd.sort((a, b) => a.x - b.x || a.k - b.k);
      const gap = base * 0.92;
      const cx = crowd.reduce((t, s) => t + s.x, 0) / n;
      // One row, over the middle of the crowd.
      const top = crowd.reduce((t, s) => t + s.y, 0) / n;
      // Keep the whole fan on screen.
      const half = ((n - 1) / 2) * gap + base / 2 + 4;
      const shift = Math.max(half - cx, Math.min(0, width - half - cx));
      crowd.forEach((s, j) => {
        const pin = this.pins[s.k];
        const px = s.k === this.active ? base + (ACTIVE_PX - PIN_PX) : base;
        const sc = (px * unit) / Math.max(0.01, pin.holder.scale.x);
        pin.sprite.scale.set(sc, sc * (152 / 128), 1);
        // Sprite.center is in the sprite's own widths: a larger x moves the picture left.
        const want = cx + shift + (j - (n - 1) / 2) * (n > 1 ? gap : 0);
        pin.sprite.center.x = 0.5 - (want - s.x) / px;
        const tall = px * (152 / 128);
        // Sprite.center.y is in its own heights from the bottom: a smaller y lifts the picture.
        pin.sprite.center.y = Math.min(0.5, Math.max(LIFT, -(top - 4 - tall) / tall)) - (s.y - top) / tall;
        // The fan's pins stand in screen order: one drawn later sits on top of its neighbour.
        pin.sprite.renderOrder = 10 + j * 0.01 + (s.k === this.active ? 0.5 : 0);
      });
    }
  }

  /**
   * Shows who owns what: a plate on every owned space, greyed and hatched when mortgaged.
   * @param rents - per space, the rent a visit costs as short text, shown on the plate.
   */
  setPlates(owner: ArrayLike<number>, mortgaged: ArrayLike<number>, rents: readonly string[]) {
    this.last = { owner, mortgaged, rents };
    for (let i = 0; i < 40; i++) {
      const o = owner[i];
      const look = o >= 0 ? { owner: o, mortgaged: !!mortgaged[i], rent: rents[i] ?? '' } : null;
      const was = this.looks[i];
      if (!look) { if (this.plates[i]) this.plates[i]!.mesh.visible = false; this.looks[i] = null; continue; }
      if (was && was.owner === look.owner && was.mortgaged === look.mortgaged && was.rent === look.rent) continue;
      this.looks[i] = look;
      this.drawPlate(i, look);
    }
    if (this.labels) this.arrange(this.labels);
    this.changed();
  }

  /** The labels the plates sit on, kept from the last `arrange`. */
  private labels: BoardLabels | null = null;

  /**
   * Lays every plate over its space's price line, the strip at the bottom of the label as it
   * reads now, so the name above stays in view; a plate hides while its label flips over.
   */
  arrange(labels: BoardLabels) {
    this.labels = labels;
    for (let i = 0; i < 40; i++) {
      const plate = this.plates[i];
      if (!plate || !this.looks[i]) continue;
      const l = labels.layout(i);
      plate.mesh.visible = !l.flipping;
      if (l.flipping) continue;
      const wide = l.w > l.h;
      const [pw, ph] = plateSize(l.w, wide);
      const mat = plate.mesh.material as THREE.MeshBasicMaterial;
      const map = wide ? plate.wide : plate.tall;
      if (mat.map !== map) { mat.map = map; mat.needsUpdate = true; }
      // The text's "down" is (−sin, cos) in the board's x–z plane (see BoardLabels.place).
      const down = l.h / 2 - ph / 2 - 0.02, c = Math.cos(l.angle), s = Math.sin(l.angle);
      plate.mesh.position.set(l.x - down * s, 0.0035, l.z + down * c);
      plate.mesh.rotation.y = -l.angle;
      plate.mesh.scale.set(pw, 1, ph);
    }
  }

  private plate(i: number): Plate {
    const have = this.plates[i];
    if (have) return have;
    const layout = (wide: boolean) => {
      const f = FRAMES[i];
      const a = labelArea(i);
      // Along the text: the space's width when the label reads along its depth (tall), else its depth.
      const across = f.nx === 0 ? (wide ? a.ez : a.ex) : (wide ? a.ex : a.ez);
      const [pw, ph] = plateSize(across, wide);
      const cv = document.createElement('canvas');
      cv.width = 256; cv.height = Math.round(256 * (ph / pw));
      return texture(cv, this.anisotropy);
    };
    const tall = layout(false), wide = layout(true);
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({
      map: tall, transparent: true, depthWrite: false, toneMapped: false, ...LIFTED,
    }));
    // Over the printed labels (order 1), under the highlight (2) and the active ring.
    mesh.renderOrder = 1.5;
    this.scene.add(mesh);
    return (this.plates[i] = { mesh, tall, wide });
  }

  private drawPlate(i: number, look: PlateLook) {
    const plate = this.plate(i);
    plate.mesh.visible = true;
    for (const tex of [plate.tall, plate.wide]) drawPlateFace(tex, look, this.colours, portrait(this.urls[look.owner], () => {
      if (this.looks[i] === look) { this.drawPlate(i, look); this.changed(); }
    }));
  }

  /** The lens: a shade over every space it leaves out, and a marigold frame on the chosen ones. */
  private lens: { shade: THREE.InstancedMesh; frame: THREE.InstancedMesh } | null = null;

  /**
   * Picks spaces out of the board: every space not in `lit` is shaded, and the `chosen` ones are
   * framed in marigold; `lit` null takes the lens away.
   */
  setLens(lit: readonly number[] | null, chosen: readonly number[]) {
    const lens = this.lens ??= this.makeLens();
    const on = new Set(lit ?? []), picked = new Set(chosen);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), v = new THREE.Vector3(), sc = new THREE.Vector3();
    let n = 0, k = 0;
    if (lit) for (let i = 0; i < 40; i++) {
      const f = FRAMES[i];
      m4.compose(v.set(f.x, 0.005, f.z), q, sc.set(f.sx, 1, f.sz));
      if (!on.has(i)) lens.shade.setMatrixAt(n++, m4);
      else if (picked.has(i)) lens.frame.setMatrixAt(k++, m4);
    }
    lens.shade.count = n;
    lens.frame.count = k;
    lens.shade.instanceMatrix.needsUpdate = lens.frame.instanceMatrix.needsUpdate = true;
    this.changed();
  }

  private makeLens() {
    const quad = new THREE.PlaneGeometry(1, 1).rotateX(-Math.PI / 2);
    const shade = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial({ color: 0x0b0806, transparent: true, opacity: 0.62, depthWrite: false, toneMapped: false, ...LIFTED }), 40);
    const cv = document.createElement('canvas');
    cv.width = cv.height = 128;
    const g = cv.getContext('2d')!;
    g.strokeStyle = ACTIVE; g.lineWidth = 12;
    g.beginPath(); g.roundRect(8, 8, 112, 112, 12); g.stroke();
    // A tick in the corner, as on the trade sheet's rows.
    g.fillStyle = ACTIVE; g.beginPath(); g.arc(98, 30, 20, 0, Math.PI * 2); g.fill();
    g.strokeStyle = '#fff'; g.lineWidth = 6; g.lineCap = 'round'; g.lineJoin = 'round';
    g.beginPath(); g.moveTo(88, 30); g.lineTo(96, 38); g.lineTo(109, 22); g.stroke();
    const frame = new THREE.InstancedMesh(quad, new THREE.MeshBasicMaterial({ map: texture(cv, this.anisotropy), transparent: true, depthWrite: false, toneMapped: false, ...LIFTED }), 40);
    // Above the plates (1.5), under the pins.
    shade.renderOrder = 1.6;
    frame.renderOrder = 1.7;
    for (const m of [shade, frame]) { m.count = 0; m.frustumCulled = false; this.scene.add(m); }
    return { shade, frame };
  }

  /** Every marker mesh, for a warm-up compile. */
  meshes(): THREE.Object3D[] {
    return [...this.plates.flatMap((p) => (p ? [p.mesh] : [])), ...this.pins.map((p) => p.sprite), this.ground];
  }
}
