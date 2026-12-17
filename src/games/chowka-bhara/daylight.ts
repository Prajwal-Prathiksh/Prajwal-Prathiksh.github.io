/**
 * Where the window's light falls on the page, for cowrie-tray.ts to shade its shells with
 * `incidentLight` and cast their shadows along `sun`. The light is a skewed pane of sunlight
 * centred above the board, kept off the board itself, plus a soft glow it throws across the room.
 * Nothing is drawn here: the model follows the `.floor`'s position on resize and scroll and asks
 * the tray to redraw through `onLightChange`.
 */
const floor = document.querySelector<HTMLElement>(".floor")!;
const shear = 0.51,
  slope = 0.14;

/** The floor's width in CSS pixels: the light's unit of length. 0 until the first measure. */
let scale = 0;
/** The pane's centre in viewport CSS pixels. */
let centreX = 0,
  centreY = 0;
/** The board's screen rectangle when last measured; the sunlight stops at its edge. */
let board = new DOMRect();
/** How far outside the board, as a fraction of its width, the sunlight takes to fade in. */
const fade = 0.05;
let relight: (() => void) | undefined;

/** How much of the pane's light reaches a point given relative to its centre, in floor widths. */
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

/** 0 on the board, rising to 1 a short distance outside it, so no sunlight reaches the play area. */
function offBoard(x: number, y: number) {
  const gap = Math.max(board.left - x, x - board.right, board.top - y, y - board.bottom);
  return Math.max(0, Math.min(1, gap / (fade * scale)));
}

/** The pane's sunlight at a viewport position in CSS pixels, with the board kept in shade. */
function sunlit(x: number, y: number) {
  return exposure((x - centreX) / scale, (y - centreY) / scale) * offBoard(x, y);
}

/** Direction from the window toward each object's shadow, in screen coordinates; fixed, as the light is. */
export const sun = { angle: 0.88, reach: 0.42 };

/** Direct and reflected daylight at a viewport position in CSS pixels, 0 to 1. */
export function incidentLight(x: number, y: number) {
  if (!scale) return 0;
  const dx = (x - centreX) / scale,
    dy = (y - centreY) / scale;
  return Math.min(
    1,
    sunlit(x, y) + 0.25 * Math.exp(-1.7 * (dx * dx + dy * dy)),
  );
}

/** Registers the throw tray's redraw, called whenever the light moves on screen (resize or scroll). */
export function onLightChange(draw: () => void) {
  relight = draw;
}

/** Re-measures the floor and moves the light with it. */
function measure() {
  const bounds = floor.getBoundingClientRect();
  scale = bounds.width;
  // The pane is centred above the board so its lower panes fall on the page's top-left corner;
  // the shear carries their bottom edge left of the centre, which is why the centre sits right of it.
  centreX = bounds.left + scale * 0.2;
  centreY = bounds.top - scale * 0.36;
  board = bounds;
  relight?.();
}

let measureFrame = 0;
/** A burst of scroll or resize events measures once, on the next frame. */
function measureSoon() {
  if (!measureFrame)
    measureFrame = requestAnimationFrame(() => {
      measureFrame = 0;
      measure();
    });
}
new ResizeObserver(measureSoon).observe(floor);
window.addEventListener("resize", measureSoon);
// Capture scrolling inside the game too: in a room the game scrolls in its own box, not the window.
document.addEventListener("scroll", measureSoon, { passive: true, capture: true });
measure();
