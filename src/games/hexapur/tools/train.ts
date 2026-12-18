// Trains Hexapur's value network (../net.ts) by self-play, in rounds.
//
// The network is a correction added to the hand-written evaluator's judgement (see net.ts), so a
// new network plays exactly like the untrained Hard and training only has to learn where the
// evaluator is wrong.
//
//   1. Play. Worker threads play games of three or four players. Every seat is Hard with the
//      network being trained, except that in a share of games (`--league`) one seat is Medium
//      and in another share one seat is the untrained Hard, so the network keeps meeting other
//      styles than its own. Judgements get a little noise (`--explore`) so play does not repeat.
//   2. Record. At the end of every turn the position is encoded from every player's view, with
//      a target: every player's chance of winning, as the TD(λ) return worked back from the
//      winner through the network's own judgements of later positions.
//   3. Fit. The main thread runs minibatch Adam over the round's positions: the cross-entropy
//      between the softmax of the players' logits (the evaluator's logit plus the network's
//      correction) and the targets, plus an L2 penalty on the correction (`--anchor`).
//   4. Check. Every `--check-every` rounds, Hard with the network plays three untrained Hards on
//      fixed seeds, seats rotated; a network that wins more than any before it (and more than
//      the fair share) is written to `--output`.
//
// Every round is checkpointed (in .training/hexapur/checkpoint.json unless `--checkpoint` names
// another file): the network, the optimiser's state, the round reached and the best check so
// far. Rerunning the same command carries on from the last finished round after a crash or a
// restart, losing at most the round in progress; a round's games are seeded by its number, so
// the run plays out as it would have. Checkpoints and networks are written whole or not at all.
// `--fresh` starts over (as does a checkpoint for another input layout).
//
//   npm run hexapur:train -- [--rounds=200] [--games=160] [--hidden=64] [--lambda=0.8]
//     [--rate=0.001] [--anchor=0.02] [--batch=64] [--epochs=1] [--explore=0.01] [--league=0.3]
//     [--check-every=10] [--check-games=400] [--workers=N] [--output=src/games/hexapur/data/net.json]
//     [--fresh] [--from=<network file>] [--checkpoint=<file>]

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { Adam, backward, forward, newNet, packNet, seeded, type NetModel } from '../../../shared/sparse-net';
import { makeComputer, type Policy } from '../ai';
import { INPUTS, MAX_ACTIVE, TYPICAL_ACTIVE, baseLogit, encodeView, prepare } from '../features';
import { NET_FILE, chances, unpackNet } from '../net';
import { act, newGame, whoActs, type State } from '../rules';

/** Turns after which a game is abandoned (and not trained on); real games end in about 70. */
const MAX_TURNS = 400;

// ---- Playing a game ----

/** The weights a worker needs to rebuild the network. */
interface Weights { hidden: number; w1: Float32Array; b1: Float32Array; w2: Float32Array; b2: number }
const toModel = (w: Weights): NetModel => ({ inputs: INPUTS, ...w, generation: 0, games: 0 });

/** Plays one game to the end with `seats`; calls `onTurn` after every completed turn. Returns the final state, or null when it hit `MAX_TURNS`. */
function playGame(seed: number, seats: Policy[], onTurn?: (s: State) => void): State | null {
  const s = newGame(seats.map((_, i) => ({ name: `P${i + 1}` })), seed);
  let turn = 0;
  while (s.phase !== 'over') {
    const p = whoActs(s);
    if (!act(s, p, seats[p](s, p), null)) throw new Error(`seed ${seed}: an illegal action`);
    if (s.turn !== turn) { turn = s.turn; if (turn > MAX_TURNS) return null; onTurn?.(s); }
  }
  return s;
}

/** One round's positions from one worker, flattened for transfer between threads. */
interface Batch {
  /** Per position: its first entry and its number of entries (one per player). */
  posStart: Int32Array; posCount: Uint8Array;
  /** Per entry: where its inputs start in `index`/`value`, how many there are, its target and the evaluator's logit. */
  entryStart: Int32Array; entryLen: Uint16Array; target: Float32Array; base: Float32Array;
  index: Uint16Array; value: Float32Array;
  games: number; abandoned: number; turns: number;
}

interface PlayTask { kind: 'play'; weights: Weights; seeds: number[]; lambda: number; explore: number; league: number }
interface CheckTask { kind: 'check'; weights: Weights; seeds: number[] }

/** Plays a play task's games and records every end-of-turn position with its λ-return target. */
function play(task: PlayTask): Batch {
  const model = toModel(task.weights);
  const pos: { start: number; count: number }[] = [];
  const entryStart: number[] = [], entryLen: number[] = [], target: number[] = [], base: number[] = [];
  let index = new Uint16Array(1 << 20), value = new Float32Array(1 << 20), used = 0;
  let games = 0, abandoned = 0, turns = 0;
  const probs = new Float64Array(4);
  for (const seed of task.seeds) {
    const random = seeded(seed * 7919 + 13);
    const n = random() < 0.5 ? 3 : 4;
    const seats: Policy[] = [];
    const odd = random() < task.league ? Math.floor(random() * n) : -1;
    for (let k = 0; k < n; k++) {
      if (k === odd) seats.push(random() < 0.5 ? makeComputer('medium', { random }) : makeComputer('hard', { random }));
      else seats.push(makeComputer('hard', { random, model, noise: task.explore }));
    }
    const game: { first: number; v: Float64Array }[] = [];
    const record = (s: State) => {
      prepare(s);
      const first = entryStart.length;
      for (let p = 0; p < n; p++) {
        if (used + MAX_ACTIVE > index.length) {
          const i2 = new Uint16Array(index.length * 2); i2.set(index); index = i2;
          const v2 = new Float32Array(value.length * 2); v2.set(value); value = v2;
        }
        const len = encodeView(s, p, index.subarray(used), value.subarray(used));
        entryStart.push(used); entryLen.push(len); target.push(0); base.push(baseLogit[p]);
        used += len;
      }
      pos.push({ start: first, count: n });
      game.push({ first, v: Float64Array.from(chances(model, s, probs).subarray(0, n)) });
    };
    const end = playGame(seed, seats, record);
    if (!end) {
      // An abandoned game teaches nothing about winning: drop its positions.
      abandoned++;
      const drop = game.length ? game[0].first : entryStart.length;
      used = drop < entryStart.length ? entryStart[drop] : used;
      entryStart.length = entryLen.length = target.length = base.length = drop;
      pos.length -= game.length;
      continue;
    }
    games++;
    turns += end.turn;
    // The λ-return from the winner backwards: G = (1 - λ) V(next) + λ G(next), the outcome after the last position.
    const z = new Float64Array(n);
    z[end.winner] = 1;
    let g = z;
    for (let t = game.length - 1; t >= 0; t--) {
      const next = t + 1 < game.length ? game[t + 1].v : z;
      const tgt = new Float64Array(n);
      for (let p = 0; p < n; p++) tgt[p] = (1 - task.lambda) * next[p] + task.lambda * g[p];
      g = tgt;
      for (let p = 0; p < n; p++) target[game[t].first + p] = tgt[p];
    }
  }
  return {
    posStart: Int32Array.from(pos, (x) => x.start), posCount: Uint8Array.from(pos, (x) => x.count),
    entryStart: Int32Array.from(entryStart), entryLen: Uint16Array.from(entryLen), target: Float32Array.from(target), base: Float32Array.from(base),
    index: index.slice(0, used), value: value.slice(0, used), games, abandoned, turns,
  };
}

/** Games of Hard with the network in one seat (rotating) against untrained Hards; returns the network's wins and the games played. */
function check(task: CheckTask): { wins: number; games: number } {
  const model = toModel(task.weights);
  let wins = 0, games = 0;
  for (const seed of task.seeds) {
    const random = seeded(seed);
    const seat = seed % 4;
    const seats = [0, 1, 2, 3].map((k) => makeComputer('hard', { random, model: k === seat ? model : null }));
    const end = playGame(seed, seats);
    if (!end) continue;
    games++;
    if (end.winner === seat) wins++;
  }
  return { wins, games };
}

// ---- Main thread: rounds, fitting, checks and checkpoints ----

function args() {
  const a = Object.fromEntries(process.argv.slice(2).map((x) => { const [k, v] = x.replace(/^--/, '').split('='); return [k, v ?? 'true']; }));
  const num = (k: string, d: number) => (a[k] !== undefined ? Number(a[k]) : d);
  return {
    rounds: num('rounds', 200), games: num('games', 160), hidden: num('hidden', 64), lambda: num('lambda', 0.8),
    rate: num('rate', 0.001), anchor: num('anchor', 0.02), batch: num('batch', 64), epochs: num('epochs', 1),
    explore: num('explore', 0.01), league: num('league', 0.3), checkEvery: num('check-every', 10), checkGames: num('check-games', 400),
    workers: num('workers', Math.max(1, availableParallelism() - 1)), output: (a.output as string) ?? NET_FILE,
    fresh: a.fresh === 'true', from: a.from as string | undefined,
    checkpoint: (a.checkpoint as string) ?? '.training/hexapur/checkpoint.json',
  };
}

const b64 = (a: Float32Array) => Buffer.from(a.buffer, a.byteOffset, a.byteLength).toString('base64');
const fromB64 = (s: string) => { const b = Buffer.from(s, 'base64'); return new Float32Array(b.buffer, b.byteOffset, b.byteLength / 4).slice(); };

interface Checkpoint { inputs: number; round: number; best: number; seed: number; net: NetModel; m: Float32Array; v: Float32Array; t: number }

/**
 * Writes `text` to `file` through a temporary file and a rename, so a crash or a kill mid-write
 * leaves the previous version whole instead of a truncated file the next run cannot read.
 */
function writeWhole(file: string, text: string) {
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(`${file}.tmp`, text);
  renameSync(`${file}.tmp`, file);
}

function saveCheckpoint(file: string, c: Checkpoint) {
  const { net } = c;
  writeWhole(file, JSON.stringify({
    inputs: c.inputs, round: c.round, best: c.best, seed: c.seed, t: c.t, m: b64(c.m), v: b64(c.v),
    net: { hidden: net.hidden, w1: b64(net.w1), b1: b64(net.b1), w2: b64(net.w2), b2: net.b2, generation: net.generation, games: net.games, metrics: net.metrics },
  }));
}

function loadCheckpoint(file: string): Checkpoint | null {
  if (!existsSync(file)) return null;
  const j = JSON.parse(readFileSync(file, 'utf8'));
  if (j.inputs !== INPUTS) return null;
  const net: NetModel = { inputs: INPUTS, hidden: j.net.hidden, w1: fromB64(j.net.w1), b1: fromB64(j.net.b1), w2: fromB64(j.net.w2), b2: j.net.b2, generation: j.net.generation, games: j.net.games, metrics: j.net.metrics };
  return { inputs: j.inputs, round: j.round, best: j.best, seed: j.seed, t: j.t, m: fromB64(j.m), v: fromB64(j.v), net };
}

const weightsOf = (m: NetModel): Weights => ({ hidden: m.hidden, w1: m.w1.slice(), b1: m.b1.slice(), w2: m.w2.slice(), b2: m.b2 });

/**
 * Games in one worker task. Games vary several-fold in length, so a few big tasks per worker leave
 * most workers idle while the slowest finishes; small tasks handed out as workers free up keep
 * them all busy until the last few games.
 */
const GAMES_PER_TASK = 4;

/** Runs `tasks` across the workers, one task per worker at a time, and returns their results in order. */
async function runAll<T>(workers: Worker[], tasks: (PlayTask | CheckTask)[]): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  await Promise.all(workers.map(async (w) => {
    while (next < tasks.length) {
      const i = next++;
      results[i] = await new Promise<T>((resolve, reject) => {
        const done = (r: T) => { w.off('error', fail); resolve(r); };
        const fail = (e: Error) => { w.off('message', done); reject(e); };
        w.once('message', done);
        w.once('error', fail);
        w.postMessage(tasks[i]);
      });
    }
  }));
  return results;
}

/**
 * One pass of minibatch Adam over `batches`: per position, the softmax cross-entropy between the
 * players' logits (evaluator plus correction) and the targets, plus `anchor` times half the
 * squared correction. Returns the mean cross-entropy.
 */
function fit(net: NetModel, adam: Adam, batches: Batch[], batchSize: number, anchor: number, random: () => number): number {
  const order: [number, number][] = [];
  batches.forEach((b, i) => { for (let p = 0; p < b.posStart.length; p++) order.push([i, p]); });
  for (let i = order.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [order[i], order[j]] = [order[j], order[i]]; }
  const grad = adam.gradient();
  const touched = new Set<number>();
  const hidden = Array.from({ length: 4 }, () => new Float32Array(net.hidden));
  const logit = new Float64Array(4), corr = new Float64Array(4);
  let loss = 0, inBatch = 0;
  for (const [bi, p] of order) {
    const b = batches[bi];
    const first = b.posStart[p], n = b.posCount[p];
    let max = -Infinity;
    for (let k = 0; k < n; k++) {
      const e = first + k, at = b.entryStart[e], len = b.entryLen[e];
      corr[k] = forward(net, b.index.subarray(at, at + len), b.value.subarray(at, at + len), len, hidden[k]);
      logit[k] = b.base[e] + corr[k];
      max = Math.max(max, logit[k]);
    }
    let total = 0;
    for (let k = 0; k < n; k++) { logit[k] = Math.exp(logit[k] - max); total += logit[k]; }
    for (let k = 0; k < n; k++) {
      const e = first + k, at = b.entryStart[e], len = b.entryLen[e];
      const q = logit[k] / total, t = b.target[e];
      if (t > 0) loss -= t * Math.log(Math.max(q, 1e-9));
      const idx = b.index.subarray(at, at + len);
      backward(net, idx, b.value.subarray(at, at + len), len, hidden[k], (q - t + anchor * corr[k]) / batchSize, grad);
      for (let j = 0; j < len; j++) touched.add(idx[j]);
    }
    if (++inBatch === batchSize) { adam.step(grad, touched); touched.clear(); inBatch = 0; }
  }
  if (inBatch) adam.step(grad, touched);
  return loss / Math.max(1, order.length);
}

async function main() {
  const o = args();
  let cp = o.fresh ? null : loadCheckpoint(o.checkpoint);
  if (!cp) {
    const start = o.from ? unpackNet(JSON.parse(readFileSync(o.from, 'utf8'))) : null;
    if (o.from && !start) throw new Error(`${o.from} is not a network for the current inputs`);
    const net = start ?? newNet(INPUTS, o.hidden, TYPICAL_ACTIVE, 1);
    const adam = new Adam(net, o.rate);
    cp = { inputs: INPUTS, round: 0, best: 0.25, seed: 1, net, m: adam.m, v: adam.v, t: 0 };
    console.log(`New run: ${INPUTS} inputs, ${net.hidden} hidden units${o.from ? `, from ${o.from}` : ''}.`);
  } else console.log(`Carrying on from round ${cp.round} (best check ${(100 * cp.best).toFixed(1)}%).`);
  const net = cp.net;
  const adam = new Adam(net, o.rate);
  adam.m.set(cp.m); adam.v.set(cp.v); adam.t = cp.t;
  const random = seeded(cp.seed + cp.round);
  const workers = Array.from({ length: o.workers }, () => new Worker(new URL(import.meta.url)));
  const checkSeeds = Array.from({ length: o.checkGames }, (_, i) => 900_000 + i);

  try {
    while (cp.round < o.rounds) {
      const t0 = performance.now();
      const round = cp.round + 1;
      const seeds = Array.from({ length: o.games }, (_, i) => round * 100_000 + i);
      const weights = weightsOf(net);
      const tasks: PlayTask[] = [];
      for (let i = 0; i < seeds.length; i += GAMES_PER_TASK) tasks.push({ kind: 'play', weights, seeds: seeds.slice(i, i + GAMES_PER_TASK), lambda: o.lambda, explore: o.explore, league: o.league });
      const batches = await runAll<Batch>(workers, tasks);
      const t1 = performance.now();
      let loss = 0;
      for (let e = 0; e < o.epochs; e++) loss = fit(net, adam, batches, o.batch, o.anchor, random);
      const games = batches.reduce((a, b) => a + b.games, 0), abandoned = batches.reduce((a, b) => a + b.abandoned, 0);
      const positions = batches.reduce((a, b) => a + b.posStart.length, 0), turns = batches.reduce((a, b) => a + b.turns, 0);
      net.generation++;
      net.games += games;
      cp.round = round;
      let note = '';
      if (round % o.checkEvery === 0 || round === o.rounds) {
        const weights = weightsOf(net);
        const ctasks: CheckTask[] = [];
        for (let i = 0; i < checkSeeds.length; i += GAMES_PER_TASK) ctasks.push({ kind: 'check', weights, seeds: checkSeeds.slice(i, i + GAMES_PER_TASK) });
        const res = await runAll<{ wins: number; games: number }>(workers, ctasks);
        const share = res.reduce((a, r) => a + r.wins, 0) / Math.max(1, res.reduce((a, r) => a + r.games, 0));
        note = ` | check ${(100 * share).toFixed(1)}% against untrained Hards`;
        if (share > cp.best) {
          cp.best = share;
          net.metrics = { check: Number(share.toFixed(4)), checkGames: o.checkGames, round };
          writeWhole(o.output, JSON.stringify(packNet(net)));
          note += `, best so far: written to ${o.output}`;
        }
      }
      cp.t = adam.t;
      saveCheckpoint(o.checkpoint, cp);
      console.log(`round ${round}: ${games} games (${abandoned} abandoned), ${(turns / Math.max(1, games)).toFixed(0)} turns, ${positions} positions, loss ${loss.toFixed(4)}, play ${((t1 - t0) / 1000).toFixed(1)} s, fit ${((performance.now() - t1) / 1000).toFixed(1)} s${note}`);
    }
  } finally {
    await Promise.all(workers.map((w) => w.terminate()));
  }
}

// The same file runs as the main thread and as every worker.
if (!isMainThread) {
  parentPort!.on('message', (task: PlayTask | CheckTask) => {
    if (task.kind === 'play') {
      const b = play(task);
      parentPort!.postMessage(b, [b.posStart, b.posCount, b.entryStart, b.entryLen, b.target, b.base, b.index, b.value].map((x) => x.buffer as ArrayBuffer));
    } else parentPort!.postMessage(check(task));
  });
} else await main();
