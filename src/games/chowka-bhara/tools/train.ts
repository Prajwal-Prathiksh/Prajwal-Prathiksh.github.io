// Trains the Chowka Bhara value network (../net.ts) by
// TD(λ) self-play on end-of-turn positions, in rounds:
//
//   1. Play. Worker threads play games exactly as the shipped Hard, balanced
//      computers do (../ai.ts: throw while owed, plan the turn, judge
//      end-of-turn positions with the network, deals judged by the network
//      too), with the network being trained, now and then playing a random
//      first move to keep exploring. Mostly four players (otherwise two),
//      every entry rule.
//   2. Targets. Each game's end-of-turn positions are scored from every
//      player's view with the same network; working back from the real
//      final placings, each position's target is the λ-return: a blend of
//      the network's value one turn later and what actually happened later.
//   3. Fit. One epoch of minibatch Adam (squared error) over the positions of
//      the last --window rounds, sampling every --sample-every-th position.
//   4. Check. Every --check-every rounds, and after the last, the network
//      plays the network the run started from (greedy play with --scratch) on
//      rotated seats; the best one scoring over 50% overwrites the output file
//      (the shipped network unless --output is given).
//
// A run continues from the shipped network (../data/net-*.json), or from
// random weights with --scratch. From random weights TD learns far too
// slowly: with about a hundred turns a game, the final result's signal fades
// within a few turns, so a new network should first be fitted to a
// reasonable hand-made evaluation of positions. Checkpointed under
// .training/chowka-td-<n>x<n>/ after every round; rerunning the same command
// resumes, a different setting refuses until --fresh starts over.
//
//   npm run chowka:train -- --board=5 [--rounds=200] [--games=480] [--lambda=0.7] [--explore=0.03]
//     [--hidden=64] [--rate=0.001] [--window=3] [--sample-every=2] [--check-every=10]
//     [--check-seeds=60] [--workers=N] [--seed=N] [--output=file] [--scratch] [--fresh]
//
// CHOWKA_NO_MAIN=1 lets another script import this module without starting a run.

import { availableParallelism } from 'node:os';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { BOARD_SIZES, moveHitCount, type Action, type BoardSize, type EntryMode, type State } from '../rules';
import { playMatch, possibleActions, seededRandom, type MatchPolicy } from '../match';
import { chooseAction } from '../ai';
import type { Judge } from '../diplomacy';
import { NET_FILES, encode, forward, inputCount, netValue, newEncoded, packNet, randomNet, unpackNet, type NetModel } from '../net';
import type { SocialState } from '../social';
import { CHECKPOINT_ROOT, fingerprint, readJson, removeCheckpoint, writeJsonAtomic } from '../../../shared/training-checkpoint';

// ---- Worker: self-play games and their TD targets ----

interface PlayTask { kind: 'play'; id: number; size: BoardSize; games: number; seed: number; model: NetModel; lambda: number; explore: number; sampleEvery: number }
interface CheckTask { kind: 'check'; id: number; size: BoardSize; seeds: number[]; model: NetModel; reference: NetModel | null }
type Task = PlayTask | CheckTask;

/**
 * Training samples in flat arrays: sample i's inputs are index/value[start[i]..start[i+1]) and its
 * TD target is `target[i]`. `afterstates` counts every end-of-turn position played, sampled or
 * not; `ms` is the time the worker took.
 */
export interface Batch { count: number; start: Int32Array; index: Int32Array; value: Float32Array; target: Float32Array; afterstates: number; ms: number }

/** A Hard, balanced computer playing with `model`; `explore` plays a random first move now and then. */
function player(model: NetModel, explore = 0, random: () => number = Math.random): MatchPolicy {
  return (ctx) => {
    if (explore > 0 && ctx.turn.owed === 0 && random() < explore) {
      const moves = possibleActions(ctx.state, ctx.player, ctx.turn).filter((a) => a.kind === 'move');
      if (moves.length) return moves[Math.floor(random() * moves.length)];
    }
    return chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', 'balanced', ctx.turnStart, ctx.nextPlayer, ctx.social, { model, random }).action;
  };
}
const judgeWith = (model: NetModel): Judge => (s, social, p) => netValue(model, s, social, p, p);

// "Go furthest, hit first": the reference for a run from random weights, which
// has no starting network worth measuring against.
const greedy: MatchPolicy = (ctx) => {
  if (ctx.turn.owed > 0) return { kind: 'throw' };
  let best: Action | null = null;
  let bestScore = -Infinity;
  for (const x of possibleActions(ctx.state, ctx.player, ctx.turn)) {
    if (x.kind !== 'move') continue;
    const score = moveHitCount(ctx.state, x.move) * 100 + x.move.steps * x.move.pawns.length;
    if (score > bestScore) { best = x; bestScore = score; }
  }
  return best;
};

/**
 * Plays one worker's share of self-play games and turns them into TD(λ) samples from every
 * player's view. Draws and games too short to learn from are skipped. Deterministic for a seed.
 */
export function play(task: PlayTask): Batch {
  const random = seededRandom(task.seed);
  const t0 = performance.now();
  const starts: number[] = [0];
  const index: number[] = [];
  const value: number[] = [];
  const target: number[] = [];
  const e = newEncoded(task.size);
  const judge = judgeWith(task.model);
  let afterstates = 0;
  for (let g = 0; g < task.games; g++) {
    const n = random() < 0.85 ? 4 : 2;
    const entry: EntryMode = (['home', 'home', 'home', 'all', 'each'] as EntryMode[])[Math.floor(random() * 5)];
    const engine = player(task.model, task.explore, random);
    // Every end-of-turn position (the start of the next turn), with its deals.
    const seen: { state: State; social: SocialState; next: number }[] = [];
    const result = playMatch({
      policies: Array.from({ length: n }, () => engine), judges: Array(n).fill(judge),
      size: task.size, entry, seed: Math.floor(random() * 2 ** 31),
      onTurn: (state, current, social) => { seen.push({ state, social: structuredClone(social), next: current }); },
    });
    if (result.draw || seen.length < 2) continue;
    afterstates += seen.length;
    const final = Array.from({ length: n }, (_, p) => (n - 1 - result.places.indexOf(p)) / (n - 1));
    // Values of every position from every view, then λ-returns backwards.
    const encoded = seen.map((x) => Array.from({ length: n }, (_, p) => {
      const enc = encode(x.state, x.social, p, x.next, e);
      return { index: Array.from(enc.index.subarray(0, enc.count)), value: Array.from(enc.value.subarray(0, enc.count)), v: forward(task.model, enc) };
    }));
    let returns = final.slice();
    for (let t = seen.length - 1; t >= 0; t--) {
      const targets = Array.from({ length: n }, (_, p) => t === seen.length - 1
        ? final[p]
        : (1 - task.lambda) * encoded[t + 1][p].v + task.lambda * returns[p]);
      returns = targets;
      if (t % task.sampleEvery !== 0) continue;
      for (let p = 0; p < n; p++) {
        index.push(...encoded[t][p].index);
        value.push(...encoded[t][p].value);
        starts.push(index.length);
        target.push(targets[p]);
      }
    }
  }
  return {
    count: target.length, start: Int32Array.from(starts), index: Int32Array.from(index), value: Float32Array.from(value),
    target: Float32Array.from(target), afterstates, ms: performance.now() - t0,
  };
}

// The network against the reference (or greedy play): each seed with the network in each seat.
function check(task: CheckTask): { sum: number; squares: number; seeds: number } {
  const net = player(task.model);
  const other = task.reference ? player(task.reference) : greedy;
  const judges = [judgeWith(task.model), judgeWith(task.reference ?? task.model)];
  let sum = 0;
  let squares = 0;
  for (const seed of task.seeds) {
    let mean = 0;
    for (let seat = 0; seat < 4; seat++) {
      const result = playMatch({
        policies: [0, 1, 2, 3].map((i) => i === seat ? net : other), judges: [0, 1, 2, 3].map((i) => judges[i === seat ? 0 : 1]),
        size: task.size, entry: 'home', seed,
      });
      mean += (3 - result.places.indexOf(seat)) / 3 / 4;
    }
    sum += mean;
    squares += mean * mean;
  }
  return { sum, squares, seeds: task.seeds.length };
}

// ---- Main: rounds of play, fit, check ----

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
  const size = num('board', 5) as BoardSize;
  if (!BOARD_SIZES.includes(size)) throw new Error(`--board must be one of ${BOARD_SIZES.join(', ')}.`);
  const rounds = num('rounds', 200);
  const games = num('games', 480);
  const lambda = num('lambda', 0.7);
  const explore = num('explore', 0.03);
  const hidden = num('hidden', 64);
  const rate = num('rate', 1e-3);
  const window = num('window', 3);
  const sampleEvery = num('sample-every', 2);
  const checkEvery = num('check-every', 10);
  const checkSeeds = num('check-seeds', 60);
  const seed = num('seed', 20261201);
  const scratch = args.has('scratch');
  const workers = Math.max(1, Math.min(num('workers', availableParallelism() - 1), availableParallelism()));
  const destination = resolve(args.get('output') ?? NET_FILES[size]);
  const dir = resolve(CHECKPOINT_ROOT, `chowka-td-${size}x${size}`);
  const key = fingerprint({ size, rounds, games, lambda, explore, hidden, rate, window, sampleEvery, checkEvery, checkSeeds, seed, destination, scratch });
  if (args.has('fresh')) await removeCheckpoint(dir);
  const savedKey = await readJson<{ key: string }>(resolve(dir, 'key.json'));
  if (savedKey && savedKey.key !== key) throw new Error(`${dir} was made with different settings. Rerun with the same ones, or add --fresh.`);
  await writeJsonAtomic(resolve(dir, 'key.json'), { key });

  interface Check { round: number; score: number; margin: number; seeds: number }
  interface Run { round: number; model: NetModel; reference: NetModel | null; best: NetModel | null; bestCheck: Check | null; history: Record<string, unknown>[]; adam: { m: number[]; v: number[]; step: number } }
  const runPath = resolve(dir, 'run.json');
  const shipped = await readFile(destination, 'utf8').then((text) => unpackNet(JSON.parse(text)), () => null);
  if (!scratch && !shipped) throw new Error(`No trained network in ${destination} to continue from. Use --scratch to start from random weights.`);
  const start = scratch || !shipped ? randomNet(size, hidden, seededRandom(seed)) : { ...shipped, metrics: undefined };
  const P = inputCount(size) * start.hidden + 2 * start.hidden + 1;
  const run: Run = (await readJson<Run>(runPath)) ?? {
    round: 0, model: start, reference: scratch ? null : start, best: null, bestCheck: null, history: [],
    adam: { m: Array(P).fill(0), v: Array(P).fill(0), step: 0 },
  };
  const against = run.reference ? 'the starting network' : 'greedy play';

  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  async function runAll<T>(tasks: Task[]): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    await Promise.all(pool.map((worker) => new Promise<void>((done, fail) => {
      const take = () => {
        if (next >= tasks.length) { worker.off('message', onMessage); worker.off('error', fail); done(); return; }
        const i = next++;
        worker.postMessage({ ...tasks[i], id: i });
      };
      const onMessage = (m: { id: number; result: T }) => { results[m.id] = m.result; take(); };
      worker.on('message', onMessage);
      worker.on('error', fail);
      take();
    })));
    return results;
  }

  // Parameters as one flat array: w1 | b1 | w2 | b2.
  const I = inputCount(size);
  const H = run.model.hidden;
  const params = new Float64Array([...run.model.w1, ...run.model.b1, ...run.model.w2, run.model.b2]);
  const m1 = Float64Array.from(run.adam.m);
  const m2 = Float64Array.from(run.adam.v);
  const toModel = (): NetModel => ({
    ...run.model,
    w1: Array.from(params.subarray(0, I * H)), b1: Array.from(params.subarray(I * H, I * H + H)),
    w2: Array.from(params.subarray(I * H + H, I * H + 2 * H)), b2: params[P - 1],
  });
  const buffer: Batch[] = [];
  // One epoch of minibatch Adam (squared error on the sigmoid output) over `samples`.
  const fitEpoch = (samples: [Batch, number][], shuffleSeed: number): number => {
    const random = seededRandom(shuffleSeed);
    for (let i = samples.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [samples[i], samples[j]] = [samples[j], samples[i]]; }
    const grad = new Float64Array(P);
    const h = new Float64Array(H);
    let loss = 0;
    const batchSize = 256;
    for (let from = 0; from < samples.length; from += batchSize) {
      const to = Math.min(samples.length, from + batchSize);
      grad.fill(0);
      for (let s = from; s < to; s++) {
        const [b, i] = samples[s];
        const a = b.start[i];
        const z = b.start[i + 1];
        for (let j = 0; j < H; j++) h[j] = params[I * H + j];
        for (let k = a; k < z; k++) {
          const col = b.index[k] * H;
          const v = b.value[k];
          for (let j = 0; j < H; j++) h[j] += params[col + j] * v;
        }
        let out = params[P - 1];
        for (let j = 0; j < H; j++) { if (h[j] < 0) h[j] = 0; out += params[I * H + H + j] * h[j]; }
        const y = 1 / (1 + Math.exp(-out));
        const err = y - b.target[i];
        loss += err * err;
        const dOut = err * y * (1 - y);
        grad[P - 1] += dOut;
        for (let j = 0; j < H; j++) {
          if (h[j] <= 0) continue;
          grad[I * H + H + j] += dOut * h[j];
          const dh = dOut * params[I * H + H + j];
          grad[I * H + j] += dh;
          for (let k = a; k < z; k++) grad[b.index[k] * H + j] += dh * b.value[k];
        }
      }
      run.adam.step++;
      const c1 = 1 - 0.9 ** run.adam.step;
      const c2 = 1 - 0.999 ** run.adam.step;
      const count = to - from;
      for (let p = 0; p < P; p++) {
        const g = grad[p] / count;
        if (!g && !m1[p]) continue;
        m1[p] = 0.9 * m1[p] + 0.1 * g;
        m2[p] = 0.999 * m2[p] + 0.001 * g * g;
        params[p] -= rate * (m1[p] / c1) / (Math.sqrt(m2[p] / c2) + 1e-8);
      }
    }
    return loss;
  };
  // The network against the reference on rotated seats.
  const checkNow = async (round: number): Promise<Check> => {
    const perCheck = Math.ceil(checkSeeds / workers);
    const results = await runAll<{ sum: number; squares: number; seeds: number }>(Array.from({ length: workers }, (_, i) => ({
      kind: 'check' as const, id: i, size, model: run.model, reference: run.reference,
      seeds: Array.from({ length: perCheck }, (_, j) => (seed ^ 0x5f3759df) + (i * perCheck + j) * 7919),
    })));
    const total = results.reduce((a, x) => a + x.seeds, 0);
    const mean = results.reduce((a, x) => a + x.sum, 0) / total;
    const variance = Math.max(0, results.reduce((a, x) => a + x.squares, 0) / total - mean * mean);
    return { round, score: mean, margin: 1.96 * Math.sqrt(variance / total), seeds: total };
  };


  console.log(`TD(${lambda}) for ${size}x${size}: ${rounds} rounds of ${games} games, ${H} hidden units, ${workers} workers, from ${scratch ? 'random weights' : 'the shipped network'}.`);
  try {
    while (run.round < rounds) {
      const r = run.round;
      const started = performance.now();
      // 1–2. Play and targets.
      const per = Math.ceil(games / workers);
      const batches = await runAll<Batch>(Array.from({ length: workers }, (_, i) => ({
        kind: 'play' as const, id: i, size, games: per, seed: seed + r * 1_000_003 + i * 7919, model: run.model, lambda, explore, sampleEvery,
      })));
      buffer.push(...batches);
      while (buffer.length > window * workers) buffer.shift();
      const playSeconds = (performance.now() - started) / 1000;
      // 3. Fit: one epoch over the buffer.
      const fitStarted = performance.now();
      const samples: [Batch, number][] = [];
      for (const b of buffer) for (let i = 0; i < b.count; i++) samples.push([b, i]);
      const loss = fitEpoch(samples, seed ^ (r + 1) * 2654435761);
      if (!Number.isFinite(loss)) throw new Error(`Fitting diverged in round ${r + 1}.`);
      run.model = { ...toModel(), generation: r + 1, games: run.model.games + per * workers };
      run.adam.m = Array.from(m1);
      run.adam.v = Array.from(m2);
      const fitSeconds = (performance.now() - fitStarted) / 1000;
      // 4. Check against the reference; keep the best network that beats it.
      let note = '';
      const entry: Record<string, unknown> = { round: r + 1, samples: samples.length, loss: loss / samples.length,
        afterstates: batches.reduce((a, b) => a + b.afterstates, 0), seconds: { play: playSeconds, fit: fitSeconds } };
      if ((r + 1) % checkEvery === 0 || r + 1 === rounds) {
        const c = await checkNow(r + 1);
        entry.check = c;
        if (c.score > 0.5 && (!run.bestCheck || c.score > run.bestCheck.score)) {
          run.best = run.model;
          run.bestCheck = c;
          await writeJsonAtomic(destination, packNet({ ...run.model, metrics: { check: { ...c, against } } }));
        }
        note = ` Check vs ${against}: ${(c.score * 100).toFixed(1)}% ± ${(c.margin * 100).toFixed(1)} over ${c.seeds * 4} games.`;
      }
      run.round++;
      run.history.push(entry);
      await writeJsonAtomic(runPath, run);
      console.log(`Round ${r + 1}: ${samples.length} samples, loss ${(loss / samples.length).toFixed(4)}; ${playSeconds.toFixed(0)} s play, ${fitSeconds.toFixed(0)} s fit.${note}`);
    }
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
  console.log(run.bestCheck
    ? `Best check: ${(run.bestCheck.score * 100).toFixed(1)}% ± ${(run.bestCheck.margin * 100).toFixed(1)} against ${against} at round ${run.bestCheck.round}; saved to ${destination}.`
    : `No checked network beat ${against}; ${destination} is unchanged.`);
}

// ---- Entry (last, so every constant above is defined first) ----
// The same file runs as the main process and as each worker thread.
if (!isMainThread) {
  parentPort!.on('message', (task: Task) => {
    if (task.kind === 'play') {
      const result = play(task);
      parentPort!.postMessage({ id: task.id, result }, [result.start.buffer, result.index.buffer, result.value.buffer, result.target.buffer] as ArrayBuffer[]);
    } else {
      parentPort!.postMessage({ id: task.id, result: check(task) });
    }
  });
} else if (!process.env.CHOWKA_NO_MAIN) {
  await main();
}

