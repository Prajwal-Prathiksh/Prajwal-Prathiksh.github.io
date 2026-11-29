// Logo Lagaan artwork: the option and hint-region types for data/logos.json, the SVG that shows
// an option, and the shuffle used to order rounds and options.

/** One of a round's three pictures, as stored in data/logos.json. */
export interface LogoArtwork {
  /** Site-relative URL of a standalone PNG. */
  asset: string;
  /** Pixel width of the PNG, used as the SVG viewBox width. */
  width: number;
  /** Pixel height of the PNG, used as the SVG viewBox height. */
  height: number;
  /** True for the original artwork; exactly one option per round is correct. */
  correct: boolean;
  /** Shown after the reveal: what this version looks like, or what was altered in it. */
  detail: string;
}

/**
 * An ellipse drawn around a detail that differs between a round's options. All four values are
 * percentages of the image (x and rx of its width, y and ry of its height), so one region fits
 * every option whatever its pixel size.
 */
export interface HintRegion {
  x: number;
  y: number;
  rx: number;
  ry: number;
}

/**
 * SVG markup showing `art` with a hint ring around each of `regions`. The same markup serves the
 * choice cards, the enlarged view and the results review, so rings line up in all of them; the
 * SVG is aria-hidden, so the surrounding button must carry the label.
 */
export function logoArt(
  art: LogoArtwork,
  regions: readonly HintRegion[] = [],
): string {
  const rings = regions
    .map(
      (r) =>
        `<ellipse class="hint-ring" cx="${(r.x / 100) * art.width}" cy="${(r.y / 100) * art.height}" rx="${(r.rx / 100) * art.width}" ry="${(r.ry / 100) * art.height}" vector-effect="non-scaling-stroke" />`,
    )
    .join('');
  return `<svg class="memory-art" viewBox="0 0 ${art.width} ${art.height}" aria-hidden="true" focusable="false" style="overflow:hidden"><image href="${art.asset}" width="${art.width}" height="${art.height}" /><g class="hint-rings">${rings}</g></svg>`;
}

/** A shuffled copy (Fisher-Yates with `Math.random`); `items` is left unchanged. Also used by Filmi Phuljhadi. */
export function shuffle<T>(items: readonly T[]): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
