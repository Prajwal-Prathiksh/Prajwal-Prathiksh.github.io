// What is printed on Silk Board's spaces (names, prices, icons), as tiles lying on the board
// above its painted face, all in one mesh and one draw call. Labels either stay as on a printed
// board (`fixed`: each side reads from outside) or turn to read upright from wherever the camera
// is (`face`). When they turn, each tile flips over like a split-flap sign, in a wave that sweeps
// away from the viewer, and swaps to its new orientation and layout while edge-on, where the
// swap cannot be seen.
//
// The scene owns this module: it gives the material its textures, calls `setView` with the
// camera's azimuth and `tick` every frame it draws.

import * as THREE from 'three';
import { ATLAS, labelArea, type Tile } from './board-face';
import { FRAMES } from './layout';

/** `fixed`: like a printed board. `face`: every label reads upright from the camera. */
export type LabelMode = 'fixed' | 'face';

/** Milliseconds one tile takes to flip over, and the delay per world unit of the wave. */
const FLIP_MS = 520;
const WAVE_MS = 38;
/** How far past a quarter turn the camera must go before labels turn to it (radians): no flicker at the boundary. */
const SLACK = 0.14;

interface Label {
  /** Centre and extents (along x and z) of the area the label covers. */
  cx: number; cz: number; ex: number; ez: number;
  corner: boolean;
  /** The angle shown, and the one it is turning to (radians; see `place`). */
  shown: number; target: number;
  /** When the current flip started (ms), and its wave delay; `start < 0` when not flipping. */
  start: number; delay: number;
  /** Whether the flip has passed edge-on and shows `target`. */
  swapped: boolean;
}

const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));

/** All 40 labels as one mesh; call `tick` each frame while `tick` reports movement. */
export class BoardLabels {
  readonly mesh: THREE.Mesh;
  readonly material: THREE.MeshStandardMaterial;
  private geo = new THREE.BufferGeometry();
  private pos = new Float32Array(40 * 4 * 3);
  private uv = new Float32Array(40 * 4 * 2);
  private col = new Float32Array(40 * 4 * 4).fill(1);
  private labels: Label[];
  private mode: LabelMode;
  /** In `face` mode: the quarter turn (multiple of π/2) the labels face, from the camera azimuth. */
  private quarter = 0;
  private flipping = false;

  constructor(mode: LabelMode, az: number) {
    this.mode = mode;
    this.quarter = Math.round(az / (Math.PI / 2)) * (Math.PI / 2);
    this.labels = FRAMES.map((f, i) => {
      const a = labelArea(i);
      const angle = this.angleFor(i);
      return { cx: a.x, cz: a.z, ex: a.ex, ez: a.ez, corner: f.corner, shown: angle, target: angle, start: -1, delay: 0, swapped: false };
    });
    const index: number[] = [];
    for (let k = 0; k < 40; k++) { const o = k * 4; index.push(o, o + 2, o + 1, o + 1, o + 2, o + 3); }
    this.geo.setIndex(index);
    this.geo.setAttribute('position', new THREE.BufferAttribute(this.pos, 3).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('uv', new THREE.BufferAttribute(this.uv, 2).setUsage(THREE.DynamicDrawUsage));
    this.geo.setAttribute('color', new THREE.BufferAttribute(this.col, 4).setUsage(THREE.DynamicDrawUsage));
    const normals = new Float32Array(40 * 4 * 3);
    for (let k = 1; k < normals.length; k += 3) normals[k] = 1;
    this.geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
    // Most of each tile is empty paper; alphaTest discards those fragments before any lighting
    // is computed, which halves the layer's cost on large screens, while text edges keep their
    // smooth (blended) alpha.
    this.material = new THREE.MeshStandardMaterial({
      transparent: true, alphaTest: 0.004, depthWrite: false, vertexColors: true, side: THREE.DoubleSide,
      polygonOffset: true, polygonOffsetFactor: -1, polygonOffsetUnits: -1,
    });
    this.mesh = new THREE.Mesh(this.geo, this.material);
    this.mesh.receiveShadow = true;
    this.mesh.renderOrder = 1;
    // The labels never leave the board, so the bounds are fixed and culling never drops them.
    this.geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 8);
    for (let i = 0; i < 40; i++) this.place(i, this.labels[i].shown, 0, 1);
    this.commit();
  }

  /**
   * The angle a label is drawn at: the canvas rotation of its text, so 0 reads from the board's
   * +z side. Fixed labels read from outside their own side; facing labels read from the camera.
   */
  private angleFor(i: number): number {
    return this.mode === 'fixed' ? FRAMES[i].rot : wrap(-this.quarter);
  }

  /** Switches between fixed and facing labels; they flip over to the new way. */
  setMode(mode: LabelMode, az: number, now: number) {
    if (mode === this.mode) return;
    this.mode = mode;
    this.quarter = Math.round(az / (Math.PI / 2)) * (Math.PI / 2);
    this.retarget(az, now);
  }

  /** Follows the camera: in `face` mode, labels turn once it has gone a quarter turn (and a little more) round. */
  setView(az: number, now: number) {
    if (this.mode !== 'face') return;
    if (Math.abs(wrap(az - this.quarter)) < Math.PI / 4 + SLACK) return;
    this.quarter = Math.round(az / (Math.PI / 2)) * (Math.PI / 2);
    this.retarget(az, now);
  }

  /** Gives every label its new angle and starts the flips that need one, nearest the camera first. */
  private retarget(az: number, now: number) {
    const sx = Math.sin(az), sz = Math.cos(az);
    this.labels.forEach((l, i) => {
      l.target = this.angleFor(i);
      if (Math.abs(wrap(l.target - l.shown)) < 1e-3 && l.start < 0) return;
      // A tile already past edge-on starts over; one still turning away just takes the new target.
      if (l.start < 0 || l.swapped) {
        l.start = now;
        l.swapped = false;
        l.delay = (5.5 - (l.cx * sx + l.cz * sz)) * WAVE_MS;
      }
    });
    this.flipping = true;
  }

  /** Advances the flips; returns true while any tile is still moving. */
  tick(now: number): boolean {
    if (!this.flipping) return false;
    let moving = false;
    this.labels.forEach((l, i) => {
      if (l.start < 0) return;
      const t = (now - l.start - l.delay) / FLIP_MS;
      moving = true;
      if (t <= 0) return;
      if (t >= 1) {
        l.shown = l.target;
        l.start = -1;
        this.place(i, l.shown, 0, 1);
        return;
      }
      if (t < 0.5) {
        // Turning away: tilts up to edge-on, speeding up, lifting off the board.
        const k = t / 0.5;
        this.place(i, l.shown, (k * k) * Math.PI / 2, 1 - k * k * 0.9, 0.07 * Math.sin(Math.PI * t));
      } else {
        if (!l.swapped) { l.swapped = true; l.shown = l.target; }
        // Turning back: the new side comes down from edge-on and settles with a small overshoot.
        const k = (t - 0.5) / 0.5;
        const settle = 1 - Math.pow(1 - k, 3) * Math.cos(k * Math.PI * 0.5);
        const phi = -(1 - settle) * Math.PI / 2 + Math.sin(k * Math.PI) * 0.06;
        this.place(i, l.shown, phi, Math.min(1, 0.1 + k * 1.6), 0.07 * Math.sin(Math.PI * t));
      }
    });
    this.commit();
    this.flipping = moving;
    return moving;
  }

  /**
   * Where label `i` lies now: its centre, the angle its text reads at (see `angleFor`), its size
   * along the text (`w`) and down it (`h`), and whether it is in the middle of a flip.
   */
  layout(i: number): { x: number; z: number; angle: number; w: number; h: number; flipping: boolean } {
    const l = this.labels[i];
    const c = Math.abs(Math.cos(l.shown)), s = Math.abs(Math.sin(l.shown));
    const w = l.corner ? l.ex : c * l.ex + s * l.ez, h = l.corner ? l.ez : s * l.ex + c * l.ez;
    return { x: l.cx, z: l.cz, angle: l.shown, w, h, flipping: l.start >= 0 };
  }

  /** Whether any label is turning. */
  get moving(): boolean { return this.flipping; }

  /**
   * Writes label `i`'s quad: drawn at `angle`, tilted by `phi` about its text's horizontal axis
   * (0 lies flat), with opacity `alpha` and raised by `lift`. The tile is the tall or the wide
   * layout, whichever matches the space's shape in that orientation.
   */
  private place(i: number, angle: number, phi: number, alpha: number, lift = 0) {
    const l = this.labels[i];
    const c = Math.cos(angle), s = Math.sin(angle);
    let w: number, h: number, tile: Tile;
    if (l.corner) { w = l.ex; h = l.ez; tile = ATLAS.tiles[i].tall; }
    else {
      w = Math.abs(c) * l.ex + Math.abs(s) * l.ez;
      h = Math.abs(s) * l.ex + Math.abs(c) * l.ez;
      tile = w > h ? ATLAS.tiles[i].wide : ATLAS.tiles[i].tall;
    }
    const cp = Math.cos(phi), sp = Math.sin(phi);
    const W = ATLAS.width, H = ATLAS.height;
    const u0 = tile.x / W, u1 = (tile.x + tile.w) / W, v0 = 1 - tile.y / H, v1 = 1 - (tile.y + tile.h) / H;
    // Corners in reading order: top left, top right, bottom left, bottom right. Written without
    // temporary arrays: during a flip this runs for every tile on every frame.
    for (let k = 0; k < 4; k++) {
      const u = k & 1 ? w / 2 : -w / 2, v = k & 2 ? h / 2 : -h / 2;
      const vv = v * cp, n = i * 4 + k, o = n * 3, t = n * 2;
      this.pos[o] = l.cx + u * c - vv * s;
      this.pos[o + 1] = 0.003 + lift - v * sp;
      this.pos[o + 2] = l.cz + u * s + vv * c;
      this.uv[t] = k & 1 ? u1 : u0;
      this.uv[t + 1] = k & 2 ? v1 : v0;
      this.col[n * 4 + 3] = alpha;
    }
  }

  private commit() {
    this.geo.attributes.position.needsUpdate = true;
    this.geo.attributes.uv.needsUpdate = true;
    this.geo.attributes.color.needsUpdate = true;
  }
}
