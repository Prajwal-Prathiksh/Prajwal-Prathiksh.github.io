// Silk Board calibration: are the win chances the page shows honest? Plays headless games on
// setups drawn from everything the setup screen offers, records at the end of every turn the
// chance of winning the value network (raw, before outlook.ts's temperature) and the Medium
// evaluator give every player still in, and reports how those chances match who won:
// reliability tables, Brier score and log loss against even chances, the temperature that
// calibrates the network (outlook.ts's TEMPERATURE), and breakdowns by game stage, table, ending
// and players still in, with how the network judges players of different levels at one table.
//
//   npm run silk-board:calibrate -- [--games=3600] [--mix=both|hard|mixed] [--end=setup|rounds]
//     [--workers=N] [--seed=1] [--net=src/games/silk-board/data/net.json] [--json=<file>]
//
// --mix=both plays half the games with every seat Hard and half with each seat Easy, Medium or
// Hard at random, on the same seeds. --end=rounds makes every game end after 10 to 80 rounds;
// its seeds start at 5001 unless --seed says otherwise, so the two samples are different games.
// --json writes the summary (tools/calibration.ts, `Summary`), which the Silk Board companion
// reads from src/engines/silk-board/figures/calibration.json and calibration-rounds.json.
// The defaults take about three minutes on 16 threads, the rounds sample of 1,200 games well under one.

import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { isMainThread, parentPort, Worker } from 'node:worker_threads';
import { NET_FILE, unpackNet, type NetModel } from '../net';
import { formatSummary, playGame, summarise, type Ending, type GameRecord, type Mix } from './calibration';

/** A worker's job: some games, all with the network in `net`. */
interface Task { net: string; ending: Ending; games: { seed: number; mix: Mix }[] }

let model: NetModel | null = null;
let modelFile = '';

function playTask(task: Task): GameRecord[] {
  if (!model || modelFile !== task.net) {
    model = unpackNet(JSON.parse(readFileSync(task.net, 'utf8')));
    if (!model) throw new Error(`${task.net} is not a network for the current inputs`);
    modelFile = task.net;
  }
  return task.games.map(({ seed, mix }) => playGame(model!, seed, mix, task.ending));
}

async function main() {
  const args = new Map(process.argv.slice(2).map((arg) => {
    const [key, value = 'true'] = arg.replace(/^--/, '').split('=');
    return [key, value];
  }));
  const games = Number(args.get('games') ?? 3600);
  const mix = args.get('mix') ?? 'both';
  const ending = (args.get('end') ?? 'setup') as Ending;
  if (!['both', 'hard', 'mixed'].includes(mix)) throw new Error('--mix is both, hard or mixed');
  if (ending !== 'setup' && ending !== 'rounds') throw new Error('--end is setup or rounds');
  const seed = Number(args.get('seed') ?? (ending === 'rounds' ? 5001 : 1));
  const net = args.get('net') ?? NET_FILE;
  const workers = Math.max(1, Math.min(Number(args.get('workers') ?? availableParallelism()), availableParallelism()));

  // With both mixes, the all-Hard and the mixed tables play the same seeds.
  const mixes: Mix[] = mix === 'both' ? ['hard', 'mixed'] : [mix as Mix];
  const jobs: { seed: number; mix: Mix }[] = [];
  mixes.forEach((m, i) => {
    const share = Math.floor(games / mixes.length) + (i < games % mixes.length ? 1 : 0);
    for (let k = 0; k < share; k++) jobs.push({ seed: seed + k, mix: m });
  });

  const pool = Array.from({ length: workers }, () => new Worker(new URL(import.meta.url)));
  const run = (w: Worker, task: Task) => new Promise<GameRecord[]>((done, fail) => {
    const onMessage = (r: GameRecord[]) => { w.off('error', fail); done(r); };
    w.once('message', onMessage);
    w.once('error', fail);
    w.postMessage(task);
  });
  const started = performance.now();
  const results: GameRecord[] = [];
  let next = 0;
  try {
    // A few games at a time to whichever worker is free: a few games run many times longer than most.
    await Promise.all(pool.map(async (w) => {
      while (next < jobs.length) {
        const chunk = jobs.slice(next, next + 4);
        next += chunk.length;
        results.push(...await run(w, { net, ending, games: chunk }));
        if (results.length % 200 < chunk.length) console.error(`${results.length} of ${jobs.length} games`);
      }
    }));
  } finally {
    await Promise.all(pool.map((w) => w.terminate()));
  }
  // Seed order, so the summary does not depend on which worker finished first.
  results.sort((a, b) => (a.mix === b.mix ? a.seed - b.seed : a.mix === 'hard' ? -1 : 1));
  const summary = summarise(results, mix, ending, seed);
  console.log(formatSummary(summary).join('\n'));
  console.log(`\n${((performance.now() - started) / 1000).toFixed(0)} s on ${workers} threads.`);
  const json = args.get('json');
  if (json) {
    writeFileSync(json, JSON.stringify(summary, (_, v) => (typeof v === 'number' && !Number.isInteger(v) ? Number(v.toPrecision(5)) : v)) + '\n');
    console.log(`Summary written to ${json}.`);
  }
}

if (!isMainThread) {
  parentPort!.on('message', (task: Task) => parentPort!.postMessage(playTask(task)));
} else {
  await main();
}
