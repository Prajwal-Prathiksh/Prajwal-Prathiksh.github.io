// Tunes the Chowka Bhara SocialPolicy (src/scripts/chowkaBharaDiplomacy.ts):
// the numbers behind every truce and peace decision and how much allies,
// targets, broken promises and grudges weigh in a computer's moves.
//
// Evolution strategies: each generation tries mirrored pairs of nudged
// policies. Every candidate plays the same seeded four-player games, in one
// seat (rotating) against the current policy in the other three, with the
// Hard computer choosing moves. The policy then steps toward the nudges that
// placed better. A final holdout against the starting policy decides whether
// the tuned one replaces it.
//
// Checkpointed under .training/chowka-social-<board>/ after every generation;
// a rerun carries on, --fresh starts over.
//
//   npm run social:train -- --board=5 [--generations=12] [--pairs=6] [--games=96]

import { availableParallelism } from 'node:os';
import { resolve } from 'node:path';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { BOARD_SIZES, type BoardSize } from '../src/scripts/chowkaBhara';
import { playMatch, seededRandom, type MatchPolicy } from '../src/scripts/chowkaBharaMatch';
import { chooseAction, type Style } from '../src/scripts/chowkaBharaAI';
import { SOCIAL_FILES, SOCIAL_POLICIES, TUNED_SOCIAL_KEYS, validSocialPolicy, type SocialPolicy } from '../src/scripts/chowkaBharaDiplomacy';
import { CHOWKA_VALUE_MODELS, judgeFor } from '../src/scripts/chowkaBharaValue';
import { CHECKPOINT_ROOT, fingerprint, readJson, removeCheckpoint, writeJsonAtomic } from './training-checkpoint';

const STYLES: Style[] = ['balanced', 'aggressive', 'cautious', 'builder', 'racer'];

interface Task { id: number; size: BoardSize; candidate: SocialPolicy; incumbent: SocialPolicy; games: number; seed: number; budget: number }
interface Result { score: number; scoreSquares: number; games: number }

// The candidate policy plays one seat, rotating; the incumbent the rest.
// Personalities vary so the policy has to work with every style.
export function play(task: Task): Result {
  const random = seededRandom(task.seed);
  const value = CHOWKA_VALUE_MODELS[task.size];
  const engine = value?.play ? value : null;
  const judge = judgeFor(value);
  let score = 0;
  let scoreSquares = 0;
  for (let game = 0; game < task.games; game++) {
    const seat = game % 4;
    const styles = Array.from({ length: 4 }, () => STYLES[Math.floor(random() * STYLES.length)]);
    const policies = Array.from({ length: 4 }, (_, i) => i === seat ? task.candidate : task.incumbent);
    const movers: MatchPolicy[] = policies.map((social, i) => (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', styles[i],
      ctx.turnStart, ctx.nextPlayer, ctx.social, { nodeBudget: task.budget, value: engine, social }).action);
    const result = playMatch({
      policies: movers, styles, entry: 'home', size: task.size, seed: task.seed + game * 7919,
      socialPolicies: policies, judges: policies.map(() => judge),
    });
    const objective = (3 - result.places.indexOf(seat)) / 3;
    score += objective;
    scoreSquares += objective * objective;
  }
  return { score, scoreSquares, games: task.games };
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => parentPort!.postMessage({ id: task.id, result: play(task) }));
} else if (!process.env.CHOWKA_NO_MAIN) {
  await main();
}

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const num = (name: string, fallback: number) => Number(args.get(name) ?? fallback);
  const size = num('board', 5) as BoardSize;
  if (!BOARD_SIZES.includes(size)) throw new Error(`--board must be one of ${BOARD_SIZES.join(', ')}.`);
  const seed = num('seed', 20261130);
  const generations = num('generations', 12);
  const pairs = num('pairs', 6);
  const games = num('games', 96);
  const holdoutGames = num('holdout-games', 480);
  const budget = num('budget', 12);
  const sigma = num('sigma', 0.15); // nudge size, as a fraction of each value
  const rate = num('rate', 0.5);
  const workers = Math.max(1, Math.min(num('workers', availableParallelism() - 1), availableParallelism()));
  const destination = resolve(args.get('output') ?? SOCIAL_FILES[size]);
  const start = SOCIAL_POLICIES[size];
  const dir = resolve(CHECKPOINT_ROOT, `chowka-social-${size}x${size}`);
  const key = fingerprint({ size, seed, generations, pairs, games, holdoutGames, budget, sigma, rate, start, destination });
  if (args.has('fresh')) await removeCheckpoint(dir);
  const savedKey = await readJson<{ key: string }>(resolve(dir, 'key.json'));
  if (savedKey && savedKey.key !== key) throw new Error(`${dir} was made with different settings. Rerun with the same ones, or add --fresh.`);
  await writeJsonAtomic(resolve(dir, 'key.json'), { key });

  interface Run { generation: number; policy: SocialPolicy; history: Record<string, unknown>[]; done: boolean }
  const runPath = resolve(dir, 'run.json');
  const run: Run = (await readJson<Run>(runPath)) ?? { generation: 0, policy: { ...start }, history: [], done: false };
  if (run.done) { console.log(`The ${size}x${size} social run in ${dir} already finished. Add --fresh to tune again.`); return; }

  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  async function runAll(tasks: Task[]): Promise<Result[]> {
    const results: Result[] = new Array(tasks.length);
    let next = 0;
    await Promise.all(pool.map((worker) => new Promise<void>((done, fail) => {
      const take = () => {
        if (next >= tasks.length) { worker.off('message', onMessage); worker.off('error', fail); done(); return; }
        const i = next++;
        worker.postMessage({ ...tasks[i], id: i });
      };
      const onMessage = (m: { id: number; result: Result }) => { results[m.id] = m.result; take(); };
      worker.on('message', onMessage);
      worker.on('error', fail);
      take();
    })));
    return results;
  }
  // A candidate's games, split into worker-sized tasks with the same seeds for every candidate.
  const chunk = Math.max(4, num('chunk', 24));
  const tasksFor = (candidate: SocialPolicy, incumbent: SocialPolicy, count: number, baseSeed: number): Task[] =>
    Array.from({ length: Math.ceil(count / chunk) }, (_, i) => ({
      id: 0, size, candidate, incumbent, games: Math.min(chunk, count - i * chunk), seed: baseSeed + i * 104_729, budget,
    }));
  const summarise = (results: Result[]) => {
    const total = results.reduce((a, r) => a + r.games, 0);
    const mean = results.reduce((a, r) => a + r.score, 0) / total;
    const variance = Math.max(0, results.reduce((a, r) => a + r.scoreSquares, 0) / total - mean * mean);
    return { mean, margin: 1.96 * Math.sqrt(variance / total), total };
  };

  console.log(`Social policy for ${size}x${size}: ${generations} generations of ${pairs} mirrored pairs x ${games} games, ${workers} workers.`);
  try {
    while (run.generation < generations) {
      const g = run.generation;
      const started = performance.now();
      const random = seededRandom(seed + g * 1_000_003);
      const noise = Array.from({ length: pairs }, () => TUNED_SOCIAL_KEYS.map(() => {
        // Roughly normal, from four uniforms.
        let n = 0;
        for (let k = 0; k < 4; k++) n += random() - 0.5;
        return n * Math.sqrt(3);
      }));
      const nudged = (eps: number[], sign: 1 | -1): SocialPolicy => {
        const p = { ...run.policy };
        TUNED_SOCIAL_KEYS.forEach((k, i) => { p[k] = run.policy[k] * Math.exp(sign * sigma * eps[i]); });
        return p;
      };
      const candidates = noise.flatMap((eps) => [nudged(eps, 1), nudged(eps, -1)]);
      const gameSeed = seed + g * 7_368_787;
      const tasks = candidates.flatMap((c) => tasksFor(c, run.policy, games, gameSeed));
      const results = await runAll(tasks);
      const per = Math.ceil(games / chunk);
      const scores = candidates.map((_, c) => summarise(results.slice(c * per, (c + 1) * per)).mean);
      // Step along each pair's difference: the gradient estimate of mirrored sampling.
      const step = TUNED_SOCIAL_KEYS.map((_, i) => noise.reduce((sum, eps, p) => sum + (scores[2 * p] - scores[2 * p + 1]) * eps[i], 0) / (2 * pairs));
      const before = { ...run.policy };
      TUNED_SOCIAL_KEYS.forEach((k, i) => { run.policy[k] = before[k] * Math.exp(rate * step[i] / sigma); });
      const meanScore = scores.reduce((a, b) => a + b, 0) / scores.length;
      run.generation++;
      run.history.push({ generation: run.generation, meanScore, best: Math.max(...scores), policy: { ...run.policy } });
      await writeJsonAtomic(runPath, run);
      console.log(`Generation ${run.generation}: candidates placed ${(meanScore * 100).toFixed(1)}% on average, best ${(Math.max(...scores) * 100).toFixed(1)}%; `
        + `${((performance.now() - started) / 1000).toFixed(0)} s. ${TUNED_SOCIAL_KEYS.map((k) => `${k} ${run.policy[k].toFixed(3)}`).join(', ')}`);
    }
    // Holdout: the tuned policy in one seat against the starting policy.
    const holdout = summarise(await runAll(tasksFor(run.policy, start, holdoutGames, seed ^ 0x5f3759df)));
    const better = holdout.mean - holdout.margin > 0.5;
    console.log(`Holdout: tuned policy placed ${(holdout.mean * 100).toFixed(1)}% ± ${(holdout.margin * 100).toFixed(1)} against the starting policy over ${holdout.total} games (even share 50%).`);
    if (better && validSocialPolicy(run.policy)) {
      await writeJsonAtomic(destination, run.policy);
      console.log(`Saved the tuned social policy to ${destination}.`);
    } else {
      console.log('Kept the starting social policy: the tuned one was not clearly better.');
    }
    run.done = true;
    await writeJsonAtomic(runPath, run);
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
}
