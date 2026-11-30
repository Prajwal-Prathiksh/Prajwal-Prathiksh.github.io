// Motion for the site's own pages (the home page): a spring easing shared with the games' feel,
// an arrival choreography, scroll reveals, and layout changes that glide instead of jump. Page
// scripts import it; everything here does nothing when the visitor asks for reduced motion.

/** True when the visitor has asked the system for reduced motion. */
export const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)').matches;

/**
 * A CSS `linear()` easing sampled from a damped spring, and the milliseconds it takes to settle.
 * Browsers without `linear()` get a cubic-bezier with a similar overshoot.
 */
export function springEasing(stiffness = 210, damping = 19): { easing: string; duration: number } {
  let x = 0, v = 0, t = 0;
  const dt = 1 / 600, pts: number[] = [];
  while (t < 2) {
    const a = stiffness * (1 - x) - damping * v;
    v += a * dt; x += v * dt; t += dt;
    pts.push(x);
    if (t > 0.3 && Math.abs(1 - x) < 0.0015 && Math.abs(v) < 0.01) break;
  }
  const n = 48, out: string[] = [];
  for (let k = 0; k <= n; k++) out.push(pts[Math.min(pts.length - 1, Math.round((k / n) * (pts.length - 1)))].toFixed(4));
  out[n] = '1';
  return { easing: CSS.supports('animation-timing-function', 'linear(0, 1)') ? `linear(${out.join(', ')})` : 'cubic-bezier(.2,1.35,.35,1)', duration: t * 1000 };
}

/** A gentle spring for things settling into place, and a livelier one for a pop. */
const SETTLE = springEasing(170, 22);
const POP = springEasing(260, 16);

/** How an element arrives: it rises a little and fades in, settling on a soft spring. */
const RISE: Keyframe[] = [{ opacity: 0, transform: 'translateY(18px) scale(.985)' }, { opacity: 1, transform: 'none' }];

/**
 * Plays the page's arrival: every `[data-rise]` element on screen rises in, in document order a
 * beat apart; `[data-pop]` elements pop with a small turn. Elements below the fold wait and rise
 * as they scroll into view, once. Expects the page to have hidden `[data-rise]` and `[data-pop]`
 * until now with the `arriving` class on <html> (set before first paint), and removes it.
 */
export function arrive() {
  const root = document.documentElement;
  const done = () => root.classList.remove('arriving');
  if (reduceMotion) { done(); return; }
  const all = [...document.querySelectorAll<HTMLElement>('[data-rise], [data-pop]')];
  const onScreen = (el: HTMLElement) => el.getBoundingClientRect().top < innerHeight * 0.95;
  const play = (el: HTMLElement, delay: number) => {
    const pop = el.hasAttribute('data-pop');
    const s = pop ? POP : SETTLE;
    el.animate(pop ? [{ opacity: 0, transform: 'scale(.55) rotate(-10deg)' }, { opacity: 1, transform: 'none' }] : RISE,
      { duration: s.duration, easing: s.easing, delay, fill: 'backwards' });
  };
  // Below the fold: hidden until they scroll into view.
  const later = all.filter((el) => !onScreen(el));
  later.forEach((el) => { el.style.opacity = '0'; });
  all.filter(onScreen).forEach((el, k) => play(el, 40 + 55 * Math.min(k, 10)));
  done();
  const io = new IntersectionObserver((entries) => {
    let k = 0;
    for (const e of entries) {
      if (!e.isIntersecting) continue;
      const el = e.target as HTMLElement;
      io.unobserve(el);
      el.style.opacity = '';
      play(el, 60 * k++);
    }
  }, { rootMargin: '0px 0px -8% 0px' });
  later.forEach((el) => io.observe(el));
}

/** Where each `[data-flip]` item in `container` is laid out, in viewport pixels, leaving out any animation in progress. */
function measure(container: HTMLElement) {
  return new Map([...container.querySelectorAll<HTMLElement>('[data-flip]')].map((el) => {
    const r = el.getBoundingClientRect(), t = new DOMMatrixReadOnly(getComputedStyle(el).transform);
    return [el, { x: r.left - t.m41, y: r.top - t.m42, w: el.offsetWidth }] as const;
  }));
}

/** Springs every on-screen item from where `before` had it to where it is now, a beat apart. */
function glide(before: ReturnType<typeof measure>, now: ReturnType<typeof measure>) {
  let k = 0;
  for (const [el, n] of now) {
    const o = before.get(el);
    if (!o) continue;
    // Only what is on screen moves; the rest is out of sight anyway.
    if (n.y > innerHeight || n.y + el.offsetHeight < 0) continue;
    const dx = o.x - n.x, dy = o.y - n.y, s = Math.max(0.5, Math.min(2, o.w / n.w));
    if (Math.abs(dx) < 1 && Math.abs(dy) < 1 && Math.abs(s - 1) < 0.01) continue;
    // Measured from top-left corners, so the scale pivots there too.
    el.animate([{ transformOrigin: '0 0', transform: `translate(${dx}px, ${dy}px) scale(${s})` }, { transformOrigin: '0 0', transform: 'none' }],
      { duration: SETTLE.duration, easing: SETTLE.easing, delay: 16 * k++ });
  }
}

/**
 * Makes the `[data-flip]` elements inside the grid `container` glide to their new places when it
 * changes its number of columns: a phone turned, a window resized or zoomed past a breakpoint, or
 * the card size changed (`resizeCards`). Each element springs from where it was on screen (and its
 * old size, as a uniform scale) to where it now is. Small changes, such as a window dragged a few
 * pixels, just follow.
 * @returns a function that applies `change` (which alters the layout) and glides into the result.
 */
export function glideOnReflow(container: HTMLElement): (change: () => void) => void {
  const columns = () => getComputedStyle(container).gridTemplateColumns.split(' ').length;
  let last = measure(container), lastColumns = columns(), lastPortrait = innerHeight > innerWidth, queued = 0;
  addEventListener('resize', () => {
    queued ||= requestAnimationFrame(() => {
      queued = 0;
      const now = measure(container), cols = columns(), portrait = innerHeight > innerWidth;
      if (!reduceMotion && (cols !== lastColumns || portrait !== lastPortrait)) glide(last, now);
      last = now; lastColumns = cols; lastPortrait = portrait;
    });
  });
  return (change) => {
    const before = measure(container);
    change();
    const now = measure(container);
    if (!reduceMotion) glide(before, now);
    last = now; lastColumns = columns();
  };
}

/**
 * Lets a two-finger pinch on `container` choose how big its cards are, the way a photo grid
 * does: pinching apart steps up to bigger cards (fewer columns), pinching together to smaller
 * ones (more), gliding between them. The sizes are CSS lengths for `--card-min`; the choice is
 * remembered in this browser under `key`. Only the pinch on the grid itself is taken: the
 * browser's own zoom still works everywhere else, and one finger still scrolls.
 * @param apply - from `glideOnReflow`, so each step glides.
 */
export function pinchToResize(container: HTMLElement, sizes: string[], start: number, key: string, apply: (change: () => void) => void) {
  let level = start;
  try {
    const saved = Number(localStorage.getItem(key));
    if (Number.isInteger(saved) && saved >= 0 && saved < sizes.length && localStorage.getItem(key) !== null) level = saved;
  } catch { /* the default size */ }
  const set = (next: number) => {
    level = Math.max(0, Math.min(sizes.length - 1, next));
    container.style.setProperty('--card-min', sizes[level]);
  };
  set(level);
  // Touch events rather than pointer events: a two-finger touchmove can be claimed with
  // preventDefault (passive: false), which stops the browser turning the pinch into a page zoom
  // or pan and cancelling it. One-finger touches are left alone, so scrolling is untouched.
  let base = 0;
  const spread = (t: TouchList) => Math.hypot(t[0].clientX - t[1].clientX, t[0].clientY - t[1].clientY);
  container.addEventListener('touchstart', (e) => { if (e.touches.length === 2) base = spread(e.touches); }, { passive: true });
  container.addEventListener('touchmove', (e) => {
    if (e.touches.length !== 2) return;
    e.preventDefault();
    if (!base) { base = spread(e.touches); return; }
    const ratio = spread(e.touches) / base;
    // One step per clear pinch, then measure again from here, so a long pinch takes several steps.
    if (ratio > 1.25 || ratio < 0.8) {
      const next = level + (ratio > 1 ? 1 : -1);
      if (next >= 0 && next < sizes.length) {
        apply(() => set(next));
        navigator.vibrate?.(8);
        try { localStorage.setItem(key, String(level)); } catch { /* not remembered */ }
      }
      base = spread(e.touches);
    }
  }, { passive: false });
  container.addEventListener('touchend', (e) => { if (e.touches.length < 2) base = 0; }, { passive: true });
}
