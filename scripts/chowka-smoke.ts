// Chowka Bhara smoke test: rules on both boards, turn sequencing, the
// computers, deals, opponent reading and the win outlook.
//
//   npm run chowka:smoke

import { BOARD_SIZES, apply, boardFor, legalMoves, moveHits, newGame, newTurn, recordThrow, throwOdds, throwValues, type BoardSize, type State, type Turn } from '../src/scripts/chowkaBhara';
import { chooseAction } from '../src/scripts/chowkaBharaAI';
import { copyTurn, playMatch, resolveTurn, type MatchPolicy } from '../src/scripts/chowkaBharaMatch';
import { CHOWKA_NETS, encode, forward, newEncoded, packNet, unpackNet } from '../src/scripts/chowkaBharaNet';
import { observeAction } from '../src/scripts/chowkaBharaOpponent';
import { outlook } from '../src/scripts/chowkaBharaOutlook';
import { acceptProposal, newSocial, normaliseSocial, proposal, recordHit, styleBelief, sworn, truceOf, type SocialState } from '../src/scripts/chowkaBharaSocial';

const fail = (message: string): never => { throw new Error(message); };
const sumsToOne = (xs: number[]) => xs.every(Number.isFinite) && Math.abs(xs.reduce((a, b) => a + b, 0) - 1) < 1e-9;
const hard: MatchPolicy = (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, 'hard', 'balanced', ctx.turnStart, ctx.nextPlayer, ctx.social).action;
const easy: MatchPolicy = (ctx) => chooseAction(ctx.state, ctx.player, ctx.turn, 'easy', 'racer', ctx.turnStart, ctx.nextPlayer, ctx.social,
  { random: ctx.random }).action;

// ---- Boards ----

// The 5x5 path must stay exactly as it was before boards became sizeable.
const classic = [
  [4, 2], [4, 3], [4, 4], [3, 4], [2, 4], [1, 4], [0, 4], [0, 3], [0, 2], [0, 1], [0, 0], [1, 0], [2, 0], [3, 0], [4, 0], [4, 1],
  [3, 1], [2, 1], [1, 1], [1, 2], [1, 3], [2, 3], [3, 3], [3, 2], [2, 2],
];
if (JSON.stringify(boardFor(5).path(0)) !== JSON.stringify(classic)) fail('The 5x5 path changed.');
for (const board of BOARD_SIZES.map(boardFor)) {
  const n = board.size;
  for (let seat = 0 as 0 | 1 | 2 | 3; seat < 4; seat++) {
    const path = board.path(seat);
    if (path.length !== n * n || new Set(path.map(board.key)).size !== n * n) fail(`${n}x${n} path for seat ${seat} does not visit every square once.`);
    // Every step is to a neighbouring square (a diagonal step enters the 7x7 middle ring).
    path.slice(1).forEach(([r, c], i) => {
      const [pr, pc] = path[i];
      if (Math.max(Math.abs(r - pr), Math.abs(c - pc)) !== 1) fail(`${n}x${n} path jumps at step ${i + 1}.`);
    });
  }
  if (board.pawns !== n - 1 || board.home !== n * n - 1 || board.lastOuter !== 4 * (n - 1) - 1
    || board.pairSquare !== board.lastOuter + 1 || board.safe.length !== (n === 5 ? 5 : 13)) fail(`${n}x${n} board constants are wrong.`);
  const gate = newGame([0, 2], 'home', n);
  gate.players[0].pawns[0] = board.lastOuter - 1;
  if (legalMoves(gate, 0, 2).some((move) => move.to > board.lastOuter)) fail(`${n}x${n} inner ring opened before a hit.`);
  gate.players[0].hasHit = true;
  if (!legalMoves(gate, 0, 2).some((move) => move.to === board.pairSquare)) fail(`${n}x${n} inner ring stayed shut after a hit.`);

  // A single landing on two lone opposing pawns sends both home, but it never hits a committed pair.
  const target = [...Array(board.home).keys()].find((i) => i > board.pairSquare + 1 && !board.isSafe(board.square(0, i)))!;
  const theirs = board.path(2).findIndex(([r, c]) => r === board.square(0, target)[0] && c === board.square(0, target)[1]);
  const crowd = newGame([0, 2], 'home', n);
  crowd.players[0].hasHit = true;
  crowd.players[0].pawns[0] = target - 1;
  crowd.players[1].pawns[0] = crowd.players[1].pawns[1] = theirs;
  const single = legalMoves(crowd, 0, 1).find((move) => move.to === target);
  if (!single || apply(crowd, single).hits.length !== 2) fail(`${n}x${n} a single did not hit every lone pawn on the square.`);
  if (theirs > board.pairSquare) {
    // A fresh copy: move lookups are cached per state, so states are not edited after use.
    const paired = structuredClone(crowd);
    paired.players[1].partner[0] = 1;
    paired.players[1].partner[1] = 0;
    const blocked = legalMoves(paired, 0, 1).find((move) => move.to === target);
    if (blocked && apply(paired, blocked).hits.length) fail(`${n}x${n} a single hit a committed pair.`);
  }
}
// 7x7: diagonal entry onto the middle ring's crossed corner, both inner rings
// clockwise, and a straight last step into the centre.
const big = boardFor(7).path(0);
const expect7 = [[6, 2], [5, 1], [4, 1], [5, 2], [4, 2], [3, 2], [4, 3], [3, 3]];
const got7 = [big[23], big[24], big[25], big[39], big[40], big[41], big[47], big[48]];
if (JSON.stringify(got7) !== JSON.stringify(expect7)) fail(`7x7 route changed: ${JSON.stringify(got7)}.`);
if (!boardFor(7).isSafe(big[24])) fail('The 7x7 middle-ring entry should be a crossed square.');
// Throws: four cowries on 5x5, six on 7x7, and the odds add up.
for (const [n, values] of [[5, [1, 2, 3, 4, 8]], [7, [1, 2, 3, 4, 5, 6, 12]]] as const) {
  const board = boardFor(n);
  const odds = throwOdds(board);
  if (JSON.stringify(odds.map(([v]) => v)) !== JSON.stringify(values) || !sumsToOne(odds.map(([, p]) => p))) fail(`${n}x${n} throws are wrong.`);
  const entry = newGame([0, 2], 'each', n);
  if (legalMoves(entry, 0, board.cowries).length === 0 || legalMoves(entry, 0, 3).length !== 0) fail(`${n}x${n} pawns should enter only on chowka or bhara.`);
  // Three bonus throws in a row are all kept: there is no bust rule.
  const streak = newTurn();
  for (const bonus of [board.bonus[0], board.bonus[1], board.bonus[0]]) recordThrow(board, streak, bonus);
  if (streak.bank.length !== 3 || streak.owed !== 1) fail(`${n}x${n} three bonus throws should all be kept.`);
}
// An unusable final roll undoes the whole turn.
{
  const turnStart = newGame([0, 2], 'each');
  turnStart.players[0].pawns[0] = 14;
  const advanced = newGame([0, 2], 'each');
  advanced.players[0].pawns[0] = 15;
  const resolution = resolveTurn(advanced, 0, { bank: [1], owed: 0 }, turnStart);
  if (!resolution.over || !resolution.rolledBack || resolution.state !== turnStart) fail('An unusable final roll did not undo the whole turn.');
}

// ---- Networks and headless games ----

for (const n of BOARD_SIZES) {
  const model = CHOWKA_NETS[n] ?? fail(`No trained network for ${n}x${n}.`);
  // Packing keeps every value within 1e-4.
  const copy = unpackNet(JSON.parse(JSON.stringify(packNet(model)))) ?? fail(`${n}x${n} network did not survive packing.`);
  const e = newEncoded(n);
  const opening = newGame([0, 1, 2, 3], 'home', n);
  const x = encode(opening, newSocial(4), 0, 0, e);
  if (Math.abs(forward(model, x) - forward(copy, x)) > 1e-4) fail(`${n}x${n} packing changed the network's values.`);
  // Games finish, every setup works, and seeded Hard games repeat exactly.
  const game = (policy: MatchPolicy, players: number, entry: 'home' | 'all' | 'each', seed: number) =>
    playMatch({ policies: Array(players).fill(policy), styles: Array(players).fill(policy === easy ? 'racer' : 'balanced'), entry, size: n as BoardSize, seed });
  const once = game(hard, 4, 'home', 5);
  if (once.draw || once.turns <= 0) fail(`${n}x${n} headless game did not finish.`);
  if (JSON.stringify(once.places) !== JSON.stringify(game(hard, 4, 'home', 5).places) || once.turns !== game(hard, 4, 'home', 5).turns) {
    fail(`Seeded ${n}x${n} games were not reproducible.`);
  }
  for (const [players, entry] of [[2, 'all'], [3, 'each'], [4, 'each']] as const) {
    if (game(easy, players, entry, 11 + players).turns <= 0) fail(`${n}x${n} ${players}-player ${entry}-entry game failed.`);
  }
  // moveHits() names exactly the pawns apply() sends home.
  let checked = 0;
  playMatch({
    policies: Array(4).fill(hard), size: n as BoardSize, seed: 99, maxTurns: 120,
    onDecision: ({ state }) => {
      for (let player = 0; player < state.players.length; player++) {
        for (const value of throwValues(boardFor(n))) {
          for (const move of legalMoves(state, player, value)) {
            if (JSON.stringify(moveHits(state, move)) !== JSON.stringify(apply(state, move).hits)) fail(`${n}x${n} moveHits disagrees with apply.`);
            checked++;
          }
        }
      }
    },
  });
  if (checked < 1000) fail(`${n}x${n} moveHits check saw too few moves.`);
  // The outlook is a probability for every setup.
  for (const seats of [[0, 2], [0, 1, 2], [0, 1, 2, 3]] as const) {
    const s = newGame([...seats], 'home', n);
    const chances = outlook(s, newSocial(seats.length), 0, newTurn(), s);
    if (chances.length !== seats.length || !sumsToOne(chances)) fail(`${n}x${n} ${seats.length}-player outlook is invalid.`);
  }
}

// ---- Computers, opponent reading and the outlook on set positions ----

// With 4 + 2 held, spending 2 captures, keeps 4, and earns another throw.
const tacticalState: State = {
  entry: 'home', size: 5,
  players: [
    { seat: 0, pawns: [0, 24, 24, 24], partner: [-1, -1, -1, -1], hasHit: false },
    { seat: 2, pawns: [10, 24, 24, 24], partner: [-1, -1, -1, -1], hasHit: true },
  ],
};
const tacticalTurn: Turn = { bank: [4, 2], owed: 0 };
const tacticalChoice = chooseAction(tacticalState, 0, tacticalTurn, 'hard', 'balanced', tacticalState, 1, newSocial(2)).action;
if (tacticalChoice?.kind !== 'move' || tacticalChoice.move.value !== 2) fail('Hard did not capture with the 2 before spending the held 4.');
const profile = newSocial(2);
for (let i = 0; i < 8; i++) observeAction(profile, tacticalState, 0, tacticalTurn, tacticalChoice!);
if (styleBelief(profile, 1, 0)[1] <= 0.15) fail('Opponent profile did not learn from repeated aggressive choices.');

// A held capture lowers its victim's chances relative to a bystander.
{
  const s: State = {
    entry: 'home', size: 5,
    players: [
      tacticalState.players[0], tacticalState.players[1],
      { seat: 1, pawns: [0, 0, 0, 0], partner: [-1, -1, -1, -1], hasHit: false },
      { seat: 3, pawns: [0, 0, 0, 0], partner: [-1, -1, -1, -1], hasHit: false },
    ],
  };
  const social = newSocial(4);
  const before = outlook(s, social, 0, newTurn(), s);
  const held = outlook(s, social, 0, { bank: [2], owed: 0 }, s);
  if (!sumsToOne(held)) fail('The outlook does not sum to one.');
  if (held[1] / held[2] >= before[1] / before[2]) fail('A held capture did not lower its victim relative to a bystander.');
}
// Players who have finished leave the bar; a provisional finish that will roll back is not a certain win.
{
  const s = newGame([0, 1, 2, 3], 'home');
  s.players[1].pawns = [24, 24, 24, 24];
  s.players[2].pawns = [24, 24, 24, 24];
  for (const placed of [[1], [1, 2]]) {
    const chances = outlook(s, newSocial(4), 0, newTurn(), s, placed);
    if (placed.some((p) => chances[p] !== 0) || !sumsToOne(chances)) fail('The next-place outlook included a finished player.');
  }
  const start = newGame([0, 1, 2, 3], 'home');
  start.players[0].pawns = [23, 24, 24, 24];
  start.players[0].hasHit = true;
  const finish = newGame([0, 1, 2, 3], 'home');
  finish.players[0].pawns = [24, 24, 24, 24];
  finish.players[0].hasHit = true;
  if (outlook(finish, newSocial(4), 0, { bank: [1], owed: 0 }, start)[0] === 1) fail('A provisional finish was reported as a certain win before rollback.');
}
// Rolling an 8 with a capture available helps the thrower.
{
  const s: State = {
    entry: 'home', size: 5,
    players: [
      { seat: 0, pawns: [1, 0, 0, 0], partner: [-1, -1, -1, -1], hasHit: false },
      { seat: 2, pawns: [1, 0, 0, 0], partner: [-1, -1, -1, -1], hasHit: false },
      { seat: 1, pawns: [0, 0, 0, 0], partner: [-1, -1, -1, -1], hasHit: false },
      { seat: 3, pawns: [0, 0, 0, 0], partner: [-1, -1, -1, -1], hasHit: false },
    ],
  };
  const before: Turn = { bank: [], owed: 1 };
  const afterEight = copyTurn(before);
  recordThrow(boardFor(5), afterEight, 8);
  if (outlook(s, newSocial(4), 0, afterEight, s)[0] <= outlook(s, newSocial(4), 0, before, s)[0]) fail('The outlook did not react to a rolled 8.');
}

// ---- Deals ----

// Three can gang up on a runaway leader, the leader can split them with a
// peace deal, and hitting a sworn partner is a betrayal.
{
  const s4 = newGame([0, 1, 2, 3], 'home');
  s4.players[3].pawns = [24, 24, 20, 18];
  s4.players[3].hasHit = true;
  const social4 = newSocial(4);
  const all = [0, 1, 2, 3];
  const first = proposal(social4, s4, 'truce', 0, 1, all);
  if (!first || first.target !== 3) fail('A truce against the clear leader was not offered.');
  acceptProposal(social4, first!);
  const join = proposal(social4, s4, 'truce', 2, 0, all);
  if (!join || join.target !== 3) fail('A third player could not ask to join the truce.');
  const group = acceptProposal(social4, join!);
  if (group.members.length !== 3 || social4.deals.length !== 1) fail('Joining did not grow the truce to three.');
  if (proposal(social4, s4, 'truce', 3, 0, all)) fail('The target was allowed into the truce against itself.');
  if (proposal(social4, s4, 'peace', 1, 0, all)) fail('Someone other than the target offered peace.');
  const peace = proposal(social4, s4, 'peace', 3, 1, all) ?? fail('The target could not offer a member peace.');
  acceptProposal(social4, peace);
  if (truceOf(social4, 1) || truceOf(social4, 0)?.members.length !== 2 || !sworn(social4, 3, 1)) fail('Peace did not take the member out of the truce.');
  if (social4.trust[0][1] >= 0.6) fail('Leaving a truce early cost no trust.');
  if (recordHit(social4, 3, 1, false) !== 'betrayal' || sworn(social4, 3, 1) || social4.grudge[1][3] < 2) fail('Hitting a peace partner was not a betrayal.');
  const old = normaliseSocial({ ...newSocial(4), deals: undefined, pacts: [{ a: 0, b: 2, target: 3, until: 9 }] } as unknown as SocialState);
  if (old.deals.length !== 1 || old.deals[0].members.join() !== '0,2') fail('An old pair truce did not load.');
}

console.log(`Chowka Bhara smoke test passed: ${BOARD_SIZES.map((n) => `${n}x${n}`).join(' and ')} boards, rules, turn sequencing, both networks, computers, opponent reading, deals and the outlook.`);
