// Silk Board smoke test and benchmark: plays many games between random computers to the end,
// checks the rules' invariants after every action (no negative cash, owners still in the game,
// buildings within the bank's stock, a winner at the end), checks that a game replays exactly
// from its seed, and reports actions per second. npm run silk-board:smoke

import { N_SPACES, PRICE, SPACES, TOWER } from '../board';
import { randomAction } from '../ai';
import { CLASSIC_BANK, MAX_COUNTERS, act, cloneState, copyState, fromPlain, newGame, toPlain, whoActs, type Rules, type State } from '../rules';

const fail = (message: string): never => { throw new Error(message); };

function check(s: State, g: number) {
  for (let p = 0; p < s.cash.length; p++) if (s.cash[p] < 0) fail(`game ${g}: ${s.names[p]} has negative cash`);
  let flats = 0;
  let towers = 0;
  for (let i = 0; i < N_SPACES; i++) {
    const o = s.owner[i];
    if (o < 0) { if (s.flats[i] || s.mortgaged[i]) fail(`game ${g}: unowned ${SPACES[i].name} has buildings or a mortgage`); continue; }
    if (!PRICE[i]) fail(`game ${g}: ${SPACES[i].name} is owned but cannot be bought`);
    if (s.out[o]) fail(`game ${g}: ${SPACES[i].name} belongs to a bankrupt player`);
    if (s.flats[i] && s.mortgaged[i]) fail(`game ${g}: ${SPACES[i].name} is mortgaged with buildings`);
    if (s.flats[i] === TOWER) towers++; else flats += s.flats[i];
  }
  const { bank } = s.rules;
  if ((bank.flats !== null && flats > bank.flats) || (bank.towers !== null && towers > bank.towers)) fail(`game ${g}: more buildings than the bank holds`);
  if (s.phase === 'over' && (s.winner < 0 || s.out[s.winner])) fail(`game ${g}: game over without a winner`);
}

/** Plays one game to the end (or `cap` actions) and returns it with its action count. */
function play(players: number, rules: Rules, seed: number, cap: number, verify: boolean, log: string[] | null) {
  let r = seed * 7919 + 1;
  const random = () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
  let clock = 0;
  const s = newGame(Array.from({ length: players }, (_, i) => ({ name: `P${i + 1}`, token: 'auto' })), rules, seed, clock);
  let actions = 0;
  while (actions < cap && s.phase !== 'over') {
    const p = whoActs(s);
    if (!act(s, p, randomAction(s, p, random), clock, log)) fail(`game ${seed}: the computer chose an illegal action in phase ${s.phase}`);
    clock += 400;
    actions++;
    if (verify) check(s, seed);
  }
  return { s, actions };
}

const rulesets: Rules[] = [
  { end: { kind: 'last' }, park: 'none', bank: CLASSIC_BANK, shortage: 'auction', bankruptToPlayer: 'classic', bankruptToBank: 'auction' },
  { end: { kind: 'last' }, park: 'pot', bank: { flats: null, towers: null }, shortage: 'first', bankruptToPlayer: 'simple', bankruptToBank: 'return' },
  // A scarce bank, so building auctions happen often.
  { end: { kind: 'time', minutes: 30 }, park: 'bonus', bank: { flats: 6, towers: 1 }, shortage: 'auction', bankruptToPlayer: 'classic', bankruptToBank: 'auction' },
  // A game of so many rounds: it must stop exactly when its last round is over.
  { end: { kind: 'rounds', rounds: 25 }, park: 'none', bank: CLASSIC_BANK, shortage: 'auction', bankruptToPlayer: 'classic', bankruptToBank: 'auction' },
];

// 1. Invariants after every action, across player counts and rule sets.
const games = 300;
let finished = 0;
for (let g = 0; g < games; g++) {
  const rules = rulesets[g % rulesets.length];
  const { s } = play(2 + (g % 5), rules, g + 1, 20_000, true, null);
  if (s.phase === 'over') finished++;
  if (rules.end.kind === 'rounds') {
    // Over after its last round, with several players still in, or earlier by bankruptcies alone.
    const alive = s.out.filter((o) => !o).length;
    if (s.phase !== 'over') fail(`game ${g + 1}: a ${rules.end.rounds}-round game was still going after ${s.round} rounds`);
    if (alive > 1 && s.round !== rules.end.rounds) fail(`game ${g + 1}: stopped after ${s.round} of ${rules.end.rounds} rounds`);
    if (s.round > rules.end.rounds) fail(`game ${g + 1}: played ${s.round} of ${rules.end.rounds} rounds`);
  }
}
// Random players rarely build, so rents stay low and some last-player games run on past the cap;
// every timed game ends. A game stuck in a loop would also stop here.
if (finished < games / 2) fail(`only ${finished} of ${games} games finished`);

// 2. A seeded game replays exactly, a clone is independent, and a snapshot survives JSON.
const a = play(4, rulesets[1], 42, 3000, false, null).s;
const b = play(4, rulesets[1], 42, 3000, false, null).s;
if (JSON.stringify(toPlain(a)) !== JSON.stringify(toPlain(b))) fail('the same seed played differently');
const copy = cloneState(a);
copy.cash[0] += 1;
if (copy.cash[0] === a.cash[0]) fail('cloneState shares arrays with the original');
// copyState matches cloneState from any position, and applying an action to the copy leaves the original alone.
{
  const plain = (x: State) => JSON.stringify(toPlain(x));
  let r = 99;
  const random = () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
  for (let g = 0; g < 30; g++) {
    const s = play(2 + (g % 5), rulesets[g % 3], 500 + g, 50 + g * 97, false, null).s;
    const scratch = cloneState(play(2 + (g % 5), rulesets[g % 3], 900 + g, 200, false, null).s);
    if (plain(copyState(scratch, s)) !== plain(s)) fail('copyState differs from the original');
    if (s.phase === 'over') continue;
    const before = plain(s), action = randomAction(scratch, whoActs(scratch), random);
    const twin = cloneState(s);
    act(scratch, whoActs(scratch), action, 0);
    act(twin, whoActs(twin), action, 0);
    if (plain(s) !== before) fail('acting on a copyState copy changed the original');
    if (plain(scratch) !== plain(twin)) fail('copyState and cloneState copies played differently');
  }
}
if (JSON.stringify(toPlain(fromPlain(JSON.parse(JSON.stringify(toPlain(a)))))) !== JSON.stringify(toPlain(a))) fail('a snapshot did not survive JSON');
const words: string[] = [];
play(3, rulesets[0], 7, 400, false, words);
if (words.length < 100) fail('the log stayed empty');

// Statistics: kept only when asked for, one net-worth sample per turn (and one at the end), rent
// paid equal to rent collected and to rent per space, and a turn for everyone who went bankrupt.
{
  let r = 5;
  const random = () => { r = (Math.imul(r, 1103515245) + 12345) >>> 0; return r / 4294967296; };
  for (let g = 0; g < 20; g++) {
    const s = newGame(Array.from({ length: 2 + (g % 5) }, (_, i) => ({ name: `P${i + 1}`, token: 'auto' })), rulesets[g % 3], 700 + g, 0, true);
    for (let k = 0; k < 20_000 && s.phase !== 'over'; k++) { const p = whoActs(s); act(s, p, randomAction(s, p, random), k * 400); }
    const st = s.stats ?? fail('a game asked for statistics kept none');
    const samples = st.turns + 1 + (s.phase === 'over' ? 1 : 0);
    if (st.worth.some((w) => w.length !== samples)) fail(`game ${g}: ${samples} net-worth samples expected`);
    const sum = (a: number[]) => a.reduce((t, x) => t + x, 0);
    if (sum(st.rentPaid) !== sum(st.rentCollected) || sum(st.rentPaid) !== sum(st.spaceRent)) fail(`game ${g}: rent paid and collected differ`);
    for (let p = 0; p < s.out.length; p++) if (s.out[p] && st.outTurn[p] < 0) fail(`game ${g}: a bankrupt player has no turn recorded`);
    if (cloneState(s).stats === st) fail('cloneState shares statistics');
    const scratch = cloneState(s);
    if (copyState(scratch, s).stats !== null) fail('copyState kept statistics');
  }
  if (newGame([{ name: 'A', token: 'auto' }, { name: 'B', token: 'bike' }], rulesets[0], 1, 0).stats !== null) fail('statistics kept without being asked for');
}

// Counter-offers: an offer, a counter and a counter back, then acceptance; only the player an
// offer is made to may counter, and an exchange allows MAX_COUNTERS counters.
{
  const s = newGame([{ name: 'A', token: 'auto' }, { name: 'B', token: 'bike' }], rulesets[0], 3, 0);
  const [x, y] = [SPACES.findIndex((sp) => sp.price), SPACES.findLastIndex((sp) => sp.price)];
  s.owner[x] = 0; s.owner[y] = 1; s.phase = 'act';
  const side = (cash: number, spaces: number[]) => ({ cash, spaces, passes: 0 });
  if (!act(s, 0, { type: 'propose', to: 1, give: side(0, [x]), take: side(0, [y]) }, 0)) fail('a fair offer was refused');
  if (act(s, 0, { type: 'counter', give: side(0, [x]), take: side(0, [y]) }, 0)) fail('the proposer countered their own offer');
  if (!act(s, 1, { type: 'counter', give: side(0, [y]), take: side(100, [x]) }, 0)) fail('a counter was refused');
  if (s.trade?.from !== 1 || s.trade.to !== 0 || s.trade.round !== 1) fail('a counter did not turn the offer round');
  if (!act(s, 0, { type: 'counter', give: side(50, [x]), take: side(0, [y]) }, 0)) fail('a counter to a counter was refused');
  const cash0 = s.cash[0], cash1 = s.cash[1];
  if (!act(s, 1, { type: 'accept' }, 0)) fail('accepting a counter was refused');
  if (s.owner[x] !== 1 || s.owner[y] !== 0 || s.cash[0] !== cash0 - 50 || s.cash[1] !== cash1 + 50) fail('an accepted counter moved the wrong things');
  s.trade = { from: 0, to: 1, give: side(0, [y]), take: side(0, [x]), round: MAX_COUNTERS };
  if (act(s, 1, { type: 'counter', give: side(0, [x]), take: side(0, [y]) }, 0)) fail(`a counter past ${MAX_COUNTERS} was allowed`);
}

// 3. Speed, without checks or words: what headless games and training will see.
const started = performance.now();
let actions = 0;
for (let g = 0; g < 2000; g++) actions += play(4, rulesets[g % 3], 10_000 + g, 20_000, false, null).actions;
const seconds = (performance.now() - started) / 1000;
console.log(`Silk Board smoke test passed: ${games} games checked (${finished} finished), replay and snapshots exact.`);
console.log(`Speed: ${actions.toLocaleString('en')} actions in ${seconds.toFixed(2)} s, ${Math.round(actions / seconds).toLocaleString('en')} actions/s, ${(seconds * 1e6 / actions).toFixed(2)} µs each.`);
