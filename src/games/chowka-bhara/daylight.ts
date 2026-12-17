/**
 * The window light on the floor: a skewed pane of sunlight in the top-left corner of the page that
 * fades out at the board's edge, so it never falls on the squares in play, a few faint grains of dust that drift into
 * it now and then, and the highlights and cast shadows of every stone on the board. Runs on load
 * against the page's `.daylight` and `.motes` canvases and the `.floor`; cowrie-tray.ts lights
 * its shells from `incidentLight` and `sun`.
 * About 25 frames a second, every frame while `motion.busy`; nothing moves under reduced motion,
 * and the browser stops the loop while the tab is hidden.
 */
const sunlight = document.querySelector<HTMLCanvasElement>(".daylight")!;
const motes = document.querySelector<HTMLCanvasElement>(".motes")!;
const floor = document.querySelector<HTMLElement>(".floor")!;
const light = sunlight.getContext("2d")!;
const air = motes.getContext("2d")!;
const still = matchMedia("(prefers-reduced-motion: reduce)");
// Only the part of the pane over the corner is on screen, and each grain shows for about a third
// of its cycle, so a handful are lit at any moment.
const dust = Array.from({ length: 40 }, () => ({
  x: Math.random(),
  y: Math.random(),
  depth: Math.random(),
  phase: Math.random() * Math.PI * 2,
  /** How often the grain drifts into the light, in radians a second. */
  rate: 0.12 + Math.random() * 0.22,
}));
let width = 0,
  height = 0,
  scale = 0;
let time = 0,
  last = 0,
  lastLight = -1;
const shear = 0.51,
  slope = 0.14;

function resize() {
  const bounds = floor.getBoundingClientRect();
  width = motes.clientWidth;
  height = motes.clientHeight;
  scale = bounds.width;
  // The soft window edges need far fewer pixels than the individual grains of dust.
  for (const [ctx, ratio] of [
    [light, 0.5],
    [air, Math.min(1.5, devicePixelRatio)],
  ] as const) {
    ctx.canvas.width = Math.round(width * ratio);
    ctx.canvas.height = Math.round(height * ratio);
    ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  }
  lastLight = -1;
  paint();
}

/** Evaluate the same pane edges in window space for stones and airborne particles. */
function exposure(x: number, y: number) {
  const u = (x + shear * y) / (1 + slope * shear);
  const v = y - u * slope;
  const edge = Math.min(
    0.42 - Math.abs(u),
    0.71 - Math.abs(v),
    Math.abs(u) - 0.026,
    Math.abs(Math.abs(v) - 0.23) - 0.022,
  );
  return (
    Math.max(0, Math.min(1, (edge + 0.025) / 0.05)) *
    Math.max(0, 0.78 - 0.38 * v)
  );
}

let centreX = 0,
  centreY = 0;
/** The board's screen rectangle when the pane was last drawn; the sunlight stops at its edge. */
let board = new DOMRect();
/** How far outside the board, as a fraction of its width, the sunlight takes to fade in. */
const fade = 0.05;

/** 0 on the board, rising to 1 a short distance outside it, so no sunlight reaches the play area. */
function offBoard(x: number, y: number) {
  const gap = Math.max(board.left - x, x - board.right, board.top - y, y - board.bottom);
  return Math.max(0, Math.min(1, gap / (fade * scale)));
}

/** The pane's sunlight at a viewport position in CSS pixels, with the board kept in shade. */
function sunlit(x: number, y: number) {
  return exposure((x - centreX) / scale, (y - centreY) / scale) * offBoard(x, y);
}

/** How strongly every stone on the board is lit: the room's soft light, as the sun never reaches it. */
const roomLight = 0.42;
/** Direction from the window toward each object's shadow, in screen coordinates; fixed, as the light is. */
export const sun = { angle: 0.88, reach: 0.42 };
let relight: (() => void) | undefined;

/** Sample direct and reflected daylight at a viewport position in CSS pixels. */
export function incidentLight(x: number, y: number) {
  if (!scale) return 0;
  const dx = (x - centreX) / scale,
    dy = (y - centreY) / scale;
  return Math.min(
    1,
    sunlit(x, y) + 0.25 * Math.exp(-1.7 * (dx * dx + dy * dy)),
  );
}

/** The throw tray's lighting only needs repainting when the pane is redrawn (on resize or scroll). */
export function onLightChange(draw: () => void) {
  relight = draw;
}

// Use the artwork's own outlines so reflections end at the edge of each irregular pebble.
const silhouettes = new Map(
  [...document.querySelectorAll<SVGSymbolElement>('symbol[id^="pebble"]')].map(
    (symbol) =>
      [
        "#" + symbol.id,
        new Path2D(symbol.querySelector("path")!.getAttribute("d")!),
      ] as const,
  ),
);

/** Approximate rounded stones under an area light. The same screen-space direction
 * controls the warm face, reflected window and shadow even when a stone rotates. */
function shadeStones() {
  const angle = sun.angle;
  const dx = Math.cos(angle),
    dy = Math.sin(angle);
  const stones = [];
  for (const use of floor.querySelectorAll<SVGUseElement>(
    'use[href^="#pebble"]',
  )) {
    const matrix = use.getScreenCTM();
    if (!matrix || (!matrix.a && !matrix.b) || !use.getClientRects().length)
      continue;
    const id = use.href.baseVal;
    const shape = silhouettes.get(id)!;
    // Every pawn centres a 100-unit symbol on the origin of its own SVG.
    const transform = matrix.scale(use.width.baseVal.value / 100);
    const outline = new Path2D();
    outline.addPath(shape, transform);
    const x = matrix.e,
      y = matrix.f;
    const r = 33 * Math.hypot(transform.a, transform.b);
    const lit = incidentLight(x - r * dx * 0.48, y - r * dy * 0.48);
    const shade = incidentLight(x + r * dx * 0.62, y + r * dy * 0.62);
    const direct = Math.max(roomLight, sunlit(x, y));
    const polish = Number(id.at(-1)) / 5;
    stones.push({
      outline,
      x,
      y,
      r,
      lit,
      shade,
      direct,
      polish,
      amber: id.startsWith("#pebble2"),
    });
    // Cast onto the floor first. A lower sun projects a longer, softer shadow.
    const reach = r * sun.reach;
    air.save();
    air.translate(x + dx * reach, y + dy * reach);
    air.rotate(angle);
    air.scale(r * 1.48, r * 1.1);
    const shadow = air.createRadialGradient(0, 0, 0.22, 0, 0, 1);
    shadow.addColorStop(0, "#250900");
    shadow.addColorStop(0.65, "#270800b0");
    shadow.addColorStop(1, "#23060000");
    air.globalAlpha = direct * 0.74;
    air.fillStyle = shadow;
    air.fillRect(-1, -1, 2, 2);
    air.restore();
  }
  // Remove cast shadows from the visible faces, including clustered stones.
  air.globalCompositeOperation = "destination-out";
  air.fillStyle = "#000";
  for (const { outline } of stones) air.fill(outline);
  air.globalCompositeOperation = "source-over";
  for (const {
    outline,
    x,
    y,
    r,
    lit,
    shade,
    direct,
    polish,
    amber,
  } of stones) {
    const face = air.createLinearGradient(
      x - r * dx,
      y - r * dy,
      x + r * dx,
      y + r * dy,
    );
    face.addColorStop(0, `rgba(255,221,146,${0.04 + 0.29 * lit})`);
    face.addColorStop(0.36, `rgba(255,233,191,${0.105 * lit})`);
    face.addColorStop(0.68, `rgba(40,12,19,${0.04 + 0.13 * shade})`);
    // Soft transmitted colour at the thin rim, strongest on the honey-coloured stones.
    face.addColorStop(
      1,
      `rgba(255,126,53,${0.08 + shade * (amber ? 0.44 : 0.22)})`,
    );
    air.fillStyle = face;
    air.fill(outline);
    const gx = x - r * dx * (0.32 + 0.19 * polish),
      gy = y - r * dy * (0.53 - 0.17 * polish);
    const specular = air.createRadialGradient(
      gx,
      gy,
      0,
      gx,
      gy,
      r * (0.54 - 0.22 * polish),
    );
    specular.addColorStop(0, "#fffef1");
    specular.addColorStop(0.19, "#fff4ccbe");
    specular.addColorStop(0.55, "#ffeaae42");
    specular.addColorStop(1, "#ffdda400");
    air.globalAlpha = Math.min(1, 0.09 + direct * (0.64 + 0.46 * polish));
    air.fillStyle = specular;
    air.fill(outline);
    air.globalAlpha = 1;
  }
}

function paint() {
  if (!scale) return;
  const bounds = floor.getBoundingClientRect();
  // Centre the pane above the board so its lower panes fall on the page's top-left corner; the
  // shear carries their bottom edge left of the centre, which is why the centre sits right of it.
  // Whatever reaches further down is erased over the board.
  const cx = bounds.left + scale * 0.2;
  const cy = bounds.top - scale * 0.36;
  if (lastLight < 0) {
    lastLight = time;
    centreX = cx;
    centreY = cy;
    board = bounds;
    relight?.();
    light.clearRect(0, 0, width, height);
    light.save();
    light.translate(cx, cy);
    light.transform(1, slope, -shear, 1, 0, 0);
    const falloff = light.createLinearGradient(
      0,
      -0.71 * scale,
      0,
      0.71 * scale,
    );
    falloff.addColorStop(0, "#ffdd9263");
    falloff.addColorStop(0.5, "#ffcd7349");
    falloff.addColorStop(1, "#ffb95c24");
    light.fillStyle = falloff;
    light.beginPath();
    for (const x of [-0.42, 0.026]) {
      for (const y of [-0.71, -0.208, 0.252]) {
        light.rect(
          x * scale,
          y * scale,
          0.394 * scale,
          (y === -0.208 ? 0.416 : 0.458) * scale,
        );
      }
    }
    light.filter = `blur(${Math.max(2, scale * 0.006)}px)`;
    light.fill();
    light.globalAlpha = 0.38;
    light.filter = `blur(${scale * 0.047}px)`;
    light.fill();
    light.restore();
    // Erase the board's rectangle with a feathered edge, matching offBoard().
    const feather = fade * scale;
    light.save();
    light.globalCompositeOperation = "destination-out";
    light.filter = `blur(${feather / 2}px)`;
    light.fillRect(
      bounds.left - feather / 2,
      bounds.top - feather / 2,
      bounds.width + feather,
      bounds.height + feather,
    );
    light.restore();
  }
  air.clearRect(0, 0, width, height);
  shadeStones();
  for (const { x, y, depth, phase: p, rate } of dust) {
    // Visible only while the sine is high: a slow fade in and out, then a long absence.
    const shown = Math.max(0, Math.sin(time * rate + p) - 0.5) * 2;
    if (!shown) continue;
    // Layered irregular drift keeps nearby grains from moving in unison.
    const dx =
      x * 1.55 -
      0.775 +
      0.025 * Math.sin(time * 0.43 + p) +
      0.006 * Math.sin(time * 1.34 + 3 * p) +
      0.002 * Math.cos(time * 3 + p);
    const dy =
      y * 1.54 -
      0.77 +
      0.033 * Math.cos(time * 0.32 + p * 2) +
      0.004 * Math.cos(time * 1.47 + p) +
      0.001 * Math.sin(time * 4 + p);
    const px = cx + dx * scale,
      py = cy + dy * scale;
    const lit = exposure(dx, dy) * offBoard(px, py);
    if (!lit) continue;
    const radius = (0.45 + depth * 0.95) * Math.min(1.2, scale / 410);
    air.globalAlpha =
      shown * shown * lit * (0.12 + 0.18 * depth + 0.06 * Math.cos(time * 1.2 + p));
    air.fillStyle = "#fff2c2";
    air.beginPath();
    air.arc(px, py, radius, 0, Math.PI * 2);
    air.fill();
    air.globalAlpha *= 0.08;
    air.beginPath();
    air.arc(px, py, radius * 2.8, 0, Math.PI * 2);
    air.fill();
  }
  air.globalAlpha = 1;
}

/**
 * How many pawn or shell animations are running; while any is, the stones' light is redrawn every
 * frame so it keeps up with them. Each animation adds one when it starts and removes it when it ends.
 */
export const motion = { busy: 0 };

let frameId = 0;
/** A static pass still relights resized or switched boards when motion is disabled. */
function tick(now: number) {
  if (still.matches) return;
  if (now - last >= 40 || motion.busy) {
    time += Math.min(now - last, 100) / 1000;
    last = now;
    paint();
  }
  if (!still.matches) frameId = requestAnimationFrame(tick);
}
let resizeFrame = 0;
/** Resizing reallocates both canvases, so a burst of scroll or resize events does it once, on the next frame. */
function resizeSoon() {
  if (!resizeFrame)
    resizeFrame = requestAnimationFrame(() => {
      resizeFrame = 0;
      resize();
    });
}
new ResizeObserver(resizeSoon).observe(floor);
window.addEventListener("resize", resizeSoon);
// Capture scrolling inside the game too: in a room the game scrolls in its own box, not the window.
document.addEventListener("scroll", resizeSoon, { passive: true, capture: true });
still.onchange = () => {
  cancelAnimationFrame(frameId);
  resize();
  if (!still.matches) frameId = requestAnimationFrame(tick);
};
new MutationObserver(() => {
  if (still.matches) paint();
}).observe(floor, {
  attributes: true,
  subtree: true,
  attributeFilter: ["transform", "hidden", "style", "class"],
});
if (!still.matches) frameId = requestAnimationFrame(tick);
