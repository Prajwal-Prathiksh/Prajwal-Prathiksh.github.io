// Builds figures/example.json, the worked example the Silk Board companion is drawn from, by
// running the real engine. One seeded classic four-player game between Hard computers supplies
// most of it: the position where red offers the trade that completes a group (the board, the
// Medium evaluator's parts, the network's view and the offer's search), the game's first auction
// (every bidder's value at every price), an owner decision the shortlist cuts down, and every
// player's chance of winning after every turn with the self-play training targets built from
// them. Around it: the dice and the board's Markov chain, the rent tables, landings counted in
// real games, how often the shortlist keeps the network's choice, how often Hard offers trades
// that are accepted, and short arena matches between the levels.
//
// The calibration figures come from the summaries `npm run silk-board:calibrate` writes
// (figures/calibration.json and calibration-rounds.json), which take minutes on many threads;
// this script takes about a minute on one. main.typ reads the JSON for the PDF's pictures, and the
// live figures start from the same positions. Run with `npm run engines:figures`.

import { readFileSync, writeFileSync } from 'node:fs';
import { BANK_FLATS, BANK_TOWERS, GROUPS, GROUP_SPACES, JAIL, MAX_FLATS, MAX_TOWERS, METRO_RENT, MORTGAGE_INTEREST, N_SPACES, PRICE, RENT, SALARY, SPACES, STARTING_CASH } from '../../games/silk-board/board';
import { makeComputers, randomAction, roundsLeft } from '../../games/silk-board/ai';
import { buildValue, decide, loseValue, tradeValues, tryAction, value, winAt, type DecideOptions } from '../../games/silk-board/decide';
import { MEDIUM, PARTS, evaluate, parts, strengths } from '../../games/silk-board/evaluate';
import { INPUTS, INPUT_BLOCKS, MAX_ACTIVE, baseLogit, encodeView, prepare } from '../../games/silk-board/features';
import { MS_PER_TURN, playMatch, type Policy } from '../../games/silk-board/match';
import { NET_FILE, chances, forward, unpackNet } from '../../games/silk-board/net';
import { LAND, LANDINGS, MOVES_PER_TURN, NEXT, ROLL } from '../../games/silk-board/odds';
import { TEMPERATURE, sharpen } from '../../games/silk-board/outlook';
import {
  MAX_COUNTERS, act, bankLeft, canBuild, canMortgage, canSell, canUnmortgage, cloneState, groupOwner, netWorth, newGame, toPlain, whoActs,
  type Action, type State,
} from '../../games/silk-board/rules';
import { SUITE } from '../../games/silk-board/setups';
import { mulberry } from '../../games/silk-board/tools/calibration';
import { EASY_NOISE, MARGIN, NAMES, SHORTLIST, TRADE_MARGIN, hardOptions, mediumOptions } from './live/engine';

/** The seeded game the example comes from: classic rules, four Hard computers, red wins. */
const SEED = 35;
/** λ of the training targets, as `npm run silk-board:train` uses by default. */
const LAMBDA = 0.8;
const OUT = 'src/engines/silk-board/figures/example.json';

const started = performance.now();
const model = unpackNet(JSON.parse(readFileSync(NET_FILE, 'utf8')));
if (!model) throw new Error('The shipped network does not match the inputs.');
const classic = SUITE.find((x) => x.name === 'classic-4')!;
const round = (x: number, digits = 4) => Number(x.toFixed(digits));
const rounded = (xs: ArrayLike<number>, digits = 4) => Array.from(xs, (x) => round(x, digits));

// ---- The dice and the board's Markov chain ----

/** The distribution of a token after `k` moves from Majestic, and its distance from the long-run one. */
const step = (pi: Float64Array) => {
  const next = new Float64Array(N_SPACES);
  for (let i = 0; i < N_SPACES; i++) for (let j = 0; j < N_SPACES; j++) next[j] += pi[i] * NEXT[i * N_SPACES + j];
  return next;
};
let stationary = new Float64Array(N_SPACES).fill(1 / N_SPACES);
for (let k = 0; k < 2000; k++) stationary = step(stationary);
const tv = (a: Float64Array, b: Float64Array) => a.reduce((t, x, i) => t + Math.abs(x - b[i]), 0) / 2;
let pi = new Float64Array(N_SPACES);
pi[0] = 1;
const distance: number[] = [];
const after: Record<number, number[]> = {};
for (let k = 0; k <= 40; k++) {
  distance.push(round(tv(pi, stationary), 6));
  if ([1, 2, 3, 5, 10].includes(k)) after[k] = rounded(pi, 5);
  pi = step(pi);
}
// The first power of the one-move matrix with every entry positive among the spaces a move can end
// on: from any of them, any of them can be the end of k moves. "Stuck in traffic" is never one, as
// it sends the token straight to Silk Board.
const rests = [...Array(N_SPACES).keys()].filter((j) => SPACES[j].kind !== 'go-to-jail');
let power = Float64Array.from(NEXT);
let primitive = 1;
while (rests.some((i) => rests.some((j) => power[i * N_SPACES + j] <= 0)) && primitive < 100) {
  const next = new Float64Array(N_SPACES * N_SPACES);
  for (let i = 0; i < N_SPACES; i++) for (let m = 0; m < N_SPACES; m++) {
    const a = power[i * N_SPACES + m];
    if (a) for (let j = 0; j < N_SPACES; j++) next[i * N_SPACES + j] += a * NEXT[m * N_SPACES + j];
  }
  power = next;
  primitive++;
}
const fromStart = Array.from({ length: N_SPACES }, (_, j) => round(LAND[j], 5));
const odds = {
  roll: rounded(ROLL, 5), movesPerTurn: round(MOVES_PER_TURN, 5), landings: rounded(LANDINGS, 5),
  landingSum: round(LANDINGS.reduce((a, b) => a + b, 0), 5), stationary: rounded(stationary, 5), distance, after, primitive,
  fromStart, jail: JAIL, resting: rests.length,
};

// ---- The board and its rents ----

const board = {
  spaces: SPACES.map((sp, i) => ({
    i, name: sp.name, kind: sp.kind, price: sp.price ?? 0, group: sp.group ?? -1, rent: sp.rent ?? [], tax: sp.tax ?? 0, taxRate: sp.taxRate ?? 0,
  })),
  groups: GROUPS.map((g) => ({ ...g, spaces: Array.from(GROUP_SPACES[g.id]) })),
  constants: { salary: SALARY, startingCash: STARTING_CASH, bankFlats: BANK_FLATS, bankTowers: BANK_TOWERS, maxFlats: MAX_FLATS, maxTowers: MAX_TOWERS, metroRent: METRO_RENT, mortgageInterest: MORTGAGE_INTEREST },
};
/** Per group: rent earned per opponent move at each level of building, what building there costs, and the gain per lakh of each step. */
const groupIncome = GROUPS.map((g) => {
  const spaces = Array.from(GROUP_SPACES[g.id]);
  const income = [0, 1, 2, 3, 4, 5].map((f) => spaces.reduce((t, i) => t + LANDINGS[i] * RENT[i * 6 + f] * (f === 0 ? 2 : 1), 0));
  const cost = spaces.length * g.build;
  return {
    group: g.id, landing: round(spaces.reduce((t, i) => t + LANDINGS[i], 0), 5), income: rounded(income, 3), stepCost: cost, price: spaces.reduce((t, i) => t + PRICE[i], 0),
    perLakh: [1, 2, 3, 4, 5].map((f) => round((income[f] - income[f - 1]) / cost, 5)),
  };
});

// ---- The example game ----

const random = mulberry(SEED);
const computers = makeComputers('hard', 4, { model, random });
// A shadow Hard computer with the companion's options, deciding every turn beside the real one:
// it must choose exactly the same actions, which checks the margins the companion states.
const shadow = hardOptions(model, 4);
const game = newGame(NAMES.map((name) => ({ name, token: 'auto' })), classic.rules, SEED, 0, true);
interface Decision { turn: number; p: number; now: number; state: State; action: Action; words: string[] }
const decisions: Decision[] = [];
/** After every turn: each player's raw network chance, the page's chance, net worth and the round. */
const series: { raw: number[]; shown: number[]; worth: number[]; round: number }[] = [];
const scratchChances = new Float64Array(4);
const snapshot = (s: State, now: number) => {
  chances(model, s, roundsLeft(s, now), scratchChances);
  const raw = Array.from(scratchChances);
  series.push({ raw: rounded(raw), shown: rounded(sharpen(Float64Array.from(raw), TEMPERATURE)), worth: [0, 1, 2, 3].map((p) => (s.out[p] ? 0 : netWorth(s, p))), round: s.round });
};
snapshot(game, 0);
let turns = 0, current = game.current;
while (game.phase !== 'over') {
  const now = turns * MS_PER_TURN;
  const p = whoActs(game);
  const before = cloneState(game);
  const action = computers(game, p, now);
  shadow.now = now;
  const mine = decide(cloneState(before), p, shadow);
  if (JSON.stringify(mine) !== JSON.stringify(action)) throw new Error(`Turn ${turns}: the companion's options choose ${JSON.stringify(mine)}, Hard chose ${JSON.stringify(action)}.`);
  const words: string[] = [];
  if (!act(game, p, action, now, words)) throw new Error('Hard chose an action the rules refuse.');
  decisions.push({ turn: turns, p, now, state: before, action, words });
  if (game.current !== current || game.winner >= 0) {
    turns++;
    current = game.current;
    // `act` may have ended the game; TypeScript cannot see the phase change through the call.
    if ((game.phase as State['phase']) !== 'over') snapshot(game, turns * MS_PER_TURN);
  }
  if (turns > 1200) throw new Error('The example game reached the turn cap; change SEED.');
}
const final = [0, 1, 2, 3].map((p) => (p === game.winner ? 1 : 0));
/** Red's TD(λ) targets: each turn's from the network's next value and the next target, the last from the result. */
const targets: number[] = [];
{
  let g = final[0];
  for (let t = series.length - 1; t >= 0; t--) {
    const next = t + 1 < series.length ? series[t + 1].raw[0] : final[0];
    g = t === series.length - 1 ? final[0] : (1 - LAMBDA) * next + LAMBDA * g;
    targets[t] = round(g);
  }
}
const offersMade = decisions.filter((d) => d.action.type === 'propose');
const answers = decisions.filter((d) => d.action.type === 'accept' || d.action.type === 'reject' || d.action.type === 'counter');

// ---- The example position: red's offer that completes a group ----

const offerAt = offersMade.find((d) => {
  if (d.p !== 0 || d.action.type !== 'propose') return false;
  const c = cloneState(d.state);
  act(c, 0, d.action, d.now);
  act(c, d.action.to, { type: 'accept' }, d.now);
  return GROUPS.some((g) => groupOwner(c, g.id) === 0 && groupOwner(d.state, g.id) !== 0);
});
if (!offerAt || offerAt.action.type !== 'propose') throw new Error('Red offers no trade that completes a group; change SEED.');
const ex = offerAt.state;
const offer = offerAt.action;
const partner = offer.to;
const exNow = offerAt.now;
const exRounds = roundsLeft(ex, exNow);
const opts = hardOptions(model, 4, exNow);

/** The position's owners and buildings, for the pictures. */
const position = (s: State) => ({
  cash: Array.from(s.cash), pos: Array.from(s.pos), jail: Array.from(s.jail), out: Array.from(s.out),
  owner: Array.from(s.owner), flats: Array.from(s.flats), mortgaged: Array.from(s.mortgaged), round: s.round, current: s.current, phase: s.phase,
  worth: [0, 1, 2, 3].map((p) => netWorth(s, p)), bank: bankLeft(s),
});

// The Medium evaluator's judgement, part by part.
const partBuf = new Float64Array(8 * PARTS);
parts(ex, partBuf);
const strengthBuf = new Float64Array(8);
const look = { roundsLeft: exRounds };
const temperature = strengths(ex, look, MEDIUM, strengthBuf);
const mediumChances = evaluate(ex, look, MEDIUM, new Float64Array(4));
let alive = 0;
for (let p = 0; p < 4; p++) if (!ex.out[p]) alive++;
const horizon = (alive - 1) * MOVES_PER_TURN * Math.min(MEDIUM.horizon, exRounds);
const medium = {
  params: MEDIUM, horizon: round(horizon, 3), temperature: round(temperature, 2),
  parts: [0, 1, 2, 3].map((p) => rounded(partBuf.subarray(p * PARTS, (p + 1) * PARTS), 3)),
  strength: rounded(strengthBuf.subarray(0, 4), 1), chances: rounded(mediumChances),
};

// The network's judgement: Medium's centred logit, the network's correction, the chances.
const index = new Uint16Array(MAX_ACTIVE);
const val = new Float32Array(MAX_ACTIVE);
prepare(ex, exRounds);
const hidden = new Float32Array(model.hidden);
const views = [0, 1, 2, 3].map((p) => {
  const count = encodeView(ex, p, exRounds, index, val);
  const correction = forward(model, index, val, count, p === 0 ? hidden : null);
  return { base: round(baseLogit[p]), correction: round(correction), active: count, indices: p === 0 ? Array.from(index.subarray(0, count)) : [] };
});
const rawChances = chances(model, ex, exRounds, new Float64Array(4));
const network = {
  inputs: INPUTS, hidden: model.hidden, blocks: INPUT_BLOCKS, generation: model.generation, games: model.games, metrics: model.metrics,
  bytes: readFileSync(NET_FILE).length, views, hiddenRed: rounded(hidden, 3), raw: rounded(rawChances), shown: rounded(sharpen(Float64Array.from(rawChances), TEMPERATURE)),
  temperature: TEMPERATURE,
  // The same position as the end of a game of so many rounds draws near: every player's chance.
  ending: [40, 20, 10, 5, 2, 1, 0.25].map((left) => {
    const c = cloneState(ex);
    c.rules = { ...c.rules, end: { kind: 'rounds', rounds: 1000 } };
    const k = chances(model, c, left, new Float64Array(4));
    const m = evaluate(c, { roundsLeft: left }, MEDIUM, new Float64Array(4));
    return { left, network: rounded(k), medium: rounded(m) };
  }),
};

// The offer's search, as bestOffer runs it: for the chosen partner and spaces, the cash that
// leaves the partner just over the margin, found by bisection.
const base = Float64Array.from(opts.judge(ex, new Float64Array(4)));
const give = offer.give.spaces, take = offer.take.spaces;
const cashOf = (a: typeof offer) => a.give.cash - a.take.cash;
const curve: { cash: number; me: number; them: number }[] = [];
const lo0 = -ex.cash[partner], hi0 = ex.cash[0];
for (let k = 0; k <= 60; k++) {
  const cash = Math.round(lo0 + (hi0 - lo0) * k / 60);
  const v = tradeValues(ex, 0, partner, give, take, cash, opts);
  if (v) curve.push({ cash, me: round(v[0] - base[0]), them: round(v[1] - base[partner]) });
}
const probes: { lo: number; hi: number; mid: number; them: number; ok: boolean }[] = [];
{
  let lo = lo0, hi = hi0;
  while (hi - lo > 5) {
    const mid = Math.round((lo + hi) / 2);
    const v = tradeValues(ex, 0, partner, give, take, mid, opts)!;
    const ok = v[1] - base[partner] >= TRADE_MARGIN;
    probes.push({ lo, hi, mid, them: round(v[1] - base[partner]), ok });
    if (ok) hi = mid; else lo = mid;
  }
  if (hi !== cashOf(offer)) throw new Error(`The bisection ends at ${hi}, the offer pays ${cashOf(offer)}.`);
}
// Every player's chance before and after the trade, and the partner's answer.
const traded = cloneState(ex);
act(traded, 0, offer, exNow);
const waiting = cloneState(traded);
const accepted = cloneState(traded);
act(accepted, partner, { type: 'accept' }, exNow);
const afterTrade = chances(model, accepted, roundsLeft(accepted, exNow), new Float64Array(4));
const acceptValue = tryAction(waiting, partner, { type: 'accept' }, opts);
const rejectValue = tryAction(waiting, partner, { type: 'reject' }, opts, 1);
const otherOffers = offersMade.map((d) => d.action.type === 'propose' ? { turn: d.turn, from: d.p, to: d.action.to, give: d.action.give, take: d.action.take } : null);
const trade = {
  turn: offerAt.turn, from: 0, to: partner, give: offer.give, take: offer.take, cash: cashOf(offer), margin: TRADE_MARGIN,
  before: rounded(base), after: rounded(afterTrade), curve, probes, accept: round(acceptValue), reject: round(rejectValue),
  completes: GROUPS.filter((g) => groupOwner(accepted, g.id) === 0 && groupOwner(ex, g.id) !== 0).map((g) => g.id),
  offers: otherOffers, accepted: answers.filter((d) => d.action.type === 'accept').length, answered: answers.length, maxCounters: MAX_COUNTERS,
};

// ---- The game's first auction: each bidder's value at every price ----

const auctionStart = decisions.findIndex((d) => d.state.phase === 'auction' && d.state.auctionLot === 0);
if (auctionStart < 0) throw new Error('The example game has no auction; change SEED.');
const lot = decisions[auctionStart].state.auctionSpace;
const declined = decisions[auctionStart - 1];
const auctionOpts = hardOptions(model, 4, decisions[auctionStart].now);
/** Each player's first bidding decision in the auction: their value at each price, their value if they drop out, and the bisection's reservation price. */
const bidders = [] as { p: number; lose: number; curve: { amount: number; win: number }[]; reservation: number; action: Action; now: number; state: Record<string, unknown> }[];
const steps: string[] = [];
for (let k = auctionStart; k < decisions.length && decisions[k].state.phase === 'auction' && decisions[k].state.auctionSpace === lot; k++) {
  const d = decisions[k];
  steps.push(...d.words);
  if (bidders.some((b) => b.p === d.p)) continue;
  const s = d.state;
  auctionOpts.now = d.now;
  const lose = loseValue(s, d.p, auctionOpts);
  const lowest = Math.max(s.auctionMin, s.auctionBid + 1);
  const top = s.cash[d.p];
  const points: { amount: number; win: number }[] = [];
  for (let j = 0; j <= 40; j++) {
    const amount = Math.round(lowest + (Math.min(top, 3 * PRICE[lot]) - lowest) * j / 40);
    if (amount <= top) points.push({ amount, win: round(winAt(s, d.p, amount, auctionOpts)) });
  }
  let lo = lowest, hi = top, reservation = -1;
  if (winAt(s, d.p, lowest, auctionOpts) >= lose) {
    if (winAt(s, d.p, hi, auctionOpts) < lose) {
      while (hi - lo > 2) { const mid = (lo + hi) >> 1; if (winAt(s, d.p, mid, auctionOpts) >= lose) lo = mid; else hi = mid; }
    } else lo = hi;
    reservation = lo;
  }
  bidders.push({ p: d.p, lose: round(lose), curve: points, reservation, action: d.action, now: d.now, state: toPlain(s) });
}
// The auction's end: the first decision after it, with the lot owned and the last bid paid.
const auctionEnd = decisions.findIndex((d, k) => k > auctionStart && !(d.state.phase === 'auction' && d.state.auctionSpace === lot));
const lastBid = decisions[auctionEnd - 1].state.auctionBid;
const auction = {
  space: lot, price: PRICE[lot], turn: decisions[auctionStart].turn, declinedBy: declined.p, declinerCash: declined.state.cash[declined.p],
  bidders, steps, winner: decisions[auctionEnd].state.owner[lot],
  paid: decisions.slice(auctionStart, auctionEnd).reduce((m, d) => (d.action.type === 'bid' ? Math.max(m, d.action.amount) : m), lastBid),
  bids: decisions.slice(auctionStart, auctionEnd).filter((d) => d.action.type === 'bid').length,
};

// ---- An owner decision the shortlist cuts down ----

/** Every owner action `p` could take now, as `improve` in decide.ts lists them. */
function ownerActions(s: State, p: number): Action[] {
  const out: Action[] = [];
  for (let i = 0; i < N_SPACES; i++) {
    if (s.owner[i] !== p) continue;
    if (canBuild(s, p, i)) out.push({ type: 'build', space: i });
    if (canSell(s, p, i)) out.push({ type: 'sell', space: i });
    if (canMortgage(s, p, i)) out.push({ type: 'mortgage', space: i });
    if (canUnmortgage(s, p, i)) out.push({ type: 'unmortgage', space: i });
  }
  return out;
}
const rate = (s: State, p: number, a: Action, o: DecideOptions) => (a.type === 'build' ? buildValue(s, p, a.space, o) : tryAction(s, p, a, o));
const owner = (() => {
  const d = decisions.find((x) => x.action.type === 'build' && ownerActions(x.state, x.p).length > SHORTLIST + 2) ?? decisions.find((x) => x.action.type === 'build')!;
  const o = hardOptions(model, 4, d.now), m = mediumOptions(4, d.now);
  const list = ownerActions(d.state, d.p).map((a) => ({ action: a, screen: round(rate(d.state, d.p, a, m)), network: round(rate(d.state, d.p, a, o)) }));
  const ranked = [...list].sort((x, y) => y.screen - x.screen);
  ranked.forEach((x, k) => Object.assign(x, { shortlisted: k < SHORTLIST }));
  return {
    turn: d.turn, p: d.p, chosen: d.action, keep: value(d.state, d.p, o) + MARGIN, stay: round(value(d.state, d.p, o)),
    stayScreen: round(value(d.state, d.p, m)), options: ranked, state: toPlain(d.state),
  };
})();

// ---- Over many decisions: does Medium's shortlist keep the network's favourite? ----

const shortlistCheck = { decisions: 0, kept: 0, same: 0, games: 0 };
const offerStats = { games: 0, offers: 0, accepted: 0 };
/**
 * Plays seeded classic games between Hard computers and checks every owner decision with more
 * options than the shortlist keeps: whether Medium's top five include the network's favourite,
 * and whether the shortlist changes what Hard does (an option must beat doing nothing by the margin).
 */
for (let k = 0; k < 16; k++) {
  const r = mulberry(1000 + k);
  const comp = makeComputers('hard', 4, { model, random: r });
  const o = hardOptions(model, 4), m = mediumOptions(4);
  const seats: Policy = (s, p, now) => {
    if ((s.phase === 'act' || s.phase === 'roll') && p === s.current && !s.trade) {
      const list = ownerActions(s, p);
      if (list.length > SHORTLIST) {
        o.now = m.now = now;
        const net = list.map((a) => rate(s, p, a, o));
        const scr = list.map((a) => rate(s, p, a, m));
        const keep = value(s, p, o) + MARGIN;
        const best = net.indexOf(Math.max(...net));
        const top = scr.map((v, i) => [v, i] as const).sort((x, y) => y[0] - x[0]).slice(0, SHORTLIST).map(([, i]) => i);
        const bestTop = top.reduce((x, i) => (net[i] > net[x] ? i : x), top[0]);
        const full = net[best] > keep ? best : -1;
        const short = net[bestTop] > keep ? bestTop : -1;
        shortlistCheck.decisions++;
        if (top.includes(best)) shortlistCheck.kept++;
        if (full === short) shortlistCheck.same++;
      }
    }
  const a = comp(s, p, now);
    if (a.type === 'propose') offerStats.offers++;
    if (a.type === 'accept') offerStats.accepted++;
    return a;
  };
  playMatch([seats, seats, seats, seats], classic.rules, 1000 + k, { maxTurns: 1200 });
  shortlistCheck.games++;
  offerStats.games++;
}

// ---- Easy's noise on the owner decision ----

const easySamples = 20000;
const easyPicks = (() => {
  const r = mulberry(2026);
  // Easy judges with Medium's evaluator; doing nothing must beat the margin too, with its own noise.
  const values = [owner.stayScreen + MARGIN, ...owner.options.map((x) => x.screen)];
  const picks = values.map(() => 0);
  for (let k = 0; k < easySamples; k++) {
    let best = 0, top = -Infinity;
    values.forEach((v, i) => { const x = v + EASY_NOISE * (r() + r() - 1); if (x > top) { top = x; best = i; } });
    picks[best]++;
  }
  return picks;
})();

// ---- Landings counted in real games ----

const landings = new Array<number>(N_SPACES).fill(0);
let landingGames = 0;
for (let k = 0; k < 80; k++) {
  const comp = makeComputers('medium', 4, { random: mulberry(500 + k) });
  const s = newGame(NAMES.map((name) => ({ name, token: 'auto' })), classic.rules, 500 + k, 0, true);
  let t = 0, cur = s.current;
  while (s.phase !== 'over' && t < 1200) {
    const p = whoActs(s);
    act(s, p, comp(s, p, t * MS_PER_TURN), t * MS_PER_TURN);
    if (s.current !== cur) { t++; cur = s.current; }
  }
  s.stats!.landings.forEach((x, i) => { landings[i] += x; });
  landingGames++;
}
const landingTotal = landings.reduce((a, b) => a + b, 0);

// ---- What a judgement costs: the network against Medium's evaluator on the example position ----

/** Microseconds per call of each judge on the example position, best of three runs of 4,000 calls. */
const judgeCost = (() => {
  const out = new Float64Array(4);
  const time = (f: () => void) => Math.min(...[0, 1, 2].map(() => { const t = performance.now(); for (let k = 0; k < 4000; k++) f(); return (performance.now() - t) / 4000 * 1000; }));
  const network = time(() => chances(model, ex, exRounds, out));
  const evaluator = time(() => evaluate(ex, look, MEDIUM, out));
  return { network: round(network, 2), medium: round(evaluator, 2), ratio: Math.round(network / evaluator) };
})();

// ---- Short matches between the levels ----

type Engine = (players: number, random: () => number) => Policy;
const engines: Record<string, Engine> = {
  hard: (n, r) => makeComputers('hard', n, { model, random: r }),
  medium: (n, r) => makeComputers('medium', n, { random: r }),
  easy: (n, r) => makeComputers('easy', n, { random: r }),
  random: (_, r) => (s, p) => randomAction(s, p, r),
};
/** A's score against B on classic four-player games, as the arena counts it: wins over the four seat rotations of a seed, 1.0 level. */
function arena(a: string, b: string, seeds: number) {
  const scores: number[] = [];
  let games = 0, gameTurns = 0;
  for (let k = 0; k < seeds; k++) {
    const seed = 7000 + k;
    let wins = 0;
    for (let seat = 0; seat < 4; seat++) {
      let x = (seed * 2654435761 + seat * 40503) >>> 0;
      const r = () => { x = (Math.imul(x, 1103515245) + 12345) >>> 0; return x / 4294967296; };
      const A = engines[a](4, r), B = engines[b](4, r);
      const result = playMatch([0, 1, 2, 3].map((i) => (i === seat ? A : B)), classic.rules, seed, { maxTurns: 1200 });
      if (result.winner === seat) wins++;
      games++;
      gameTurns += result.turns;
    }
    scores.push(wins);
  }
  const mean = scores.reduce((x, y) => x + y, 0) / seeds;
  const sd = Math.sqrt(scores.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, seeds - 1));
  return { a, b, score: round(mean, 3), margin: round(1.96 * sd / Math.sqrt(seeds), 3), games, turns: Math.round(gameTurns / games) };
}
const matches = [arena('hard', 'hard', 3), arena('hard', 'medium', 60), arena('medium', 'easy', 40), arena('medium', 'random', 24), arena('easy', 'random', 40)];

// ---- The rounds left over a game of so many rounds ----

const roundsGame = (() => {
  const rules = { ...classic.rules, end: { kind: 'rounds' as const, rounds: 12 } };
  const comp = makeComputers('hard', 3, { model, random: mulberry(77) });
  const left: number[] = [];
  const chancesOverGame: number[][] = [];
  const result = playMatch([comp, comp, comp], rules, 77, {
    maxTurns: 1200,
    onTurn: (s, t) => {
      if (s.phase === 'over') return;
      const l = roundsLeft(s, t * MS_PER_TURN);
      left.push(round(l, 3));
      chancesOverGame.push(rounded(chances(model, s, l, new Float64Array(3))));
    },
  });
  return { rounds: 12, players: 3, left, chances: chancesOverGame, winner: result.winner, turns: result.turns };
})();

writeFileSync(OUT, JSON.stringify({
  seed: SEED,
  board, odds, groupIncome,
  landingCheck: { games: landingGames, counts: landings, total: landingTotal },
  example: { turn: offerAt.turn, now: exNow, roundsLeft: exRounds, position: position(ex), state: toPlain(ex) },
  medium, network, trade, auction, owner,
  shortlist: shortlistCheck, offers: offerStats, judgeCost,
  easy: { noise: EASY_NOISE, samples: easySamples, picks: easyPicks },
  margins: { owner: MARGIN, trade: TRADE_MARGIN, shortlist: SHORTLIST },
  game: {
    turns: game.stats!.turns, rounds: game.round, winner: game.winner, lambda: LAMBDA, series, final, targets,
    offers: offersMade.length, trades: game.stats!.trades, auctionsWon: game.stats!.auctionsWon, built: game.stats!.built,
    msPerTurn: MS_PER_TURN,
  },
  matches, roundsGame,
}) + '\n');
console.log(`Silk Board example: seed ${SEED}, ${game.stats!.turns} turns, winner ${NAMES[game.winner]}; red's offer at turn ${offerAt.turn} to ${NAMES[partner]} `
  + `(cash ${cashOf(offer)}, completes ${trade.completes.map((g) => GROUPS[g].name).join(', ')}); first auction: ${SPACES[lot].name} at turn ${auction.turn}; `
  + `owner decision with ${owner.options.length} options; shortlist kept the network's favourite in ${shortlistCheck.kept} of ${shortlistCheck.decisions}, same decision in ${shortlistCheck.same}; `
  + `offers ${offerStats.accepted}/${offerStats.offers} accepted; matches ${matches.map((m) => `${m.a}-${m.b} ${m.score}±${m.margin}`).join(', ')}; `
  + `${((performance.now() - started) / 1000).toFixed(0)} s.`);
