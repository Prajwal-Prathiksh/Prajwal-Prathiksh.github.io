// Zen mode: the game area covers the whole screen. Where the browser allows it (desktop,
// Android, iPad) it also goes truly full screen. iPhone Safari allows that only for video, so
// there the CSS overlay does the job alone. Used by `ZenToggle.astro` and by pages that draw
// their own zen buttons.

/**
 * Wires zen mode for the page's `[data-zen]` element; does nothing when the page has none.
 * Buttons marked `data-zen-open` and `data-zen-exit` inside that element enter and leave it.
 * While on, the element has class `zen-on`, `<html>` has class `zen`, and the header's
 * `#theme-control` is moved inside the element so it stays reachable (and put back on exit).
 * Escape, or leaving native full screen, exits. Call once per page.
 */
export function setupZen(): void {
  const area = document.querySelector<HTMLElement>('[data-zen]');
  if (!area) return;
  // A page may show the toggle in more than one place (for example the setup screen and the
  // match bar), so focus goes to whichever copy is currently visible.
  const opens = [...area.querySelectorAll<HTMLButtonElement>('[data-zen-open]')];
  const exits = [...area.querySelectorAll<HTMLButtonElement>('[data-zen-exit]')];
  const themeControl = document.getElementById('theme-control');
  const themePosition = document.createComment('Theme control position');
  themeControl?.before(themePosition);
  const visible = (els: HTMLElement[]) => els.find((el) => el.getClientRects().length > 0);

  const on = () => area.classList.contains('zen-on');

  const leave = () => {
    if (!on()) return;
    area.classList.remove('zen-on');
    document.documentElement.classList.remove('zen');
    if (themeControl) themePosition.after(themeControl);
    if (document.fullscreenElement) document.exitFullscreen().catch(() => {});
    visible(opens)?.focus();
  };

  const enter = async () => {
    area.classList.add('zen-on');
    document.documentElement.classList.add('zen');
    if (themeControl) area.append(themeControl);
    visible(exits)?.focus();
    try {
      await area.requestFullscreen?.({ navigationUI: 'hide' });
    } catch {
      // Not allowed here; the overlay alone still works.
    }
  };

  opens.forEach((el) => el.addEventListener('click', enter));
  exits.forEach((el) => el.addEventListener('click', leave));
  // Esc in native full screen only fires this event, so keep the two in step.
  document.addEventListener('fullscreenchange', () => {
    if (!document.fullscreenElement) leave();
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') leave();
  });
}
