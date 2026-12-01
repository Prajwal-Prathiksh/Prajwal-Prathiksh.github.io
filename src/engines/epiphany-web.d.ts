// Types for the web half of the epiphany package, which src/engines/integration.mjs makes
// importable as `epiphany-web/...` from the package's web/ directory.

declare module 'epiphany-web/live.js' {
  /** A widget: an object (or module) with `mount`, or a loader that resolves to one. */
  type Widget =
    | { mount(stage: HTMLElement, props: Record<string, unknown>, figure: HTMLElement): void }
    | (() => unknown);
  /** Supplies the widget behind every <ep-live name="{name}"> figure on the page. */
  export function register(name: string, widget: Widget): void;
  /**
   * Lights up lines `lines` (numbers as the pseudocode shows them) of the algorithm labelled
   * `label` (without angle brackets), and turns the light off on its other lines; `[]` clears it.
   */
  export function lightLines(label: string, lines: number[]): void;
}

declare module 'epiphany-web/epiphany.css';
