// The Silk Board engine as the companion uses it, shared by figures.ts (which builds the worked
// example in Node) and the live figures (which run the same code on the page): the players'
// names and colours as the companion's text and pictures use them, the decision options a Hard
// computer plays with, and the shipped network, loaded once.

import { evaluatorJudge, roundsLeft } from '../../../games/silk-board/ai';
import { newMemory, type DecideOptions } from '../../../games/silk-board/decide';
import { MEDIUM } from '../../../games/silk-board/evaluate';
import { netJudge, unpackNet, type NetModel } from '../../../games/silk-board/net';
import { SPACES } from '../../../games/silk-board/board';

/** The players' names by seat, as the companion's text uses them. */
export const NAMES = ['red', 'blue', 'green', 'yellow'];
/** The players' colours by seat: the game's own red, blue, green and amber chips. */
export const COLOURS = ['#e2513b', '#2f7fd8', '#2ea05a', '#e0a21b'];

/**
 * The margins and noise `makeComputers` (ai.ts) gives the computers. figures.ts checks them:
 * decisions made with {@link hardOptions} must equal the shipped Hard computer's at every
 * decision of the example it replays.
 */
export const MARGIN = 0.002;
export const TRADE_MARGIN = 0.01;
export const EASY_NOISE = 0.04;
export const SHORTLIST = 5;

/**
 * The options a Hard computer decides with, judged by network `model`, with a fresh memory (no
 * offers made yet). Both judges read the clock from the options' `now`, so a caller that replays
 * a game sets `now` before each decision, as `makeComputers` does.
 */
export function hardOptions(model: NetModel, players: number, now = 0): DecideOptions {
  const o: DecideOptions = {
    judge: () => { throw new Error('unset'); }, now, memory: newMemory(players), margin: MARGIN, tradeMargin: TRADE_MARGIN,
    offers: true, noise: 0, random: Math.random, screen: null, shortlist: SHORTLIST, screenOffers: false,
  };
  o.judge = netJudge(model, (s) => roundsLeft(s, o.now));
  o.screen = evaluatorJudge(MEDIUM, () => o.now);
  return o;
}

/** Options that judge with Medium's evaluator alone, as the shortlist sees every option. */
export function mediumOptions(players: number, now = 0): DecideOptions {
  const o: DecideOptions = {
    judge: () => { throw new Error('unset'); }, now, memory: newMemory(players), margin: MARGIN, tradeMargin: TRADE_MARGIN,
    offers: true, noise: 0, random: Math.random, screen: null, shortlist: SHORTLIST, screenOffers: false,
  };
  o.judge = evaluatorJudge(MEDIUM, () => o.now);
  return o;
}

let loading: Promise<NetModel> | null = null;

/** The shipped network, fetched the first time a figure asks (it is about 180 kB), as the game page loads it. */
export function loadModel(): Promise<NetModel> {
  return (loading ??= import('../../../games/silk-board/data/net.json').then((m) => {
    const model = unpackNet(m.default);
    if (!model) throw new Error('The shipped network does not match the inputs');
    return model;
  }));
}

/** A space's name split over at most two lines, for small board cells: "Electronic City" becomes two lines. */
export function spaceLines(i: number): string[] {
  const name = SPACES[i].name === 'BBMP property tax' ? 'Property tax' : SPACES[i].name;
  const words = name.split(' ');
  if (words.length === 1) return [name];
  const half = Math.ceil(words.length / 2);
  return [words.slice(0, half).join(' '), words.slice(half).join(' ')];
}
