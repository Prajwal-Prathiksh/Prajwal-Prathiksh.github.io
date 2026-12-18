// Compares two Hexapur computers: `--a` in one seat against three `--b`s, in four-player games on
// the same seeds with `--a`'s seat rotating, so each seat and island counts alike. A player as
// strong as the others wins a quarter of the games.
//
//   npm run hexapur:arena -- --a=hard --b=medium [--games=400] [--seed=1]
//
// A player is `easy`, `medium`, `hard` (with the shipped network, if one has been trained),
// `search` (Hard judging with the hand-written evaluator only) or `net:<file>` (Hard with that
// network file).

import { existsSync, readFileSync } from 'node:fs';
import { seeded } from '../../../shared/sparse-net';
import { makeComputer, type Policy } from '../ai';
import { NET_FILE, unpackNet, type NetModel } from '../net';
import { act, newGame, whoActs } from '../rules';

const a = Object.fromEntries(process.argv.slice(2).map((x) => { const [k, v] = x.replace(/^--/, '').split('='); return [k, v ?? 'true']; }));
const games = Number(a.games ?? 400);
const seed0 = Number(a.seed ?? 1);

function loadNet(file: string): NetModel {
  if (!existsSync(file)) throw new Error(`no network at ${file}: train one first (npm run hexapur:train)`);
  const net = unpackNet(JSON.parse(readFileSync(file, 'utf8')));
  if (!net) throw new Error(`${file} is not a network for the current inputs`);
  return net;
}

/** A factory for the player named `spec`, one per game (Hard keeps memory of its turn). */
function player(spec: string): (random: () => number) => Policy {
  if (spec === 'easy' || spec === 'medium') return (random) => makeComputer(spec, { random });
  if (spec === 'search') return (random) => makeComputer('hard', { random });
  const net = spec === 'hard' ? (existsSync(NET_FILE) ? loadNet(NET_FILE) : null) : spec.startsWith('net:') ? loadNet(spec.slice(4)) : undefined;
  if (net === undefined) throw new Error(`unknown player ${spec}: easy, medium, hard, search or net:<file>`);
  if (spec === 'hard' && !net) console.log('No trained network yet: hard judges with the evaluator, as search does.');
  return (random) => makeComputer('hard', { random, model: net });
}

const A = String(a.a ?? 'hard'), B = String(a.b ?? 'medium');
const makeA = player(A), makeB = player(B);
let wins = 0, played = 0, turns = 0;
const t0 = performance.now();
for (let g = 0; g < games; g++) {
  const seed = seed0 * 1_000_003 + g;
  const random = seeded(seed);
  const seat = g % 4;
  const seats = [0, 1, 2, 3].map((k) => (k === seat ? makeA : makeB)(random));
  const s = newGame(seats.map((_, i) => ({ name: `P${i + 1}` })), seed);
  let steps = 0;
  while (s.phase !== 'over' && steps++ < 50_000) { const p = whoActs(s); if (!act(s, p, seats[p](s, p), null)) throw new Error(`seed ${seed}: an illegal action`); }
  if (s.phase !== 'over') continue;
  played++;
  turns += s.turn;
  if (s.winner === seat) wins++;
}
const share = wins / Math.max(1, played);
// The standard error of a win share over `played` games, for judging whether a gap is real.
const se = Math.sqrt((share * (1 - share)) / Math.max(1, played));
console.log(`${A} against three ${B}: won ${wins} of ${played} (${(100 * share).toFixed(1)}% ± ${(100 * se).toFixed(1)}; an equal player wins 25%)`);
console.log(`${(turns / Math.max(1, played)).toFixed(0)} turns a game, ${((performance.now() - t0) / Math.max(1, played)).toFixed(0)} ms a game`);
