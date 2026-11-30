// Trains Silk Board's value network (net.ts), in rounds, across every setup the page offers.
//
// The network is a correction added to the Medium evaluator's judgement (see net.ts), so a new
// network plays exactly like Medium and training only has to learn where Medium is wrong.
//
//   1. Play. Worker threads play games, each in a setup drawn by `sampleSetup`. Every seat is
//      Hard with the network being trained, except that in a share of games (`--league`) one
//      seat is Medium, so the network keeps meeting a style other than its own. Decisions get a
//      little value noise (`--explore`) so play does not repeat itself. Optional warm-up rounds
//      (`--distill`) play Medium in every seat and fit the network to Medium's judgement.
//   2. Record. At a share of decision points (`--keep`, and always at the end of a turn) the
//      position is encoded from every player's view with a target: every player's chance of
//      winning, as the TD(λ) return worked back from the outcome through the network's own
//      judgements of later positions. The outcome is the winner, or for a game stopped at the
//      turn cap a softmax over net worth.
//   3. Fit. Minibatch Adam on the cross-entropy between the softmax of the strengths (Medium's
//      logit plus the network's correction) and the targets, plus an L2 penalty on the
//      correction (`--anchor`), over the last few rounds' positions.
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

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { makeComputers, roundsLeft } from '../ai';
import { MEDIUM, evaluate } from '../evaluate';
import { MAX_ACTIVE, baseLogit, encodeView, prepare } from '../features';
import { playMatch, type Policy } from '../match';
import { NET_FILE, chances, forward, newNet, packNet, type NetModel } from '../net';
import { SUITE, sampleSetup } from '../setups';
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

// ---- Worker: play and record ----

interface PlayTask {
  kind: 'play';
  model: { hidden: number; w1: Float32Array; b1: Float32Array; w2: Float32Array; b2: number };
  seeds: number[]; distill: boolean; lambda: number; keep: number; explore: number; league: number; maxTurns: number;
}
/** Games of Hard with the network (in `seat`) against Medium (every other seat), one per job. */
interface CheckTask { kind: 'check'; model: PlayTask['model']; jobs: { setup: string; seed: number; seat: number }[]; maxTurns: number }

const asModel = (m: PlayTask['model']): NetModel => ({ inputs: m.w1.length / m.hidden, hidden: m.hidden, w1: m.w1, b1: m.b1, w2: m.w2, b2: m.b2, generation: 0, games: 0 });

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

function play(task: PlayTask): Batch {
  const model = asModel(task.model);
  const b = new Builder();
  const probs = new Float64Array(8);
  let games = 0, turns = 0, capped = 0, stuck = 0;
  const t0 = performance.now();
  for (const seed of task.seeds) {
    const random = seeded(seed);
    const setup = sampleSetup(random);
    const n = setup.players;
    const hard = makeComputers('hard', n, { random, model, noise: task.explore });
    const medium = makeComputers('medium', n, { random, noise: task.distill ? task.explore * 3 : 0 });
    const odd = !task.distill && random() < task.league ? Math.floor(random() * n) : -1;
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
      return (task.distill || k === odd ? medium : hard)(s, p, now);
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
  return {
    positions: b.positions, posStart: b.posStart.slice(0, b.positions), posCount: b.posCount.slice(0, b.positions),
    entryStart: b.entryStart.slice(0, b.entries), entryLen: b.entryLen.slice(0, b.entries), target: b.target.slice(0, b.entries), base: b.base.slice(0, b.entries),
    index: b.index.slice(0, b.inputs), value: b.value.slice(0, b.inputs), games, turns, capped, stuck, ms: performance.now() - t0,
  };
}

/** Hard with the network against Medium: for each job, 1 when Hard won, else 0, with the game's length and time. */
function check(task: CheckTask): { setup: string; seed: number; seat: number; won: number; turns: number; ms: number }[] {
  const model = asModel(task.model);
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

// ---- Main: fitting ----

/** Adam state over all parameters, flattened in the order w1, b1, w2, b2. */
interface Adam { m: Float32Array; v: Float32Array; t: number }

/**
 * One epoch of minibatch Adam over `batches`; returns the mean cross-entropy. For each position
 * the strengths of its entries go through a softmax; the gradient on an entry's strength is its
 * chance minus its target.
 */
function fit(model: NetModel, adam: Adam, batches: Batch[], rate: number, batchSize: number, anchor: number, random: () => number): number {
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
    adam.t++;
    const b1c = 1 - 0.9 ** adam.t, b2c = 1 - 0.999 ** adam.t, scale = 1 / (to - from);
    const step = (k: number, set: (d: number) => void) => {
      const g = grad[k] * scale;
      adam.m[k] = 0.9 * adam.m[k] + 0.1 * g;
      adam.v[k] = 0.999 * adam.v[k] + 0.001 * g * g;
      set(rate * (adam.m[k] / b1c) / (Math.sqrt(adam.v[k] / b2c) + 1e-8));
      grad[k] = 0;
    };
    for (const i of rows) { for (let j = 0; j < H; j++) { const k = i * H + j; step(k, (d) => { model.w1[k] -= d; }); } touched[i] = 0; }
    rows.length = 0;
    for (let j = 0; j < H; j++) {
      step(N * H + j, (d) => { model.b1[j] -= d; });
      step(N * H + H + j, (d) => { model.w2[j] -= d; });
    }
    step(size - 1, (d) => { model.b2 -= d; });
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
  const output = args.get('output') ?? NET_FILE;
  const workers = Math.max(1, Math.min(num('workers', availableParallelism() - 1), availableParallelism()));
  mkdirSync(CHECKPOINT_DIR, { recursive: true });
  mkdirSync(dirname(output), { recursive: true });
  const ckptFile = `${CHECKPOINT_DIR}/checkpoint.json`;

  let model = newNet(hidden, 7);
  let round = 0, best = -Infinity;
  const saved = existsSync(ckptFile) && !args.has('fresh') ? JSON.parse(readFileSync(ckptFile, 'utf8')) as Checkpoint : null;
  if (saved && f32(saved.model.w1).length !== model.inputs * saved.hidden) console.log('The checkpoint is for a different input layout; starting over.');
  else if (saved) {
    const c = saved;
    model = { ...newNet(c.hidden, 7), w1: f32(c.model.w1), b1: Float32Array.from(c.model.b1), w2: Float32Array.from(c.model.w2), b2: c.model.b2, generation: c.model.generation, games: c.model.games };
    round = c.round; best = c.best;
    console.log(`Resuming at round ${round} (best check ${best.toFixed(2)}).`);
  }
  const size = model.inputs * model.hidden + 2 * model.hidden + 1;
  const adam: Adam = { m: new Float32Array(size), v: new Float32Array(size), t: 0 };
  const random = seeded(12345 + round);
  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  const run = <T,>(w: Worker, task: PlayTask | CheckTask) => new Promise<T>((done, fail) => {
    const onMessage = (r: T) => { w.off('error', fail); done(r); };
    w.once('message', onMessage); w.once('error', fail); w.postMessage(task);
  });
  const recent: Batch[] = [];
  const checkSetups = ['classic-4', 'classic-2', 'classic-3', 'scarce-4', 'timed-20', 'odd-bank-5'];
  try {
    // Rounds are pipelined: while the main thread fits round r, the workers already play round
    // r + 1 with the weights from before that fit (a round behind, which self-play tolerates).
    // A check round fits first and checks with the new weights before the next round starts.
    const startPlay = (r: number) => {
      const weights = { hidden: model.hidden, w1: model.w1, b1: model.b1, w2: model.w2, b2: model.b2 };
      const per = Math.ceil(gamesPerRound / workers);
      // postMessage copies the weights as it sends, so fitting afterwards cannot change them.
      return Promise.all(pool.map((w, i) => run<Batch>(w, {
        kind: 'play', model: weights, distill: r < distill, lambda, keep, explore, league, maxTurns,
        seeds: Array.from({ length: per }, (_, k) => 1 + (r * 100_003 + i * per + k) * 7919),
      })));
    };
    let pending: Promise<Batch[]> | null = round < rounds ? startPlay(round) : null;
    let t0 = performance.now();
    for (; round < rounds; round++) {
      const warm = round < distill;
      const batches = await pending!;
      const tPlay = performance.now() - t0;
      const checking = (round + 1) % checkEvery === 0;
      pending = !checking && round + 1 < rounds ? startPlay(round + 1) : null;
      t0 = performance.now();
      recent.push(...batches);
      while (recent.length > window * workers) recent.shift();
      let loss = 0;
      const t1 = performance.now();
      for (let e = 0; e < epochs; e++) loss = fit(model, adam, recent, rate, batchSize, anchor, random);
      const tFit = performance.now() - t1;
      const games = batches.reduce((a, b) => a + b.games, 0), turns = batches.reduce((a, b) => a + b.turns, 0);
      const stuck = batches.reduce((a, b) => a + b.stuck, 0);
      const capped = batches.reduce((a, b) => a + b.capped, 0), positions = batches.reduce((a, b) => a + b.positions, 0);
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
        console.log(`  checking: ${jobs.length} games of Hard against Medium on ${workers} workers...`);
        const weightsNow = { hidden: model.hidden, w1: model.w1, b1: model.b1, w2: model.w2, b2: model.b2 };
        const results = (await Promise.all(pool.map((w, i) => run<ReturnType<typeof check>>(w, { kind: 'check', model: weightsNow, jobs: jobs.filter((_, k) => k % workers === i), maxTurns })))).flat();
        const slow = results.filter((r) => r.ms > 5000).sort((x, y) => y.ms - x.ms).slice(0, 5);
        for (const r of slow) console.log(`  slow check game: ${r.setup} seed ${r.seed} seat ${r.seat}, ${r.turns} turns, ${(r.ms / 1000).toFixed(1)} s`);
        const perSeed = new Map<string, number>();
        for (const r of results) perSeed.set(`${r.setup}:${r.seed}`, (perSeed.get(`${r.setup}:${r.seed}`) ?? 0) + r.won);
        const all = [...perSeed.values()];
        const mean = all.reduce((a, b) => a + b, 0) / all.length;
        const sd = Math.sqrt(all.reduce((a, b) => a + (b - mean) ** 2, 0) / Math.max(1, all.length - 1));
        const margin = 1.96 * sd / Math.sqrt(all.length);
        console.log(`  check vs medium: ${mean.toFixed(2)} ± ${margin.toFixed(2)} of an even share (${all.length} seeds, ${results.length} games, ${((performance.now() - t2) / 1000).toFixed(1)} s)`);
        model.metrics = { checkVsMedium: Number(mean.toFixed(3)), checkMargin: Number(margin.toFixed(3)), round: round + 1 };
        if (mean > best) {
          best = mean;
          writeFileSync(output, JSON.stringify(packNet(model)) + '\n');
          console.log(`  best so far: written to ${output}`);
        }
      }
      if (!pending && round + 1 < rounds) { pending = startPlay(round + 1); t0 = performance.now(); }
      const ckpt: Checkpoint = { round: round + 1, best, hidden: model.hidden, model: { w1: b64(model.w1), b1: Array.from(model.b1), w2: Array.from(model.w2), b2: model.b2, generation: model.generation, games: model.games } };
      writeFileSync(ckptFile, JSON.stringify(ckpt));
    }
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
}

if (!isMainThread) {
  parentPort!.on('message', (task: PlayTask | CheckTask) => parentPort!.postMessage(task.kind === 'play' ? play(task) : check(task)));
} else if (!process.env.SILK_NO_MAIN) {
  await main();
}
