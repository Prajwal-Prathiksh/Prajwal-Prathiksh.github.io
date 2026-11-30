// Trains Silk Board's value network (net.ts), in rounds, across every setup the page offers.
//
// The network is a correction added to the Medium evaluator's judgement (see net.ts), so a new
// network plays exactly like Medium and training only has to learn where Medium is wrong.
//
//   1. Play. Worker threads play games, each in a setup drawn by `sampleSetup`. Every seat is
//      Hard with the network being trained, except that in a share of games (`--league`) one
//      seat is Medium, and in a share (`--pool`) one seat is a frozen earlier network from a
//      league pool (`--pool-files`, plus a snapshot every `--snapshot-every` rounds, the last
//      eight kept), so the network keeps meeting styles other than its current own. Decisions get a
//      little value noise (`--explore`) so play does not repeat itself. Optional warm-up rounds
//      (`--distill`) play Medium in every seat and fit the network to Medium's judgement.
//   2. Record. At a share of decision points (`--keep`, and always at the end of a turn) the
//      position is encoded from every player's view with a target: every player's chance of
//      winning, as the TD(λ) return worked back from the outcome through the network's own
//      judgements of later positions. The outcome is the winner, or for a game stopped at the
//      turn cap a softmax over net worth.
//   3. Fit. Every worker runs minibatch Adam over the positions it recorded in the last
//      `--window` rounds, all at once on the same shared weights: the cross-entropy between the
//      softmax of the strengths (Medium's logit plus the network's correction) and the targets,
//      plus an L2 penalty on the correction (`--anchor`).
//   4. Check. Every `--check-every` rounds, Hard with the network plays Medium on part of the
//      arena suite; the best network so far is written to `--output`.
//
// Every round is checkpointed under .training/silk-board/, so rerunning the same command carries
// on after an interruption; `--fresh` starts over (as does a checkpoint for another input layout).
//
//   npm run silk-board:train -- [--rounds=300] [--games=240] [--hidden=64] [--lambda=0.8]
//     [--rate=0.001] [--anchor=0.02] [--batch=128] [--epochs=1] [--window=3] [--keep=0.25]
//     [--explore=0.004] [--league=0.25] [--distill=0] [--check-every=10] [--check-seeds=12]
//     [--workers=N] [--max-turns=800] [--output=src/games/silk-board/data/net.json] [--fresh]
//     [--from=<network file>] [--best=<score>] [--pool=0] [--pool-files=a.json,b.json] [--snapshot-every=25]
//     [--players=2:3:4:2:1.5] (relative weights of two to six players)

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { makeComputers, roundsLeft } from '../ai';
import { MEDIUM, evaluate } from '../evaluate';
import { MAX_ACTIVE, baseLogit, encodeView, prepare } from '../features';
import { playMatch, type Policy } from '../match';
import { NET_FILE, chances, forward, newNet, packNet, unpackNet, type NetModel } from '../net';
import { PLAYER_WEIGHTS, SUITE, sampleSetup } from '../setups';
import { netWorth, type State } from '../rules';

const CHECKPOINT_DIR = '.training/silk-board';

// ---- Samples ----

/**
 * One round's training positions, flattened for transfer between threads. Position `p` has
 * entries `posStart[p] .. posStart[p] + posCount[p]`, one per player still in; entry `e` is that
 * player's view (`entryLen[e]` inputs from `entryStart[e]` in `index`/`value`) and its target
 * chance `target[e]`.
 */
interface Batch {
  positions: number;
  posStart: Int32Array; posCount: Uint8Array;
  entryStart: Int32Array; entryLen: Uint16Array; target: Float32Array;
  /** Per entry: the Medium evaluator's logit for that player, which the network's output is added to. */
  base: Float32Array;
  index: Uint16Array; value: Float32Array;
  games: number; turns: number; capped: number; stuck: number; ms: number;
}

/** Growable typed-array builder for one worker's batch. */
class Builder {
  positions = 0; entries = 0; inputs = 0;
  posStart = new Int32Array(1024); posCount = new Uint8Array(1024);
  entryStart = new Int32Array(4096); entryLen = new Uint16Array(4096); target = new Float32Array(4096); base = new Float32Array(4096);
  index = new Uint16Array(1 << 18); value = new Float32Array(1 << 18);
  private grow<T extends Int32Array | Uint8Array | Uint16Array | Float32Array>(a: T, need: number): T {
    if (need <= a.length) return a;
    const b = new (a.constructor as new (n: number) => T)(Math.max(need, a.length * 2));
    b.set(a);
    return b;
  }
  /** Adds a position: every player still in, encoded from their view, with zero targets for now. */
  add(s: State, rounds: number): number {
    const n = s.out.length;
    this.posStart = this.grow(this.posStart, this.positions + 1);
    this.posCount = this.grow(this.posCount, this.positions + 1);
    this.posStart[this.positions] = this.entries;
    let count = 0;
    prepare(s, rounds);
    for (let p = 0; p < n; p++) {
      if (s.out[p]) continue;
      this.entryStart = this.grow(this.entryStart, this.entries + 1);
      this.entryLen = this.grow(this.entryLen, this.entries + 1);
      this.target = this.grow(this.target, this.entries + 1);
      this.base = this.grow(this.base, this.entries + 1);
      this.index = this.grow(this.index, this.inputs + MAX_ACTIVE);
      this.value = this.grow(this.value, this.inputs + MAX_ACTIVE);
      const len = encodeView(s, p, rounds, this.index.subarray(this.inputs), this.value.subarray(this.inputs));
      this.entryStart[this.entries] = this.inputs;
      this.entryLen[this.entries] = len;
      this.base[this.entries] = baseLogit[p];
      this.inputs += len;
      this.entries++;
      count++;
    }
    this.posCount[this.positions] = count;
    return this.positions++;
  }
}

// ---- Worker: play, record and fit ----
//
// The network's weights and the optimiser's moments live in shared memory (SharedArrayBuffer)
// that every worker reads and writes. Each worker keeps the positions it played in its own
// store and fits on them; all workers fit at once without locks ("Hogwild": with sparse inputs
// two workers rarely touch the same weights at the same moment, and when they do one update is
// partly lost, which costs nothing measurable). No training data crosses between threads.

/** The shared parameters: the network's layers, Adam's moments over all of them (w1, b1, w2, b2 in that order) and Adam's step count. */
interface Shared {
  hidden: number;
  w1: Float32Array; b1: Float32Array; w2: Float32Array;
  /** The output bias, as a one-element array so it can be shared. */
  b2: Float32Array;
  m: Float32Array; v: Float32Array;
  step: Int32Array;
}

interface InitTask { kind: 'init'; shared: Shared }
/** The frozen networks league seats play with; replaces the worker's whole pool. */
interface PoolTask { kind: 'pool'; nets: { hidden: number; w1: Float32Array; b1: Float32Array; w2: Float32Array; b2: number }[] }
interface PlayTask {
  kind: 'play';
  seeds: number[]; distill: boolean; lambda: number; keep: number; explore: number; league: number; maxTurns: number;
  /** Share of games in which one seat plays with a frozen network from the pool. */
  pool: number;
  /** Relative weights of two to six players in the sampled setups. */
  players: number[];
  /** The training round these games belong to; a worker keeps its positions from the last `window` rounds for fitting. */
  round: number;
  window: number;
}
interface FitTask { kind: 'fit'; rate: number; batchSize: number; anchor: number; epochs: number; seed: number }
/** Games of Hard with the network (in `seat`) against Medium (every other seat), one per job. */
interface CheckTask { kind: 'check'; jobs: { setup: string; seed: number; seat: number }[]; maxTurns: number }
type Task = InitTask | PoolTask | PlayTask | FitTask | CheckTask;

let shared: Shared | null = null;
/** This worker's view of the shared network. */
let net: NetModel | null = null;
/** Frozen networks from earlier in training, for league seats. */
let pool: NetModel[] = [];
/** This worker's recent positions, one batch per play task, tagged with their round. */
const store: { round: number; batch: Batch }[] = [];

/** The shared network, with the output bias read fresh. */
function live(): NetModel {
  net!.b2 = shared!.b2[0];
  return net!;
}

function seeded(seed: number) {
  let r = seed >>> 0 || 1;
  return () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
}

/**
 * The final target: the winner takes it all, except in a game stopped at the turn cap, where a
 * softmax over net worth (temperature a fifth of the average worth) shares it, since being a
 * little behind the richest player at an arbitrary stopping point is not a clear loss.
 */
function outcome(s: State, winner: number, capped: boolean): Float64Array {
  const n = s.out.length, z = new Float64Array(n);
  if (!capped) { z[winner] = 1; return z; }
  const worth = Array.from({ length: n }, (_, p) => (s.out[p] ? -Infinity : netWorth(s, p)));
  const alive = worth.filter(Number.isFinite);
  const scale = Math.max(100, 0.2 * alive.reduce((a, b) => a + b, 0) / Math.max(1, alive.length));
  const top = Math.max(...alive);
  let sum = 0;
  for (let p = 0; p < n; p++) { z[p] = s.out[p] ? 0 : Math.exp((worth[p] - top) / scale); sum += z[p]; }
  for (let p = 0; p < n; p++) z[p] /= sum;
  return z;
}

function play(task: PlayTask): { games: number; turns: number; capped: number; stuck: number; positions: number } {
  const model = live();
  const b = new Builder();
  const probs = new Float64Array(8);
  let games = 0, turns = 0, capped = 0, stuck = 0;
  const t0 = performance.now();
  for (const seed of task.seeds) {
    const random = seeded(seed);
    const setup = sampleSetup(random, task.players);
    const n = setup.players;
    const hard = makeComputers('hard', n, { random, model, noise: task.explore });
    const medium = makeComputers('medium', n, { random, noise: task.distill ? task.explore * 3 : 0 });
    const odd = !task.distill && random() < task.league ? Math.floor(random() * n) : -1;
    // A league seat: an earlier network, so the current one cannot win by beating only itself.
    let frozen = -1;
    if (!task.distill && pool.length && n > 1 && random() < task.pool) do frozen = Math.floor(random() * n); while (frozen === odd);
    const past = frozen >= 0 ? makeComputers('hard', n, { random, model: pool[Math.floor(random() * pool.length)] }) : null;
    // Positions recorded this game, with the judgement each target starts from.
    const game: { pos: number; v: Float64Array; alive: number[] }[] = [];
    let clock = 0;
    const record = (s: State) => {
      const rounds = roundsLeft(s, clock);
      const pos = b.add(s, rounds);
      const v = task.distill ? evaluate(s, { roundsLeft: rounds }, MEDIUM, probs) : chances(model, s, rounds, probs);
      const alive: number[] = [];
      for (let p = 0; p < n; p++) if (!s.out[p]) alive.push(p);
      game.push({ pos, v: Float64Array.from(v.subarray(0, n)), alive });
    };
    const seat = (k: number): Policy => (s, p, now) => {
      clock = now;
      if (random() < task.keep) record(s);
      return (k === frozen ? past! : task.distill || k === odd ? medium : hard)(s, p, now);
    };
    const result = playMatch(Array.from({ length: n }, (_, k) => seat(k)), setup.rules, seed, {
      maxTurns: task.maxTurns, onTurn: (s) => { if (s.phase !== 'over') record(s); },
    });
    games++; turns += result.turns; if (result.capped) capped++; if (result.stuck) stuck++;
    // Targets. Warming up: the evaluator's judgement. Self-play: the λ-return, from the winner
    // backwards: G = (1 - λ) V(next) + λ G(next), with G after the last position the outcome.
    const z = outcome(result.state, result.winner, result.capped);
    let g: Float64Array = z;
    for (let t = game.length - 1; t >= 0; t--) {
      const { pos, v } = game[t];
      let tgt: Float64Array;
      if (task.distill) tgt = v;
      else {
        const next = t + 1 < game.length ? game[t + 1].v : z;
        tgt = new Float64Array(n);
        for (let p = 0; p < n; p++) tgt[p] = (1 - task.lambda) * next[p] + task.lambda * g[p];
        g = tgt;
      }
      // Entries are the players still in when the position was recorded, in seat order; their
      // targets are renormalised to sum to 1 over them.
      const start = b.posStart[pos], { alive } = game[t];
      let total = 0;
      for (const p of alive) total += tgt[p];
      alive.forEach((p, e) => { b.target[start + e] = total > 0 ? tgt[p] / total : 1 / alive.length; });
    }
  }
  store.push({ round: task.round, batch: {
    positions: b.positions, posStart: b.posStart.slice(0, b.positions), posCount: b.posCount.slice(0, b.positions),
    entryStart: b.entryStart.slice(0, b.entries), entryLen: b.entryLen.slice(0, b.entries), target: b.target.slice(0, b.entries), base: b.base.slice(0, b.entries),
    index: b.index.slice(0, b.inputs), value: b.value.slice(0, b.inputs), games, turns, capped, stuck, ms: performance.now() - t0,
  } });
  while (store.length && store[0].round <= task.round - task.window) store.shift();
  return { games, turns, capped, stuck, positions: b.positions };
}

/** Hard with the network against Medium: for each job, 1 when Hard won, else 0, with the game's length and time. */
function check(task: CheckTask): { setup: string; seed: number; seat: number; won: number; turns: number; ms: number }[] {
  const model = live();
  return task.jobs.map(({ setup: name, seed, seat }) => {
    const setup = SUITE.find((x) => x.name === name)!;
    const n = setup.players;
    const random = seeded(seed * 31 + seat);
    const a = makeComputers('hard', n, { random, model }), m = makeComputers('medium', n, { random });
    const t0 = performance.now();
    const result = playMatch(Array.from({ length: n }, (_, k) => (k === seat ? a : m)), setup.rules, seed, { maxTurns: task.maxTurns });
    return { setup: name, seed, seat, won: result.winner === seat ? 1 : 0, turns: result.turns, ms: performance.now() - t0 };
  });
}

// ---- Fitting (in every worker at once, on its own store) ----

/**
 * One epoch of minibatch Adam over `batches`; returns the mean cross-entropy. For each position
 * the strengths of its entries go through a softmax; the gradient on an entry's strength is its
 * chance minus its target.
 */
function fit(model: NetModel, sh: Shared, batches: Batch[], rate: number, batchSize: number, anchor: number, random: () => number): number {
  const H = model.hidden, N = model.inputs;
  const size = N * H + H + H + 1;
  const grad = new Float32Array(size);
  const order: [number, number][] = [];
  batches.forEach((b, i) => { for (let p = 0; p < b.positions; p++) order.push([i, p]); });
  for (let k = order.length - 1; k > 0; k--) { const j = Math.floor(random() * (k + 1)); const t = order[k]; order[k] = order[j]; order[j] = t; }
  const hidden = Array.from({ length: 8 }, () => new Float32Array(H));
  const out = new Float64Array(8), correction = new Float64Array(8), dh = new Float64Array(H);
  let loss = 0;
  const touched = new Uint8Array(N);
  const rows: number[] = [];
  for (let from = 0; from < order.length; from += batchSize) {
    const to = Math.min(order.length, from + batchSize);
    model.b2 = sh.b2[0];
    for (let q = from; q < to; q++) {
      const [bi, p] = order[q];
      const b = batches[bi];
      const e0 = b.posStart[p], ne = b.posCount[p];
      let max = -Infinity;
      for (let e = 0; e < ne; e++) {
        const s = b.entryStart[e0 + e];
        correction[e] = forward(model, b.index.subarray(s), b.value.subarray(s), b.entryLen[e0 + e], hidden[e]);
        out[e] = b.base[e0 + e] + correction[e];
        if (out[e] > max) max = out[e];
      }
      let sum = 0;
      for (let e = 0; e < ne; e++) { out[e] = Math.exp(out[e] - max); sum += out[e]; }
      for (let e = 0; e < ne; e++) {
        const prob = out[e] / sum, t = b.target[e0 + e];
        if (t > 0) loss -= t * Math.log(Math.max(1e-9, prob));
        // The anchor: an L2 penalty on the correction keeps it near Medium where data is thin.
        loss += anchor * correction[e] * correction[e];
        const g = prob - t + 2 * anchor * correction[e];
        if (!g) continue;
        const h = hidden[e];
        const s = b.entryStart[e0 + e], len = b.entryLen[e0 + e];
        grad[size - 1] += g;
        for (let j = 0; j < H; j++) {
          dh[j] = h[j] > 0 ? g * model.w2[j] : 0;
          grad[N * H + H + j] += g * h[j];
          grad[N * H + j] += dh[j];
        }
        // Input-major: each active input's row of the gradient is contiguous, so walk it whole.
        for (let a = 0; a < len; a++) {
          const i = b.index[s + a], v = b.value[s + a], row = i * H;
          for (let j = 0; j < H; j++) grad[row + j] += v * dh[j];
          if (!touched[i]) { touched[i] = 1; rows.push(i); }
        }
      }
    }
    // Adam, dense on the small layers and sparse on the first layer's touched rows (lazy updates:
    // rows not seen this step keep their moments, a standard shortcut for sparse inputs).
    // The step count is shared too, so bias correction follows the total number of updates.
    const t = Atomics.add(sh.step, 0, 1) + 1;
    const b1c = 1 - 0.9 ** t, b2c = 1 - 0.999 ** t, scale = 1 / (to - from);
    const m = sh.m, v = sh.v;
    const step = (k: number, set: (d: number) => void) => {
      const g = grad[k] * scale;
      m[k] = 0.9 * m[k] + 0.1 * g;
      v[k] = 0.999 * v[k] + 0.001 * g * g;
      set(rate * (m[k] / b1c) / (Math.sqrt(v[k] / b2c) + 1e-8));
      grad[k] = 0;
    };
    for (const i of rows) { for (let j = 0; j < H; j++) { const k = i * H + j; step(k, (d) => { model.w1[k] -= d; }); } touched[i] = 0; }
    rows.length = 0;
    for (let j = 0; j < H; j++) {
      step(N * H + j, (d) => { model.b1[j] -= d; });
      step(N * H + H + j, (d) => { model.w2[j] -= d; });
    }
    step(size - 1, (d) => { sh.b2[0] -= d; });
  }
  return loss / Math.max(1, order.length);
}

// ---- Main ----

interface Checkpoint {
  round: number; best: number; hidden: number;
  model: { w1: string; b1: number[]; w2: number[]; b2: number; generation: number; games: number };
}
const b64 = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const f32 = (s: string) => { const buf = Buffer.from(s, 'base64'); return new Float32Array(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength)); };
/** A Float32Array of `n` zeros in shared memory. */
const sharedF32 = (n: number) => new Float32Array(new SharedArrayBuffer(n * 4));

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
  const rounds = num('rounds', 300), distill = num('distill', 0), anchor = num('anchor', 0.02), gamesPerRound = num('games', 240), hidden = num('hidden', 64);
  const lambda = num('lambda', 0.8), rate = num('rate', 0.001), batchSize = num('batch', 128), epochs = num('epochs', 1), window = num('window', 3);
  const keep = num('keep', 0.25), explore = num('explore', 0.004), league = num('league', 0.25), maxTurns = num('max-turns', 800);
  const checkEvery = num('check-every', 10), checkSeeds = num('check-seeds', 12);
  const poolShare = num('pool', 0), snapshotEvery = num('snapshot-every', 25), poolSize = 8;
  const players = args.has('players') ? args.get('players')!.split(':').map(Number) : [...PLAYER_WEIGHTS];
  if (players.length !== 5 || players.some((w) => !(w >= 0))) throw new Error('--players takes five weights, for two to six players, as 2:3:4:2:1.5');
  const output = args.get('output') ?? NET_FILE;
  const workers = Math.max(1, Math.min(num('workers', availableParallelism()), availableParallelism()));
  mkdirSync(CHECKPOINT_DIR, { recursive: true });
  mkdirSync(dirname(output), { recursive: true });
  const ckptFile = `${CHECKPOINT_DIR}/checkpoint.json`;

  let start = newNet(hidden, 7);
  let round = 0, best = -Infinity;
  const saved = existsSync(ckptFile) && !args.has('fresh') ? JSON.parse(readFileSync(ckptFile, 'utf8')) as Checkpoint : null;
  if (saved && f32(saved.model.w1).length !== start.inputs * saved.hidden) console.log('The checkpoint is for a different input layout; starting over.');
  else if (saved) {
    const c = saved;
    start = { ...newNet(c.hidden, 7), w1: f32(c.model.w1), b1: Float32Array.from(c.model.b1), w2: Float32Array.from(c.model.w2), b2: c.model.b2, generation: c.model.generation, games: c.model.games };
    round = c.round; best = c.best;
    console.log(`Resuming at round ${round} (best check ${best.toFixed(2)}).`);
  }
  // --best=<score> resets the score a check must beat to write --output: the best of many noisy
  // checks overstates that network, so after re-measuring it in the arena the bar is set to the
  // honest figure.
  if (args.has('best')) best = num('best', best);
  // --from=<network file> continues from a saved network (such as the best one so far) instead
  // of the checkpoint's latest weights, keeping the checkpoint's round count and best score.
  const from = args.get('from');
  if (from) {
    const loaded = unpackNet(JSON.parse(readFileSync(from, 'utf8')));
    if (!loaded) throw new Error(`${from} is not a network for the current inputs`);
    start = { ...loaded, generation: start.generation, games: start.games };
    console.log(`Weights from ${from}.`);
  }
  // An explicit --hidden larger than the loaded network's widens it without changing what it
  // computes: the old units are copied, the new ones get small random input weights and zero
  // output weights, so they start silent and training gives them a use.
  if (args.has('hidden') && hidden > start.hidden) {
    const wide = newNet(hidden, 11);
    const Hs = start.hidden;
    for (let i = 0; i < start.inputs; i++) for (let j = 0; j < Hs; j++) wide.w1[i * hidden + j] = start.w1[i * Hs + j];
    wide.b1.set(start.b1);
    wide.w2.fill(0);
    wide.w2.set(start.w2);
    console.log(`Widened from ${Hs} to ${hidden} hidden units.`);
    start = { ...wide, b2: start.b2, generation: start.generation, games: start.games };
  }
  // The network and Adam's moments in shared memory; every worker trains the same copy.
  const H = start.hidden, N = start.inputs, size = N * H + 2 * H + 1;
  const sh: Shared = {
    hidden: H, w1: sharedF32(N * H), b1: sharedF32(H), w2: sharedF32(H), b2: sharedF32(1),
    m: sharedF32(size), v: sharedF32(size), step: new Int32Array(new SharedArrayBuffer(4)),
  };
  sh.w1.set(start.w1); sh.b1.set(start.b1); sh.w2.set(start.w2); sh.b2[0] = start.b2;
  const model: NetModel = { ...start, w1: sh.w1, b1: sh.b1, w2: sh.w2 };
  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  const run = <T,>(w: Worker, task: Task) => new Promise<T>((done, fail) => {
    const onMessage = (r: T) => { w.off('error', fail); done(r); };
    w.once('message', onMessage); w.once('error', fail); w.postMessage(task);
  });
  const all = <T,>(task: (i: number) => Task) => Promise.all(pool.map((w, i) => run<T>(w, task(i))));
  await all(() => ({ kind: 'init', shared: sh }));
  // The league pool: networks given with --pool-files, then a snapshot every --snapshot-every rounds.
  const poolNets: PoolTask['nets'] = [];
  for (const file of (args.get('pool-files') ?? '').split(',').filter(Boolean)) {
    const m = unpackNet(JSON.parse(readFileSync(file, 'utf8')));
    if (!m) throw new Error(`${file} is not a network for the current inputs`);
    poolNets.push({ hidden: m.hidden, w1: m.w1, b1: m.b1, w2: m.w2, b2: m.b2 });
  }
  const sendPool = () => all(() => ({ kind: 'pool', nets: poolNets }));
  if (poolNets.length) await sendPool();
  const checkSetups = ['classic-4', 'classic-2', 'classic-3', 'scarce-4', 'timed-20', 'odd-bank-5'];
  try {
    for (; round < rounds; round++) {
      const warm = round < distill;
      const t0 = performance.now();
      // Games go out two at a time to whichever worker is free: game lengths vary a lot (a few
      // reach the turn cap), and fixed shares would leave the round waiting on the unluckiest worker.
      const seeds = Array.from({ length: gamesPerRound }, (_, k) => 1 + (round * 100_003 + k) * 7919);
      const stats: ReturnType<typeof play>[] = [];
      let next = 0;
      await Promise.all(pool.map(async (w) => {
        while (next < seeds.length) {
          const chunk = seeds.slice(next, next + 2);
          next += chunk.length;
          stats.push(await run<ReturnType<typeof play>>(w, { kind: 'play', distill: warm, lambda, keep, explore, league, pool: poolShare, players, maxTurns, round, window, seeds: chunk }));
        }
      }));
      const tPlay = performance.now() - t0;
      const t1 = performance.now();
      const fits = await all<{ loss: number; positions: number }>((i) => ({ kind: 'fit', rate, batchSize, anchor, epochs, seed: round * 977 + i }));
      const tFit = performance.now() - t1;
      const loss = fits.reduce((a, f) => a + f.loss * f.positions, 0) / Math.max(1, fits.reduce((a, f) => a + f.positions, 0));
      const games = stats.reduce((a, b) => a + b.games, 0), turns = stats.reduce((a, b) => a + b.turns, 0);
      const stuck = stats.reduce((a, b) => a + b.stuck, 0);
      const capped = stats.reduce((a, b) => a + b.capped, 0), positions = stats.reduce((a, b) => a + b.positions, 0);
      model.games += games;
      model.generation++;
      console.log(`round ${round + 1}${warm ? ' (warm-up)' : ''}: ${games} games, ${(turns / games).toFixed(0)} turns/game, ${capped} capped${stuck ? ` (${stuck} stuck in a turn)` : ''}, ${positions} positions; loss ${loss.toFixed(4)}; play ${(tPlay / 1000).toFixed(1)} s, fit ${(tFit / 1000).toFixed(1)} s`);
      if ((round + 1) % checkEvery === 0) {
        // One job per (setup, seed, seat), dealt round-robin so every worker stays busy; a
        // seed's score is its wins over the seat rotations (level is 1).
        const jobs: CheckTask['jobs'] = [];
        for (const setup of checkSetups) for (let k = 0; k < checkSeeds; k++) {
          const seed = 900_001 + k * 13;
          for (let seat = 0; seat < SUITE.find((x) => x.name === setup)!.players; seat++) jobs.push({ setup, seed, seat });
        }
        const t2 = performance.now();
        const results = (await all<ReturnType<typeof check>>((i) => ({ kind: 'check', jobs: jobs.filter((_, k) => k % workers === i), maxTurns }))).flat();
        const slow = results.filter((r) => r.ms > 5000).sort((x, y) => y.ms - x.ms).slice(0, 5);
        for (const r of slow) console.log(`  slow check game: ${r.setup} seed ${r.seed} seat ${r.seat}, ${r.turns} turns, ${(r.ms / 1000).toFixed(1)} s`);
        const perSeed = new Map<string, number>();
        for (const r of results) perSeed.set(`${r.setup}:${r.seed}`, (perSeed.get(`${r.setup}:${r.seed}`) ?? 0) + r.won);
        const scores = [...perSeed.values()];
        const mean = scores.reduce((a, b) => a + b, 0) / scores.length;
        const sd = Math.sqrt(scores.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, scores.length - 1));
        const margin = 1.96 * sd / Math.sqrt(scores.length);
        console.log(`  check vs medium: ${mean.toFixed(2)} ± ${margin.toFixed(2)} of an even share (${scores.length} seeds, ${results.length} games, ${((performance.now() - t2) / 1000).toFixed(1)} s)`);
        model.metrics = { checkVsMedium: Number(mean.toFixed(3)), checkMargin: Number(margin.toFixed(3)), round: round + 1 };
        if (mean > best) {
          best = mean;
          model.b2 = sh.b2[0];
          writeFileSync(output, JSON.stringify(packNet(model)) + '\n');
          console.log(`  best so far: written to ${output}`);
        }
      }
      if (poolShare > 0 && (round + 1) % snapshotEvery === 0) {
        poolNets.push({ hidden: H, w1: sh.w1.slice(), b1: sh.b1.slice(), w2: sh.w2.slice(), b2: sh.b2[0] });
        while (poolNets.length > poolSize) poolNets.shift();
        await sendPool();
      }
      const ckpt: Checkpoint = { round: round + 1, best, hidden: H, model: { w1: b64(sh.w1), b1: Array.from(sh.b1), w2: Array.from(sh.w2), b2: sh.b2[0], generation: model.generation, games: model.games } };
      writeFileSync(ckptFile, JSON.stringify(ckpt));
    }
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => {
    if (task.kind === 'init') {
      shared = task.shared;
      net = { inputs: shared.w1.length / shared.hidden, hidden: shared.hidden, w1: shared.w1, b1: shared.b1, w2: shared.w2, b2: shared.b2[0], generation: 0, games: 0 };
      parentPort!.postMessage(true);
    } else if (task.kind === 'pool') {
      pool = task.nets.map((m) => ({ inputs: m.w1.length / m.hidden, hidden: m.hidden, w1: m.w1, b1: m.b1, w2: m.w2, b2: m.b2, generation: 0, games: 0 }));
      parentPort!.postMessage(true);
    } else if (task.kind === 'play') parentPort!.postMessage(play(task));
    else if (task.kind === 'fit') {
      let loss = 0;
      const batches = store.map((x) => x.batch);
      for (let e = 0; e < task.epochs; e++) loss = fit(live(), shared!, batches, task.rate, task.batchSize, task.anchor, seeded(task.seed + e));
      parentPort!.postMessage({ loss, positions: batches.reduce((a, b) => a + b.positions, 0) });
    } else parentPort!.postMessage(check(task));
  });
} else if (!process.env.SILK_NO_MAIN) {
  await main();
}
