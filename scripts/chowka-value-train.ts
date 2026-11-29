// Trains the Chowka Bhara value model (src/scripts/chowkaBharaValue.ts).
//
// The network starts as the Hard computer and is tuned for winning:
//
//   1. Seed. A few hundred games played by the Hard computer give the input
//      scaling. The network's linear path takes the Hard computer's evaluator
//      weights and its hidden layer starts silent, so the untrained network
//      plays exactly as well as Hard.
//   2. Tune. Evolution strategies on the linear path and the hidden layer's
//      output: each generation tries mirrored pairs of nudged weights. Both
//      halves of a pair play the same seeded four-player games against the
//      current network, so dice luck cancels in their difference, and the
//      weights step along the nudges that placed better.
//   3. Check. Every few generations the network plays the Hard computer at
//      full search depth, in rounds until the 95% interval is clear of an even
//      share. The best checked network is the one kept.
//   4. Calibrate. Tuning for wins says nothing about probabilities, so one
//      temperature is fitted to held-out finishing orders for the outlook.
//
// (Fitting the network to finishing orders was tried first: it learned the
// big signals but lost the fine differences between moves, and played worse
// than the Hard computer it started from.)
//
// Checkpointed under .training/chowka-value-<board>/ after every generation;
// a rerun carries on, --fresh starts over.
//
//   npm run value:train -- --board=5 [--generations=24] [--pairs=6] [--games=96]

import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { BOARD_SIZES, finished, type BoardSize, type EntryMode } from '../src/scripts/chowkaBhara';
import { playMatch, possibleActions, seededRandom, type MatchPolicy } from '../src/scripts/chowkaBharaMatch';
import { CHOWKA_MODELS, FEATURE_NAMES } from '../src/scripts/chowkaBharaModel';
import { chooseAction, type Style } from '../src/scripts/chowkaBharaAI';
import { DEFAULT_SOCIAL } from '../src/scripts/chowkaBharaDiplomacy';
import { CHOWKA_WIN_MODELS, WIN_FEATURE_NAMES, probabilitiesFromFeatures } from '../src/scripts/chowkaBharaWin';
import {
  VALUE_FILES, VALUE_INPUTS, judgeFor, placeProbabilities, strength, valueFeatures,
  type ValueModel,
} from '../src/scripts/chowkaBharaValue';
import { CHECKPOINT_ROOT, fingerprint, readBinary, readJson, removeCheckpoint, writeBinaryAtomic, writeJsonAtomic } from './training-checkpoint';

const STYLES: Style[] = ['balanced', 'aggressive', 'cautious', 'builder', 'racer'];

// ---- Worker side: self-play and arena games ----

interface SelfPlayTask { kind: 'selfplay'; id: number; size: BoardSize; games: number; seed: number; sampleEvery: number; model: ValueModel | null; explore: number; budget: number }
interface ArenaTask { kind: 'arena'; id: number; size: BoardSize; games: number; seed: number; candidate: ValueModel; incumbent: ValueModel | null; budget: number }
type Task = SelfPlayTask | ArenaTask;
interface ArenaResult { score: number; scoreSquares: number; wins: number; games: number }

export interface Samples {
  count: number;
  players: Uint8Array; // players at the table, per sample
  features: Float32Array; // count x 4 x VALUE_INPUTS (unused seats zero)
  order: Int8Array; // count x 4: contenders by finishing place, -1 padded
}

// Games for the input scaling and the outlook's calibration: four or two
// players, every entry rule, random personalities, deals on, every seat
// searching like the Hard computer, now and then a random move for variety.
export function selfPlay(task: SelfPlayTask): Samples {
  const random = seededRandom(task.seed);
  const features: number[] = [];
  const order: number[] = [];
  const players: number[] = [];
  for (let game = 0; game < task.games; game++) {
    const n = random() < 0.85 ? 4 : 2;
    const entry: EntryMode = (['home', 'home', 'home', 'all', 'each'] as EntryMode[])[Math.floor(random() * 5)];
    const styles = Array.from({ length: n }, () => STYLES[Math.floor(random() * STYLES.length)]);
    const model = task.model;
    const policies: MatchPolicy[] = styles.map((style) => (ctx) => {
      if (random() < task.explore) {
        const actions = possibleActions(ctx.state, ctx.player, ctx.turn);
        return actions[Math.floor(random() * actions.length)] ?? null;
      }
      return chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', style, ctx.turnStart, ctx.nextPlayer, ctx.social,
        { nodeBudget: task.budget, value: model }).action;
    });
    const pending: { features: number[]; contenders: number[] }[] = [];
    let decision = 0;
    const offset = Math.floor(random() * task.sampleEvery);
    const result = playMatch({
      policies, styles, entry, size: task.size, seed: Math.floor(random() * 2 ** 31), observeBehaviour: false,
      judges: model ? styles.map(() => judgeFor(model, true)) : undefined,
      onDecision: (ctx) => {
        if (decision++ % task.sampleEvery !== offset) return;
        const contenders = ctx.state.players.map((_, i) => i).filter((i) => !finished(ctx.state, i));
        if (contenders.length < 2) return;
        const row: number[] = [];
        for (let i = 0; i < 4; i++) {
          if (i < n) row.push(...valueFeatures(ctx.state, ctx.social, i, ctx.player, ctx.turn, ctx.turnStart));
          else row.push(...Array(VALUE_INPUTS).fill(0));
        }
        pending.push({ features: row, contenders });
      },
    });
    if (result.draw) continue;
    for (const sample of pending) {
      const ranked = result.places.filter((p) => sample.contenders.includes(p));
      if (ranked.length !== sample.contenders.length) continue;
      features.push(...sample.features);
      order.push(...ranked, ...Array(4 - ranked.length).fill(-1));
      players.push(n);
    }
  }
  return { count: players.length, players: Uint8Array.from(players), features: Float32Array.from(features), order: Int8Array.from(order) };
}

// The candidate takes one seat (rotating) against the incumbent in the others
// (null: the Hard computer). The same seed gives the same dice, so two
// candidates on one seed face identical luck.
export function arena(task: ArenaTask): ArenaResult {
  let score = 0;
  let scoreSquares = 0;
  let wins = 0;
  for (let game = 0; game < task.games; game++) {
    const seat = game % 4;
    const styles: Style[] = Array.from({ length: 4 }, () => 'balanced');
    const values = Array.from({ length: 4 }, (_, i) => i === seat ? task.candidate : task.incumbent);
    const policies: MatchPolicy[] = values.map((value) => (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', 'balanced',
      ctx.turnStart, ctx.nextPlayer, ctx.social, { nodeBudget: task.budget, value }).action);
    const result = playMatch({
      policies, styles, entry: 'home', size: task.size, seed: task.seed + Math.floor(game / 4) * 7919,
      judges: values.map((value) => judgeFor(value, true)),
      socialPolicies: values.map(() => DEFAULT_SOCIAL),
    });
    const place = result.places.indexOf(seat);
    // Placement score: 1 first, 2/3 second, 1/3 third, 0 last. An even share is 0.5.
    const objective = (3 - place) / 3;
    score += objective;
    scoreSquares += objective * objective;
    if (place === 0) wins++;
  }
  return { score, scoreSquares, wins, games: task.games };
}

// ---- The seed ----

// The Hard computer scores a position as a weighted sum of the first
// FEATURE_NAMES.length value features. The seed's linear path carries those
// weights (strength = score / SEED_TEMPERATURE) and its hidden layer's output
// starts at zero, so it judges moves exactly as the Hard computer does.
const SEED_TEMPERATURE = 60;
export function seedModel(size: BoardSize, mean: number[], scale: number[], hidden: number, random: () => number): ValueModel {
  const I = VALUE_INPUTS;
  const weights = CHOWKA_MODELS[size].weights;
  return {
    version: 1, board: size, inputs: I, hidden, mean, scale,
    w1: Array.from({ length: hidden * I }, () => (random() * 2 - 1) * Math.sqrt(1 / I)),
    b1: Array.from({ length: hidden }, () => (random() * 2 - 1) * 0.5),
    w2: Array(hidden).fill(0),
    b2: 0,
    wl: Array.from({ length: I }, (_, i) => i < FEATURE_NAMES.length ? (weights[i] ?? 0) * scale[i] / SEED_TEMPERATURE : 0),
    temperature: 1,
    play: false, deals: false, outlook: false, generation: 0, trainedGames: 0,
  };
}

function scaling(samples: Samples[]) {
  const I = VALUE_INPUTS;
  const sum = new Float64Array(I);
  const sq = new Float64Array(I);
  let rows = 0;
  for (const s of samples) for (let k = 0; k < s.count; k++) for (let p = 0; p < s.players[k]; p++) {
    const o = (k * 4 + p) * I;
    for (let i = 0; i < I; i++) { sum[i] += s.features[o + i]; sq[i] += s.features[o + i] ** 2; }
    rows++;
  }
  if (!rows) throw new Error('No positions to scale the inputs from.');
  const mean = Array.from(sum, (v) => v / rows);
  const scale = Array.from(sq, (v, i) => Math.max(1e-3, Math.sqrt(Math.max(0, v / rows - mean[i] ** 2))));
  return { mean, scale };
}

// ---- Calibration: one temperature for the outlook ----

export function calibrate(model: ValueModel, samples: Samples[], size: BoardSize) {
  const I = VALUE_INPUTS;
  const rows: { strengths: number[]; order: number[]; homeFour: boolean; raw: Float32Array; players: number }[] = [];
  const entryAll = I - 3;
  const plain = { ...model, temperature: 1 };
  for (const s of samples) for (let k = 0; k < s.count; k++) {
    const order = [...s.order.subarray(k * 4, k * 4 + 4)].filter((p) => p >= 0);
    const raw = s.features.subarray(k * 4 * I, (k + 1) * 4 * I);
    rows.push({
      strengths: [0, 1, 2, 3].map((p) => p < s.players[k] ? strength(plain, raw.subarray(p * I, (p + 1) * I)) : 0),
      order, raw, players: s.players[k], homeFour: s.players[k] === 4 && raw[entryAll] === 0 && raw[entryAll + 1] === 0,
    });
  }
  // Plackett-Luce log likelihood of the finishing orders at temperature t.
  const nll = (t: number) => {
    let loss = 0;
    for (const r of rows) {
      const left = [...r.order];
      while (left.length > 1) {
        const z = left.map((p) => r.strengths[p] * t);
        const peak = Math.max(...z);
        const total = z.reduce((a, v) => a + Math.exp(v - peak), 0);
        loss -= z[0] - peak - Math.log(total);
        left.shift();
      }
    }
    return loss / rows.length;
  };
  let best = 1;
  let bestLoss = Infinity;
  for (let t = 0.1; t <= 4; t += 0.05) {
    const loss = nll(t);
    if (loss < bestLoss) { best = t; bestLoss = loss; }
  }
  // First place, on the four-player home-start positions the win model knows.
  const old = CHOWKA_WIN_MODELS[size];
  const W = WIN_FEATURE_NAMES.length;
  let firstLoss = 0;
  let oldFirstLoss = 0;
  let compared = 0;
  for (const r of rows) {
    if (!r.homeFour) continue;
    const first = placeProbabilities(r.order.map((p) => r.strengths[p] * best)).map((row) => row[0]);
    firstLoss -= Math.log(Math.max(1e-9, first[0]));
    const feats = Array.from({ length: 4 }, (_, p) => Array.from(r.raw.subarray(p * I, p * I + W)));
    oldFirstLoss -= Math.log(Math.max(1e-9, probabilitiesFromFeatures(feats, old, feats.map((_, p) => r.order.includes(p)))[r.order[0]]));
    compared++;
  }
  return { temperature: best, orderLoss: bestLoss, firstLoss: firstLoss / compared, oldFirstLoss: oldFirstLoss / compared, compared };
}

// ---- Main thread ----

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
  const size = num('board', 5) as BoardSize;
  if (!BOARD_SIZES.includes(size)) throw new Error(`--board must be one of ${BOARD_SIZES.join(', ')}.`);
  const seed = num('seed', 20261130);
  const generations = num('generations', 24);
  const pairs = num('pairs', 6);
  const games = num('games', 96); // per candidate per generation
  const chunk = num('chunk', 24);
  const sigma = num('sigma', 0.08); // nudge size, relative to the seed's weights
  const step = num('step', 0.5);
  const budget = num('budget', 8); // search nodes per decision while tuning
  const checkEvery = num('check-every', 4);
  const checkGames = num('check-games', 360);
  const checkBudget = num('check-budget', 32);
  const seedGames = num('seed-games', 300);
  const hidden = num('hidden', 24);
  const workers = Math.max(1, Math.min(num('workers', availableParallelism() - 1), availableParallelism()));
  const destination = resolve(args.get('output') ?? VALUE_FILES[size]);
  const dir = resolve(CHECKPOINT_ROOT, `chowka-value-${size}x${size}`);
  const key = fingerprint({ size, seed, generations, pairs, games, chunk, sigma, step, budget, checkEvery, checkGames, checkBudget, seedGames, hidden, destination, version: 'es1' });
  if (args.has('fresh')) await removeCheckpoint(dir);
  const savedKey = await readJson<{ key: string }>(resolve(dir, 'key.json'));
  if (savedKey && savedKey.key !== key) throw new Error(`${dir} was made with different settings. Rerun with the same ones, or add --fresh.`);
  await writeJsonAtomic(resolve(dir, 'key.json'), { key });

  interface Check { generation: number; score: number; margin: number; games: number; wins: number }
  interface Run { generation: number; model: ValueModel | null; best: ValueModel | null; bestCheck: Check | null; checks: Check[]; history: Record<string, unknown>[]; done: boolean }
  const runPath = resolve(dir, 'run.json');
  const run: Run = (await readJson<Run>(runPath)) ?? { generation: 0, model: null, best: null, bestCheck: null, checks: [], history: [], done: false };
  if (run.done) { console.log(`The ${size}x${size} value run in ${dir} already finished. Add --fresh to train again.`); return; }

  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  async function runAll<T>(tasks: Task[]): Promise<T[]> {
    const results: T[] = new Array(tasks.length);
    let next = 0;
    await Promise.all(pool.map((worker) => new Promise<void>((done, fail) => {
      const take = () => {
        if (next >= tasks.length) { worker.off('message', onMessage); worker.off('error', fail); done(); return; }
        const index = next++;
        worker.postMessage({ ...tasks[index], id: index });
      };
      const onMessage = (message: { id: number; samples?: unknown; arena?: unknown }) => {
        results[message.id] = (message.samples ?? message.arena) as T;
        take();
      };
      worker.on('message', onMessage);
      worker.on('error', fail);
      take();
    })));
    return results;
  }
  const summarise = (results: ArenaResult[]) => {
    const total = results.reduce((a, r) => a + r.games, 0);
    const mean = results.reduce((a, r) => a + r.score, 0) / total;
    const variance = Math.max(0, results.reduce((a, r) => a + r.scoreSquares, 0) / total - mean * mean);
    return { mean, margin: 1.96 * Math.sqrt(variance / total), total, wins: results.reduce((a, r) => a + r.wins, 0) };
  };
  // Self-play games by the Hard computer (model null) or a network, cached on disk.
  async function positions(name: string, count: number, model: ValueModel | null, baseSeed: number): Promise<Samples[]> {
    const shards = Math.ceil(count / 20);
    const paths = Array.from({ length: shards }, (_, i) => resolve(dir, name, `shard-${i}.bin`));
    const cached = await Promise.all(paths.map((p) => readBinary<Samples>(p)));
    const missing = cached.map((c, i) => c ? -1 : i).filter((i) => i >= 0);
    const fresh = await runAll<Samples>(missing.map((i) => ({
      kind: 'selfplay', id: i, size, games: 20, seed: baseSeed + i * 7919, sampleEvery: 8, model, explore: 0.05, budget,
    })));
    await Promise.all(fresh.map((s, j) => writeBinaryAtomic(paths[missing[j]], s)));
    missing.forEach((i, j) => { cached[i] = fresh[j]; });
    return cached as Samples[];
  }
  // The network against the Hard computer at full depth, in rounds until clear.
  async function check(model: ValueModel, g: number): Promise<Check> {
    const round = workers * 8;
    let results: ArenaResult[] = [];
    let s = { mean: 0.5, margin: 1, total: 0, wins: 0 };
    for (let r = 0; s.total < checkGames && (s.total === 0 || Math.abs(s.mean - 0.5) <= s.margin); r++) {
      results = results.concat(await runAll<ArenaResult>(Array.from({ length: workers }, (_, i) => ({
        kind: 'arena', id: i, size, games: round / workers, seed: seed ^ ((g + 1) * 0x5f3759df + r * 7_368_787 + i * 104_729),
        candidate: model, incumbent: null, budget: checkBudget,
      }))));
      s = summarise(results);
    }
    return { generation: g, score: s.mean, margin: s.margin, games: s.total, wins: s.wins };
  }

  console.log(`Value model for ${size}x${size}: ${generations} generations of ${pairs} mirrored pairs x ${games} games, checked against Hard every ${checkEvery}; ${workers} workers.`);
  try {
    // 1. Seed.
    if (!run.model) {
      const { mean, scale } = scaling(await positions('seed', seedGames, null, seed));
      run.model = seedModel(size, mean, scale, hidden, seededRandom(seed));
      await writeJsonAtomic(runPath, run);
      console.log(`Seeded from the Hard computer's evaluator (${seedGames} games for the input scaling).`);
    }
    // 2. Tune, 3. check.
    const tuned = (m: ValueModel) => [...m.wl, ...m.w2];
    const withParams = (m: ValueModel, theta: number[]): ValueModel => ({ ...m, wl: theta.slice(0, m.inputs), w2: theta.slice(m.inputs) });
    const seedScale = Math.sqrt(run.model.wl.reduce((a, v) => a + v * v, 0) / run.model.wl.filter((v) => v !== 0).length);
    const nudge = sigma * seedScale;
    while (run.generation < generations) {
      const g = run.generation;
      const started = performance.now();
      const theta = tuned(run.model);
      const random = seededRandom(seed + g * 1_000_003);
      const noise = Array.from({ length: pairs }, () => theta.map(() => {
        let n = 0;
        for (let k = 0; k < 4; k++) n += random() - 0.5;
        return n * Math.sqrt(3);
      }));
      const candidates = noise.flatMap((eps) => [1, -1].map((sign) => withParams(run.model!, theta.map((v, i) => v + sign * nudge * eps[i]))));
      const per = Math.ceil(games / chunk);
      const gameSeed = seed + g * 7_368_787;
      const tasks: Task[] = candidates.flatMap((candidate) => Array.from({ length: per }, (_, i) => ({
        kind: 'arena' as const, id: 0, size, games: chunk, seed: gameSeed + i * 104_729, candidate, incumbent: run.model, budget,
      })));
      const results = await runAll<ArenaResult>(tasks);
      const scores = candidates.map((_, c) => summarise(results.slice(c * per, (c + 1) * per)).mean);
      const diffs = noise.map((_, k) => scores[2 * k] - scores[2 * k + 1]);
      const spread = Math.sqrt(diffs.reduce((a, d) => a + d * d, 0) / diffs.length) || 1;
      const next = theta.map((v, i) => v + step * nudge * noise.reduce((a, eps, k) => a + (diffs[k] / spread) * eps[i], 0) / pairs);
      run.model = { ...withParams(run.model, next), generation: g + 1, trainedGames: run.model.trainedGames + tasks.length * chunk };
      run.generation++;
      const entry: Record<string, unknown> = { generation: g + 1, meanScore: scores.reduce((a, b) => a + b, 0) / scores.length,
        spread, seconds: (performance.now() - started) / 1000 };
      let note = '';
      if ((g + 1) % checkEvery === 0 || g + 1 === generations) {
        const c = await check(run.model, g + 1);
        run.checks.push(c);
        entry.check = c;
        if (!run.bestCheck || c.score > run.bestCheck.score) { run.best = run.model; run.bestCheck = c; }
        note = ` Check against Hard: ${(c.score * 100).toFixed(1)}% ± ${(c.margin * 100).toFixed(1)} over ${c.games} games (wins ${c.wins}).`;
      }
      run.history.push(entry);
      await writeJsonAtomic(runPath, run);
      console.log(`Generation ${g + 1}: pair differences ${(spread * 100).toFixed(1)} points; ${(entry.seconds as number).toFixed(0)} s.${note}`);
    }
    // 4. Calibrate the outlook on fresh games played by the best network.
    const best = run.best ?? run.model!;
    const cal = calibrate(best, await positions('calibration', seedGames, best, seed ^ 0x3c6ef372), size);
    const beatsHard = !!run.bestCheck && run.bestCheck.score - run.bestCheck.margin > 0.5;
    const final: ValueModel = {
      ...best, temperature: cal.temperature, play: beatsHard, deals: beatsHard, outlook: cal.firstLoss < cal.oldFirstLoss,
      metrics: { check: run.bestCheck, calibration: cal },
    };
    await writeJsonAtomic(destination, final);
    run.done = true;
    await writeJsonAtomic(runPath, run);
    console.log(`Best check: ${run.bestCheck ? `${(run.bestCheck.score * 100).toFixed(1)}% ± ${(run.bestCheck.margin * 100).toFixed(1)} at generation ${run.bestCheck.generation}` : 'none'}`
      + `${beatsHard ? ' — beats the Hard computer.' : ' — not clearly better than the Hard computer.'}`);
    console.log(`Outlook: temperature ${cal.temperature.toFixed(2)}, first-place loss ${cal.firstLoss.toFixed(4)} vs win model ${cal.oldFirstLoss.toFixed(4)}.`);
    console.log(`Saved value model (play ${final.play}, deals ${final.deals}, outlook ${final.outlook}) to ${destination}.`);
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
}

// ---- Entry ----
// Last, so every constant above is defined before a worker or the main run starts.
if (!isMainThread) {
  parentPort!.on('message', (task: Task) => {
    if (task.kind === 'selfplay') {
      const samples = selfPlay(task);
      parentPort!.postMessage({ id: task.id, samples }, [samples.players.buffer, samples.features.buffer, samples.order.buffer] as ArrayBuffer[]);
    } else {
      parentPort!.postMessage({ id: task.id, arena: arena(task) });
    }
  });
} else if (!process.env.CHOWKA_NO_MAIN) {
  await main();
}
