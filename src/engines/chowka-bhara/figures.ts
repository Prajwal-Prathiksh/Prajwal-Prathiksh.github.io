// Builds figures/example.json, the worked example the Chowka Bhara companion is drawn from. One
// seeded four-player game between Hard computers on the 5x5 board supplies everything: the turn
// the companion follows (the throws in hand, every first move with the planner's value, the whole
// tree of the turn, a hit's chance node), how fast the positions multiply over further turns,
// what the value network sees and computes at that position, the network's values over the whole
// game with the self-play training targets built from them, the deals offered, the players'
// beliefs about one another's styles, and the outlook bar. Short matches on rotated seats measure
// the levels against one another. main.typ reads the file for the PDF's pictures; the page's live
// figures start from the same position. Run with `npm run engines:figures`.

import { readFileSync, writeFileSync } from 'node:fs';
import { chooseAction, socialGain, type Level, type Style } from '../../games/chowka-bhara/ai';
import { acceptChance, chooseProposal, dealGain, SOCIAL, wantsDeal } from '../../games/chowka-bhara/diplomacy';
import { playMatch, possibleActions, seededRandom, type MatchContext, type MatchPolicy } from '../../games/chowka-bhara/match';
import { CHOWKA_NETS, NET_FILES, encode, inputCount, netFor, netValue, newEncoded } from '../../games/chowka-bhara/net';
import { outlook } from '../../games/chowka-bhara/outlook';
import { planOptions } from '../../games/chowka-bhara/plan';
import { apply, boardFor, boardOf, finished, moveHitCount, throwOdds, WAITING, type Action, type State } from '../../games/chowka-bhara/rules';
import { BEHAVIOUR_STYLES, type SocialState } from '../../games/chowka-bhara/social';
import { describeInput, networkView } from './live/network';
import { bestLine, countEnds, expandTurn, type TurnNode } from './live/turn-tree';

/** The seeded game the example comes from. */
const SEED = 61;
/** The player whose turn the companion follows (seat 0, at the bottom of the board). */
const PLAYER = 0;
/** λ of the training targets, as `npm run chowka:train` uses by default. */
const LAMBDA = 0.7;

const hard = (style: Style = 'balanced', level: Level = 'hard'): MatchPolicy => (c) =>
  chooseAction(c.state, c.player, c.turn, level, style, c.turnStart, c.nextPlayer, c.social, { random: c.random }).action;

const leafFor = (c: { social: SocialState; nextPlayer: number }, player: number) => {
  const model = CHOWKA_NETS[5]!;
  return (end: State) => netValue(model, end, c.social, player, c.nextPlayer);
};
/** The deal side of a move's hits, as the computers add it (socialGain in ai.ts). */
const bonusFor = (social: SocialState, player: number) => (before: State, after: State, hits: ReturnType<typeof apply>['hits']) =>
  hits.length ? socialGain(before, after, player, hits, social).gain : 0;

// ---- The game, and the turn the companion follows ----

interface Example { state: State; turnStart: State; bank: number[]; social: SocialState; nextPlayer: number; turnNumber: number }
let example: Example | null = null;
/** Every turn's starting position with its deals and who is to move, for the values over the game. */
const turns: { state: State; social: SocialState; next: number }[] = [];
/** The offers made at the start of turns, with what each side expected to gain. */
const offers: Record<string, unknown>[] = [];
/** Player 0's belief about each other player's style, sampled at the start of every turn. */
const beliefs: number[][][] = [];

/** The personalities other than balanced, and how many of the game's real choices each would make differently. */
const TILTED: Style[] = ['aggressive', 'cautious', 'builder', 'racer'];
const differ: Record<string, number> = Object.fromEntries(TILTED.map((s) => [s, 0]));
let decisions = 0;

const game = playMatch({
  seed: SEED,
  policies: Array.from({ length: 4 }, () => hard()),
  onTurn: (state, current, social) => {
    turns.push({ state, social: structuredClone(social), next: current });
    beliefs.push([1, 2, 3].map((k) => [...social.behaviour[0][k]]));
    // The offer this player is about to make, worked out as playMatch will (it has not been made yet).
    const active = state.players.map((_, i) => i).filter((i) => !finished(state, i));
    const offer = chooseProposal(social, state, current, active, 'balanced');
    if (offer) {
      offers.push({
        turn: turns.length, ...offer,
        gainFrom: dealGain(social, state, offer, offer.from), gainTo: dealGain(social, state, offer, offer.to),
        chance: acceptChance(social, state, offer), accepted: wantsDeal(social, state, offer, 'balanced'),
      });
    }
  },
  onDecision: (c: MatchContext) => {
    // How often each personality would choose a different move from the balanced one.
    if (c.turn.owed === 0 && possibleActions(c.state, c.player, c.turn).length > 1) {
      decisions++;
      const pick = (style: Style) => JSON.stringify(chooseAction(c.state, c.player, c.turn, 'hard', style, c.turnStart, c.nextPlayer, c.social).action);
      const balanced = pick('balanced');
      for (const style of TILTED) if (pick(style) !== balanced) differ[style]++;
    }
    // The first move decision of PLAYER with two throws in hand, while nobody has finished, where
    // the planner's best first move is a hit by a clear margin: a turn that shows every part of the plan.
    if (example || c.player !== PLAYER || c.turn.owed > 0 || c.turn.bank.length !== 2) return;
    if (c.state.players.some((_, p) => finished(c.state, p))) return;
    const { options } = planOptions(c.state, c.player, c.turn.bank, 0, c.turnStart, leafFor(c, c.player), bonusFor(c.social, c.player), 1);
    if (options.length < 4) return;
    const sorted = [...options].sort((a, b) => b.value - a.value);
    if (!moveHitCount(c.state, sorted[0].move) || sorted[0].value - sorted[1].value < 0.005) return;
    example = structuredClone({ state: c.state, turnStart: c.turnStart, bank: c.turn.bank, social: c.social, nextPlayer: c.nextPlayer, turnNumber: turns.length });
  },
});
if (!example) throw new Error('No example turn in this game; change SEED.');
const ex: Example = example;
const board = boardOf(ex.state);
const model = netFor(ex.state);
const leaf = leafFor(ex, PLAYER);
const bonus = bonusFor(ex.social, PLAYER);

// ---- The plan ----

const started = performance.now();
const plan = planOptions(ex.state, PLAYER, ex.bank, 0, ex.turnStart, leaf, bonus, 1);
const ms = performance.now() - started;
const tree = expandTurn(ex.state, PLAYER, ex.bank, 0, ex.turnStart, leaf, bonus, 1);
if (tree.kind !== 'choice') throw new Error('The example turn has no moves.');
// The tree must agree with the planner, option by option, or the pictures would not be the planner's.
for (const o of plan.options) {
  const m = tree.moves.find((t) => t.move.value === o.move.value && t.move.from === o.move.from && t.move.pawns.length === o.move.pawns.length)!;
  if (Math.abs(m.value - o.value) > 1e-9) throw new Error(`Tree and planner disagree on ${o.move.value}: ${o.move.from}->${o.move.to}.`);
}
const deeper = planOptions(ex.state, PLAYER, ex.bank, 0, ex.turnStart, leaf, bonus, 3);
const bestOf = (options: typeof plan.options) => options.reduce((a, b) => (b.value > a.value ? b : a)).move;
const sameChoice = JSON.stringify(bestOf(deeper.options)) === JSON.stringify(bestOf(plan.options));

const at = (player: number, index: number) => (index === WAITING ? null : board.square(ex.state.players[player].seat, index));
/** A move for the pictures: where it starts and ends on the board, and what it hits. */
const describe = (state: State, m: { move: { player: number; value: number; from: number; to: number; pawns: number[] }; hits: number }) => ({
  value: m.move.value, from: m.move.from, to: m.move.to, pawn: m.move.pawns[0], pawns: m.move.pawns.length, hits: m.hits,
  victims: apply(state, m.move as never).hits.map((h) => h.player),
  fromSquare: at(m.move.player, m.move.from), toSquare: at(m.move.player, m.move.to),
});
const round = (x: number, digits = 4) => Number(x.toFixed(digits));

/** One level of a node for the pictures: each child with its value, and the best line below it. */
function level(state: State, node: TurnNode) {
  if (node.kind === 'end') return { kind: 'end', value: round(node.value), rollback: node.rollback };
  if (node.kind === 'chance') {
    return {
      kind: 'chance', value: round(node.value),
      branches: node.branches.map((b) => ({
        throw: b.throw, chance: b.chance, value: round(b.node.value), ends: countEnds(b.node),
        line: bestLine(b.node).map((m) => describe(state, m)),
      })),
    };
  }
  return {
    kind: 'choice', value: round(node.value),
    moves: node.moves.map((m) => ({ ...describe(state, m), score: round(m.value), bonus: round(m.bonus), node: m.node.kind })),
  };
}
const options = tree.moves.map((m) => {
  const after = apply(ex.state, m.move).state;
  return { ...describe(ex.state, m), score: round(m.value), bonus: round(m.bonus), next: level(after, m.node), ends: countEnds(m.node) };
}).sort((a, b) => b.score - a.score);

// ---- How fast positions multiply over further turns ----

/** Distinct end-of-turn positions (by their pawns) the tree reaches. */
function ends(node: TurnNode, out = new Map<string, State>()) {
  if (node.kind === 'end') out.set(JSON.stringify(node.state.players), node.state);
  else if (node.kind === 'chance') node.branches.forEach((b) => ends(b.node, out));
  else node.moves.forEach((m) => ends(m.node, out));
  return out;
}
const mine = [...ends(tree).values()];
// For each, every way the next player's whole turn can go: its throw, any bonus throws, its moves.
const nextPlayer = ex.nextPlayer;
let afterNext = 0;
for (const end of mine) {
  afterNext += planOptions(end, nextPlayer, [], 1, end, () => 0, null, 1).leaves;
}
const growth = { mine: mine.length, sequences: countEnds(tree), next: afterNext, factor: afterNext / mine.length };

// ---- What the network sees, and every player's value ----

const view = networkView(model, ex.state, ex.social, PLAYER, PLAYER);
const values = ex.state.players.map((_, p) => round(netValue(model, ex.state, ex.social, p, PLAYER)));
// The strongest hidden unit, taken apart: its bias and what each input that is on adds to it.
const unitIndex = view.hidden.indexOf(Math.max(...view.hidden));
const x = encode(ex.state, ex.social, PLAYER, PLAYER, newEncoded(5));
const parts = Array.from({ length: x.count }, (_, k) => {
  const i = x.index[k];
  const { slot, text } = describeInput(i, 5);
  return { player: slot === null ? null : (PLAYER + slot) % 4, text, add: round(model.w1[i * model.hidden + unitIndex] * x.value[k]) };
}).sort((a, b) => Math.abs(b.add) - Math.abs(a.add));
const unit = { index: unitIndex, bias: round(model.b1[unitIndex]), parts, sum: round(view.hidden[unitIndex]), out: round(model.w2[unitIndex]) };

// ---- The network's values over the game, and the training targets built from them ----

const series = turns.map((t) => t.state.players.map((_, p) => round(netValue(model, t.state, t.social, p, t.next), 3)));
const final = [0, 1, 2, 3].map((p) => (3 - game.places.indexOf(p)) / 3);

// ---- Easy's noise, the personalities, and the levels against one another ----

const NOISE = 0.008;
const random = seededRandom(2026);
const gaussian = () => Math.sqrt(-2 * Math.log(1 - random())) * Math.cos(2 * Math.PI * random());
const picks = options.map(() => 0);
const SAMPLES = 20000;
for (let k = 0; k < SAMPLES; k++) {
  let best = 0;
  let top = -Infinity;
  options.forEach((o, i) => { const v = o.score + NOISE * gaussian(); if (v > top) { top = v; best = i; } });
  picks[best]++;
}
const styles = (['balanced', 'aggressive', 'cautious', 'builder', 'racer'] as Style[]).map((style) => {
  const a = chooseAction(ex.state, PLAYER, { bank: [...ex.bank], owed: 0 }, 'hard', style, ex.turnStart, ex.nextPlayer, ex.social).action;
  const m = a?.kind === 'move' ? a.move : null;
  return { style, pick: m ? options.findIndex((o) => o.value === m.value && o.from === m.from) : -1 };
});

/** "Go furthest, hit first": a simple player to measure the computers against. */
const greedy: MatchPolicy = (c) => {
  if (c.turn.owed > 0) return { kind: 'throw' };
  let best: Action | null = null;
  let top = -Infinity;
  for (const a of possibleActions(c.state, c.player, c.turn)) {
    if (a.kind !== 'move') continue;
    const score = moveHitCount(c.state, a.move) * 100 + a.move.steps * a.move.pawns.length;
    if (score > top) { top = score; best = a; }
  }
  return best;
};
/** A's average placement score (1 first, 2/3, 1/3, 0 last) with A in each seat in turn against three B's on the same dice. */
function arena(a: MatchPolicy, b: MatchPolicy, seeds: number) {
  const perSeed: number[] = [];
  for (let s = 0; s < seeds; s++) {
    let sum = 0;
    for (let seat = 0; seat < 4; seat++) {
      const r = playMatch({ seed: 9000 + s, policies: [0, 1, 2, 3].map((i) => (i === seat ? a : b)) });
      sum += (3 - r.places.indexOf(seat)) / 3;
    }
    perSeed.push(sum / 4);
  }
  const mean = perSeed.reduce((x, y) => x + y, 0) / seeds;
  const sd = Math.sqrt(perSeed.reduce((x, y) => x + (y - mean) ** 2, 0) / (seeds - 1));
  return { score: round(mean, 3), margin: round((1.96 * sd) / Math.sqrt(seeds), 3), games: seeds * 4 };
}
const SEEDS = 60;
const matches = {
  hardHard: arena(hard(), hard(), 10),
  easyHard: arena(hard('balanced', 'easy'), hard(), SEEDS),
  greedyHard: arena(greedy, hard(), SEEDS),
  easyGreedy: arena(hard('balanced', 'easy'), greedy, SEEDS),
};

// ---- The outlook bar, before the throw and with the throws in hand ----

const before = outlook(ex.turnStart, ex.social, PLAYER, { bank: [], owed: 1 }, ex.turnStart);
const holding = outlook(ex.state, ex.social, PLAYER, { bank: [...ex.bank], owed: 0 }, ex.turnStart);

// ---- The shipped network ----

const shipped = JSON.parse(readFileSync(NET_FILES[5], 'utf8'));

const pieces = ex.state.players.flatMap((pl, player) => pl.pawns.map((index, pawn) => ({ player, pawn, index, square: at(player, index) })));

writeFileSync('src/engines/chowka-bhara/figures/example.json', JSON.stringify({
  seed: SEED,
  player: PLAYER,
  board: { size: board.size, home: board.home, safe: board.safe, lastOuter: board.lastOuter, path: board.path(0) },
  pieces,
  hasHit: ex.state.players.map((p) => p.hasHit),
  state: ex.state,
  turnStart: ex.turnStart,
  social: ex.social,
  nextPlayer: ex.nextPlayer,
  bank: ex.bank,
  turnNumber: ex.turnNumber,
  odds: throwOdds(board),
  odds7: throwOdds(boardFor(7)),
  options,
  plan: { leaves: plan.leaves, ms: round(ms, 2), deeperLeaves: deeper.leaves, sameChoice },
  growth,
  values,
  unit,
  view: { ...view, hidden: view.hidden.map((h) => round(h, 3)), z: round(view.z), value: round(view.value) },
  net: { inputs5: inputCount(5), inputs7: inputCount(7), hidden: model.hidden, games: shipped.games, generation: shipped.generation, check: shipped.metrics?.check, bytes: readFileSync(NET_FILES[5]).length },
  game: { turns: turns.length, places: game.places, final, lambda: LAMBDA, series },
  levels: { noise: NOISE, samples: SAMPLES, picks, styles, matches, decisions, differ },
  deals: { offers: offers.slice(0, 12), count: offers.length, accepted: offers.filter((o) => o.accepted).length, social: SOCIAL },
  beliefs: { styles: BEHAVIOUR_STYLES, atExample: beliefs[ex.turnNumber - 1], about1: beliefs.map((b) => b[0].map((x) => round(x, 3))) },
  outlook: { before: before.map((x) => round(x, 3)), holding: holding.map((x) => round(x, 3)) },
}) + '\n');
console.log(`Chowka example: turn ${ex.turnNumber}, throws ${ex.bank.join('+')}, ${options.length} first moves, ${plan.leaves} ends judged (${growth.sequences} paths); `
  + `next turn x${growth.factor.toFixed(1)}; ${view.on} of ${view.inputs} inputs on; game of ${turns.length} turns, places ${game.places.join(',')}; `
  + `Easy-Hard ${matches.easyHard.score}, greedy-Hard ${matches.greedyHard.score}, Easy-greedy ${matches.easyGreedy.score}.`);
