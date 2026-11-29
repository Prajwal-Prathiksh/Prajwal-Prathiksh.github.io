import {
  WAITING,
  apply,
  boardOf,
  classicSteps,
  distinctMoves,
  finished,
  isPotentialPair,
  legalMoves,
  moveHits,
  newTurn,
  pawnWord,
  recordThrow,
  stranded,
  throwOdds,
  throwValues,
  type Action,
  type Hit,
  type Move,
  type State,
  type Turn,
} from './chowkaBhara';
import { decisionScore, modelFor, modelScore, type EvaluationModel } from './chowkaBharaModel';
import { applyKnownAction, copyTurn, possibleActions } from './chowkaBharaMatch';
import { inferredStyleWeights } from './chowkaBharaOpponent';
import { dealsBetween, relayValue, sworn, threat, truceOf, type SocialState } from './chowkaBharaSocial';
// TEMPORARY: the old Hard computer, kept only to measure the network against
// it in the arena; deleted once the comparison is recorded.
const DEFAULT_SOCIAL = { allyWeight: 0.08, targetWeight: 0.12, targetHit: 8, betrayCost: 55, vengeance: 3 };
type SocialPolicy = typeof DEFAULT_SOCIAL;
const socialPolicyFor = (_s: State): SocialPolicy => DEFAULT_SOCIAL;
import { outlook, valueModelFor, type ValueModel } from './chowkaBharaValue';

// Expected placing (0..1) is worth this many points of the older evaluator's
// scale, so personality tilts and social terms keep their meaning.
const VALUE_SCALE = 400;

// The social policy of the decision being made. chooseAction sets it for the
// length of one synchronous call, so the scoring helpers need not pass it along.
let policy: SocialPolicy = DEFAULT_SOCIAL;

export type Style = 'balanced' | 'aggressive' | 'cautious' | 'builder' | 'racer';
export type Level = 'easy' | 'hard';

const WEIGHTS: Record<Style, { progress: number; centre: number; safe: number; pair: number; hit: number; opponent: number; reply: number }> = {
  balanced: { progress: 2.5, centre: 62, safe: 5, pair: 12, hit: 18, opponent: 0.5, reply: 0.38 },
  aggressive: { progress: 2.3, centre: 58, safe: 2, pair: 7, hit: 28, opponent: 0.7, reply: 0.35 },
  cautious: { progress: 2.3, centre: 62, safe: 13, pair: 10, hit: 15, opponent: 0.45, reply: 0.55 },
  builder: { progress: 2.3, centre: 60, safe: 5, pair: 27, hit: 17, opponent: 0.5, reply: 0.4 },
  racer: { progress: 3.2, centre: 78, safe: 2, pair: 4, hit: 12, opponent: 0.25, reply: 0.2 },
};

const boardKey = (s: State) => s.players.map((p) => `${p.pawns.join(',')}/${p.partner.join(',')}/${+p.hasHit}`).join('|');
// Progress counts on the classic 5x5 scale, so these hand-tuned weights carry
// over to the 7x7 board.
function playerScore(s: State, player: number, style: Style): number {
  const b = boardOf(s);
  const p = s.players[player];
  const w = WEIGHTS[style];
  let score = p.hasHit ? w.hit : 0;
  let gateCount = 0;
  p.pawns.forEach((pos, pawn) => {
    if (pos === WAITING) { score -= 12; return; }
    if (pos === b.home) { score += 24 * w.progress + w.centre; return; }
    score += classicSteps(b, pos) * w.progress;
    if (b.isSafe(b.square(p.seat, pos))) score += w.safe;
    if (pos >= b.lastOuter - 2 && pos <= b.lastOuter && !p.hasHit) gateCount++;
    if (pos > b.lastOuter) {
      const left = b.home - pos;
      if (throwValues(b).includes(left)) score += 6;
      else if (left < 8) score -= 3;
    }
    if (p.partner[pawn] > pawn) {
      score += pos === b.pairSquare ? w.pair * 0.35 : w.pair;
      if (pos > b.pairSquare) {
        const wall = s.players.some((other, i) => i !== player && other.pawns.some((from) => {
          if (from < 0 || from >= b.home) return false;
          return throwValues(b).some((v) =>
            from + v < b.home && b.key(b.square(other.seat, from + v)) === b.key(b.square(p.seat, pos)));
        }));
        if (wall) score += w.pair * 0.7;
      }
    }
  });
  if (gateCount > 1) score -= (gateCount - 1) * 10;
  return score;
}

function heuristicBoardScore(s: State, player: number, style: Style, social: SocialState, broken = false): number {
  const own = playerScore(s, player, style);
  const others = s.players.map((_, i) => i).filter((i) => i !== player);
  if (!others.length) return own;
  const leader = others.reduce((best, i) => threat(s, i) > threat(s, best) ? i : best);
  const truce = broken ? undefined : truceOf(social, player);
  let penalty = 0;
  for (const i of others) {
    let weight = WEIGHTS[style].opponent * (0.65 / others.length + (i === leader ? 0.35 : 0));
    if (truce?.members.includes(i)) weight *= 0.12;
    else if (!broken && sworn(social, player, i)) weight *= 0.5;
    if (truce && i === truce.target) weight *= 1.7;
    weight += social.grudge[player]?.[i] * 0.06;
    penalty += weight * playerScore(s, i, 'balanced');
  }
  return own - penalty;
}

function boardScore(
  s: State,
  player: number,
  style: Style,
  social: SocialState,
  broken = false,
  model: EvaluationModel | null = modelFor(s),
): number {
  if (!model) return heuristicBoardScore(s, player, style, social, broken);
  // Self-play learns the balanced positional judgement. Styles remain visible
  // through their smaller, hand-authored preference delta.
  let score = modelScore(s, player, model) + (playerScore(s, player, style) - playerScore(s, player, 'balanced')) * 0.55;
  const truce = broken ? undefined : truceOf(social, player);
  if (truce) {
    for (const ally of truce.members) if (ally !== player) score += modelScore(s, ally, model) * policy.allyWeight;
    if (truce.target !== null) score -= modelScore(s, truce.target, model) * policy.targetWeight;
  }
  for (let i = 0; i < s.players.length; i++) {
    if (i !== player) score -= (social.grudge[player]?.[i] ?? 0) * 6;
  }
  return score;
}

function inferredOpponentScore(
  s: State,
  observer: number,
  opponent: number,
  social: SocialState,
  broken: boolean,
  model: EvaluationModel | null,
): number {
  return inferredStyleWeights(social, observer, opponent).reduce((score, belief) =>
    score + belief.probability * boardScore(s, opponent, belief.style, social, broken, model), 0);
}

// Check all five cowrie results for the next opponent. For each result, assume
// that opponent chooses their best immediate reply, then weight by its odds.
function replyScore(s: State, player: number, style: Style, nextPlayer: number, social: SocialState, broken: boolean, model: EvaluationModel | null): number {
  const base = boardScore(s, player, style, social, broken, model);
  if (nextPlayer === player || finished(s, player) || finished(s, nextPlayer)) return base;
  const truce = broken ? undefined : truceOf(social, player);
  const allied = !!truce?.members.includes(nextPlayer);
  const promised = !broken && sworn(social, player, nextPlayer);
  let expected = 0;
  for (const [value, chance] of throwOdds(boardOf(s))) {
    let bestForOpponent = -Infinity;
    let ourReply = base;
    for (const move of distinctMoves(s, nextPlayer, value)) {
      const result = apply(s, move);
      const after = result.state;
      let theirs = inferredOpponentScore(after, player, nextPlayer, social, broken, model);
      let ours = boardScore(after, player, style, social, broken, model);
      // A sworn player hitting us breaks their word, unless it is a relay
      // that sets up a shot at the truce's target.
      if (promised && result.hits.some((h) => h.player === player)) {
        const relay = allied && truce!.target !== null && threat(s, truce!.target) >= 55
          ? relayValue(after, nextPlayer, truce!.target) : 0;
        if (relay >= 12) {
          theirs += relay * 0.7;
          ours += relay * 0.7;
        } else {
          theirs -= policy.betrayCost * social.trust[player][nextPlayer];
        }
      }
      if (theirs > bestForOpponent) {
        bestForOpponent = theirs;
        ourReply = ours;
      }
    }
    expected += chance * ourReply;
  }
  const weight = promised ? Math.max(0.55, WEIGHTS[style].reply) : WEIGHTS[style].reply;
  return base * (1 - weight) + expected * weight;
}

export function socialGain(s: State, after: State, actor: number, hits: Hit[], social: SocialState, broken: boolean) {
  const truce = broken ? undefined : truceOf(social, actor);
  let gain = 0;
  let broke = broken;
  for (const victim of new Set(hits.map((h) => h.player))) {
    if (!broken && dealsBetween(social, actor, victim).length) {
      const relay = truce?.members.includes(victim) && truce.target !== null && threat(s, truce.target) >= 55
        ? relayValue(after, actor, truce.target) : 0;
      if (relay >= 12) gain += relay * 0.3;
      else {
        gain -= policy.betrayCost * social.trust[victim][actor];
        broke = true;
      }
    } else if (truce && victim === truce.target) gain += policy.targetHit + threat(s, victim) * 0.15;
    // Retribution: the people who hurt you are the ones you go after.
    else gain += (social.grudge[actor]?.[victim] ?? 0) * policy.vengeance;
  }
  return { gain, broke };
}

function actionReason(s: State, action: Action, social: SocialState, nextPlayer: number): string {
  if (action.kind === 'throw') return 'Throw now to see another option before spending a held value.';
  const m = action.move;
  const { state: after, hits } = apply(s, m);
  const truce = truceOf(social, m.player);
  const betrayed = hits.find((h) => sworn(social, m.player, h.player));
  if (betrayed) {
    if (truce?.members.includes(betrayed.player) && truce.target !== null) {
      return threat(s, truce.target) >= 55 && relayValue(after, m.player, truce.target) >= 12
        ? `Take your ally's offered hit; the bonus throw may reach the leader.`
        : `Hit your ally for a bonus throw. This breaks the truce.`;
    }
    return `Hit for a bonus throw. This breaks your peace deal.`;
  }
  if (hits.length) return `Move ${m.value} to hit a pawn and earn another throw.`;
  if (truce && truce.target !== null && truce.members.includes(nextPlayer) && throwValues(boardOf(s)).some((value) =>
    legalMoves(after, nextPlayer, value).some((reply) => {
      const result = apply(after, reply);
      return result.hits.some((h) => h.player === m.player)
        && relayValue(result.state, nextPlayer, truce.target!) >= 12;
    }))) return `Leave a pawn open for your ally: their hit could earn a throw that reaches the leader.`;
  const b = boardOf(s);
  if (m.to === b.home) return `Use ${m.value} to bring ${m.pawns.length === 2 ? 'the pair' : 'a pawn'} to the centre.`;
  if (m.from === WAITING) return `Use ${m.value} to bring ${m.pawns.length > 1 ? `all ${pawnWord(m.pawns.length)} pawns` : 'a pawn'} onto the board.`;
  if (!isPotentialPair(s, m.player, m.pawns[0]) && isPotentialPair(after, m.player, m.pawns[0])) return `Use ${m.value} to line up a possible pair.`;
  if (m.pawns.length === 2) return `Move the pair ${m.steps} squares with ${m.value}.`;
  if (b.isSafe(b.square(s.players[m.player].seat, m.to))) return `Use ${m.value} to land on a safe square.`;
  return `Use ${m.value} to move pawn ${m.pawns[0] + 1} forward.`;
}

// Who moves after `player`: the next player still racing.
function followerOf(s: State, player: number): number {
  for (let k = 1; k <= s.players.length; k++) {
    const next = (player + k) % s.players.length;
    if (!finished(s, next)) return next;
  }
  return player;
}

function hardAction(s: State, player: number, t: Turn, style: Style, start: State, nextPlayer: number, social: SocialState, model: EvaluationModel | null, nodeBudget: number, timeLimit: number, value: ValueModel | null = null): Action | null {
  const root = possibleActions(s, player, t);
  if (!root.length) return null;
  // Nothing to weigh: with no throw held, the only thing to do is throw.
  if (root.length === 1) return root[0];
  const throwBoard = boardOf(s);
  const odds = throwOdds(throwBoard);
  const memo = new Map<string, number>();
  const leaves = new Map<string, number>();
  // With a value model, a position is worth the player's expected placing,
  // plus the personality tilt; a promise just broken is judged without the
  // deals it ended.
  const valued = (board: State, current: number, turn: Turn, turnStart: State, broken: boolean) => {
    const view = broken ? { ...social, deals: social.deals.filter((d) => !d.members.includes(player)) } : social;
    return VALUE_SCALE * outlook(value!, board, view, current, turn, turnStart).expected[player]
      + (playerScore(board, player, style) - playerScore(board, player, 'balanced')) * 0.55;
  };
  // The next player's best reply on each throw, judged by the model from
  // their side, and what it leaves for us: the same one-move look at the
  // opponent that the evaluator search takes.
  // Only replies that hit are judged in full: a reply that hits nobody is
  // scored as the position before it (slightly cautious for us), which keeps
  // the step's purpose, spotting pawns we leave open, at a fraction of the cost.
  const valueReply = (board: State, broken: boolean) => {
    const view = broken ? { ...social, deals: social.deals.filter((d) => !d.members.includes(player)) } : social;
    const tilt = (playerScore(board, player, style) - playerScore(board, player, 'balanced')) * 0.55;
    const before = outlook(value!, board, view, nextPlayer, newTurn(), board).expected;
    if (nextPlayer === player || finished(board, player) || finished(board, nextPlayer)) return VALUE_SCALE * before[player] + tilt;
    const after = followerOf(board, nextPlayer);
    const promised = !broken && sworn(social, nextPlayer, player);
    let expected = 0;
    for (const [throwValue, chance] of throwOdds(boardOf(board))) {
      let theirs = before[nextPlayer];
      let ours = before[player];
      for (const move of distinctMoves(board, nextPlayer, throwValue)) {
        const hits = moveHits(board, move);
        if (!hits.length) continue;
        const result = apply(board, move);
        const placing = outlook(value!, result.state, view, after, newTurn(), result.state).expected;
        let them = placing[nextPlayer];
        // Breaking a promise to hit us costs them trust.
        if (promised && hits.some((h) => h.player === player)) them -= policy.betrayCost / VALUE_SCALE * social.trust[player][nextPlayer];
        if (them > theirs) { theirs = them; ours = placing[player]; }
      }
      expected += chance * ours;
    }
    return VALUE_SCALE * expected + tilt;
  };
  const terminal = (board: State, broken: boolean) => {
    const key = `${boardKey(board)}|${+broken}`;
    let score = leaves.get(key);
    if (score === undefined) {
      score = (value
        ? valueReply(board, broken)
        : replyScore(board, player, style, nextPlayer, social, broken, model)) + (finished(board, player) ? 2000 : 0);
      leaves.set(key, score);
    }
    return score;
  };
  const startScore = terminal(start, false);
  const scoreDuringTurn = (board: State, turn: Turn, broken: boolean) => {
    if (value) return valued(board, player, turn, start, broken);
    const positional = boardScore(board, player, style, social, broken, model);
    return model ? positional + decisionScore(board, player, turn, start, model) - modelScore(board, player, model)
      : positional + Math.min(12, turn.bank.length * 2 + turn.owed * 2);
  };
  const rootPrior = (action: Action) => {
    if (action.kind === 'throw') {
      let expected = 0;
      for (const [value, chance] of odds) {
        const after = copyTurn(t);
        recordThrow(throwBoard, after, value);
        expected += chance * scoreDuringTurn(s, after, false);
      }
      return expected;
    }
    const after = applyKnownAction(s, t, action);
    return scoreDuringTurn(after.state, after.turn, false);
  };
  const exhausted = Symbol('search budget exhausted');
  const deadline = performance.now() + timeLimit;
  const search = (board: State, turn: Turn, depth: number, budget: { left: number }, broken: boolean): number => {
    if (stranded(board, player, turn)) return startScore - 1;
    if (turn.owed === 0 && turn.bank.length === 0) return terminal(board, broken);
    if (depth === 0) return scoreDuringTurn(board, turn, broken);
    const key = `${boardKey(board)}|${turn.bank.slice().sort((a, b) => a - b)}|${turn.owed}|${depth}|${+broken}`;
    const known = memo.get(key);
    if (known !== undefined) return known;
    if (budget.left-- <= 0 || performance.now() > deadline) throw exhausted;
    let best = -Infinity;
    for (const action of possibleActions(board, player, turn)) {
      let score: number;
      if (action.kind === 'throw') {
        score = 0;
        for (const [value, chance] of odds) {
          const after = copyTurn(turn);
          recordThrow(throwBoard, after, value);
          score += chance * search(board, after, depth - 1, budget, broken);
        }
      } else {
        const after = applyKnownAction(board, turn, action);
        const effect = socialGain(board, after.state, player, after.hits, social, broken);
        score = effect.gain + search(after.state, after.turn, depth - 1, budget, effect.broke);
      }
      if (score > best) best = score;
    }
    if (best === -Infinity) best = terminal(board, broken);
    memo.set(key, best);
    return best;
  };
  const orderedRoot = root.map((action, index) => ({
    action,
    index,
    score: rootPrior(action),
  })).sort((a, b) => b.score - a.score || a.index - b.index).map(({ action }) => action);
  let chosen = orderedRoot[0];
  // Keep the last *complete* pass. A budget cutoff never makes a late root
  // action or cowrie outcome look worse merely because it was visited later.
  for (let depth = 1; depth <= 11; depth++) {
    memo.clear();
    const budget = { left: Math.max(1, nodeBudget) };
    let best = -Infinity;
    let candidate = chosen;
    try {
      for (const action of orderedRoot) {
        let score: number;
        if (action.kind === 'throw') {
          score = 0;
          for (const [value, chance] of odds) {
            const after = copyTurn(t);
            recordThrow(throwBoard, after, value);
            score += chance * search(s, after, depth, budget, false);
          }
        } else {
          const after = applyKnownAction(s, t, action);
          const effect = socialGain(s, after.state, player, after.hits, social, false);
          score = effect.gain + search(after.state, after.turn, depth, budget, effect.broke);
        }
        if (score > best) { best = score; candidate = action; }
      }
      chosen = candidate;
    } catch (error) {
      if (error !== exhausted) throw error;
      break;
    }
  }
  return chosen;
}

function easyAction(s: State, player: number, t: Turn, style: Style, social: SocialState, model: EvaluationModel | null): Action | null {
  const moves = possibleActions(s, player, t).filter((a): a is { kind: 'move'; move: Move } => a.kind === 'move');
  if (!moves.length) return t.owed > 0 ? { kind: 'throw' } : null;
  if (t.owed > 0 && Math.random() < 0.3) return { kind: 'throw' };
  const ranked = moves.map((action) => {
    const result = apply(s, action.move);
    const effect = socialGain(s, result.state, player, result.hits, social, false);
    return { action, score: boardScore(result.state, player, style, social, effect.broke, model) + effect.gain };
  })
    .sort((a, b) => b.score - a.score);
  // Usually take a good move. Sometimes overlook a hit or leave a pawn exposed,
  // but choose among nearby options rather than making a wholly random move.
  const close = ranked.filter((x) => x.score >= ranked[0].score - 30).slice(0, 4);
  const roll = Math.random();
  return close[roll < 0.58 ? 0 : roll < 0.85 ? Math.min(1, close.length - 1) : Math.min(2, close.length - 1)].action;
}

// In the browser a Hard search stops after this long (ms) and plays the deepest
// pass it finished. Fast devices rarely reach it; slow phones stay responsive.
export const AI_TIME_LIMIT = 500;

/**
 * The Hard computer's score for an end-of-turn position: its evaluator, the
 * next player's best reply, and a large bonus for finishing. For engines that
 * plan the turn themselves and need Hard's judgement at the end of it.
 */
export function hardLeaf(s: State, player: number, style: Style, nextPlayer: number, social: SocialState,
  model: EvaluationModel | null = modelFor(s)): number {
  policy = socialPolicyFor(s);
  return replyScore(s, player, style, nextPlayer, social, false, model) + (finished(s, player) ? 2000 : 0);
}

export function chooseAction(
  s: State, player: number, t: Turn, level: Level, style: Style, turnStart: State, nextPlayer: number, social: SocialState,
  // timeLimit (ms) caps the search on slow devices; the deepest pass finished in
  // time is played. Training leaves it unset so results stay reproducible.
  // value: the value model to search with; by default the trained one, once it
  // has earned the job (play: true). null searches with the older evaluator.
  options: { model?: EvaluationModel | null; nodeBudget?: number; timeLimit?: number; social?: SocialPolicy; value?: ValueModel | null } = {},
): { action: Action | null; reason: string } {
  const model = options.model === undefined ? modelFor(s) : options.model;
  policy = options.social ?? socialPolicyFor(s);
  const action = level === 'hard'
    ? hardAction(s, player, t, style, turnStart, nextPlayer, social, model, options.nodeBudget ?? 96, options.timeLimit ?? Infinity,
      options.value !== undefined ? options.value : (valueModelFor(s)?.play ? valueModelFor(s) : null))
    : easyAction(s, player, t, style, social, model);
  return { action, reason: action ? actionReason(s, action, social, nextPlayer) : 'No move is available.' };
}
