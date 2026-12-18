// A small value network over sparse inputs, game-independent: one hidden layer of ReLU units and a
// linear output. A game's features module turns a position into the indices of the inputs that are
// on and their values; this module runs the network on them, makes new networks, and packs them
// into the compact JSON file the page downloads. Hexapur's net.ts and its training tools use it.
//
// The first layer only adds up the weight columns of the inputs that are on, so a position costs
// (inputs on) × (hidden units), however many inputs the layout has.

/** A network in memory. */
export interface NetModel {
  /** The input layout's size; a file for another layout is refused (see `unpackNet`). */
  inputs: number;
  /** Hidden units; a multiple of 8 (see `forward`). */
  hidden: number;
  /** Input-major first-layer weights: input i's column is `w1[i * hidden .. (i + 1) * hidden)`. */
  w1: Float32Array;
  b1: Float32Array;
  w2: Float32Array;
  b2: number;
  /** Training rounds behind it, counted across runs. */
  generation: number;
  /** Self-play games it has been trained on, across runs. */
  games: number;
  /** Free-form notes from training, such as the last arena check. */
  metrics?: Record<string, unknown>;
}

/** A seeded generator in [0, 1) (a linear congruential one: plenty for initial weights and training's shuffles). */
export function seeded(seed: number): () => number {
  let r = seed >>> 0 || 1;
  return () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
}

/**
 * A new network: random first-layer weights (He initialisation over `active`, the typical number
 * of inputs on, seeded for reproducible runs) and a zero output layer, so its output starts at 0.
 */
export function newNet(inputs: number, hidden: number, active: number, seed = 1): NetModel {
  if (hidden % 8) throw new Error('hidden must be a multiple of 8');
  const random = seeded(seed);
  const gauss = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
  const w1 = new Float32Array(inputs * hidden);
  for (let k = 0; k < w1.length; k++) w1[k] = gauss() * Math.sqrt(2 / active);
  return { inputs, hidden, w1, b1: new Float32Array(hidden).fill(0.01), w2: new Float32Array(hidden), b2: 0, generation: 0, games: 0 };
}

let hiddenBuf = new Float32Array(256);

/**
 * The network on a sparse input (`count` entries of `idx` and `val`): returns the output, and
 * leaves the hidden activations in `keep` when given (training needs them for the backward
 * pass). The first layer runs eight hidden units at a time in local variables across every input
 * that is on, which V8 keeps in registers; that is why `hidden` must be a multiple of 8.
 */
export function forward(m: NetModel, idx: ArrayLike<number>, val: ArrayLike<number>, count: number, keep: Float32Array | null): number {
  const H = m.hidden;
  if (hiddenBuf.length < H) hiddenBuf = new Float32Array(H);
  const h = keep ?? hiddenBuf;
  const w1 = m.w1, b1 = m.b1, w2 = m.w2;
  let out = m.b2;
  for (let j = 0; j < H; j += 8) {
    let a0 = b1[j], a1 = b1[j + 1], a2 = b1[j + 2], a3 = b1[j + 3], a4 = b1[j + 4], a5 = b1[j + 5], a6 = b1[j + 6], a7 = b1[j + 7];
    for (let k = 0; k < count; k++) {
      const c = idx[k] * H + j, v = val[k];
      a0 += v * w1[c]; a1 += v * w1[c + 1]; a2 += v * w1[c + 2]; a3 += v * w1[c + 3];
      a4 += v * w1[c + 4]; a5 += v * w1[c + 5]; a6 += v * w1[c + 6]; a7 += v * w1[c + 7];
    }
    h[j] = a0 > 0 ? a0 : 0; h[j + 1] = a1 > 0 ? a1 : 0; h[j + 2] = a2 > 0 ? a2 : 0; h[j + 3] = a3 > 0 ? a3 : 0;
    h[j + 4] = a4 > 0 ? a4 : 0; h[j + 5] = a5 > 0 ? a5 : 0; h[j + 6] = a6 > 0 ? a6 : 0; h[j + 7] = a7 > 0 ? a7 : 0;
    for (let t = 0; t < 8; t++) out += h[j + t] * w2[j + t];
  }
  return out;
}

/**
 * The network's output for many positions that differ little from each other, as a search's
 * candidate positions do: each slot (one per viewer, say) keeps a reference input and its
 * first-layer sums, and a new input only adds the columns of the inputs that differ from the
 * reference, instead of all of them. When more than an eighth differ, the new input is computed
 * in full and becomes the slot's reference. Inputs must list their indices in increasing order. The result
 * matches `forward` to float32 rounding (about 1e-6); sums always start from a reference computed
 * in full, never from another incremental result, so the error does not grow.
 */
export class IncrementalForward {
  private model: NetModel | null = null;
  private refIdx: Uint16Array[] = [];
  private refVal: Float32Array[] = [];
  private refCount: number[] = [];
  private refSum: Float32Array[] = [];
  /** The changed inputs of the current call: index and value to add (negative to take out). */
  private dIdx: Uint32Array;
  private dVal: Float32Array;
  /** Inputs whose columns were added, across calls: with `full`, how much work the reference saves. */
  touched = 0;
  /** Inputs that would have been added by `forward`, across calls. */
  full = 0;

  constructor(readonly slots: number, readonly maxActive: number) {
    this.dIdx = new Uint32Array(2 * maxActive);
    this.dVal = new Float32Array(2 * maxActive);
  }

  /** The output for input `idx`/`val` (`count` entries, indices increasing) in `slot`, under model `m`. */
  run(m: NetModel, slot: number, idx: ArrayLike<number>, val: ArrayLike<number>, count: number): number {
    if (m !== this.model || this.refSum[0]?.length !== m.hidden) this.reset(m);
    this.full += count;
    const rIdx = this.refIdx[slot], rVal = this.refVal[slot], rCount = this.refCount[slot];
    const dIdx = this.dIdx, dVal = this.dVal;
    // One merge pass lists what changed. Past an eighth of the input, the new input becomes the
    // reference: a search's positions cluster around the position it searches from, and a close
    // reference keeps later changes small. On Hexapur's searches an eighth adds about a tenth of
    // the columns `forward` would; a quarter or a half (fewer full passes) adds more in total.
    let d = 0;
    if (rCount >= 0) {
      const limit = count >> 4;
      let i = 0, j = 0;
      while ((i < count || j < rCount) && d <= limit) {
        const a = i < count ? idx[i] : 0x7fffffff, b = j < rCount ? rIdx[j] : 0x7fffffff;
        if (a === b) { const x = val[i] - rVal[j]; if (x !== 0) { dIdx[d] = a; dVal[d++] = x; } i++; j++; }
        else if (a < b) { dIdx[d] = a; dVal[d++] = val[i++]; }
        else { dIdx[d] = b; dVal[d++] = -rVal[j++]; }
      }
      if (d <= limit) {
        this.touched += d;
        return this.finish(m, this.refSum[slot], dIdx, dVal, d);
      }
    }
    this.touched += count;
    for (let k = 0; k < count; k++) { rIdx[k] = idx[k]; rVal[k] = val[k]; }
    this.refCount[slot] = count;
    return this.finish(m, m.b1, rIdx, rVal, count, this.refSum[slot]);
  }

  /** Adds `count` columns to the sums `from`, in registers as `forward` does, and runs the rest of the network; keeps the sums in `save` when given. */
  private finish(m: NetModel, from: Float32Array, idx: ArrayLike<number>, val: ArrayLike<number>, count: number, save?: Float32Array): number {
    const H = m.hidden, w1 = m.w1, w2 = m.w2;
    let out = m.b2;
    for (let j = 0; j < H; j += 8) {
      let a0 = from[j], a1 = from[j + 1], a2 = from[j + 2], a3 = from[j + 3], a4 = from[j + 4], a5 = from[j + 5], a6 = from[j + 6], a7 = from[j + 7];
      for (let k = 0; k < count; k++) {
        const c = idx[k] * H + j, v = val[k];
        a0 += v * w1[c]; a1 += v * w1[c + 1]; a2 += v * w1[c + 2]; a3 += v * w1[c + 3];
        a4 += v * w1[c + 4]; a5 += v * w1[c + 5]; a6 += v * w1[c + 6]; a7 += v * w1[c + 7];
      }
      if (save) { save[j] = a0; save[j + 1] = a1; save[j + 2] = a2; save[j + 3] = a3; save[j + 4] = a4; save[j + 5] = a5; save[j + 6] = a6; save[j + 7] = a7; }
      if (a0 > 0) out += a0 * w2[j]; if (a1 > 0) out += a1 * w2[j + 1]; if (a2 > 0) out += a2 * w2[j + 2]; if (a3 > 0) out += a3 * w2[j + 3];
      if (a4 > 0) out += a4 * w2[j + 4]; if (a5 > 0) out += a5 * w2[j + 5]; if (a6 > 0) out += a6 * w2[j + 6]; if (a7 > 0) out += a7 * w2[j + 7];
    }
    return out;
  }

  /** Forgets every reference, for a new model (weights changed in place need this too). */
  reset(m: NetModel): void {
    this.model = m;
    const H = m.hidden;
    this.refIdx = Array.from({ length: this.slots }, () => new Uint16Array(this.maxActive));
    this.refVal = Array.from({ length: this.slots }, () => new Float32Array(this.maxActive));
    this.refSum = Array.from({ length: this.slots }, () => new Float32Array(H));
    this.refCount = new Array<number>(this.slots).fill(-1);
  }
}

/**
 * Adds the gradient of the output with respect to every weight, times `grad`, into `g` (laid out
 * as w1, b1, w2, b2, the order `Adam` updates them in), for the input `idx`/`val` whose hidden
 * activations `h` the forward pass left. Only the columns of the inputs that are on are touched.
 */
export function backward(m: NetModel, idx: ArrayLike<number>, val: ArrayLike<number>, count: number, h: Float32Array, grad: number, g: Float32Array): void {
  const H = m.hidden, w2 = m.w2;
  const b1At = m.w1.length, w2At = b1At + H, b2At = w2At + H;
  for (let j = 0; j < H; j++) {
    g[w2At + j] += grad * h[j];
    if (h[j] <= 0) continue;
    const d = grad * w2[j];
    g[b1At + j] += d;
    for (let k = 0; k < count; k++) g[idx[k] * H + j] += d * val[k];
  }
  g[b2At] += grad;
}

/**
 * Adam over a network's weights, sparse in the first layer: `step` updates only the first-layer
 * columns listed in `touched` (the inputs on in the batch), plus the small layers, and clears
 * their gradients, so a step costs what the batch touched, not the whole layout.
 */
export class Adam {
  readonly m: Float32Array;
  readonly v: Float32Array;
  t = 0;
  constructor(readonly net: NetModel, readonly rate: number, readonly beta1 = 0.9, readonly beta2 = 0.999) {
    const n = net.w1.length + 2 * net.hidden + 1;
    this.m = new Float32Array(n);
    this.v = new Float32Array(n);
  }
  /** A gradient buffer the size of the network, laid out as `backward` writes it. */
  gradient(): Float32Array { return new Float32Array(this.m.length); }
  step(g: Float32Array, touched: Iterable<number>): void {
    const { net, m, v, beta1, beta2 } = this;
    const H = net.hidden;
    this.t++;
    const lr = this.rate * Math.sqrt(1 - beta2 ** this.t) / (1 - beta1 ** this.t);
    const update = (k: number, w: Float32Array, at: number) => {
      const gk = g[k];
      g[k] = 0;
      m[k] = beta1 * m[k] + (1 - beta1) * gk;
      v[k] = beta2 * v[k] + (1 - beta2) * gk * gk;
      w[at] -= lr * m[k] / (Math.sqrt(v[k]) + 1e-8);
    };
    for (const i of touched) for (let j = 0; j < H; j++) update(i * H + j, net.w1, i * H + j);
    const b1At = net.w1.length;
    for (let j = 0; j < H; j++) update(b1At + j, net.b1, j);
    for (let j = 0; j < H; j++) update(b1At + H + j, net.w2, j);
    const b2 = new Float32Array([net.b2]);
    update(b1At + 2 * H, b2, 0);
    net.b2 = b2[0];
  }
}

// ---- The shipped file format ----

/**
 * A network as shipped: each input's column of first-layer weights as 16-bit integers with one
 * scale per input (little-endian, base64), the rest as numbers rounded to six significant
 * digits. Outputs stay within 1e-4 of the trained network's.
 */
export interface NetFile {
  version: 1;
  inputs: number;
  hidden: number;
  /** Per input: the weight one integer step stands for (0 when the input's column is all zero). */
  scale: number[];
  /** Base64 of the input-major `inputs * hidden` first-layer weights as little-endian 16-bit integers. */
  w1: string;
  b1: number[];
  w2: number[];
  b2: number;
  generation: number;
  games: number;
  metrics?: Record<string, unknown>;
}

const round = (x: number) => Number(x.toPrecision(6));

/** The shipped file format of a network; see {@link NetFile}. */
export function packNet(m: NetModel): NetFile {
  const H = m.hidden;
  const bytes = new Uint8Array(m.inputs * H * 2);
  const scale = Array.from({ length: m.inputs }, (_, i) => {
    let peak = 0;
    for (let j = 0; j < H; j++) peak = Math.max(peak, Math.abs(m.w1[i * H + j]));
    const step = round(peak / 32767);
    for (let j = 0; j < H; j++) {
      const w = step ? Math.max(-32767, Math.min(32767, Math.round(m.w1[i * H + j] / step))) : 0;
      bytes[2 * (i * H + j)] = w & 0xff;
      bytes[2 * (i * H + j) + 1] = (w >> 8) & 0xff;
    }
    return step;
  });
  let text = '';
  for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return {
    version: 1, inputs: m.inputs, hidden: H, scale, w1: btoa(text), b1: Array.from(m.b1, round), w2: Array.from(m.w2, round),
    b2: round(m.b2), generation: m.generation, games: m.games, metrics: m.metrics,
  };
}

/** A network from parsed file contents, or null when it is not a {@link NetFile} with `inputs` inputs. */
export function unpackNet(f: unknown, inputs: number): NetModel | null {
  const n = f as Partial<NetFile>;
  if (n?.version !== 1 || n.inputs !== inputs || typeof n.w1 !== 'string' || !n.hidden
    || n.scale?.length !== n.inputs || n.b1?.length !== n.hidden || n.w2?.length !== n.hidden) return null;
  const text = atob(n.w1), H = n.hidden;
  if (text.length !== 2 * n.inputs * H) return null;
  const w1 = new Float32Array(n.inputs * H);
  for (let k = 0; k < w1.length; k++) {
    const word = text.charCodeAt(2 * k) | (text.charCodeAt(2 * k + 1) << 8);
    w1[k] = ((word << 16) >> 16) * n.scale[Math.floor(k / H)];
  }
  return {
    inputs: n.inputs, hidden: H, w1, b1: Float32Array.from(n.b1!), w2: Float32Array.from(n.w2!), b2: n.b2 ?? 0,
    generation: n.generation ?? 0, games: n.games ?? 0, metrics: n.metrics,
  };
}
