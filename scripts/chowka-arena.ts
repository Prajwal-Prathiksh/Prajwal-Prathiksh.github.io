// Chowka Bhara arena: is engine A better than engine B?
//
// Four-player games. Each dice seed is played four times with A in a
// different seat each time and B in the other three, so every seat and every
// dice sequence is shared. A's placement score (1 first, 2/3, 1/3, 0 last; an
// even share is 0.5) is averaged per seed, and the per-seed means feed a
// sequential test (SPRT, even share against +delta), so a match stops as soon
// as the answer is clear.
//
// Engines: hard, easy (optionally /style, e.g. easy/racer), net:<file> (Hard
// and balanced with another network, e.g. a training run's output), nodeal
// (Hard, but never makes or accepts a deal), greedy (go furthest, hit first)
// and random.
//
//   npm run arena -- --a=hard --b=easy [--board=5] [--delta=0.02] [--max-seeds=600]

import { availableParallelism } from 'node:os';
import { readFileSync } from 'node:fs';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { moveHitCount, type Action, type BoardSize } from '../src/scripts/chowkaBhara';
import { playMatch, possibleActions, type MatchPolicy } from '../src/scripts/chowkaBharaMatch';
import { chooseAction, type Level, type Style } from '../src/scripts/chowkaBharaAI';
import { netJudge, type Judge } from '../src/scripts/chowkaBharaDiplomacy';
import { netValue, validNet, type NetModel } from '../src/scripts/chowkaBharaNet';
import type { SocialState } from '../src/scripts/chowkaBharaSocial';
import { chooseAction as oldHard } from '../src/scripts/chowkaBharaHard'; // TEMPORARY

// ---- Engines ----

interface Engine { policy: MatchPolicy; judge: Judge; style: Style }

function engine(spec: string): Engine {
  const [name, arg] = spec.split(/[/:]/);
  if (name === 'hard' || name === 'easy') {
    const style = (arg ?? 'balanced') as Style;
    return {
      policy: (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, name as Level, style, ctx.turnStart, ctx.nextPlayer, ctx.social,
        { random: ctx.random }).action,
      judge: netJudge, style,
    };
  }
  if (name === 'net') {
    const model = JSON.parse(readFileSync(arg, 'utf8')) as NetModel;
    if (!validNet(model)) throw new Error(`${arg} is not a trained network.`);
    return {
      policy: (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', 'balanced', ctx.turnStart, ctx.nextPlayer, ctx.social,
        { model, random: ctx.random }).action,
      judge: (s, social, p) => netValue(model, s, social, p, p), style: 'balanced',
    };
  }
  // A Hard computer that never makes or accepts a deal: what are deals worth?
  if (name === 'nodeal') {
    return {
      policy: (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', 'balanced', ctx.turnStart, ctx.nextPlayer, ctx.social,
        { random: ctx.random }).action,
      judge: () => 0, style: 'balanced',
    };
  }
  // TEMPORARY: the old Easy computer, for the record.
  if (name === 'oldeasy') {
    return {
      policy: (ctx) => oldHard(ctx.state, ctx.player, ctx.turn, 'easy', 'balanced', ctx.turnStart, ctx.nextPlayer, ctx.social, { value: null }).action,
      judge: netJudge, style: 'balanced',
    };
  }
  // TEMPORARY: the old Hard computer (old@budget), for the record.
  if (spec.startsWith('old')) {
    const budget = Number(spec.split('@')[1] ?? 96);
    return {
      policy: (ctx) => oldHard(ctx.state, ctx.player, ctx.turn, 'hard', 'balanced', ctx.turnStart, ctx.nextPlayer, ctx.social,
        { nodeBudget: budget, value: null }).action,
      judge: netJudge, style: 'balanced',
    };
  }
  if (name === 'random') {
    return {
      policy: (ctx) => {
        if (ctx.turn.owed > 0) return { kind: 'throw' };
        const moves = possibleActions(ctx.state, ctx.player, ctx.turn).filter((x) => x.kind === 'move');
        return moves.length ? moves[Math.floor(ctx.random() * moves.length)] : null;
      },
      judge: netJudge, style: 'balanced',
    };
  }
  if (name === 'greedy') {
    return {
      policy: (ctx) => {
        if (ctx.turn.owed > 0) return { kind: 'throw' };
        let best: Action | null = null;
        let bestScore = -Infinity;
        for (const x of possibleActions(ctx.state, ctx.player, ctx.turn)) {
          if (x.kind !== 'move') continue;
          const score = moveHitCount(ctx.state, x.move) * 100 + x.move.steps * x.move.pawns.length;
          if (score > bestScore) { best = x; bestScore = score; }
        }
        return best;
      },
      judge: netJudge, style: 'balanced',
    };
  }
  throw new Error(`Unknown engine ${spec}. Engines: hard, easy, hard/<style>, easy/<style>, net:<file>, nodeal, greedy, random.`);
}

interface Task { id: number; a: string; b: string; size: BoardSize; seeds: number[] }
interface TaskResult { results: number[]; ms: Record<string, number>; decisions: Record<string, number>; deals: number; games: number }

function playSeeds(task: Task): TaskResult {
  const results: number[] = [];
  const ms: Record<string, number> = { a: 0, b: 0 };
  const decisions: Record<string, number> = { a: 0, b: 0 };
  const timed = (side: 'a' | 'b', policy: MatchPolicy): MatchPolicy => (ctx) => {
    const t = performance.now();
    const action = policy(ctx);
    ms[side] += performance.now() - t;
    decisions[side]++;
    return action;
  };
  const a = engine(task.a);
  const b = engine(task.b);
  const pa = timed('a', a.policy);
  const pb = timed('b', b.policy);
  let deals = 0;
  for (const seed of task.seeds) {
    let mean = 0;
    for (let seat = 0; seat < 4; seat++) {
      let social: SocialState | null = null;
      const result = playMatch({
        policies: [0, 1, 2, 3].map((i) => i === seat ? pa : pb),
        judges: [0, 1, 2, 3].map((i) => (i === seat ? a : b).judge),
        styles: [0, 1, 2, 3].map((i) => (i === seat ? a : b).style),
        entry: 'home', size: task.size, seed,
        onTurn: (_state, _current, s) => { social = s; },
      });
      deals += ((social as SocialState | null)?.nextId ?? 1) - 1;
      mean += (3 - result.places.indexOf(seat)) / 3 / 4;
    }
    results.push(mean);
  }
  return { results, ms, decisions, deals, games: task.seeds.length * 4 };
}

// ---- Main: rounds of seeds across workers, SPRT after each round ----

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
  const a = args.get('a') ?? 'hard';
  const b = args.get('b') ?? 'hard';
  engine(a);
  engine(b);
  const size = num('board', 5) as BoardSize;
  const delta = num('delta', 0.02);
  const maxSeeds = num('max-seeds', 600);
  const seed0 = num('seed', 9000);
  const workers = Math.max(1, Math.min(num('workers', availableParallelism() - 1), availableParallelism()));
  const perTask = num('per-task', 2);
  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  const all: number[] = [];
  const ms = { a: 0, b: 0 };
  const decisions = { a: 0, b: 0 };
  let deals = 0;
  let games = 0;
  const stats = (xs: number[]) => {
    const n = xs.length;
    const mean = xs.reduce((s, x) => s + x, 0) / n;
    const variance = xs.reduce((s, x) => s + (x - mean) ** 2, 0) / Math.max(1, n - 1);
    return { mean, sd: Math.sqrt(variance), margin: 1.96 * Math.sqrt(variance / n) };
  };
  // SPRT on the per-seed means: H0 mean 0.5 against H1 0.5 + delta.
  const upper = Math.log(0.95 / 0.05);
  const lower = Math.log(0.05 / 0.95);
  let verdict = 'undecided (hit --max-seeds)';
  const started = performance.now();
  try {
    let next = seed0;
    while (all.length < maxSeeds) {
      const tasks: Task[] = Array.from({ length: workers }, (_, i) => ({
        id: i, a, b, size, seeds: Array.from({ length: perTask }, () => next++ * 7919),
      }));
      const results = await Promise.all(tasks.map((task, i) => new Promise<TaskResult>((done, fail) => {
        pool[i].once('message', done);
        pool[i].once('error', fail);
        pool[i].postMessage(task);
      })));
      for (const r of results) {
        all.push(...r.results);
        ms.a += r.ms.a; ms.b += r.ms.b;
        decisions.a += r.decisions.a; decisions.b += r.decisions.b;
        deals += r.deals;
        games += r.games;
      }
      const c = stats(all);
      const llr = all.length * (delta * (c.mean - 0.5) - delta * delta / 2) / Math.max(1e-9, c.sd ** 2);
      if (all.length >= 20 && llr >= upper) { verdict = `A is better by about ${(delta * 100).toFixed(0)} points or more`; break; }
      if (all.length >= 20 && llr <= lower) { verdict = `A is not ${(delta * 100).toFixed(0)} points better`; break; }
    }
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
  const s = stats(all);
  console.log(`${a} vs ${b} on ${size}x${size}: ${all.length} seeds (${games} games), ${((performance.now() - started) / 1000).toFixed(0)} s.`);
  console.log(`  A's placement       ${(s.mean * 100).toFixed(1)}% ± ${(s.margin * 100).toFixed(1)}`);
  console.log(`  SPRT (+${(delta * 100).toFixed(0)} points): ${verdict}`);
  console.log(`  deals per game: ${(deals / Math.max(1, games)).toFixed(1)}`);
  console.log(`  A: ${(ms.a / Math.max(1, decisions.a)).toFixed(2)} ms per decision; B: ${(ms.b / Math.max(1, decisions.b)).toFixed(2)} ms`);
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => parentPort!.postMessage(playSeeds(task)));
} else if (!process.env.CHOWKA_NO_MAIN) {
  await main();
}
