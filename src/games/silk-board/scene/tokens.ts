// Silk Board's six player tokens as die-cast metal and enamel miniatures: an auto-rickshaw, a
// 1990s commuter motorcycle, a small boxy hatchback, an MPV, a luxury sedan and a city bus, each
// standing on the same polished brass base with an enamel ring in the player's colour.
// Used by the 3D table (scene.ts). Each vehicle's geometry is modelled once, merged into one mesh
// per finish (paint, metallic paint, metal, satin, glass, lamp) and cached; every token returned
// shares those geometries and the module's materials, so only the ring material differs per player.
//
// Car bodies are lofts: a superellipse cross-section swept along the length, whose bottom, top and
// half-width follow traced side and plan profiles. Windows, pillars, trim and lamps are thin
// patches laid on those surfaces, so they follow the body's curvature.

import * as THREE from 'three';
import { RoundedBoxGeometry } from 'three/addons/geometries/RoundedBoxGeometry.js';
import { mergeGeometries, toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';

/** The six token designs, by the vehicle they show. */
export type TokenId = 'auto' | 'bike' | '800' | 'mpv' | 'sedan' | 'bus';

/** A surface finish; each is one shared material and one merged mesh per token. */
type Finish = 'paint' | 'flake' | 'metal' | 'satin' | 'glass' | 'lamp';

/** Height of the base's top face: vehicles stand on it. */
const Y0 = 0.05;
const DEG = Math.PI / 180;

// ---------------------------------------------------------------------------------- materials

let materials: Record<Finish, THREE.Material> | null = null;
const ringMaterials = new Map<string, THREE.MeshPhysicalMaterial>();

/** The shared materials, created on first use. Colours come from each part's vertex colours. */
function finishes(): Record<Finish, THREE.Material> {
  if (materials) return materials;
  const lamp = new THREE.MeshStandardMaterial({
    vertexColors: true, roughness: 0.18, metalness: 0, emissive: 0xffffff, emissiveIntensity: 0.32,
  });
  // Lamp lenses glow in their own colour: amber and red lenses would turn pink under a white
  // emissive, so the emissive term is tinted by the vertex colour.
  lamp.onBeforeCompile = (shader) => {
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <emissivemap_fragment>',
      '#include <emissivemap_fragment>\n#ifdef USE_COLOR\n\ttotalEmissiveRadiance *= vColor.rgb;\n#endif',
    );
  };
  lamp.customProgramCacheKey = () => 'silk-board-token-lamp';
  materials = {
    paint: new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.12, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03,
    }),
    flake: new THREE.MeshPhysicalMaterial({
      vertexColors: true, roughness: 0.36, metalness: 0.75, clearcoat: 1, clearcoatRoughness: 0.05,
    }),
    metal: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.16, metalness: 1, envMapIntensity: 1.15 }),
    satin: new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.58, metalness: 0 }),
    glass: new THREE.MeshPhysicalMaterial({
      color: 0x111a22, roughness: 0.04, metalness: 0, transparent: true, opacity: 0.46,
      depthWrite: false, envMapIntensity: 1.6, specularIntensity: 1,
    }),
    lamp,
  };
  return materials;
}

/** The enamel ring material for one player colour, cached by colour. */
function ringMaterial(colour: string): THREE.MeshPhysicalMaterial {
  let m = ringMaterials.get(colour);
  if (!m) {
    m = new THREE.MeshPhysicalMaterial({ color: colour, roughness: 0.32, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.06, envMapIntensity: 0.45 });
    ringMaterials.set(colour, m);
  }
  return m;
}

// Shared colours (sRGB); vertex colours are converted to the linear working space when stored.
const CHROME = '#ecebe7';
const BRASS = '#d8a94e';
const GOLD = '#f0bd4c';
const SILVER = '#c9cbce';
const ALU = '#b8b5ae';
const TYRE = '#1b1a19';
const BLACK = '#161718';
const SEAT = '#2c2e31';
const SLOT = '#08090a';
const LAMP = '#fff4dc';
const AMBER = '#ff8c1a';
const RED = '#c8121b';

// ---------------------------------------------------------------------------------- helpers

/** A transform from a position, Euler rotation (radians, XYZ order) and scale. */
function M(x = 0, y = 0, z = 0, rx = 0, ry = 0, rz = 0, sx = 1, sy = 1, sz = 1): THREE.Matrix4 {
  return new THREE.Matrix4().compose(
    new THREE.Vector3(x, y, z),
    new THREE.Quaternion().setFromEuler(new THREE.Euler(rx, ry, rz)),
    new THREE.Vector3(sx, sy, sz),
  );
}

const lerp = (a: number, b: number, t: number) => a + (b - a) * t;
const clamp = (v: number, a: number, b: number) => Math.min(b, Math.max(a, v));
/** `|v|^e` with the sign of `v`: the superellipse's squareness term. */
const spow = (v: number, e: number) => Math.sign(v) * Math.abs(v) ** e;

type Fn = (x: number) => number;

/**
 * A smooth curve through `[x, y]` points sorted by x (monotone cubic, so it never overshoots
 * between points: a flat run stays flat and a step stays a clean step). Constant beyond the ends.
 */
function curve(pts: [number, number][]): Fn {
  const n = pts.length;
  const xs = pts.map((p) => p[0]), ys = pts.map((p) => p[1]);
  const d: number[] = [], m: number[] = new Array(n).fill(0);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  if (n > 1) { m[0] = d[0]; m[n - 1] = d[n - 2]; }
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = 0; m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h, t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

/** A polygon corner: `[x, y]`, or `[x, y, r]` to round the corner with radius r. */
type Pt = [number, number, number?];

/** The outline of a polygon with rounded corners, sampled into points (`seg` per rounded corner). */
function outline(pts: Pt[], seg = 4): THREE.Vector2[] {
  const out: THREE.Vector2[] = [];
  const n = pts.length;
  const push = (x: number, y: number) => {
    const last = out[out.length - 1];
    if (!last || Math.abs(last.x - x) > 1e-7 || Math.abs(last.y - y) > 1e-7) out.push(new THREE.Vector2(x, y));
  };
  for (let i = 0; i < n; i++) {
    const [x, y, r = 0] = pts[i];
    if (!r) { push(x, y); continue; }
    const [px, py] = pts[(i + n - 1) % n], [nx, ny] = pts[(i + 1) % n];
    const d1 = Math.hypot(px - x, py - y), d2 = Math.hypot(nx - x, ny - y);
    const t1 = Math.min(r, d1 / 2) / d1, t2 = Math.min(r, d2 / 2) / d2;
    const ax = x + (px - x) * t1, ay = y + (py - y) * t1, bx = x + (nx - x) * t2, by = y + (ny - y) * t2;
    push(ax, ay);
    for (let k = 1; k <= seg; k++) {
      const t = k / seg, u = 1 - t;
      push(u * u * ax + 2 * u * t * x + t * t * bx, u * u * ay + 2 * u * t * y + t * t * by);
    }
  }
  const f = out[0], l = out[out.length - 1];
  if (out.length > 1 && Math.abs(f.x - l.x) < 1e-7 && Math.abs(f.y - l.y) < 1e-7) out.pop();
  return out;
}

/**
 * A polygon extruded along Z and centred on z = 0, its edges rounded by a bevel that stays inside
 * the outline (so the outline is the part's true silhouette). Smooth-shaded except at sharp corners.
 * @param depth - total thickness along Z, bevels included.
 * @param bevel - bevel radius; 0 for square edges.
 */
function slab(pts: Pt[], depth: number, bevel = 0, holes: Pt[][] = [], seg = 4, bevelSeg = 2): THREE.BufferGeometry {
  const shape = new THREE.Shape(outline(pts, seg));
  for (const h of holes) shape.holes.push(new THREE.Path(outline(h, seg)));
  const bt = Math.min(bevel, depth / 2 - 1e-5);
  const geo = new THREE.ExtrudeGeometry(shape, {
    depth: Math.max(depth - 2 * bt, 1e-5), steps: 1, curveSegments: 1,
    bevelEnabled: bevel > 0, bevelThickness: bt, bevelSize: bevel, bevelOffset: -bevel, bevelSegments: bevelSeg,
  });
  geo.translate(0, 0, -depth / 2 + (bevel > 0 ? bt : 0));
  return toCreasedNormals(geo, 0.9);
}

/** `slab` turned to extrude along X: the shape is drawn as (z, y), seen from the front. */
function frontSlab(pts: Pt[], depth: number, bevel = 0, holes: Pt[][] = [], seg = 4): THREE.BufferGeometry {
  return slab(pts, depth, bevel, holes, seg).rotateY(Math.PI / 2);
}

/** `slab` turned to extrude upwards: the shape is drawn as (x, z), seen from above. */
function planSlab(pts: Pt[], height: number, bevel = 0, seg = 4): THREE.BufferGeometry {
  return slab(pts.map(([x, z, r]) => [x, -z, r] as Pt), height, bevel, [], seg).rotateX(-Math.PI / 2);
}

/** A surface of revolution about Y from `[radius, y]` points; ordered outward along the bottom, up the side and inward along the top so it faces out. */
function lathe(pts: [number, number][], segs = 24): THREE.BufferGeometry {
  return new THREE.LatheGeometry(pts.map(([r, y]) => new THREE.Vector2(Math.max(r, 1e-4), y)), segs);
}

/** A lathe turned so its axis runs along +Z (its +y side faces +Z). */
const latheZ = (pts: [number, number][], segs = 24) => lathe(pts, segs).rotateX(Math.PI / 2);
/** A lathe about Y, named for symmetry with `latheX` and `latheZ`. */
const latheY = lathe;
/** A lathe turned so its axis runs along +X (its +y side faces +X). */
const latheX = (pts: [number, number][], segs = 24) => lathe(pts, segs).rotateZ(-Math.PI / 2);

const rbox = (w: number, h: number, d: number, r: number, segs = 1) =>
  new RoundedBoxGeometry(w, h, d, segs, Math.min(r, w / 2 - 1e-4, h / 2 - 1e-4, d / 2 - 1e-4));
const box = (w: number, h: number, d: number) => new THREE.BoxGeometry(w, h, d);

const V = (x: number, y: number, z: number) => new THREE.Vector3(x, y, z);

/** A cylinder of radius r from a to b. */
function rod(a: THREE.Vector3, b: THREE.Vector3, r: number, segs = 8, r2 = r, open = false): THREE.BufferGeometry {
  const dir = b.clone().sub(a);
  const geo = new THREE.CylinderGeometry(r2, r, dir.length(), segs, 1, open);
  const q = new THREE.Quaternion().setFromUnitVectors(V(0, 1, 0), dir.clone().normalize());
  return geo.applyMatrix4(new THREE.Matrix4().compose(a.clone().add(b).multiplyScalar(0.5), q, V(1, 1, 1)));
}

/** A tube of radius r along a smooth curve through the points. */
function tube(points: THREE.Vector3[], r: number, radial = 6, perPoint = 3, closed = false): THREE.BufferGeometry {
  const c = new THREE.CatmullRomCurve3(points, closed, 'catmullrom', 0.3);
  return new THREE.TubeGeometry(c, Math.max(2, points.length * perPoint), r, radial, closed);
}

/** Points along a polygon with rounded corners, in the plane z = `z`. */
function path3(pts: Pt[], z: number | ((x: number, y: number) => number), seg = 3): THREE.Vector3[] {
  // `outline` treats the polygon as closed; an open path is traced by dropping the closing edge.
  const pts2 = outline([...pts, ...pts.slice(1, -1).reverse().map(([x, y]) => [x, y] as Pt)], seg);
  const end = pts[pts.length - 1];
  const k = pts2.findIndex((p) => Math.abs(p.x - end[0]) < 1e-7 && Math.abs(p.y - end[1]) < 1e-7);
  return pts2.slice(0, k + 1).map((p) => V(p.x, p.y, typeof z === 'number' ? z : z(p.x, p.y)));
}

// ---------------------------------------------------------------------------------- kit

/** Collects a token's parts by finish, each with a vertex colour, and merges them per finish. */
class Kit {
  readonly parts = new Map<Finish, THREE.BufferGeometry[]>();

  /** Adds a part; the geometry is consumed (transformed in place, attributes reduced to position, normal and colour). */
  add(finish: Finish, geo: THREE.BufferGeometry, colour: THREE.ColorRepresentation, at?: THREE.Matrix4): void {
    let g = geo.index ? geo.toNonIndexed() : geo;
    if (at) g.applyMatrix4(at);
    for (const name of Object.keys(g.attributes)) if (name !== 'position' && name !== 'normal') g.deleteAttribute(name);
    if (!g.attributes.normal) g = toCreasedNormals(g, 0.9);
    g.clearGroups();
    const c = new THREE.Color(colour), n = g.attributes.position.count, a = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { a[i * 3] = c.r; a[i * 3 + 1] = c.g; a[i * 3 + 2] = c.b; }
    g.setAttribute('color', new THREE.BufferAttribute(a, 3));
    let list = this.parts.get(finish);
    if (!list) this.parts.set(finish, (list = []));
    list.push(g);
  }

  /** Moves every part so the parts' bounding box is centred on x = 0, z = 0. */
  centre(): void {
    const box = new THREE.Box3(), b = new THREE.Box3();
    for (const list of this.parts.values()) for (const g of list) { g.computeBoundingBox(); box.union(g.boundingBox ?? b); }
    const cx = (box.min.x + box.max.x) / 2, cz = (box.min.z + box.max.z) / 2;
    for (const list of this.parts.values()) for (const g of list) g.translate(-cx, 0, -cz);
  }

  merged(): [Finish, THREE.BufferGeometry][] {
    const out: [Finish, THREE.BufferGeometry][] = [];
    for (const [finish, list] of this.parts) {
      const g = mergeGeometries(list, false);
      if (!g) throw new Error(`tokens: could not merge the ${finish} parts`);
      g.computeBoundingSphere();
      out.push([finish, g]);
    }
    return out;
  }
}

// ---------------------------------------------------------------------------------- loft

/** A wheel arch: below this circle (in side view) the body is cut away across its width. */
interface Arch { x: number; y: number; r: number }

interface LoftSpec {
  /** Rear and front ends along X. */
  x0: number; x1: number;
  /** Section bottom, top and half-width along the length. */
  bottom: Fn; top: Fn; half: Fn;
  /** Superellipse exponent: 2 is an ellipse, higher is boxier with tighter shoulders. */
  p?: number;
  /** Fraction of the half-width lost from the section's bottom to its top (curving in, as a cabin does). */
  tumble?: number;
  /** Radii rounding the rear and front ends in every direction. */
  round?: [number, number];
  arches?: Arch[];
  /** Extra stations, where the profiles change sharply. */
  breaks?: number[];
  /** Station spacing along X and points around each section. */
  step?: number; segs?: number;
}

/**
 * A body swept along X: at each x a superellipse section between `bottom` and `top`, `half`
 * wide either side of z = 0. Points on it are addressed by x and an angle θ around the section
 * (0 at +Z, 90° at the top, 180° at -Z).
 */
class Loft {
  private readonly p: number;
  private readonly tumble: number;
  private readonly thetas: number[];

  constructor(readonly s: LoftSpec) {
    this.p = s.p ?? 4;
    this.tumble = s.tumble ?? 0;
    // Perimeter samples halfway between even angles and even arc length on a typical section, so
    // flat sides and tight shoulders both get enough points.
    const segs = s.segs ?? 24, sec = this.section((s.x0 + s.x1) / 2), e = 2 / this.p;
    const N = 720, acc = [0];
    let prev = V(sec.hw, 0, 0);
    for (let i = 1; i <= N; i++) {
      const t = (i / N) * Math.PI * 2;
      const q = V(sec.hw * spow(Math.cos(t), e), ((sec.yt - sec.yb) / 2) * spow(Math.sin(t), e), 0);
      acc.push(acc[i - 1] + q.distanceTo(prev));
      prev = q;
    }
    this.thetas = [];
    for (let j = 0, i = 0; j < segs; j++) {
      const target = (acc[N] * j) / segs;
      while (acc[i + 1] < target) i++;
      const byLength = ((i + (target - acc[i]) / Math.max(acc[i + 1] - acc[i], 1e-9)) / N) * Math.PI * 2;
      this.thetas.push((byLength + (j / segs) * Math.PI * 2) / 2);
    }
  }

  /** The section at x after end rounding. */
  section(x: number): { yb: number; yt: number; hw: number } {
    const s = this.s;
    let yb = s.bottom(x), yt = s.top(x), hw = s.half(x), d = 0;
    const [r0, r1] = s.round ?? [0, 0];
    if (r1 > 0 && x > s.x1 - r1) { const u = Math.min(x - (s.x1 - r1), r1); d = r1 - Math.sqrt(r1 * r1 - u * u); }
    if (r0 > 0 && x < s.x0 + r0) { const u = Math.min(s.x0 + r0 - x, r0); d = Math.max(d, r0 - Math.sqrt(r0 * r0 - u * u)); }
    yb += d; yt -= d; hw -= d;
    if (yt < yb) yt = yb = (yt + yb) / 2;
    return { yb, yt, hw: Math.max(hw, 0) };
  }

  point(x: number, th: number, out = new THREE.Vector3()): THREE.Vector3 {
    const { yb, yt, hw } = this.section(x), e = 2 / this.p;
    let y = (yb + yt) / 2 + ((yt - yb) / 2) * spow(Math.sin(th), e);
    const t = yt > yb ? (y - yb) / (yt - yb) : 0;
    const z = hw * (1 - this.tumble * t * t) * spow(Math.cos(th), e);
    for (const a of this.s.arches ?? []) {
      const dx = x - a.x;
      if (Math.abs(dx) < a.r) y = Math.max(y, a.y + Math.sqrt(a.r * a.r - dx * dx));
    }
    return out.set(x, y, z);
  }

  /** The outward surface normal at (x, θ). */
  normal(x: number, th: number): THREE.Vector3 {
    const ex = 2e-4, et = 2e-3;
    const dx = this.point(x + ex, th).sub(this.point(x - ex, th));
    const dt = this.point(x, th + et).sub(this.point(x, th - et));
    const n = dx.cross(dt);
    if (n.lengthSq() < 1e-14) return V(x > (this.s.x0 + this.s.x1) / 2 ? 1 : -1, 0, 0);
    return n.normalize();
  }

  /** The angle θ of the point at height y on the +Z (side 1) or -Z (side -1) flank at x. */
  thetaAt(x: number, y: number, side: number): number {
    const { yb, yt } = this.section(x), hh = Math.max((yt - yb) / 2, 1e-6);
    const th = Math.asin(clamp(spow(clamp((y - (yb + yt) / 2) / hh, -1, 1), this.p / 2), -1, 1));
    return side > 0 ? th : Math.PI - th;
  }

  private stations(): number[] {
    const s = this.s, step = s.step ?? 0.016, xs: number[] = [];
    const n = Math.max(2, Math.ceil((s.x1 - s.x0) / step));
    for (let k = 0; k <= n; k++) xs.push(lerp(s.x0, s.x1, k / n));
    const [r0, r1] = s.round ?? [0, 0];
    for (let k = 0; k < 6; k++) {
      const f = Math.sin((k / 6) * Math.PI / 2);
      if (r1 > 0) xs.push(s.x1 - r1 + r1 * f);
      if (r0 > 0) xs.push(s.x0 + r0 - r0 * f);
    }
    for (const a of s.arches ?? []) for (const f of [-1.002, -0.998, -0.72, -0.36, 0, 0.36, 0.72, 0.998, 1.002]) xs.push(a.x + a.r * f);
    for (const b of s.breaks ?? []) xs.push(b);
    const sorted = xs.filter((x) => x >= s.x0 - 1e-9 && x <= s.x1 + 1e-9).sort((a, b) => a - b);
    return sorted.filter((x, i) => i === 0 || x - sorted[i - 1] > 5e-5);
  }

  /**
   * The swept surface with its end caps, smooth-shaded.
   * @param inset - how far to pull the surface in along its normal: glass is inset so the painted
   * skins laid over it (whose coarser grids sag between their points) always stay outside it.
   */
  mesh(inset = 0): THREE.BufferGeometry {
    const xs = this.stations(), segs = this.thetas.length, pos: number[] = [], idx: number[] = [];
    const p = new THREE.Vector3();
    for (const x of xs) for (const th of this.thetas) {
      this.point(x, th, p);
      if (inset) p.addScaledVector(this.normal(x, th), -inset);
      pos.push(p.x, p.y, p.z);
    }
    for (let i = 0; i < xs.length - 1; i++) for (let j = 0; j < segs; j++) {
      const a = i * segs + j, b = (i + 1) * segs + j, c = (i + 1) * segs + ((j + 1) % segs), d = i * segs + ((j + 1) % segs);
      idx.push(a, b, c, a, c, d);
    }
    const side = new THREE.BufferGeometry();
    side.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    side.setIndex(idx);
    // Creased rather than fully smoothed: the walls at wheel-arch edges stay crisp instead of
    // bending the shading of the panels beside them.
    const parts = [toCreasedNormals(side, 0.75)];
    for (const [i, dir] of [[0, -1], [xs.length - 1, 1]] as const) {
      const sec = this.section(xs[i]);
      if (sec.hw < 1e-4 || sec.yt - sec.yb < 1e-4) continue;
      const ring = this.thetas.map((th) => this.point(xs[i], th));
      const c = ring.reduce((s, q) => s.add(q), V(0, 0, 0)).multiplyScalar(1 / segs);
      const cp: number[] = [], cn: number[] = [];
      for (let j = 0; j < segs; j++) {
        const a = ring[j], b = ring[(j + 1) % segs];
        const [u, v] = dir > 0 ? [b, a] : [a, b];
        cp.push(c.x, c.y, c.z, u.x, u.y, u.z, v.x, v.y, v.z);
        for (let k = 0; k < 3; k++) cn.push(dir, 0, 0);
      }
      const cap = new THREE.BufferGeometry();
      cap.setAttribute('position', new THREE.Float32BufferAttribute(cp, 3));
      cap.setAttribute('normal', new THREE.Float32BufferAttribute(cn, 3));
      parts.push(cap);
    }
    return mergeGeometries(parts, false)!;
  }

  /**
   * A thin skin laid on the surface over a region, lifted `lift` along the normal: windows,
   * pillars, trim and lamps. `map` takes (u, v) in [0, 1]² to (x, θ). With `both`, the skin also
   * has a back face, for parts seen from inside through the glass.
   */
  patch(map: (u: number, v: number) => [number, number], nu: number, nv: number, lift: number, both = false): THREE.BufferGeometry {
    const P: THREE.Vector3[] = [], N: THREE.Vector3[] = [];
    for (let i = 0; i <= nu; i++) for (let j = 0; j <= nv; j++) {
      const [x, th] = map(i / nu, j / nv), n = this.normal(x, th);
      P.push(this.point(x, th).addScaledVector(n, lift));
      N.push(n);
    }
    const at = (i: number, j: number) => i * (nv + 1) + j;
    const tris: number[] = [];
    for (let i = 0; i < nu; i++) for (let j = 0; j < nv; j++) tris.push(at(i, j), at(i + 1, j), at(i + 1, j + 1), at(i, j), at(i + 1, j + 1), at(i, j + 1));
    // Orient by the surface normal: the (u, v) map may run either way round.
    let score = 0;
    for (let t = 0; t < tris.length; t += 3) {
      const a = P[tris[t]], b = P[tris[t + 1]], c = P[tris[t + 2]];
      score += b.clone().sub(a).cross(c.clone().sub(a)).dot(N[tris[t]]);
    }
    if (score < 0) for (let t = 0; t < tris.length; t += 3) { const s = tris[t + 1]; tris[t + 1] = tris[t + 2]; tris[t + 2] = s; }
    const pos: number[] = [], nor: number[] = [];
    for (const k of tris) { pos.push(P[k].x, P[k].y, P[k].z); nor.push(N[k].x, N[k].y, N[k].z); }
    if (both) for (let t = tris.length - 3; t >= 0; t -= 3) for (const k of [tris[t], tris[t + 2], tris[t + 1]]) {
      pos.push(P[k].x, P[k].y, P[k].z); nor.push(-N[k].x, -N[k].y, -N[k].z);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    return g;
  }

  /** A patch over x ∈ [xa, xb] and θ ∈ [ta, tb] (degrees). */
  rect(xa: number, xb: number, ta: number, tb: number, nu: number, nv: number, lift: number, both = false): THREE.BufferGeometry {
    return this.patch((u, v) => [lerp(xa, xb, u), lerp(ta, tb, v) * DEG], nu, nv, lift, both);
  }

  /** A patch on one flank over x ∈ [xa, xb] and heights y ∈ [ya, yb] (side 1 is +Z). */
  flank(side: number, xa: number, xb: number, ya: number, yb: number, nu: number, nv: number, lift: number, both = false): THREE.BufferGeometry {
    return this.patch((u, v) => { const x = lerp(xa, xb, u); return [x, this.thetaAt(x, lerp(ya, yb, v), side)]; }, nu, nv, lift, both);
  }

  /** Whether a point is inside the body (end rounding and tumblehome included, arches ignored). */
  inside(x: number, y: number, z: number): boolean {
    const { yb, yt, hw } = this.section(x);
    if (hw <= 0 || yt <= yb) return false;
    const t = (y - yb) / (yt - yb), w = hw * (1 - this.tumble * t * t);
    return Math.abs(z / w) ** this.p + Math.abs((y - (yb + yt) / 2) / ((yt - yb) / 2)) ** this.p <= 1;
  }

  /** Where a line along X at (y, z) leaves the body through its front (dir 1) or rear (dir -1) end. */
  endX(y: number, z: number, dir: number): number {
    let lo = (this.s.x0 + this.s.x1) / 2, hi = dir > 0 ? this.s.x1 : this.s.x0;
    if (!this.inside(lo, y, z)) return lo;
    for (let i = 0; i < 28; i++) { const m = (lo + hi) / 2; if (this.inside(m, y, z)) lo = m; else hi = m; }
    return lo;
  }

  /**
   * A transform that stands a part on the front (dir 1) or rear (dir -1) end at height y and
   * offset z: local +X along the outward normal, local +Y as near to up as the surface allows.
   */
  end(y: number, z: number, dir: number, lift = 0): THREE.Matrix4 {
    const e = 0.002, f = this.endX(y, z, dir);
    const fy = (this.endX(y + e, z, dir) - this.endX(y - e, z, dir)) / (2 * e);
    const fz = (this.endX(y, z + e, dir) - this.endX(y, z - e, dir)) / (2 * e);
    const n = V(1, -fy, -fz).multiplyScalar(dir).normalize();
    const ay = V(0, 1, 0).addScaledVector(n, -n.y).normalize(), az = n.clone().cross(ay);
    return new THREE.Matrix4().makeBasis(n, ay, az).setPosition(V(f, y, z).addScaledVector(n, lift));
  }

  /** A transform that stands a part on the surface at (x, θ): local +Z along the normal, local +X along the body. */
  on(x: number, th: number, lift = 0): THREE.Matrix4 {
    const n = this.normal(x, th), p = this.point(x, th).addScaledVector(n, lift);
    const ax = V(1, 0, 0).addScaledVector(n, -n.x).normalize(), ay = n.clone().cross(ax);
    return new THREE.Matrix4().makeBasis(ax, ay, n).setPosition(p);
  }

  /** `on` addressed by height on a flank. */
  onFlank(side: number, x: number, y: number, lift = 0): THREE.Matrix4 {
    return this.on(x, this.thetaAt(x, y, side), lift);
  }
}

// ---------------------------------------------------------------------------------- shared parts

/** The brass base and its enamel ring's geometry; the ring is shared by every token. */
let ringGeometry: THREE.BufferGeometry | null = null;

function addBase(k: Kit): void {
  k.add('metal', lathe([
    [0, 0], [0.272, 0], [0.285, 0.008], [0.285, 0.029], [0.277, 0.038],
    [0.272, 0.047], [0.267, 0.0505], [0.261, 0.05], [0.257, 0.046], [0.13, 0.046], [0.126, 0.05], [0, 0.05],
  ], 36), BRASS);
}

function ringGeo(): THREE.BufferGeometry {
  if (!ringGeometry) {
    const g = lathe([[0.257, 0.0465], [0.2555, 0.0492], [0.24, 0.05], [0.14, 0.05], [0.1305, 0.0492], [0.129, 0.0465]], 36);
    ringGeometry = g.toNonIndexed();
    ringGeometry.computeBoundingSphere();
  }
  return ringGeometry;
}

type WheelStyle = 'alloy' | 'alloy10' | 'steel' | 'bus' | 'auto';

/**
 * Adds a road wheel: a tyre with rounded shoulders and a rim in the given style, its outer face
 * towards the nearer side (sign of z).
 * @param R - tyre radius; `ri` the rim radius; `w` the tyre width.
 */
function wheel(k: Kit, style: WheelStyle, x: number, z: number, R: number, ri: number, w: number): void {
  const h = w / 2, at = M(x, Y0 + R, z, 0, z < 0 ? Math.PI : 0, 0);
  const put = (finish: Finish, g: THREE.BufferGeometry, c: string) => k.add(finish, g, c, at);
  put('satin', latheZ([
    [ri, -h * 0.8], [R * 0.86, -h], [R * 0.965, -h * 0.88], [R, -h * 0.5], [R, h * 0.5], [R * 0.965, h * 0.88], [R * 0.86, h], [ri, h * 0.8],
  ], 20), TYRE);
  if (style === 'alloy' || style === 'alloy10') {
    put('metal', latheZ([[ri * 1.01, h * 0.55], [ri * 0.99, h * 0.72], [ri * 0.9, h * 0.66], [ri * 0.86, h * 0.3]], 24), SILVER);
    put('satin', latheZ([[ri * 0.86, h * 0.3], [ri * 0.84, -h * 0.4], [0, -h * 0.4]], 18), '#232426');
    put('metal', latheZ([[ri * 0.27, h * 0.36], [ri * 0.2, h * 0.62], [0, h * 0.66]], 14), SILVER);
    const n = style === 'alloy10' ? 5 : 8;
    for (let i = 0; i < n; i++) {
      const angles = style === 'alloy10' ? [-0.13, 0.13] : [0];
      for (const da of angles) {
        const a = (i / n) * Math.PI * 2 + da, len = ri * 0.64;
        const g = box(len, ri * (style === 'alloy10' ? 0.1 : 0.15), h * 0.3).translate(ri * 0.22 + len / 2, 0, h * 0.4);
        put('metal', g.rotateZ(a), SILVER);
      }
    }
  } else if (style === 'steel') {
    put('metal', latheZ([
      [ri * 1.01, h * 0.5], [ri * 0.97, h * 0.66], [ri * 0.88, h * 0.6], [ri * 0.8, h * 0.42], [ri * 0.7, h * 0.48],
      [ri * 0.5, h * 0.52], [ri * 0.3, h * 0.64], [0, h * 0.77],
    ], 20), SILVER);
    for (let i = 0; i < 6; i++) put('satin', box(ri * 0.16, ri * 0.07, h * 0.1).translate(ri * 0.62, 0, h * 0.5).rotateZ((i / 6) * Math.PI * 2), SLOT);
  } else if (style === 'bus') {
    put('metal', latheZ([
      [ri * 1.01, h * 0.45], [ri * 0.96, h * 0.6], [ri * 0.86, h * 0.48], [ri * 0.6, h * 0.36], [ri * 0.48, h * 0.42],
      [ri * 0.38, h * 0.7], [ri * 0.3, h * 0.82], [0, h * 0.86],
    ], 22), '#c3c6cb');
  } else {
    put('metal', latheZ([
      [ri * 1.01, h * 0.45], [ri * 0.95, h * 0.62], [ri * 0.82, h * 0.5], [ri * 0.55, h * 0.5], [ri * 0.42, h * 0.78], [ri * 0.25, h * 0.92], [0, h * 0.95],
    ], 22), GOLD);
  }
}

/** A seat: cushion and back as rounded blocks, its front towards +X. */
function seat(k: Kit, x: number, y: number, z: number, w: number, depth: number, back: number, colour = SEAT, lean = 0.2): void {
  k.add('satin', box(depth, depth * 0.32, w), colour, M(x, y + depth * 0.16, z));
  k.add('satin', rbox(depth * 0.3, back, w * 0.96, depth * 0.1), colour, M(x - depth * 0.42 - Math.sin(lean) * back * 0.5, y + back * 0.5, z, 0, 0, lean));
}

/** A steering wheel facing back and up at the given point. */
function steering(k: Kit, x: number, y: number, z: number, r: number, tilt = 0.9): void {
  k.add('satin', new THREE.TorusGeometry(r, r * 0.13, 5, 18).rotateY(Math.PI / 2).rotateZ(tilt).translate(x, y, z), BLACK);
}

// ---------------------------------------------------------------------------------- vehicles

/** A dark floor plate inside a cabin, so the glass shows an interior rather than the body's paint. */
function cabinFloor(k: Kit, x0: number, x1: number, y: number, half: number): void {
  k.add('satin', planSlab([[x0, -half, 0.01], [x1, -half, 0.01], [x1, half, 0.01], [x0, half, 0.01]], 0.004, 0, 2), '#26282b', M(0, y, 0));
}

/** An annular sector in side view (a mudguard's outline): radii r0 < r1, angles in degrees from +X. */
function sector(cx: number, cy: number, r0: number, r1: number, a0: number, a1: number, n = 14): Pt[] {
  const pts: Pt[] = [];
  for (let i = 0; i <= n; i++) { const a = lerp(a0, a1, i / n) * DEG; pts.push([cx + Math.cos(a) * r1, cy + Math.sin(a) * r1]); }
  for (let i = n; i >= 0; i--) { const a = lerp(a0, a1, i / n) * DEG; pts.push([cx + Math.cos(a) * r0, cy + Math.sin(a) * r0]); }
  return pts;
}

/** A round lamp facing local +X: chrome bezel, lens in `colour` and a glass dome. */
function roundLamp(k: Kit, at: THREE.Matrix4, r: number, colour: string, segs = 14): void {
  k.add('metal', latheX([[r * 1.12, -r * 0.3], [r * 1.18, r * 0.05], [r * 1.0, r * 0.22], [r * 0.9, r * 0.12]], segs), CHROME, at);
  k.add('lamp', latheX([[r * 0.92, r * 0.1], [r * 0.5, r * 0.18], [0, r * 0.2]], segs), colour, at);
  k.add('glass', latheX([[r * 0.95, r * 0.14], [r * 0.6, r * 0.32], [0, r * 0.38]], segs), '#ffffff', at);
}

/** The 1990s small hatchback: tall, boxy, white, with black bumpers and steel wheel covers. */
function hatchback(k: Kit): void {
  const WHITE = '#eeede8';
  const R = 0.047, xf = 0.142, xr = -0.142, wz = 0.087;
  const body = new Loft({
    x0: -0.22, x1: 0.22, p: 5, step: 0.017, segs: 24,
    bottom: () => 0.088,
    top: curve([[-0.22, 0.184], [-0.2, 0.19], [0.08, 0.19], [0.12, 0.184], [0.22, 0.168]]),
    half: curve([[-0.22, 0.104], [-0.2, 0.108], [0.19, 0.108], [0.22, 0.104]]),
    round: [0.015, 0.015],
    arches: [{ x: xf, y: Y0 + R, r: 0.058 }, { x: xr, y: Y0 + R, r: 0.058 }],
  });
  k.add('paint', body.mesh(), WHITE);
  for (const x of [xf, xr]) k.add('satin', new THREE.CylinderGeometry(0.056, 0.056, 0.2, 12, 1, true, Math.PI / 2 - 1.2, 2.4), '#121212', M(x, Y0 + R, 0, Math.PI / 2, 0, 0));

  const cabin = new Loft({
    x0: -0.212, x1: 0.104, p: 6, tumble: 0.12, step: 0.016, segs: 20,
    bottom: () => 0.17,
    top: curve([[-0.212, 0.172], [-0.205, 0.236], [-0.196, 0.27], [-0.182, 0.285], [-0.12, 0.29], [0, 0.29], [0.022, 0.284], [0.06, 0.238], [0.104, 0.172]]),
    half: () => 0.096,
  });
  k.add('glass', cabin.mesh(0.002), '#ffffff');
  cabinFloor(k, -0.2, 0.09, 0.191, 0.092);
  const lift = 0.0012;
  k.add('paint', cabin.rect(-0.19, 0.02, 30, 150, 10, 6, lift, true), WHITE);
  for (const s of [1, -1]) {
    const th = (a: number) => (s > 0 ? a : 180 - a) * DEG;
    k.add('paint', cabin.patch((u, v) => [lerp(0.016, 0.1, u), th(lerp(8, 34, v))], 6, 2, lift, true), WHITE);
    k.add('paint', cabin.patch((u, v) => [lerp(0.07, 0.104, u), th(lerp(-60, 10, v))], 2, 3, lift, true), WHITE);
    k.add('paint', cabin.patch((u, v) => [lerp(-0.048, -0.032, u), th(lerp(-60, 32, v))], 1, 5, lift, true), WHITE);
    k.add('paint', cabin.patch((u, v) => [lerp(-0.136, -0.126, u), th(lerp(-60, 32, v))], 1, 5, lift, true), WHITE);
    k.add('paint', cabin.patch((u, v) => [lerp(-0.212, -0.184, u), th(lerp(-60, 32, v))], 2, 5, lift, true), WHITE);
    // Black seals inside the window openings.
    k.add('satin', cabin.patch((u, v) => [lerp(-0.184, 0.016, u), th(lerp(27, 30, v))], 8, 1, lift * 0.6), BLACK);
    // Door shut lines and handles.
    for (const x of [0.07, -0.04, -0.131]) k.add('satin', body.flank(s, x - 0.0009, x + 0.0009, 0.1, 0.184, 1, 4, 0.0004), '#555');
    for (const x of [0.024, -0.085]) k.add('satin', box(0.016, 0.005, 0.006), BLACK, body.onFlank(s, x, 0.172, 0.001));
    // Mirror on a short stalk at the front of the door.
    k.add('satin', rbox(0.016, 0.015, 0.022, 0.004), BLACK, M(0.086, 0.2, s * 0.113));
    k.add('satin', box(0.008, 0.005, 0.02), BLACK, M(0.088, 0.194, s * 0.1));
  }
  // Front: grille, headlamps, wrap-around bumper with indicators.
  const xF = 0.219;
  k.add('satin', rbox(0.008, 0.03, 0.084, 0.002), '#1b1c1e', M(xF, 0.138, 0));
  for (const y of [0.13, 0.138, 0.146]) k.add('satin', box(0.004, 0.0025, 0.08), '#3a3b3e', M(xF + 0.004, y, 0));
  for (const s of [1, -1]) {
    k.add('metal', rbox(0.008, 0.032, 0.04, 0.003), CHROME, M(xF, 0.138, s * 0.066));
    k.add('lamp', box(0.004, 0.026, 0.034), LAMP, M(xF + 0.003, 0.138, s * 0.066));
    k.add('glass', box(0.003, 0.027, 0.035), '#ffffff', M(xF + 0.0055, 0.138, s * 0.066));
    k.add('lamp', box(0.006, 0.01, 0.02), AMBER, M(0.231, 0.1, s * 0.074));
    k.add('lamp', box(0.004, 0.012, 0.006), AMBER, body.onFlank(s, 0.17, 0.158, 0.001));
    k.add('lamp', box(0.006, 0.042, 0.022), RED, M(-0.219, 0.158, s * 0.085));
    k.add('lamp', box(0.006, 0.012, 0.022), AMBER, M(-0.219, 0.126, s * 0.085));
  }
  const bumper = (x0: number, dir: number) => planSlab(([
    [x0, -0.112], [x0 + 0.052, -0.112, 0.02], [x0 + 0.052, 0.112, 0.02], [x0, 0.112], [x0, 0.104], [x0 + 0.042, 0.104, 0.014], [x0 + 0.042, -0.104, 0.014], [x0, -0.104],
  ] as Pt[]), 0.034, 0.004, 2).translate(0, 0.096, 0).applyMatrix4(M(0, 0, 0, 0, dir > 0 ? 0 : Math.PI, 0));
  k.add('satin', bumper(0.18, 1), '#1d1e20');
  k.add('satin', bumper(0.18, -1), '#1d1e20');
  for (const s of [1, -1]) seat(k, -0.005, 0.19, s * 0.042, 0.06, 0.055, 0.07);
  seat(k, -0.12, 0.19, 0, 0.17, 0.05, 0.065);
  steering(k, 0.055, 0.218, -0.042, 0.016);
  for (const x of [xf, xr]) for (const z of [wz, -wz]) wheel(k, 'steel', x, z, R, R * 0.6, 0.034);
}

/** The MPV: long sloping nose, tall glasshouse with black B and C pillars, chrome grille, silver metallic. */
function mpv(k: Kit): void {
  const SIL = '#c3c6ca';
  const R = 0.05, xf = 0.17, xr = -0.155, wz = 0.094;
  const body = new Loft({
    x0: -0.262, x1: 0.262, p: 4.5, step: 0.017, segs: 24,
    bottom: curve([[-0.262, 0.094], [-0.24, 0.086], [0.24, 0.086], [0.262, 0.096]]),
    top: curve([[-0.262, 0.19], [-0.22, 0.198], [0.1, 0.197], [0.13, 0.193], [0.22, 0.18], [0.262, 0.17]]),
    half: curve([[-0.262, 0.11], [-0.23, 0.117], [0.19, 0.117], [0.262, 0.1]]),
    round: [0.018, 0.02],
    arches: [{ x: xf, y: Y0 + R, r: 0.061 }, { x: xr, y: Y0 + R, r: 0.061 }],
  });
  k.add('flake', body.mesh(), SIL);
  for (const x of [xf, xr]) k.add('satin', new THREE.CylinderGeometry(0.059, 0.059, 0.22, 12, 1, true, Math.PI / 2 - 1.2, 2.4), '#121212', M(x, Y0 + R, 0, Math.PI / 2, 0, 0));
  const cabin = new Loft({
    x0: -0.256, x1: 0.138, p: 6, tumble: 0.13, step: 0.017, segs: 20,
    bottom: () => 0.176,
    top: curve([[-0.256, 0.178], [-0.25, 0.25], [-0.24, 0.286], [-0.22, 0.298], [-0.1, 0.302], [0, 0.3], [0.03, 0.292], [0.08, 0.242], [0.138, 0.178]]),
    half: () => 0.104,
  });
  k.add('glass', cabin.mesh(0.002), '#ffffff');
  cabinFloor(k, -0.245, 0.12, 0.198, 0.1);
  const lift = 0.0012;
  k.add('flake', cabin.rect(-0.232, 0.028, 30, 150, 10, 6, lift, true), SIL);
  for (const a of [64, 76, 104, 116]) k.add('flake', cabin.rect(-0.215, 0.012, a - 1.6, a + 1.6, 8, 1, 0.0035), SIL);
  for (const s of [1, -1]) {
    const th = (a: number) => (s > 0 ? a : 180 - a) * DEG;
    k.add('flake', cabin.patch((u, v) => [lerp(0.026, 0.138, u), th(lerp(6, 34, v))], 6, 2, lift, true), SIL);
    k.add('flake', cabin.patch((u, v) => [lerp(0.104, 0.138, u), th(lerp(-60, 8, v))], 2, 3, lift, true), SIL);
    k.add('paint', cabin.patch((u, v) => [lerp(-0.028, -0.014, u), th(lerp(-60, 32, v))], 1, 5, lift, true), '#141516');
    k.add('paint', cabin.patch((u, v) => [lerp(-0.142, -0.128, u), th(lerp(-60, 32, v))], 1, 5, lift, true), '#141516');
    k.add('flake', cabin.patch((u, v) => [lerp(-0.256, -0.222, u), th(lerp(-60, 32, v))], 2, 5, lift, true), SIL);
    k.add('satin', cabin.patch((u, v) => [lerp(-0.222, 0.026, u), th(lerp(26, 30, v))], 10, 1, lift * 0.6), BLACK);
    for (const x of [0.112, -0.021, -0.136]) k.add('satin', body.flank(s, x - 0.0009, x + 0.0009, 0.104, 0.196, 1, 4, 0.0004), '#5a5c60');
    for (const x of [0.03, -0.085]) k.add('metal', rbox(0.02, 0.006, 0.007, 0.0025), CHROME, body.onFlank(s, x, 0.181, 0.001));
    k.add('flake', rbox(0.02, 0.019, 0.022, 0.006), SIL, M(0.118, 0.212, s * 0.12));
    k.add('flake', box(0.01, 0.006, 0.02), SIL, M(0.12, 0.204, s * 0.108));
    // Swept headlamp beside the grille, fog lamp below; tail lamp up the rear corner.
    const hl = body.end(0.15, s * 0.08, 1, -0.002);
    const lampShape: Pt[] = [[-0.024, -0.011, 0.004], [0.018, -0.006, 0.004], [0.024, 0.011, 0.004], [-0.022, 0.011, 0.004]];
    k.add('lamp', frontSlab(lampShape, 0.006), '#eef2f6', hl);
    k.add('metal', frontSlab([[-0.012, -0.007, 0.006], [0.0, -0.007, 0.006], [0.0, 0.007, 0.006], [-0.012, 0.007, 0.006]], 0.008), CHROME, hl.clone().multiply(M(0, 0, s * 0.006)));
    k.add('glass', frontSlab(lampShape, 0.012, 0.003), '#ffffff', hl);
    roundLamp(k, body.end(0.11, s * 0.075, 1, -0.003), 0.0075, LAMP, 10);
    k.add('lamp', cabin.patch((u, v) => [lerp(-0.256, -0.248, u), th(lerp(-50, 20, v))], 1, 4, 0.002), RED);
    k.add('lamp', frontSlab([[-0.012, -0.02, 0.004], [0.012, -0.02, 0.004], [0.012, 0.02, 0.004], [-0.012, 0.02, 0.004]], 0.006), RED, body.end(0.17, s * 0.088, -1, -0.002));
  }
  // Chrome grille between the lamps; black lower intake.
  const g0 = body.end(0.146, 0, 1, -0.004);
  const grille: Pt[] = [[-0.05, -0.017, 0.006], [0.05, -0.017, 0.006], [0.058, 0.017, 0.008], [-0.058, 0.017, 0.008]];
  k.add('satin', frontSlab(grille, 0.012), '#111214', g0);
  k.add('metal', frontSlab(grille.map(([z, y, r]) => [z * 1.05, y * 1.12, r] as Pt), 0.01, 0, [grille.map(([z, y, r]) => [z * 0.94, y * 0.86, r] as Pt)]), CHROME, g0.clone().multiply(M(0.002)));
  for (const y of [-0.007, 0.002, 0.011]) k.add('metal', rbox(0.006, 0.0035, 0.1 + y * 0.45, 0.0016), CHROME, g0.clone().multiply(M(0.004, y, 0)));
  const i0 = body.end(0.108, 0, 1, -0.004);
  k.add('satin', frontSlab([[-0.055, -0.009, 0.006], [0.055, -0.009, 0.006], [0.05, 0.009, 0.005], [-0.05, 0.009, 0.005]], 0.012), '#141516', i0);
  k.add('metal', box(0.004, 0.0025, 0.095), CHROME, i0.clone().multiply(M(0.006)));
  for (const r of [0, 1]) for (const s of [1, -1]) seat(k, r ? -0.075 : 0.03, 0.198, s * 0.045, 0.06, 0.052, 0.072);
  seat(k, -0.18, 0.198, 0, 0.17, 0.048, 0.065);
  steering(k, 0.075, 0.226, -0.045, 0.016);
  for (const x of [xf, xr]) for (const z of [wz, -wz]) wheel(k, 'alloy', x, z, R, R * 0.64, 0.038);
}

/** The luxury sedan: low, long bonnet, fastback roof with a kinked C-pillar, chrome window line, glossy black. */
function sedan(k: Kit): void {
  const INK = '#0b0c0e';
  const R = 0.055, xf = 0.172, xr = -0.165, wz = 0.091;
  const body = new Loft({
    x0: -0.27, x1: 0.27, p: 5, step: 0.016, segs: 26,
    bottom: curve([[-0.27, 0.096], [-0.245, 0.086], [0.24, 0.086], [0.27, 0.098]]),
    top: curve([[-0.27, 0.178], [-0.245, 0.19], [-0.17, 0.193], [0.06, 0.182], [0.12, 0.177], [0.22, 0.166], [0.27, 0.156]]),
    half: curve([[-0.27, 0.098], [-0.235, 0.113], [0.18, 0.114], [0.27, 0.096]]),
    round: [0.02, 0.02],
    arches: [{ x: xf, y: Y0 + R, r: 0.064 }, { x: xr, y: Y0 + R, r: 0.064 }],
  });
  k.add('paint', body.mesh(), INK);
  for (const x of [xf, xr]) k.add('satin', new THREE.CylinderGeometry(0.06, 0.06, 0.21, 12, 1, true, Math.PI / 2 - 1.2, 2.4), '#121212', M(x, Y0 + R, 0, Math.PI / 2, 0, 0));
  const cabin = new Loft({
    x0: -0.214, x1: 0.1, p: 5.5, tumble: 0.2, step: 0.016, segs: 20,
    bottom: () => 0.168,
    top: curve([[-0.214, 0.184], [-0.196, 0.203], [-0.16, 0.226], [-0.11, 0.242], [-0.06, 0.247], [-0.01, 0.245], [0.02, 0.238], [0.06, 0.215], [0.1, 0.178]]),
    half: curve([[-0.214, 0.094], [-0.1, 0.101], [0.1, 0.098]]),
  });
  k.add('glass', cabin.mesh(0.002), '#ffffff');
  cabinFloor(k, -0.19, 0.08, 0.186, 0.095);
  const lift = 0.0012;
  k.add('paint', cabin.rect(-0.15, 0.012, 24, 156, 10, 6, lift, true), INK);
  for (const s of [1, -1]) {
    const th = (a: number) => (s > 0 ? a : 180 - a) * DEG;
    k.add('paint', cabin.patch((u, v) => [lerp(0.01, 0.1, u), th(lerp(24, 42, v))], 6, 2, lift, true), INK);
    // C-pillar: its forward edge slants back as it rises, with a forward kink at the window's foot.
    k.add('paint', cabin.patch((u, v) => [lerp(-0.214, lerp(-0.138, -0.162, v), u), th(lerp(-60, 30, v))], 4, 5, lift, true), INK);
    k.add('paint', cabin.patch((u, v) => [lerp(-0.044, -0.034, u), th(lerp(-60, 26, v))], 1, 5, lift, true), INK);
    k.add('metal', cabin.patch((u, v) => [lerp(-0.162, 0.07, u), th(lerp(20.5, 24, v))], 12, 1, lift * 1.4), CHROME);
    k.add('metal', body.patch((u, v) => [lerp(-0.13, 0.07, u), th(lerp(40, 44, v))], 10, 1, 0.0008), CHROME);
    k.add('metal', body.flank(s, -0.125, 0.115, 0.104, 0.108, 10, 1, 0.0008), CHROME);
    for (const x of [0.075, -0.039, -0.137]) k.add('satin', body.flank(s, x - 0.0008, x + 0.0008, 0.1, 0.184, 1, 4, 0.0004), '#3c3f44');
    for (const x of [0.02, -0.09]) k.add('metal', rbox(0.02, 0.005, 0.006, 0.002), CHROME, body.onFlank(s, x, 0.172, 0.001));
    k.add('paint', rbox(0.022, 0.016, 0.024, 0.007), INK, M(0.072, 0.192, s * 0.122));
    k.add('paint', box(0.012, 0.006, 0.02), INK, M(0.074, 0.184, s * 0.108));
    // Slim swept headlamps with a chrome brow; tail lamps wrapping the rear corners.
    const hl = body.end(0.14, s * 0.07, 1, -0.0015);
    const lampShape: Pt[] = [[-0.026, -0.004, 0.003], [0.02, -0.006, 0.003], [0.026, 0.006, 0.003], [-0.024, 0.006, 0.003]];
    k.add('lamp', frontSlab(lampShape, 0.005), '#eaf0f8', hl);
    k.add('metal', frontSlab([[-0.024, 0.0005, 0.001], [0.024, 0.0005, 0.001], [0.024, 0.0025, 0.001], [-0.024, 0.0025, 0.001]], 0.007), CHROME, hl);
    k.add('glass', frontSlab(lampShape, 0.009, 0.002), '#ffffff', hl);
    k.add('lamp', body.patch((u, v) => [lerp(-0.268, -0.232, u), th(lerp(46, 60, v))], 5, 2, 0.0015), RED);
  }
  // Twin kidney grille and a wide lower intake with chrome bars.
  for (const s of [1, -1]) {
    const at = body.end(0.13, s * 0.019, 1, -0.003);
    const kidney: Pt[] = [[-0.012, -0.011, 0.006], [0.012, -0.011, 0.006], [0.011, 0.011, 0.008], [-0.011, 0.011, 0.008]];
    k.add('satin', frontSlab(kidney, 0.01), '#0d0e10', at);
    k.add('metal', frontSlab(kidney.map(([z, y, r]) => [z * 1.15, y * 1.15, r] as Pt), 0.008, 0, [kidney]), CHROME, at.clone().multiply(M(0.001)));
    for (let i = -2; i <= 2; i++) k.add('metal', box(0.003, 0.02, 0.0015), CHROME, at.clone().multiply(M(0.004, 0, i * 0.0045)));
  }
  const i0 = body.end(0.106, 0, 1, -0.004);
  k.add('satin', frontSlab([[-0.07, -0.008, 0.008], [0.07, -0.008, 0.008], [0.064, 0.008, 0.006], [-0.064, 0.008, 0.006]], 0.012), '#0d0e10', i0);
  for (const y of [-0.003, 0.003]) k.add('metal', rbox(0.004, 0.0022, 0.12, 0.001), CHROME, i0.clone().multiply(M(0.006, y, 0)));
  for (const s of [1, -1]) seat(k, -0.01, 0.186, s * 0.043, 0.056, 0.052, 0.058);
  seat(k, -0.1, 0.186, 0, 0.14, 0.048, 0.045, SEAT, 0.3);
  steering(k, 0.04, 0.21, -0.043, 0.015);
  for (const x of [xf, xr]) for (const z of [wz, -wz]) wheel(k, 'alloy10', x, z, R, R * 0.68, 0.04);
}

/** The city bus: blue body with a white band, big chrome-framed windows, front door, rabbit-ear mirrors, roof pods. */
function bus(k: Kit): void {
  const BLUE = '#17349a', WHITE = '#f1f0eb';
  const R = 0.05, xf = 0.13, xr = -0.16, wz = 0.084;
  const x0 = -0.262, x1 = 0.255;
  const lower = new Loft({
    x0, x1, p: 8, step: 0.022, segs: 20,
    bottom: () => 0.074,
    top: curve([[x0, 0.206], [0.236, 0.206], [0.246, 0.18], [x1, 0.176]]),
    half: () => 0.103, round: [0.02, 0.02],
    arches: [{ x: xf, y: Y0 + R, r: 0.06 }, { x: xr, y: Y0 + R, r: 0.06 }],
  });
  k.add('paint', lower.mesh(), BLUE);
  for (const x of [xf, xr]) k.add('satin', new THREE.CylinderGeometry(0.058, 0.058, 0.2, 12, 1, true, Math.PI / 2 - 1.2, 2.4), '#121212', M(x, Y0 + R, 0, Math.PI / 2, 0, 0));
  const cabin = new Loft({
    x0: x0 + 0.004, x1: x1 - 0.004, p: 8, step: 0.025, segs: 18,
    bottom: curve([[x0, 0.196], [0.234, 0.196], [0.244, 0.17], [x1, 0.168]]),
    top: () => 0.294, half: () => 0.1, round: [0.008, 0.008],
  });
  k.add('glass', cabin.mesh(0.002), '#ffffff');
  const roof = new Loft({ x0, x1, p: 8, step: 0.03, segs: 18, bottom: () => 0.288, top: () => 0.342, half: () => 0.103, round: [0.022, 0.022] });
  k.add('paint', roof.mesh(), BLUE);
  cabinFloor(k, x0 + 0.01, x1 - 0.01, 0.207, 0.098);
  const lift = 0.0014;
  for (const s of [1, -1]) {
    k.add('paint', lower.flank(s, x0 + 0.012, x1 - 0.012, 0.158, 0.204, 12, 2, 0.0006), WHITE);
    // Window posts and frames.
    const posts = [-0.25, -0.188, -0.126, -0.064, -0.002, 0.06, 0.122, 0.162];
    for (const x of posts) k.add('metal', cabin.flank(s, x - 0.0055, x + 0.0055, 0.198, 0.294, 1, 2, lift, true), CHROME);
    k.add('metal', cabin.flank(s, x0 + 0.006, 0.244, 0.2, 0.207, 12, 1, lift), CHROME);
    k.add('metal', cabin.flank(s, x0 + 0.006, 0.244, 0.282, 0.29, 12, 1, lift), CHROME);
    k.add('metal', cabin.flank(s, -0.25, 0.122, 0.264, 0.267, 10, 1, lift), CHROME);
    k.add('metal', cabin.flank(s, 0.236, x1 - 0.004, 0.17, 0.294, 2, 3, lift, true), CHROME);
    // Rabbit-ear mirror on a chrome arm.
    k.add('metal', tube([V(0.236, 0.31, s * 0.098), V(0.258, 0.316, s * 0.108), V(0.275, 0.296, s * 0.113), V(0.276, 0.262, s * 0.113)], 0.0028, 5, 4), CHROME);
    k.add('metal', rbox(0.009, 0.034, 0.02, 0.003), CHROME, M(0.275, 0.243, s * 0.113));
    k.add('satin', box(0.002, 0.03, 0.016), '#2a3036', M(0.2702, 0.243, s * 0.113));
    // Twin headlamps and an indicator on the white front panel; tail lamps.
    for (const z of [0.07, 0.048]) roundLamp(k, M(x1 + 0.003, 0.14, s * z), 0.0085, LAMP, 12);
    k.add('lamp', box(0.004, 0.01, 0.014), AMBER, M(x1 + 0.004, 0.14, s * 0.088));
    k.add('lamp', box(0.004, 0.03, 0.016), RED, M(x0 - 0.002, 0.15, s * 0.086));
  }
  // Front door on the kerb side (-Z): two glazed leaves in chrome frames.
  k.add('satin', lower.flank(-1, 0.168, 0.232, 0.082, 0.205, 2, 3, 0.0009), '#2b323a');
  for (const x of [0.168, 0.2, 0.232]) k.add('metal', lower.flank(-1, x - 0.0025, x + 0.0025, 0.082, 0.205, 1, 3, 0.0016), CHROME);
  k.add('metal', cabin.flank(-1, 0.197, 0.203, 0.198, 0.294, 1, 2, lift), CHROME);
  // Front: white panel, destination board, wipers, grille bars.
  k.add('paint', frontSlab([[-0.092, 0.114, 0.012], [0.092, 0.114, 0.012], [0.094, 0.172, 0.004], [-0.094, 0.172, 0.004]], 0.006, 0.0015), WHITE, M(x1 - 0.001, 0, 0));
  k.add('satin', frontSlab([[-0.082, 0.298, 0.004], [0.082, 0.298, 0.004], [0.082, 0.33, 0.004], [-0.082, 0.33, 0.004]], 0.006), '#151618', M(x1 + 0.001, 0, 0));
  k.add('lamp', box(0.002, 0.008, 0.11), '#ffa21a', M(x1 + 0.0045, 0.314, 0));
  k.add('metal', frontSlab([[-0.085, 0.295, 0.005], [0.085, 0.295, 0.005], [0.085, 0.333, 0.005], [-0.085, 0.333, 0.005]], 0.004, 0, [[[-0.081, 0.299, 0.003], [0.081, 0.299, 0.003], [0.081, 0.329, 0.003], [-0.081, 0.329, 0.003]]]), CHROME, M(x1 + 0.002, 0, 0));
  for (const s of [1, -1]) k.add('metal', rod(V(x1 - 0.002, 0.18, s * 0.008), V(x1 - 0.003, 0.198, s * 0.075), 0.0018, 4), CHROME);
  for (const y of [0.1, 0.108]) k.add('metal', box(0.003, 0.003, 0.09), CHROME, M(x1 + 0.004, y, 0));
  // Roof air-conditioning pod and hatches.
  k.add('paint', rbox(0.2, 0.028, 0.13, 0.012, 2), BLUE, M(-0.02, 0.352, 0));
  for (let i = 0; i < 6; i++) k.add('paint', box(0.004, 0.004, 0.1), BLUE, M(-0.07 + i * 0.02, 0.367, 0));
  k.add('metal', rbox(0.204, 0.006, 0.134, 0.003), CHROME, M(-0.02, 0.343, 0));
  for (const x of [0.175, -0.215]) k.add('paint', rbox(0.05, 0.012, 0.06, 0.005), BLUE, M(x, 0.346, 0));
  // Seats in rows, driver on the right (+Z).
  for (let x = -0.235; x < 0.13; x += 0.058) for (const z of [0.062, -0.062]) {
    k.add('satin', box(0.01, 0.05, 0.05), '#3a4250', M(x - 0.018, 0.24, z));
    k.add('satin', box(0.032, 0.008, 0.05), '#3a4250', M(x, 0.222, z));
  }
  seat(k, 0.2, 0.207, 0.05, 0.05, 0.045, 0.07, '#3a4250');
  steering(k, 0.232, 0.245, 0.05, 0.02, 1.2);
  for (const x of [xf, xr]) for (const z of [wz, -wz]) wheel(k, 'bus', x, z, R, R * 0.6, 0.036);
}

/** The auto-rickshaw: green tub, yellow canopy with open sides, single front wheel, gold piping. */
function autoRickshaw(k: Kit): void {
  const GREEN = '#04602a', YELLOW = '#e39a00';
  const R = 0.046, xr = -0.15, xf = 0.172, wz = 0.104;
  const tubHalf = curve([[-0.245, 0.116], [-0.03, 0.118], [0.1, 0.092], [0.215, 0.062]]);
  const tub = new Loft({
    x0: -0.245, x1: 0.215, p: 4, step: 0.017, segs: 22,
    bottom: curve([[-0.245, 0.1], [0.04, 0.1], [0.12, 0.166], [0.215, 0.172]]),
    top: curve([[-0.245, 0.25], [-0.09, 0.25], [-0.086, 0.136], [0.03, 0.136], [0.035, 0.264], [0.19, 0.264], [0.215, 0.25]]),
    half: tubHalf, round: [0.02, 0.03],
    arches: [{ x: xr, y: Y0 + R, r: 0.056 }],
    breaks: [-0.09, -0.086, 0.03, 0.035],
  });
  k.add('paint', tub.mesh(), GREEN);
  k.add('satin', new THREE.CylinderGeometry(0.054, 0.054, 0.236, 12, 1, true, Math.PI / 2 - 1.2, 2.4), '#121212', M(xr, Y0 + R, 0, Math.PI / 2, 0, 0));
  const hoodHalf = curve([[-0.252, 0.121], [-0.03, 0.123], [0.12, 0.104], [0.19, 0.094]]);
  const canopy = new Loft({
    x0: -0.252, x1: 0.19, p: 3.6, step: 0.018, segs: 22,
    bottom: curve([[-0.252, 0.246], [-0.094, 0.246], [-0.09, 0.402], [0.19, 0.405]]),
    top: curve([[-0.252, 0.38], [-0.24, 0.425], [-0.21, 0.448], [-0.05, 0.458], [0.14, 0.454], [0.175, 0.446], [0.19, 0.43]]),
    half: hoodHalf, round: [0.03, 0.012], breaks: [-0.094, -0.09],
  });
  k.add('paint', canopy.mesh(), YELLOW);
  const cowl = new Loft({
    x0: 0.11, x1: 0.205, p: 4, step: 0.012, segs: 20,
    bottom: () => 0.256, top: curve([[0.11, 0.3], [0.17, 0.3], [0.205, 0.284]]),
    half: (x) => tubHalf(x) + 0.003, round: [0, 0.014],
  });
  k.add('paint', cowl.mesh(), YELLOW);
  // Windscreen in a yellow frame, leaning back.
  const ws = M(0.172, 0, 0, 0, 0, 0).multiply(M(0, 0.3, 0, 0, 0, 0.12)).multiply(M(0, -0.3, 0));
  k.add('paint', frontSlab([[-0.094, 0.296, 0.012], [0.094, 0.296, 0.012], [0.092, 0.414, 0.016], [-0.092, 0.414, 0.016]], 0.014, 0.003,
    [[[-0.08, 0.306, 0.008], [0.08, 0.306, 0.008], [0.078, 0.402, 0.01], [-0.078, 0.402, 0.01]]]), YELLOW, ws);
  k.add('glass', box(0.003, 0.098, 0.16), '#ffffff', ws.clone().multiply(M(0, 0.354, 0)));
  k.add('metal', frontSlab([[-0.081, 0.305, 0.009], [0.081, 0.305, 0.009], [0.079, 0.403, 0.011], [-0.079, 0.403, 0.011]], 0.016, 0,
    [[[-0.077, 0.309, 0.007], [0.077, 0.309, 0.007], [0.075, 0.399, 0.009], [-0.075, 0.399, 0.009]]]), GOLD, ws);
  // Gold piping along the canopy's lower edge and around the side openings, and the centre post.
  for (const s of [1, -1]) {
    // Piping follows the surfaces: z is read off each loft's flank at the pipe's height.
    const on = (l: Loft, inset: number) => (x: number, y: number) => l.point(x, l.thetaAt(x, y, s)).z - s * inset;
    const zt = (x: number) => s * (tubHalf(x) - 0.006);
    k.add('metal', tube(path3([[-0.244, 0.244], [-0.089, 0.244, 0.006], [-0.089, 0.137, 0.006], [0.032, 0.137, 0.006], [0.032, 0.258, 0.006], [0.2, 0.258]], zt), 0.0028, 5, 2), GOLD);
    k.add('metal', tube(path3([[-0.093, 0.26], [-0.093, 0.4, 0.01], [0.16, 0.401]], (x) => s * (hoodHalf(x) - 0.006)), 0.0028, 5, 2), GOLD);
    k.add('metal', tube(path3([[-0.246, 0.256], [-0.1, 0.256]], on(canopy, 0.0005)), 0.003, 5, 2), GOLD);
    k.add('metal', rod(V(0.034, 0.258, zt(0.034)), V(0.034, 0.404, zt(0.034)), 0.0032, 6), GOLD);
    // Lamps: round headlamps and amber indicators on the nose, tail lamps.
    roundLamp(k, M(0.212, 0.214, s * 0.03, 0, s * -0.3, 0), 0.0125, LAMP, 14);
    k.add('lamp', rbox(0.01, 0.009, 0.016, 0.003), AMBER, M(0.198, 0.252, s * 0.05, 0, s * -0.5, 0));
    k.add('lamp', rbox(0.008, 0.018, 0.012, 0.003), AMBER, tub.onFlank(s, 0.1, 0.24, 0.001));
    k.add('lamp', box(0.006, 0.02, 0.018), RED, M(-0.247, 0.205, s * 0.088));
  }
  // Front mudguard and fork over the single front wheel.
  k.add('paint', slab(sector(0, 0, R + 0.006, R + 0.015, 15, 168), 0.038, 0.005, [], 2, 2), GREEN, M(xf, Y0 + R, 0));
  for (const s of [1, -1]) k.add('satin', rod(V(xf, Y0 + R, s * 0.021), V(xf - 0.02, 0.178, s * 0.021), 0.0045, 6), BLACK);
  k.add('metal', rod(V(xf, Y0 + R, -0.024), V(xf, Y0 + R, 0.024), 0.004, 6), CHROME);
  // Driver's seat, handlebar, passenger bench.
  seat(k, 0.07, 0.264, 0, 0.1, 0.05, 0.07);
  k.add('metal', tube([V(0.125, 0.338, -0.07), V(0.14, 0.332, -0.04), V(0.145, 0.33, 0), V(0.14, 0.332, 0.04), V(0.125, 0.338, 0.07)], 0.0035, 5, 3), CHROME);
  for (const s of [1, -1]) k.add('satin', rod(V(0.127, 0.338, s * 0.056), V(0.122, 0.34, s * 0.08), 0.0055, 8), BLACK);
  k.add('satin', rod(V(0.145, 0.33, 0), V(0.16, 0.27, 0), 0.005, 6), BLACK);
  seat(k, -0.048, 0.136, 0, 0.21, 0.066, 0.115, '#1a1b1d', 0.12);
  k.add('satin', box(0.004, 0.11, 0.2), '#141516', M(-0.0885, 0.33, 0));
  wheel(k, 'auto', xf, 0, R, R * 0.6, 0.03);
  for (const z of [wz, -wz]) wheel(k, 'auto', xr, z, R, R * 0.6, 0.03);
}

/** A spoked motorcycle wheel at x: tyre, chrome rim, drum hub and laced wire spokes. */
function bikeWheel(k: Kit, x: number, R: number): void {
  const at = M(x, Y0 + R, 0), ri = R * 0.76;
  k.add('satin', latheZ([[ri, -0.011], [R * 0.88, -0.0135], [R * 0.965, -0.012], [R, -0.006], [R, 0.006], [R * 0.965, 0.012], [R * 0.88, 0.0135], [ri, 0.011]], 30), TYRE, at);
  k.add('metal', latheZ([[ri - 0.006, -0.008], [ri + 0.001, -0.009], [ri + 0.001, 0.009], [ri - 0.006, 0.008], [ri - 0.006, -0.008]], 30), CHROME, at);
  k.add('metal', latheZ([[0.004, -0.021], [0.019, -0.019], [0.021, -0.012], [0.015, -0.008], [0.015, 0.008], [0.023, 0.012], [0.022, 0.019], [0.004, 0.021]], 16), ALU, at);
  const n = 16;
  for (let i = 0; i < n; i++) {
    const a = (i / n) * Math.PI * 2, side = i % 2 ? 1 : -1, b = a + side * 0.42;
    const hub = V(Math.cos(a) * 0.016, Math.sin(a) * 0.016, side * 0.014), rim = V(Math.cos(b) * (ri - 0.006), Math.sin(b) * (ri - 0.006), side * 0.003);
    k.add('metal', rod(hub, rim, 0.0011, 3, 0.0011, true), CHROME, at);
  }
}

/** The 1990s commuter motorcycle: maroon tank and panels, ribbed black seat, chrome forks, spoked wheels, upright mirrors. */
function motorcycle(k: Kit): void {
  const MAROON = '#6c0b1d';
  const R = 0.082, xf = 0.16, xr = -0.16, yc = Y0 + R;
  bikeWheel(k, xf, R);
  bikeWheel(k, xr, R);
  // Front fork, yokes, headlamp, indicators, speedometer.
  for (const s of [1, -1]) {
    k.add('metal', rod(V(xf, yc, s * 0.028), V(xf - 0.03, yc + 0.095, s * 0.028), 0.0075, 10), ALU);
    k.add('metal', rod(V(xf - 0.03, yc + 0.095, s * 0.028), V(xf - 0.06, 0.305, s * 0.028), 0.0058, 10), CHROME);
  }
  k.add('metal', rod(V(xf, yc, -0.036), V(xf, yc, 0.036), 0.004, 6), CHROME);
  k.add('metal', rbox(0.022, 0.008, 0.07, 0.003), CHROME, M(xf - 0.055, 0.29, 0));
  k.add('satin', rbox(0.022, 0.008, 0.07, 0.003), BLACK, M(xf - 0.062, 0.31, 0));
  const hl = M(0.128, 0.288, 0);
  k.add('metal', latheX([[0.002, -0.032], [0.018, -0.03], [0.027, -0.016], [0.0305, -0.002], [0.0315, 0.003]], 18), CHROME, hl);
  k.add('metal', new THREE.TorusGeometry(0.029, 0.0028, 5, 20).rotateY(Math.PI / 2), CHROME, hl.clone().multiply(M(0.003)));
  k.add('lamp', latheX([[0.027, 0.002], [0.014, 0.007], [0, 0.008]], 18), LAMP, hl);
  k.add('glass', latheX([[0.028, 0.003], [0.018, 0.01], [0, 0.012]], 18), '#ffffff', hl);
  k.add('satin', rod(V(0.09, 0.3, 0), V(0.12, 0.3, 0), 0.008, 10), BLACK);
  k.add('satin', latheY([[0.002, 0], [0.016, 0.0], [0.017, 0.01], [0.014, 0.013], [0, 0.013]], 12), BLACK, M(0.094, 0.318, 0, 0, 0, 0.5));
  for (const s of [1, -1]) {
    k.add('metal', rod(V(0.1, 0.285, s * 0.03), V(0.112, 0.285, s * 0.05), 0.0025, 5), CHROME);
    k.add('lamp', latheX([[0.0001, -0.012], [0.007, -0.009], [0.0085, 0], [0.006, 0.005], [0, 0.007]], 10), AMBER, M(0.118, 0.285, s * 0.052));
  }
  // Handlebar with grips and levers; mirrors on tall stalks.
  const bar = [V(0.074, 0.346, -0.094), V(0.084, 0.342, -0.062), V(0.096, 0.326, -0.03), V(0.099, 0.322, 0), V(0.096, 0.326, 0.03), V(0.084, 0.342, 0.062), V(0.074, 0.346, 0.094)];
  k.add('metal', tube(bar, 0.0042, 6, 4), CHROME);
  for (const s of [1, -1]) {
    k.add('satin', rod(V(0.08, 0.344, s * 0.07), V(0.072, 0.347, s * 0.1), 0.0068, 10), BLACK);
    k.add('metal', tube([V(0.086, 0.342, s * 0.058), V(0.1, 0.34, s * 0.07), V(0.104, 0.336, s * 0.09)], 0.0018, 4, 3), CHROME);
    k.add('metal', tube([V(0.084, 0.343, s * 0.052), V(0.082, 0.39, s * 0.07), V(0.076, 0.43, s * 0.086)], 0.0026, 5, 3), CHROME);
    k.add('metal', latheX([[0.0001, -0.005], [0.018, -0.004], [0.021, 0], [0.019, 0.003], [0, 0.004]], 16), CHROME, M(0.074, 0.447, s * 0.09, 0, Math.PI, s * 0.25));
  }
  // Frame, swing arm, shock absorbers.
  k.add('satin', tube([V(0.1, 0.272, 0), V(0.04, 0.262, 0), V(-0.04, 0.255, 0), V(-0.1, 0.252, 0)], 0.008, 6, 3), BLACK);
  k.add('satin', tube([V(0.1, 0.27, 0), V(0.085, 0.2, 0), V(0.06, 0.14, 0), V(0.035, 0.105, 0)], 0.0075, 6, 3), BLACK);
  k.add('satin', rod(V(0.1, 0.265, 0), V(0.093, 0.312, 0), 0.0095, 10), BLACK);
  for (const s of [1, -1]) {
    k.add('satin', rod(V(-0.04, 0.244, s * 0.03), V(-0.205, 0.252, s * 0.03), 0.005, 6), BLACK);
    k.add('satin', rod(V(-0.035, 0.142, s * 0.034), V(xr, yc, s * 0.034), 0.0065, 8), BLACK);
    const lo = V(-0.138, 0.15, s * 0.04), hi = V(-0.115, 0.258, s * 0.04);
    k.add('metal', rod(lo, hi, 0.0045, 8), CHROME);
    const dir = hi.clone().sub(lo), turns = 6, pts: THREE.Vector3[] = [];
    const u = V(1, 0, 0).addScaledVector(dir.clone().normalize(), -dir.x / dir.length()).normalize(), w = dir.clone().normalize().cross(u);
    for (let i = 0; i <= turns * 6; i++) {
      const t = i / (turns * 6), a = t * turns * Math.PI * 2;
      pts.push(lo.clone().addScaledVector(dir, 0.12 + t * 0.62).addScaledVector(u, Math.cos(a) * 0.0105).addScaledVector(w, Math.sin(a) * 0.0105));
    }
    k.add('metal', tube(pts, 0.0019, 4, 1), CHROME);
    k.add('metal', rod(hi.clone().addScaledVector(dir, -0.18), hi, 0.0095, 10), CHROME);
    k.add('metal', rod(lo, lo.clone().addScaledVector(dir, 0.1), 0.007, 8), CHROME);
  }
  // Engine: crankcase, finned cylinder leaning forward, chrome side cover.
  k.add('metal', rbox(0.09, 0.066, 0.07, 0.014, 2), ALU, M(0.0, 0.142, 0));
  const cyl = M(0.03, 0.2, 0, 0, 0, -0.38);
  k.add('metal', rod(V(0, -0.03, 0), V(0, 0.035, 0), 0.02, 10), ALU, cyl);
  for (let i = 0; i < 6; i++) k.add('metal', box(0.06, 0.0045, 0.068), ALU, cyl.clone().multiply(M(0, -0.022 + i * 0.0105, 0)));
  k.add('metal', rbox(0.056, 0.012, 0.062, 0.004), ALU, cyl.clone().multiply(M(0, 0.04, 0)));
  for (const s of [1, -1]) k.add('metal', latheZ([[0.032, -0.004], [0.033, 0.0], [0.029, 0.007], [0.012, 0.009], [0, 0.01]], 20), CHROME, M(-0.004, 0.142, s * 0.034, 0, s > 0 ? 0 : Math.PI, 0));
  // Exhaust down the left (-Z) side into a long silencer.
  k.add('metal', tube([V(0.052, 0.196, -0.012), V(0.074, 0.168, -0.03), V(0.07, 0.11, -0.044), V(0.035, 0.088, -0.05), V(-0.02, 0.088, -0.054), V(-0.06, 0.098, -0.056)], 0.0085, 8, 4), CHROME);
  const ex = Math.atan2(0.036, -0.155);
  k.add('metal', latheX([[0.0, -0.085], [0.008, -0.083], [0.013, -0.074], [0.016, -0.06], [0.016, 0.06], [0.014, 0.072], [0.008, 0.078], [0, 0.079]], 14), CHROME, M(-0.135, 0.116, -0.056, 0, 0, ex));
  // Tank, side panel, seat with ribs, grab rail, mudguards, tail lamp.
  k.add('flake', slab([[0.1, 0.278, 0.012], [0.068, 0.306, 0.024], [-0.02, 0.31, 0.024], [-0.075, 0.287, 0.016], [-0.072, 0.252, 0.01], [0.04, 0.246, 0.016], [0.094, 0.256, 0.01]], 0.088, 0.03, [], 4, 4), MAROON);
  k.add('metal', latheY([[0.011, 0], [0.011, 0.004], [0.008, 0.006], [0, 0.006]], 12), CHROME, M(0.024, 0.306, 0));
  k.add('flake', slab([[-0.076, 0.245, 0.008], [-0.012, 0.243, 0.008], [-0.018, 0.188, 0.012], [-0.074, 0.196, 0.01]], 0.074, 0.013, [], 3, 3), MAROON);
  k.add('satin', slab([[-0.066, 0.258, 0.008], [-0.062, 0.29, 0.016], [-0.2, 0.294, 0.016], [-0.224, 0.284, 0.01], [-0.216, 0.258, 0.006]], 0.08, 0.02, [], 4, 3), '#141414');
  for (let i = 0; i < 9; i++) {
    const x = -0.078 - i * 0.0138;
    k.add('satin', rod(V(x, 0.2945, -0.03), V(x, 0.2945, 0.03), 0.0024, 6), '#222');
  }
  k.add('metal', tube([V(-0.1, 0.283, -0.043), V(-0.19, 0.288, -0.044), V(-0.222, 0.302, -0.032), V(-0.228, 0.306, 0), V(-0.222, 0.302, 0.032), V(-0.19, 0.288, 0.044), V(-0.1, 0.283, 0.043)], 0.0042, 6, 4), CHROME);
  k.add('flake', slab(sector(0, 0, R + 0.006, R + 0.013, 22, 152), 0.04, 0.005, [], 2, 2), MAROON, M(xf, yc, 0));
  k.add('flake', slab(sector(0, 0, R + 0.006, R + 0.013, 52, 200), 0.05, 0.006, [], 2, 2), MAROON, M(xr, yc, 0));
  k.add('metal', rbox(0.014, 0.026, 0.05, 0.004), CHROME, M(-0.232, 0.262, 0));
  k.add('lamp', rbox(0.006, 0.02, 0.044, 0.003), RED, M(-0.239, 0.262, 0));
  for (const s of [1, -1]) {
    k.add('metal', rod(V(-0.226, 0.25, s * 0.026), V(-0.226, 0.25, s * 0.046), 0.0022, 5), CHROME);
    k.add('lamp', latheX([[0.0001, -0.007], [0.006, -0.005], [0.007, 0.002], [0, 0.006]], 10), AMBER, M(-0.232, 0.25, s * 0.048, 0, Math.PI, 0));
    // Centre stand and footrests.
    k.add('metal', rod(V(-0.02, 0.112, s * 0.026), V(-0.032, Y0 + 0.004, s * 0.042), 0.0036, 6), CHROME);
    k.add('metal', rbox(0.016, 0.006, 0.01, 0.002), CHROME, M(-0.034, Y0 + 0.003, s * 0.044));
    k.add('satin', rod(V(-0.005, 0.104, s * 0.04), V(-0.01, 0.104, s * 0.072), 0.0042, 8), BLACK);
  }
  k.add('satin', box(0.15, 0.022, 0.006), BLACK, M(-0.085, 0.14, 0.046, 0, 0, 0.02));
}

// ---------------------------------------------------------------------------------- cache and API

const BUILDERS: Record<TokenId, (k: Kit) => void> = {
  auto: autoRickshaw,
  bike: motorcycle,
  '800': hatchback,
  mpv,
  sedan,
  bus,
};

const cache = new Map<TokenId, [Finish, THREE.BufferGeometry][]>();

function geometryFor(id: TokenId): [Finish, THREE.BufferGeometry][] {
  let parts = cache.get(id);
  if (!parts) {
    const k = new Kit();
    BUILDERS[id](k);
    k.centre();
    addBase(k);
    parts = k.merged();
    cache.set(id, parts);
  }
  return parts;
}

/**
 * A new token group for a player: the vehicle on its brass base, front towards +X, standing on
 * y = 0 and centred on the origin in X and Z (about 0.56 long at most, 0.5 tall). Geometry and
 * materials are shared with every other token of the same design; only the enamel ring's
 * material is chosen by `ring` (a CSS colour), cached per colour.
 */
export function buildToken(id: TokenId, ring: string): THREE.Group {
  const mats = finishes(), group = new THREE.Group();
  group.name = `token-${id}`;
  const add = (geo: THREE.BufferGeometry, mat: THREE.Material) => {
    const mesh = new THREE.Mesh(geo, mat);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
  };
  for (const [finish, geo] of geometryFor(id)) add(geo, mats[finish]);
  add(ringGeo(), ringMaterial(ring));
  return group;
}

/** Frees every cached token geometry and material; tokens built afterwards are modelled again. */
export function disposeTokens(): void {
  for (const parts of cache.values()) for (const [, g] of parts) g.dispose();
  cache.clear();
  ringGeometry?.dispose();
  ringGeometry = null;
  if (materials) for (const m of Object.values(materials)) m.dispose();
  materials = null;
  for (const m of ringMaterials.values()) m.dispose();
  ringMaterials.clear();
}
