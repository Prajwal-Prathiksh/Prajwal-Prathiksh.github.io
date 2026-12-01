// Moving the camera round Silk Board's table by hand, the way map and board apps do it.
//
//   Touch:     one finger drags the board; pinch zooms; two fingers twisting turn it, and two
//              fingers sliding up or down together tilt it.
//   Mouse:     drag moves the board; right-drag (or Ctrl, ⌘ or Shift with a drag) turns and
//              tilts it; the wheel zooms towards the pointer.
//   Touchpad:  two-finger scroll moves the board; pinch zooms; Shift with a scroll turns it.
//
// Moving and zooming keep the point of the board under the finger or pointer where it is, so
// the board follows the hand. A flick keeps the board gliding for a moment.
//
// The scene owns this module: it hands over the camera through a `CameraRig`, calls `update`
// every frame, and turns input off (`enabled`) while it animates the camera itself.

import * as THREE from 'three';

/** Where the camera is, as the scene keeps it: orbiting `target` at distance `r`. */
export interface Orbit {
  target: THREE.Vector3;
  r: number;
  /** Angle from straight overhead (radians). */
  polar: number;
  /** Angle round the board (radians; 0 looks from the +z side). */
  az: number;
}

/** The scene's side: reading and setting the camera, and finding the board under a screen point. */
export interface CameraRig {
  read(): Orbit;
  apply(o: Orbit): void;
  /** The point on the board's plane under client point (x, y), or null when the ray misses it. */
  ground(x: number, y: number): THREE.Vector3 | null;
}

/** How far the camera's target may stray from the board's centre along x and z. */
const BOUND = 5.6;
/** Pixels a two-finger gesture moves before it is read as a tilt or as a pinch-and-turn. */
const DECIDE_PX = 10;

type Mode = 'pan' | 'orbit' | 'two' | 'tilt' | 'transform' | null;

export class Gestures {
  /** False while the scene moves the camera itself (a space in focus): input is ignored. */
  enabled = true;
  minDistance = 1;
  maxDistance = 100;
  minPolar = 0.12;
  maxPolar = 1.15;
  /** Called whenever a hand moves the view. */
  onMove: () => void = () => {};

  private pointers = new Map<number, { x: number; y: number; type: string }>();
  private mode: Mode = null;
  /** The two-finger gesture as it began, to tell a tilt from a pinch or a turn. */
  private start: { mid: { x: number; y: number }; dist: number; angle: number; a: { x: number; y: number }; b: { x: number; y: number } } | null = null;
  /** The last two-finger frame: midpoint, spread and angle. */
  private last: { mid: { x: number; y: number }; dist: number; angle: number } | null = null;
  /** The board's glide after a flick: world units per millisecond. */
  private glide = new THREE.Vector3();
  private moves: { t: number; d: THREE.Vector3 }[] = [];
  /** Whether the last wheel events came from a touchpad, kept for a moment so one scroll is read one way. */
  private pad = { is: false, until: 0 };
  private gestureScale = 1;
  private gestureRotation = 0;

  constructor(private el: HTMLElement, private rig: CameraRig) {
    el.style.touchAction = 'none';
    el.addEventListener('pointerdown', this.down);
    el.addEventListener('pointermove', this.move);
    el.addEventListener('pointerup', this.up);
    el.addEventListener('pointercancel', this.up);
    el.addEventListener('wheel', this.wheel, { passive: false });
    el.addEventListener('contextmenu', this.menu);
    // Safari on a Mac reports touchpad pinches and turns as gesture events.
    el.addEventListener('gesturestart', this.gestureStart as EventListener);
    el.addEventListener('gesturechange', this.gestureChange as EventListener);
  }

  dispose() {
    const el = this.el;
    el.removeEventListener('pointerdown', this.down);
    el.removeEventListener('pointermove', this.move);
    el.removeEventListener('pointerup', this.up);
    el.removeEventListener('pointercancel', this.up);
    el.removeEventListener('wheel', this.wheel);
    el.removeEventListener('contextmenu', this.menu);
    el.removeEventListener('gesturestart', this.gestureStart as EventListener);
    el.removeEventListener('gesturechange', this.gestureChange as EventListener);
  }

  /** Whether a hand is on the board now. */
  get active(): boolean { return this.pointers.size > 0; }

  /** One frame: carries a flick's glide on, slowing it. Returns true while it is still moving. */
  update(dt: number): boolean {
    if (this.active || this.glide.lengthSq() < 1e-10) return false;
    const o = this.rig.read();
    o.target.addScaledVector(this.glide, dt);
    this.clamp(o);
    this.rig.apply(o);
    this.glide.multiplyScalar(Math.exp(-dt / 220));
    this.onMove();
    return true;
  }

  /** Stops a glide (the scene is about to move the camera itself). */
  halt() { this.glide.set(0, 0, 0); }

  private clamp(o: Orbit) {
    o.target.x = Math.max(-BOUND, Math.min(BOUND, o.target.x));
    o.target.z = Math.max(-BOUND, Math.min(BOUND, o.target.z));
    o.r = Math.max(this.minDistance, Math.min(this.maxDistance, o.r));
    o.polar = Math.max(this.minPolar, Math.min(this.maxPolar, o.polar));
  }

  /** Moves the board so the point under (x0, y0) ends up under (x1, y1). */
  private drag(o: Orbit, x0: number, y0: number, x1: number, y1: number): THREE.Vector3 | null {
    this.rig.apply(o);
    const a = this.rig.ground(x0, y0), b = this.rig.ground(x1, y1);
    if (!a || !b) return null;
    const d = a.sub(b);
    d.y = 0;
    o.target.add(d);
    return d;
  }

  /** Zooms by `factor` (below 1 is closer), keeping the board point under (x, y) in place. */
  private zoomAt(o: Orbit, x: number, y: number, factor: number) {
    this.rig.apply(o);
    const before = this.rig.ground(x, y);
    o.r = Math.max(this.minDistance, Math.min(this.maxDistance, o.r * factor));
    this.rig.apply(o);
    const after = this.rig.ground(x, y);
    if (before && after) { const d = before.sub(after); d.y = 0; o.target.add(d); }
  }

  /** Turns the board by `angle` (radians, clockwise on screen) about the board point under (x, y). */
  private turnAt(o: Orbit, x: number, y: number, angle: number) {
    this.rig.apply(o);
    const pivot = this.rig.ground(x, y);
    o.az += angle;
    if (pivot) {
      // The camera's target swings round the pivot with it, so the pivot stays put on screen.
      const dx = o.target.x - pivot.x, dz = o.target.z - pivot.z, c = Math.cos(angle), s = Math.sin(angle);
      o.target.x = pivot.x + dx * c + dz * s;
      o.target.z = pivot.z - dx * s + dz * c;
    }
  }

  private finish(o: Orbit) {
    this.clamp(o);
    this.rig.apply(o);
    this.onMove();
  }

  private two() {
    const [a, b] = [...this.pointers.values()];
    return { a, b, mid: { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }, dist: Math.hypot(b.x - a.x, b.y - a.y), angle: Math.atan2(b.y - a.y, b.x - a.x) };
  }

  private down = (e: PointerEvent) => {
    if (!this.enabled) return;
    this.halt();
    this.el.setPointerCapture?.(e.pointerId);
    this.pointers.set(e.pointerId, { x: e.clientX, y: e.clientY, type: e.pointerType });
    this.moves = [];
    if (e.pointerType === 'mouse') {
      this.mode = e.button === 2 || e.button === 1 || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey ? 'orbit' : 'pan';
      return;
    }
    if (this.pointers.size === 1) this.mode = 'pan';
    else if (this.pointers.size === 2) {
      const t = this.two();
      this.mode = 'two';
      this.start = { mid: t.mid, dist: t.dist, angle: t.angle, a: { ...t.a }, b: { ...t.b } };
      this.last = { mid: t.mid, dist: t.dist, angle: t.angle };
    }
  };

  private move = (e: PointerEvent) => {
    const p = this.pointers.get(e.pointerId);
    if (!p || !this.enabled) return;
    const x0 = p.x, y0 = p.y;
    p.x = e.clientX; p.y = e.clientY;
    const o = this.rig.read();
    if (this.mode === 'pan' && this.pointers.size === 1) {
      const d = this.drag(o, x0, y0, p.x, p.y);
      if (d) { this.moves.push({ t: e.timeStamp, d: d.clone() }); if (this.moves.length > 6) this.moves.shift(); }
      this.finish(o);
      return;
    }
    if (this.mode === 'orbit') {
      // Across turns the board, up and down tilts it, as a turntable would.
      o.az -= ((p.x - x0) / this.el.clientWidth) * Math.PI * 1.4;
      o.polar -= ((p.y - y0) / this.el.clientHeight) * Math.PI * 0.9;
      this.finish(o);
      return;
    }
    if (this.pointers.size < 2 || !this.last || !this.start) return;
    const t = this.two();
    if (this.mode === 'two') {
      const s = this.start;
      const da = { x: t.a.x - s.a.x, y: t.a.y - s.a.y }, db = { x: t.b.x - s.b.x, y: t.b.y - s.b.y };
      if (Math.max(Math.hypot(da.x, da.y), Math.hypot(db.x, db.y)) < DECIDE_PX) return;
      // Both fingers sliding the same way up or down, keeping their spread and angle: a tilt.
      const vertical = Math.sign(da.y) === Math.sign(db.y) && Math.abs(da.y) > Math.abs(da.x) * 1.5 && Math.abs(db.y) > Math.abs(db.x) * 1.5;
      const steady = Math.abs(t.dist - s.dist) < s.dist * 0.12 && Math.abs(wrap(t.angle - s.angle)) < 0.12;
      this.mode = vertical && steady ? 'tilt' : 'transform';
    }
    const l = this.last;
    if (this.mode === 'tilt') {
      o.polar -= ((t.mid.y - l.mid.y) / this.el.clientHeight) * Math.PI * 0.8;
      this.finish(o);
    } else {
      // Turn and zoom about the fingers, then move with their midpoint: the board stays under them.
      this.turnAt(o, l.mid.x, l.mid.y, wrap(t.angle - l.angle));
      if (t.dist > 0 && l.dist > 0) this.zoomAt(o, l.mid.x, l.mid.y, l.dist / t.dist);
      this.drag(o, l.mid.x, l.mid.y, t.mid.x, t.mid.y);
      this.finish(o);
    }
    this.last = { mid: t.mid, dist: t.dist, angle: t.angle };
  };

  private up = (e: PointerEvent) => {
    if (!this.pointers.has(e.pointerId)) return;
    this.pointers.delete(e.pointerId);
    this.el.releasePointerCapture?.(e.pointerId);
    if (this.pointers.size === 1 && e.pointerType !== 'mouse') {
      // One finger lifted from a two-finger gesture: the other carries on moving the board.
      this.mode = 'pan';
      this.start = this.last = null;
      this.moves = [];
      return;
    }
    if (this.pointers.size) return;
    // A flick: the last few moves' speed, if the hand was still moving when it let go.
    const recent = this.moves.filter((m) => e.timeStamp - m.t < 90);
    if (this.mode === 'pan' && recent.length >= 2) {
      const span = Math.max(16, e.timeStamp - recent[0].t);
      this.glide.set(0, 0, 0);
      for (const m of recent) this.glide.add(m.d);
      this.glide.divideScalar(span);
      if (this.glide.length() < 0.0015) this.glide.set(0, 0, 0);
    }
    this.mode = null;
    this.start = this.last = null;
  };

  private wheel = (e: WheelEvent) => {
    if (!this.enabled) return;
    e.preventDefault();
    this.halt();
    const unit = e.deltaMode === 1 ? 16 : e.deltaMode === 2 ? this.el.clientHeight : 1;
    const dx = e.deltaX * unit, dy = e.deltaY * unit;
    const o = this.rig.read();
    if (e.ctrlKey || e.metaKey) {
      // A touchpad pinch (browsers send it as a wheel with Ctrl held), or Ctrl with the wheel.
      this.zoomAt(o, e.clientX, e.clientY, Math.exp(dy * 0.01));
    } else if (e.shiftKey) {
      // Some browsers turn a Shift-scroll into a sideways one.
      this.turnAt(o, e.clientX, e.clientY, (dx || dy) * 0.004);
    } else {
      // A mouse wheel moves in whole notches with nothing sideways; a touchpad scrolls finely and
      // in both directions. A scroll keeps its reading for a moment, so a fast swipe on a touchpad
      // is not taken for a wheel halfway through.
      const now = e.timeStamp;
      if (now > this.pad.until) this.pad.is = dx !== 0 || (Math.abs(dy) < 50 && !Number.isInteger(dy)) || (Math.abs(dy) < 16 && dy !== 0);
      this.pad.until = now + 250;
      if (this.pad.is) this.drag(o, e.clientX, e.clientY, e.clientX - dx, e.clientY - dy);
      else this.zoomAt(o, e.clientX, e.clientY, Math.exp(dy * 0.0015));
    }
    this.finish(o);
  };

  private menu = (e: Event) => e.preventDefault();

  private gestureStart = (e: Event & { scale?: number; rotation?: number }) => {
    e.preventDefault();
    this.gestureScale = e.scale ?? 1;
    this.gestureRotation = e.rotation ?? 0;
  };

  private gestureChange = (e: Event & { scale?: number; rotation?: number; clientX?: number; clientY?: number }) => {
    if (!this.enabled) return;
    e.preventDefault();
    const o = this.rig.read();
    const x = e.clientX ?? this.el.clientWidth / 2, y = e.clientY ?? this.el.clientHeight / 2;
    const scale = e.scale ?? 1, rotation = e.rotation ?? 0;
    this.turnAt(o, x, y, ((rotation - this.gestureRotation) * Math.PI) / 180);
    this.zoomAt(o, x, y, this.gestureScale / scale);
    this.gestureScale = scale;
    this.gestureRotation = rotation;
    this.finish(o);
  };
}

/** An angle wrapped to (−π, π]. */
const wrap = (a: number) => Math.atan2(Math.sin(a), Math.cos(a));
