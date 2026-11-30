// Silk Board's computer players: each picks a plausible legal action at random, so
// games on one device and in rooms can be played and tested end to end. They buy when they can
// afford it, bid a little at auctions, sometimes build, raise money when in debt, and answer
// trades by chance. Allocation-light, because headless games call this for every action.

import { BUILD, N_SPACES, PRICE } from './board';
import { canBuild, canMortgage, canSell, type Action, type State } from './rules';

// Shared action objects for the common cases: `act` only reads them.
const ROLL: Action = { type: 'roll' };
const END: Action = { type: 'end-turn' };
const BUY: Action = { type: 'buy' };
const DECLINE: Action = { type: 'decline' };
const PASS_BID: Action = { type: 'pass-bid' };
const ACCEPT: Action = { type: 'accept' };
const REJECT: Action = { type: 'reject' };
const USE_PASS: Action = { type: 'use-pass' };
const PAY_FINE: Action = { type: 'pay-fine' };
const PAY_DEBT: Action = { type: 'pay-debt' };
const BANKRUPT: Action = { type: 'bankrupt' };

/** One action for `player`, who must act now (see `whoActs`); always one `act` accepts. */
export function computerAction(s: State, player: number, random: () => number = Math.random): Action {
  const cash = s.cash[player];
  if (s.trade && s.trade.to === player) return random() < 0.3 ? ACCEPT : REJECT;
  switch (s.phase) {
    case 'auction': {
      const next = Math.max(s.auctionMin, s.auctionBid + 10 * (1 + Math.floor(random() * 5)));
      // A property is worth up to a little over its price; one of the bank's last buildings up to twice its price.
      const worth = s.auctionLot ? BUILD[s.auctionSpace] * 2 : PRICE[s.auctionSpace] * 1.2;
      return next <= Math.min(cash - 50, worth) && random() < 0.6 ? { type: 'bid', amount: next } : PASS_BID;
    }
    case 'debt': {
      if (cash >= s.debt) return PAY_DEBT;
      for (let i = 0; i < N_SPACES; i++) if (canSell(s, player, i)) return { type: 'sell', space: i };
      for (let i = 0; i < N_SPACES; i++) if (canMortgage(s, player, i)) return { type: 'mortgage', space: i };
      return BANKRUPT;
    }
    case 'buy': return cash - PRICE[s.pos[player]] > 100 && random() < 0.85 ? BUY : DECLINE;
    case 'roll':
      if (s.jail[player] >= 0 && s.passes[player]) return USE_PASS;
      if (s.jail[player] >= 0 && cash > 400 && random() < 0.5) return PAY_FINE;
      return ROLL;
    default:
      // 'act': now and then build where allowed, then end the turn.
      if (cash > 300 && random() < 0.5) for (let i = 0; i < N_SPACES; i++) if (canBuild(s, player, i)) return { type: 'build', space: i };
      return END;
  }
}
