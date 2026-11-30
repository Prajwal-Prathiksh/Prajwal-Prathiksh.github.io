// Where things sit on Silk Board's 3D board, in world units: each space's centre, size and
// facing, the space under a point, and the spots tokens, buildings and owner marks stand on.
// Pure arithmetic with no three.js objects, shared by the board texture and the scene.

/** Board face edge length; corners are `CORNER` deep, side spaces `SIDE` wide. */
export const BOARD = 10;
export const CORNER = 1.3;
export const SIDE = (BOARD - 2 * CORNER) / 9;
const H = BOARD / 2;

/** A space's place on the board. */
export interface SpaceFrame {
  /** Centre on the board face (y = 0). */
  x: number;
  z: number;
  /** Size along x and z. */
  sx: number;
  sz: number;
  /** Rotation of the space's artwork on the board texture, so it reads upright from outside. */
  rot: number;
  /** Outward normal in the x–z plane (towards the board's edge). */
  nx: number;
  nz: number;
  /** Camera azimuth that faces this space from outside the board. */
  az: number;
  /** Yaw a resting token takes on this space: facing along the direction of play. */
  yaw: number;
  corner: boolean;
}

const q = Math.SQRT1_2;

/** Space `i`'s frame. Play runs right to left along the bottom (+z) edge from Majestic at bottom right. */
export function frame(i: number): SpaceFrame {
  if (i === 0) return { x: H - CORNER / 2, z: H - CORNER / 2, sx: CORNER, sz: CORNER, rot: -Math.PI / 4, nx: q, nz: q, az: Math.PI / 4, yaw: Math.PI, corner: true };
  if (i === 10) return { x: -(H - CORNER / 2), z: H - CORNER / 2, sx: CORNER, sz: CORNER, rot: Math.PI / 4, nx: -q, nz: q, az: -Math.PI / 4, yaw: Math.PI / 2, corner: true };
  if (i === 20) return { x: -(H - CORNER / 2), z: -(H - CORNER / 2), sx: CORNER, sz: CORNER, rot: 3 * Math.PI / 4, nx: -q, nz: -q, az: -3 * Math.PI / 4, yaw: 0, corner: true };
  if (i === 30) return { x: H - CORNER / 2, z: -(H - CORNER / 2), sx: CORNER, sz: CORNER, rot: -3 * Math.PI / 4, nx: q, nz: -q, az: 3 * Math.PI / 4, yaw: -Math.PI / 2, corner: true };
  if (i < 10) return { x: H - CORNER - (i - 0.5) * SIDE, z: H - CORNER / 2, sx: SIDE, sz: CORNER, rot: 0, nx: 0, nz: 1, az: 0, yaw: Math.PI, corner: false };
  if (i < 20) return { x: -(H - CORNER / 2), z: H - CORNER - (i - 10.5) * SIDE, sx: CORNER, sz: SIDE, rot: Math.PI / 2, nx: -1, nz: 0, az: -Math.PI / 2, yaw: Math.PI / 2, corner: false };
  if (i < 30) return { x: -H + CORNER + (i - 20.5) * SIDE, z: -(H - CORNER / 2), sx: SIDE, sz: CORNER, rot: Math.PI, nx: 0, nz: -1, az: Math.PI, yaw: 0, corner: false };
  return { x: H - CORNER / 2, z: -H + CORNER + (i - 30.5) * SIDE, sx: CORNER, sz: SIDE, rot: -Math.PI / 2, nx: 1, nz: 0, az: Math.PI / 2, yaw: -Math.PI / 2, corner: false };
}

/** Card size on the board (x by z), and where the two decks lie in the centre (0 Kismat, 1 Lottery). */
export const CARD_W = 1.5;
export const CARD_D = 1.0;
export const PILES = [
  { x: -1.75, z: 1.7, yaw: 0.09 },
  { x: 1.75, z: 1.7, yaw: -0.09 },
] as const;

/** All 40 frames, computed once. */
export const FRAMES: readonly SpaceFrame[] = Array.from({ length: 40 }, (_, i) => frame(i));

/** The space under board point (x, z), or -1 for the centre or off the board. */
export function spaceAt(x: number, z: number): number {
  const X = x + H, Z = z + H;
  if (X < 0 || Z < 0 || X > BOARD || Z > BOARD) return -1;
  if (Z > BOARD - CORNER) { if (X > BOARD - CORNER) return 0; if (X < CORNER) return 10; return 1 + Math.floor((BOARD - CORNER - X) / SIDE); }
  if (Z < CORNER) { if (X < CORNER) return 20; if (X > BOARD - CORNER) return 30; return 21 + Math.floor((X - CORNER) / SIDE); }
  if (X < CORNER) return 11 + Math.floor((BOARD - CORNER - Z) / SIDE);
  if (X > BOARD - CORNER) return 31 + Math.floor((Z - CORNER) / SIDE);
  return -1;
}

/** Width of a token's round base on the board, in world units (its 0.285 radius at the scene's 1.3 scale, plus a gap). */
const TOKEN_SPAN = 0.8;

/**
 * Where a token stands on space `i` when `of` tokens share it, and the scale it takes there.
 * Tokens fill the space's open part (its outer end, clear of the colour band) in the grid that
 * lets them stay largest; alone, a token stands at full size, and a crowd shrinks to fit.
 * @param slot - 0-based place among the tokens on the space.
 * @returns x and z on the board, and the token's scale (1 is full size).
 */
export function tokenSpot(i: number, slot = 0, of = 1): [number, number, number] {
  const f = FRAMES[i];
  const across = f.corner ? CORNER - 0.1 : SIDE - 0.04;
  const depth = f.corner ? CORNER - 0.1 : CORNER * 0.78;
  const centre = f.corner ? 0 : CORNER * 0.11;
  let best = { cols: 1, rows: of, s: 0 };
  for (let cols = 1; cols <= of; cols++) {
    const rows = Math.ceil(of / cols);
    const s = Math.min(1, Math.min(across / cols, depth / rows) / TOKEN_SPAN);
    if (s > best.s + 1e-6) best = { cols, rows, s };
  }
  const { cols, rows } = best;
  const row = Math.floor(slot / cols), col = slot % cols;
  const inRow = Math.min(cols, of - row * cols);
  const offA = (col - (inRow - 1) / 2) * (across / cols);
  // Row 0 is the outermost, nearest the board's edge.
  const offD = centre + ((rows - 1) / 2 - row) * (depth / rows);
  return [f.x + f.nx * offD - f.nz * offA, f.z + f.nz * offD + f.nx * offA, best.s];
}

/**
 * Where buildings stand on locality `i`: on its colour band, which is the inner end of the
 * space. Returns the band's centre, the direction along it and the yaw buildings face.
 */
export function bandSpot(i: number): { x: number; z: number; tx: number; tz: number; yaw: number } {
  const f = FRAMES[i];
  const inward = CORNER / 2 - CORNER * 0.1;
  return { x: f.x - f.nx * inward, z: f.z - f.nz * inward, tx: -f.nz, tz: f.nx, yaw: Math.atan2(f.nx, f.nz) };
}
