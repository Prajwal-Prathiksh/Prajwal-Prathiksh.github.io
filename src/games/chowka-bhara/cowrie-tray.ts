/**
 * The cowrie throw, drawn on the tray's canvas: orthographic shells, lit by the window light from
 * daylight.ts. Each shell is rendered per long-axis rotation once and cached, so a throw only
 * composites small shaded images. The page decides every throw; this module only shows it.
 */
import { incidentLight, onLightChange, sun } from "./daylight";
const clamp = (t: number) => Math.max(0, Math.min(1, t));
const tau = 2 * Math.PI;
const frames = 96;
const cache = new Map<number, HTMLCanvasElement>();

/** A stippled mantle in shell coordinates. Keep the markings attached to the back throughout a roll. */
const markings = Array.from({ length: 3 }, (_, variant) => {
  const spots = new Float32Array(128 * 128);
  let seed = 193 + variant * 191;
  const random = () => (seed = (seed * 16807) % 2147483647) / 2147483647;
  for (let row = 0; row < 22; row++) {
    for (let col = 0; col < 21; col++) {
      const cx = col * 6 + (row % 2) * 3 + random() * 3;
      const cy = row * 6 + random() * 3;
      const r = 1.1 + random() ** 2 * 2.1;
      const tint = 0.74 + 0.26 * random();
      for (
        let y = Math.max(0, Math.floor(cy) - 4);
        y <= Math.min(127, cy + 4);
        y++
      ) {
        for (
          let x = Math.max(0, Math.floor(cx) - 4);
          x <= Math.min(127, cx + 4);
          x++
        ) {
          const strength =
            tint *
            clamp((r + 0.65 - Math.hypot(x - cx, (y - cy) * 0.93)) * 0.85);
          spots[y * 128 + x] = Math.max(strength, spots[y * 128 + x]);
        }
      }
    }
  }
  return spots;
});

/** Sample the curved lip and teeth in shell coordinates, with light fixed above the floor. */
function shell(roll: number, variant: number) {
  const frame =
    ((Math.round((roll / tau) * frames) % frames) + frames) % frames;
  const key = variant * frames + frame;
  const cached = cache.get(key);
  if (cached) return cached;
  const canvas = document.createElement("canvas");
  canvas.width = 88;
  canvas.height = 120;
  const ctx = canvas.getContext("2d")!;
  const image = ctx.createImageData(88, 120);
  const angle = (tau * frame) / frames;
  const cos = Math.cos(angle),
    sin = Math.sin(angle);
  for (let row = 0; row < 120; row++) {
    const y = (row - 59.5) / 58;
    if (Math.abs(y) >= 1) continue;
    const radius =
      Math.pow(1 - y * y, 0.53) * (1 - 0.12 * y * y - 0.075 * y) +
      0.075 * Math.exp(-130 * (Math.abs(y) - 0.91) ** 2);
    const width = radius * Math.hypot(40 * cos, 31 * sin);
    for (let col = 0; col < 88; col++) {
      const x = (col - 43.5) / width;
      if (Math.abs(x) > 1) continue;
      const z = Math.sqrt(1 - x * x);
      const u = (radius * (40 * cos * x - 31 * sin * z)) / width;
      const v = (radius * (31 * sin * x + 40 * cos * z)) / width;
      const slit = u * radius + 0.05 * Math.sin(3.7 * y) + 0.028 * y;
      const gap = Math.abs(slit);
      const tip = clamp((Math.abs(y) - 0.76) * 5);
      if (tip > 0.86 && gap < (tip - 0.86) * 0.68 && Math.abs(v) > 0.55)
        continue;
      const ripple = Math.cos(
        49 * y + 0.64 * Math.sin(10 * y) + (slit < 0 ? 0.7 : 0) + gap * 2,
      );
      const ivory = clamp((v - 0.09) * 1.62);
      const lip = Math.exp(-10 * gap * gap) * ivory;
      const seam =
        ivory * clamp((0.083 + 0.043 * tip - 0.016 * ripple - gap) * 24);
      const dome = clamp((-v - 0.37) * 2.65) * clamp((0.8 - Math.abs(y)) * 9);
      const speck =
        markings[variant][
          Math.round(63 + 56 * y) * 128 + Math.round(63 + 52 * u)
        ] * dome;
      const fleck = Math.sin(32 * u + y * 13) * Math.cos(21 * y - u * 28);
      const mantle = clamp(dome * (0.76 + 0.15 * fleck - 0.24 * y));
      const end = clamp((Math.abs(y) - 0.72 - gap * gap * 0.85) * 8);
      const pale = clamp(speck + end);
      const cream = clamp(ivory * (1 - 0.55 * gap) + 0.3 * lip);
      const shade =
        0.57 + 0.48 * z * radius + lip * (0.1 * ripple - 0.07) + 0.24 * tip;
      const brown = 63 + variant * 10 + mantle * 100 + fleck * 10;
      const offset = (row * 88 + col) * 4;
      const surface = (
        base: number,
        edge: number,
        spot: number,
        inside: number,
      ) => {
        const shell = base + (edge - base) * cream;
        return (
          (shell + (spot - shell) * pale) * shade * (1 - seam) + inside * seam
        );
      };
      image.data[offset] = surface(brown, 265, 276, 71);
      image.data[offset + 1] = surface(
        29 + mantle * 47 + fleck * 6,
        236 - 34 * gap,
        237,
        46,
      );
      image.data[offset + 2] = surface(
        23 + mantle * 12 + fleck * 4,
        206 - 60 * gap,
        190,
        43,
      );
      image.data[offset + 3] = Math.min(255, (1 - Math.abs(x)) * width * 255);
    }
  }
  ctx.putImageData(image, 0, 0);
  cache.set(key, canvas);
  return canvas;
}

interface Pose {
  /** Resting coordinates relative to the throw area. */
  x: number;
  y: number;
  twist: number;
  roll: number;
}

/**
 * Where the shells rest after a throw, in two rows. `up` has one entry per shell, true for mouth
 * up; `turn` varies the scatter from throw to throw.
 */
function poses(up: boolean[], turn: number): Pose[] {
  const count = up.length;
  const columns = count / 2;
  return Array.from({ length: count }, (_, i) => {
    const phase = i * 17 + turn * 7;
    return {
      x:
        0.5 +
        ((i % columns) - (columns - 1) / 2) * (count === 4 ? 0.34 : 0.305) +
        0.035 * Math.sin(phase),
      y: (i < columns ? 0.29 : 0.71) + 0.047 * Math.cos(phase),
      twist: Math.sin(phase + 3) * 1.2,
      // Roll 0 shows the mouth.
      roll: (up[i] ? 0 : Math.PI) + Math.sin(i * 23 + turn) * 0.22,
    };
  });
}

const smooth = (t: number) => t * t * (3 - 2 * t);

/**
 * CSS pixels the canvas extends past the tray's box on every side (floor.css's `--bleed`), so
 * shadows thrown far by a high sun fade out instead of being cut off at the canvas edge.
 */
const BLEED = 28;

/** The tray on `canvas`, which it keeps sized to its CSS box; the pickup, flight and rebounds stay within the resting group's footprint. */
export function cowrieTray(canvas: HTMLCanvasElement) {
  const ctx = canvas.getContext("2d")!;
  let start = poses([true, false, true, false], 0),
    end = start;
  let progress = 1;
  let compact = false;
  // Generate the expensive shell angles in small idle batches before the first throw.
  if ("requestIdleCallback" in window && !matchMedia("(prefers-reduced-motion: reduce)").matches) {
    let next = 0;
    function warm(deadline: IdleDeadline) {
      const stop = performance.now() + 4;
      while (next < frames * 3 && deadline.timeRemaining() > 2 && performance.now() < stop) {
        shell(tau * Math.floor(next / 3) / frames, next % 3);
        next++;
      }
      if (next < frames * 3) window.requestIdleCallback(warm);
    }
    window.requestIdleCallback(warm);
  }
  const surface = document.createElement("canvas");
  surface.width = 88;
  surface.height = 120;
  const paint = surface.getContext("2d")!;
  onLightChange(() => {
    if (progress === 1) draw(1);
  });
  function draw(t: number) {
    progress = t;
    const W = canvas.width,
      H = canvas.height;
    if (!W || !H || !canvas.clientWidth) return;
    // The shells lie in the inner box; the bleed around it is room for their shadows.
    const pad = BLEED * (W / canvas.clientWidth);
    const w = W - 2 * pad,
      h = H - 2 * pad;
    const length = Math.min(h * 0.35, w / (end.length === 4 ? 3.4 : 4.5));
    const bounds = canvas.getBoundingClientRect();
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.clearRect(0, 0, W, H);
    ctx.translate(pad, pad);
    const sx = Math.cos(sun.angle),
      sy = Math.sin(sun.angle);
    const shells = end
      .map((to, i) => {
        const from = start[i];
        const gather = smooth(clamp(t / 0.19));
        const time = clamp((t - 0.19 - i * 0.009) / (0.71 + 0.04 * (i % 3)));
        const travel = 1 - (1 - time) ** 2;
        const blend = (a: number, b: number, centre: number) =>
          a * (1 - gather) + (centre * (1 - travel) + b * travel) * gather;
        const x = w * blend(from.x, to.x, 0.5 + ((i % 3) - 1) * 0.07);
        const y = h * blend(from.y, to.y, 0.72 - i * 0.035);
        const bounce = (a: number, b: number) => {
          const f = clamp((time - a) / (b - a));
          return 4 * f * (1 - f);
        };
        const height =
          0.105 * gather * (1 - time) +
          0.74 * bounce(0, 0.58) +
          0.15 * bounce(0.58, 0.85) +
          0.037 * bounce(0.85, 1);
        const spin = 1 - (1 - time) ** 1.6;
        const direction = i % 2 ? 1 : -1;
        const roll =
          from.roll +
          (to.roll - from.roll + direction * tau * (compact ? 1 : 1 + (i % 2))) * spin;
        const twist =
          from.twist + (to.twist - from.twist + (compact ? 0 : direction * tau)) * travel;
        const px = bounds.left + ((x + pad) * bounds.width) / W;
        const py = bounds.top + ((y + pad - height * h * 0.255) * bounds.height) / H;
        const radius = ((length * bounds.width) / W) * 0.32;
        const lit = incidentLight(
          px - sx * radius * 0.65,
          py - sy * radius * 0.65,
        );
        const bounceLight = incidentLight(
          px + sx * radius * 0.75,
          py + sy * radius * 0.75,
        );
        return { x, y, height, roll, twist, lit, bounceLight, i };
      })
      .sort((a, b) => a.height - b.height);
    for (const { x, y, height, lit, twist } of shells) {
      ctx.save();
      const reach = length * (0.085 + 0.34 * lit * sun.reach + height * 0.4);
      ctx.translate(x + sx * reach, y + sy * reach);
      ctx.rotate(twist);
      ctx.scale(
        length * (0.48 + height * 0.16),
        length * (0.67 + height * 0.18),
      );
      const shadow = ctx.createRadialGradient(0, 0, 0, 0, 0, 1);
      shadow.addColorStop(0, "#200801");
      shadow.addColorStop(1, "#20080100");
      ctx.globalAlpha = (0.82 + 0.18 * lit) / (1 + height * 4);
      ctx.fillStyle = shadow;
      ctx.fillRect(-1, -1, 2, 2);
      ctx.restore();
    }
    for (const { x, y, height, twist, roll, lit, bounceLight, i } of shells) {
      ctx.save();
      ctx.translate(x, y - height * h * 0.255);
      ctx.rotate(twist);
      const size = length * (1 + height * 0.32);
      // Turn the window direction into shell space so the glint stays on the lit edge during a tumble.
      paint.clearRect(0, 0, 88, 120);
      paint.drawImage(shell(roll, i % 3), 0, 0);
      paint.save();
      paint.globalCompositeOperation = "source-atop";
      const a = twist - sun.angle;
      const dx = -Math.cos(a),
        dy = Math.sin(a);
      const shade = paint.createLinearGradient(
        44 + dx * 38,
        60 + dy * 38,
        44 - dx * 45,
        60 - dy * 45,
      );
      shade.addColorStop(0, `rgba(255,246,195,${0.085 + lit * 0.49})`);
      shade.addColorStop(0.48, "rgba(240,188,127,.01)");
      shade.addColorStop(0.8, `rgba(79,33,11,${0.25 + lit * 0.13})`);
      shade.addColorStop(1, `rgba(255,155,72,${0.08 + 0.39 * bounceLight})`);
      paint.fillStyle = shade;
      paint.fillRect(0, 0, 88, 120);
      const side = Math.cos(roll) > 0.65 ? (dx < 0 ? -13 : 13) : 0;
      paint.translate(44 + side + dx * 11 + Math.sin(roll) * 7, 60 + dy * 21);
      paint.rotate(-0.19 * Math.sin(roll));
      paint.scale(0.52 + lit * 0.15, 1.12 + lit * 0.24);
      const spot = paint.createRadialGradient(0, 0, 0, 0, 0, 16);
      spot.addColorStop(0, "#fffef8");
      spot.addColorStop(0.32, "#fffff2ea");
      spot.addColorStop(1, "#fff7da00");
      paint.globalAlpha = 0.46 + 0.54 * lit;
      paint.fillStyle = spot;
      paint.fillRect(-16, -16, 32, 32);
      paint.fillStyle = "rgba(255,255,255,.76)";
      paint.beginPath();
      paint.ellipse(-3, -1, 2.4, 4.8, 0.21, 0, tau);
      paint.fill();
      paint.restore();
      ctx.scale(1 + 0.033 * Math.sin(i * 4), 1 + 0.035 * Math.cos(i * 3));
      ctx.drawImage(surface, -size * 0.367, -size / 2, size * 0.734, size);
      ctx.restore();
    }
  }
  new ResizeObserver(() => {
    const scale = Math.min(3, devicePixelRatio);
    canvas.width = Math.round(canvas.clientWidth * scale);
    canvas.height = Math.round(canvas.clientHeight * scale);
    draw(progress);
  }).observe(canvas);
  return {
    /** Shows the shells at rest as `up` says, without a throw; also sets how many there are. */
    show(up: boolean[], turn = 0) {
      start = end = poses(up, turn);
      draw(1);
    },
    /**
     * Starts a throw from where the shells lie to `up`. Returns the frame painter: call it with
     * progress from 0 to 1 (pickup, flight, two rebounds, rest).
     */
    toss(up: boolean[], turn: number, fast: boolean) {
      compact = fast;
      start = end.length === up.length ? end : poses(up.map((_, i) => i % 2 === 0), turn);
      end = poses(up, turn);
      return draw;
    },
  };
}
