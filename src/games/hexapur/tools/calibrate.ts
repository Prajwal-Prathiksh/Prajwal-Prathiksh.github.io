// Checks Hexapur's win chances (../outlook.ts) against how games actually end. Plays headless
// games between Hard computers, records every player's raw chance at the end of every turn, and
// reports how often players given each chance went on to win, the mean calibration error, the
// log loss, and the temperature that fits best (which `TEMPERATURE` in outlook.ts should be).
//
//   npm run hexapur:calibrate -- [--games=600] [--seed=1] [--evaluator]
//
// The chances come from the shipped network when one has been trained, else (or with
// `--evaluator`) from the hand-written evaluator.

import { existsSync, readFileSync } from 'node:fs';
import { seeded } from '../../../shared/sparse-net';
import { makeComputer } from '../ai';
import { evaluate } from '../evaluate';
import { NET_FILE, chances, unpackNet } from '../net';
import { sharpen, TEMPERATURE } from '../outlook';
import { act, newGame, whoActs } from '../rules';

const a = Object.fromEntries(process.argv.slice(2).map((x) => { const [k, v] = x.replace(/^--/, '').split('='); return [k, v ?? 'true']; }));
const games = Number(a.games ?? 600);
const seed0 = Number(a.seed ?? 1);
const model = !a.evaluator && existsSync(NET_FILE) ? unpackNet(JSON.parse(readFileSync(NET_FILE, 'utf8'))) : null;
console.log(`Judging with ${model ? `the network in ${NET_FILE}` : 'the hand-written evaluator'}.`);

/** Per recorded moment: each player's raw chance, and who won. */
const samples: { p: Float64Array; winner: number }[] = [];
for (let g = 0; g < games; g++) {
  const seed = seed0 * 1_000_003 + g;
  const random = seeded(seed);
  const n = g % 2 ? 3 : 4;
  const seats = Array.from({ length: n }, () => makeComputer('hard', { random, model }));
  const s = newGame(seats.map((_, i) => ({ name: `P${i + 1}` })), seed);
  const moments: Float64Array[] = [];
  let turn = 0, steps = 0;
  while (s.phase !== 'over' && steps++ < 50_000) {
    const p = whoActs(s);
    act(s, p, seats[p](s, p), null);
    if (s.turn !== turn && whoActs(s) >= 0) { turn = s.turn; const out = new Float64Array(n); moments.push(model ? chances(model, s, out) : evaluate(s, out)); }
  }
  if (s.phase !== 'over') continue;
  for (const m of moments) samples.push({ p: m, winner: s.winner });
}

/** Mean calibration error over ten bins (percentage points, weighted by bin size) and log loss, at temperature `t`. */
function measure(t: number, print: boolean): { ece: number; logLoss: number } {
  const bins = Array.from({ length: 10 }, () => ({ n: 0, said: 0, won: 0 }));
  let logLoss = 0, count = 0;
  for (const { p, winner } of samples) {
    const q = sharpen(Float64Array.from(p), t);
    for (let i = 0; i < q.length; i++) {
      const b = bins[Math.min(9, Math.floor(q[i] * 10))];
      b.n++; b.said += q[i]; b.won += i === winner ? 1 : 0;
    }
    logLoss -= Math.log(Math.max(1e-9, q[winner]));
    count++;
  }
  let ece = 0, total = 0;
  for (const b of bins) { if (b.n) { ece += Math.abs(b.said - b.won); total += b.n; } }
  if (print) {
    console.log('chance given   players   won');
    bins.forEach((b, i) => { if (b.n) console.log(`${String(i * 10).padStart(3)}–${String(i * 10 + 10).padEnd(3)}% ${(100 * b.said / b.n).toFixed(1).padStart(6)}% ${String(b.n).padStart(8)} ${(100 * b.won / b.n).toFixed(1).padStart(6)}%`); });
  }
  return { ece: (100 * ece) / Math.max(1, total), logLoss: logLoss / Math.max(1, count) };
}

console.log(`${samples.length} moments from ${games} games.`);
const now = measure(TEMPERATURE, true);
console.log(`At TEMPERATURE = ${TEMPERATURE}: calibration error ${now.ece.toFixed(2)} points, log loss ${now.logLoss.toFixed(4)}.`);
let best = { t: TEMPERATURE, logLoss: now.logLoss };
for (let t = 0.4; t <= 2.0001; t += 0.05) { const m = measure(t, false); if (m.logLoss < best.logLoss) best = { t, logLoss: m.logLoss }; }
const fitted = measure(best.t, false);
console.log(`Best temperature ${best.t.toFixed(2)}: calibration error ${fitted.ece.toFixed(2)} points, log loss ${fitted.logLoss.toFixed(4)}.`);
