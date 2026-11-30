// Silk Board arena: is engine A better than engine B, in every setup?
//
// For each setup in the suite (setups.ts) and each seed, the game is played once per seat with
// A in that seat and B in all the others, so every seat and every dice sequence is shared (a
// seed fixes the dice and both card shuffles). A's score per seed is its win rate over the
// rotations divided by the even share (1 / players): 1.0 is level, 2.0 twice the even share.
// Matches run until `--seeds` seeds per setup, or stop early per setup once a sequential test
// on the per-seed scores is clear.
//
//   npm run silk-board:arena -- --a=medium --b=random [--seeds=60] [--only=classic-4,timed-20]
//     [--max-turns=1200] [--workers=N] [--seed=1]
//
// Engines: random, easy, medium, hard (the shipped network, data/net.json),
// net:<file> (Hard with that network) and netfull:<file> (the same without Medium's shortlist).
// SILK_NO_MAIN=1 lets another script import this module without running a match.

import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { makeComputers, randomAction, type Level } from '../ai';
import { playMatch, type Policy } from '../match';
import { NET_FILE, unpackNet } from '../net';
import { SUITE, type Setup } from '../setups';

// ---- Engines ----

/** A factory for one game's players of an engine: the same instance plays all of that engine's seats. */
type Engine = (players: number, random: () => number) => Policy;

export function engine(spec: string): Engine {
  if (spec === 'random') return (_, random) => (s, p) => randomAction(s, p, random);
  // Hard is the shipped network, as the page plays it.
  if (spec === 'hard') return engine(`net:${NET_FILE}`);
  if (spec === 'easy' || spec === 'medium') return (players, random) => makeComputers(spec as Level, players, { random });
  // net:<file> is Hard with that network; netfull:<file> rates every option with the network, without Medium's shortlist.
  // net/K:<file> shortlists K owner actions (default 5); netscreen/K:<file> also searches offers with the shortlisting evaluator.
  const named = /^(net|netfull|netscreen)(?:\/(\d+))?:(.+)$/.exec(spec);
  if (named) {
    const [, kind, k, file] = named;
    const model = unpackNet(JSON.parse(readFileSync(file, 'utf8')));
    if (!model) throw new Error(`${file} is not a network for the current inputs`);
    const opts = { model, screen: kind !== 'netfull', shortlist: k ? Number(k) : 5, screenOffers: kind === 'netscreen' };
    return (players, random) => makeComputers('hard', players, { random, ...opts });
  }
  throw new Error(`unknown engine ${spec}`);
}

// ---- Worker: play one setup's seeds ----

interface Task { a: string; b: string; setup: Setup; seeds: number[]; maxTurns: number }
interface TaskResult { scores: number[]; games: number; turns: number; capped: number; ms: { a: number; b: number }; decisions: { a: number; b: number } }

function playSeeds(task: Task): TaskResult {
  const A = engine(task.a), B = engine(task.b);
  const n = task.setup.players;
  const out: TaskResult = { scores: [], games: 0, turns: 0, capped: 0, ms: { a: 0, b: 0 }, decisions: { a: 0, b: 0 } };
  for (const seed of task.seeds) {
    let wins = 0;
    for (let seat = 0; seat < n; seat++) {
      let r = (seed * 2654435761 + seat * 40503) >>> 0;
      const random = () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
      const a = A(n, random), b = B(n, random);
      const timed = (policy: Policy, side: 'a' | 'b'): Policy => (s, p, now) => {
        const t = performance.now();
        const action = policy(s, p, now);
        out.ms[side] += performance.now() - t;
        out.decisions[side]++;
        return action;
      };
      const ta = timed(a, 'a'), tb = timed(b, 'b');
      const result = playMatch(Array.from({ length: n }, (_, k) => (k === seat ? ta : tb)), task.setup.rules, seed, { maxTurns: task.maxTurns });
      if (result.winner === seat) wins++;
      out.games++;
      out.turns += result.turns;
      if (result.capped) out.capped++;
    }
    // Win rate over the rotations (wins / n) divided by the even share (1 / n).
    out.scores.push(wins);
  }
  return out;
}

// ---- Main ----

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
  const a = args.get('a') ?? 'medium', b = args.get('b') ?? 'random';
  engine(a); engine(b);
  const seeds = num('seeds', 60), maxTurns = num('max-turns', 1200), seed0 = num('seed', 1);
  const only = args.get('only')?.split(',');
  const setups = SUITE.filter((s) => !only || only.includes(s.name));
  const workers = Math.max(1, Math.min(num('workers', availableParallelism() - 1), availableParallelism()));
  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  const run = (w: Worker, task: Task) => new Promise<TaskResult>((done, fail) => {
    const onMessage = (r: TaskResult) => { w.off('error', fail); done(r); };
    w.once('message', onMessage);
    w.once('error', fail);
    w.postMessage(task);
  });
  const started = performance.now();
  const lines: string[] = [];
  const total = { ms: { a: 0, b: 0 }, decisions: { a: 0, b: 0 } };
  const all: number[] = [];
  try {
    for (const setup of setups) {
      const scores: number[] = [];
      let games = 0, turns = 0, capped = 0, next = seed0;
      // A per-setup sequential test: stop once the mean score is clearly above or below level (1.0).
      let verdict = '';
      while (scores.length < seeds && !verdict) {
        const per = Math.max(1, Math.ceil(Math.min(seeds - scores.length, workers * 2) / workers));
        const tasks = pool.map(() => ({ a, b, setup, seeds: Array.from({ length: per }, () => next++), maxTurns }));
        const results = await Promise.all(tasks.map((t, i) => run(pool[i], t)));
        for (const r of results) {
          scores.push(...r.scores); games += r.games; turns += r.turns; capped += r.capped;
          total.ms.a += r.ms.a; total.ms.b += r.ms.b; total.decisions.a += r.decisions.a; total.decisions.b += r.decisions.b;
        }
        const m = stats(scores);
        if (scores.length >= 24 && m.mean - m.margin > 1) verdict = 'A better';
        else if (scores.length >= 24 && m.mean + m.margin < 1) verdict = 'A worse';
      }
      all.push(...scores);
      const m = stats(scores);
      lines.push(`  ${setup.name.padEnd(12)}${setup.heldOut ? '*' : ' '} ${m.mean.toFixed(2)} ± ${m.margin.toFixed(2)}  (${scores.length} seeds, ${games} games, ${(turns / games).toFixed(0)} turns/game, ${capped} capped)${verdict ? `  ${verdict}` : ''}`);
      console.log(lines[lines.length - 1]);
    }
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
  const m = stats(all);
  console.log(`${a} vs ${b}: overall ${m.mean.toFixed(2)} ± ${m.margin.toFixed(2)} of an even share (1.00 is level; * held out of training), ${((performance.now() - started) / 1000).toFixed(0)} s.`);
  console.log(`  A ${(total.ms.a / Math.max(1, total.decisions.a)).toFixed(3)} ms per decision, B ${(total.ms.b / Math.max(1, total.decisions.b)).toFixed(3)} ms.`);
}

function stats(xs: number[]) {
  const n = xs.length;
  const mean = xs.reduce((s, x) => s + x, 0) / Math.max(1, n);
  const variance = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, n - 1);
  return { mean, margin: 1.96 * Math.sqrt(variance / Math.max(1, n)) };
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => parentPort!.postMessage(playSeeds(task)));
} else if (!process.env.SILK_NO_MAIN) {
  await main();
}
