# Chowka Bhara: computers, deals and training

How Chowka Bhara's boards are built, and how its computers play, make deals
and learn. Online and nearby play are in
[chowka-bhara-online.md](chowka-bhara-online.md); the experiments behind the
computers, including what failed, are in
[chowka-bhara-research.md](chowka-bhara-research.md).

## The boards

The classic 5×5 board has four pawns and four cowries each (throws 1–3,
chowka 4, bhara 8); the 7×7 board has six pawns, six cowries (throws 1–5,
chowka 6, bhara 12) and three rings. On 7×7 a pawn steps diagonally from the
outer ring onto the middle ring's crossed corner, and both inner rings run
clockwise. Chowka and bhara earn another throw, with no limit on how many in a
row. A turn left with only unusable throws rolls back entirely, as if missed.
`boardFor` in `rules.ts` defines each board's paths, rings, safe squares, pawn
count and throws, and everything else (computers, network inputs, page, lobby,
thumbnail, tools) reads it, so neither board has code of its own.

## The pieces

Everything lives in `src/games/chowka-bhara/`:

| File | What it does |
| --- | --- |
| `ChowkaBhara.astro` | The game page: setup, board, turns, deals over the board, history and race replay (routed from `src/pages/playroom/chowka-bhara/index.astro`). |
| `PlayWithFriends.astro` | The online and nearby rooms page (routed from `src/pages/playroom/chowka-bhara/online.astro`). |
| `rules.ts` | Rules: boards, throws, legal moves, hits (`moveHits`, `apply`). |
| `net.ts` | The value network: a player's expected placing from an end-of-turn position. |
| `plan.ts` | The turn planner: the best way to play out the rest of a turn. |
| `ai.ts` | The computers: Easy and Hard, personalities, and the deal side of a hit. |
| `social.ts` | Deals and memory: what agreements exist, who may propose them, what accepting, leaving and betraying do. |
| `diplomacy.ts` | Decisions about deals: does a player want one, which offer does a computer make. |
| `outlook.ts` | The win outlook: each player's chance of the next open place. |
| `opponent.ts` | Reading opponents: a belief over each player's style from the moves they make. |
| `match.ts` | Headless games for training and tests, with the same rules and deal decisions as the page. |
| `draw.ts`, `trajectory.ts`, `endgame.ts` | The chalk board, the race replay chart, and the debug endgame jump. |
| `online-lobby.ts` | Rooms with friends: seats, catch-up, pausing, bot takeover (transport in `src/multiplayer/`). |
| `data/net-5x5.json`, `data/net-7x7.json` | The trained networks. |
| `tools/train.ts`, `tools/arena.ts`, `tools/smoke.ts` | Training, engine comparisons, and the smoke test. |

One network per board does all the judging: moves, deals and the outlook.

## The network

It judges **end-of-turn positions** only, from one player's view: how well is
this player placed, from 1 (certain first) to 0 (certain last)?

The input is the board turned so the player's home is at the bottom, with
the players listed in turn order from them:

- for every square and player: at least one pawn there, two or more, a
  committed pair (on/off);
- per player: pawns waiting, pawns home, has hit, finished, progress, pawns
  in the inner rings;
- who moves next;
- with each other player: a deal in force, truce ally, my truce's target,
  their truce targets me, grudges both ways, their trust in me;
- the setup: entry rule, four players.

That is 359 inputs on 5×5 and 647 on 7×7, but only a few dozen are on at
once, so the first layer only adds up the weight columns of the inputs that
are on: no move generation, a few thousand multiply-adds per position. One
hidden layer of 64 ReLU units feeds a sigmoid output.

The files (`data/net-*.json`) store each input's first-layer weights as 16-bit integers with one
scale per input (66 KB for 5×5, 117 KB for 7×7). Values stay within 0.0001 of
the trained network's.

## The computers

Every computer plays the same way:

1. **Throw while throws are owed.** Throwing first is never worse: there is no
   bust rule, and any plan that moves first can be replayed after seeing the
   extra throws.
2. **Plan the rest of the turn exactly.** The planner tries every order of
   spending the held values. A hit earns another throw, which it treats as a
   chance node over every throw's odds (one level deep; deeper chains are rare
   and expanding them costs many times more). A turn left with only unusable
   values rolls back, so it scores the position the turn began from. Each
   end-of-turn position is scored once by the network.
3. **Add two small terms**, in the network's unit:
   - the **deal side of a hit**: breaking a promise costs trust, hitting a
     truce's target or someone who hurt you earns a little;
   - a **personality tilt**: aggressive computers like hits more, builders
     like pairs, racers like progress, cautious ones like safe squares.

**Hard** plays the best plan. **Easy** adds a little random noise to each
option's value before choosing, so it sometimes takes a slightly worse move
but rarely a silly one. It beats a simple "go furthest, hit first" player
(61%) and loses clearly to Hard (38%).

Against the previous Hard computer (a hand-made evaluator with a budgeted
search), the network's Hard scores 57% on 5×5 and 80% on 7×7 (an even share
is 50%), at 0.05 ms per decision instead of 4–11 ms. A decision takes well under a millisecond, so the page runs the
computers directly, without a worker.

## Deals

Every agreement is a **deal**: a set of members who promise not to hit one
another until a given turn, sometimes against a common **target**. The kinds
of deal live in one table, `DEAL_RULES`, and each entry says who may propose
it, against whom, and what accepting does. A new kind of agreement is a new
entry; nothing else in the rules needs a special case.

- **Truce.** Two or more players against the clear leader. A member can invite
  an outsider in and an outsider can ask to join, so with four players it can
  be three against one. A player is in at most one truce. It lasts three
  rounds, or until the target no longer leads.
- **Peace.** The leader's answer to a truce: it offers one member peace. That
  member leaves the truce (the others trust them less for walking out) and the
  two promise not to hit each other for two rounds. Divide and conquer.

Each relationship keeps its own memory: **trust** (will they keep their word),
**grudges** (who hit me lately) and **cooldowns** (who refused or betrayed me).
Hitting someone you promised not to hit is a **betrayal**: you leave every
deal with them, their trust collapses, they hold a grudge, and the rest of a
shared truce grows warier. **Retribution** is the grudge at work: a computer
counts it as a reason to hit whoever hurt it. A hit on a truce ally that sets
up a real shot at the target is a **relay**, not a betrayal.

### Deciding about deals

Every decision asks the network one question: *is my expected placing higher
with this deal than without it?* The network sees deals and grudges among
its inputs, so self-play has taught it what a deal is worth in a given
position.

- **Accept** if the gain clears a small margin. Personalities shift the
  margin: cautious computers take deals more readily, racers and aggressive
  ones less.
- **Propose** the deal that helps you most, weighted by the chance the other
  side agrees, judged from what you have seen of their style.

The few numbers left are in `SOCIAL` (`diplomacy.ts`): that margin,
the trust needed to deal at all, and the weights of the deal side of a hit.

On the page, deals happen over the top of the board, where the player is
already looking: chips for the deals in force, a **Deals** button on your turn
listing every offer you can make or deal you can leave, an offer card with
Accept and Decline when someone makes you an offer, and short notices of what
just happened. Online, guests send their choices to the host like any move.

## The win outlook

The bar above the board shows each player's chance of taking the next open
place. The network gives every contender's expected placing; a
**Plackett-Luce** race (players drawn for first, then second, and so on, in
proportion to their strengths) turns strengths into the chance of each
place, and the strengths are chosen so the race's expected placings match
the network's. Mid-turn, owed throws are averaged over their odds and held
values are played out the way a computer would play them. Finished players
leave the bar, and a turn that will roll back is judged from where it began.

## Race replay

The page samples the outlook at every board-history step. When first place is
decided, a race replay charts how each player's chances moved, one band per
place, with the lead changes and the biggest single swing; the Race replay
button reopens it.

## Training

```sh
npm run chowka:train -- --board=5
npm run chowka:train -- --board=7
```

TD(λ) self-play in rounds (`tools/train.ts`):

1. **Play.** Worker threads play games exactly as the shipped computers do,
   with the network being trained, now and then playing a random first move
   to keep exploring. Mostly four players, every entry rule.
2. **Targets.** Each game's end-of-turn positions are scored from every
   player's view with the same network. Working back from the real final
   placings, each position's target is the λ-return (λ = 0.7): a blend of the
   network's value one turn later and what actually happened later.
3. **Fit.** One epoch of minibatch Adam over the last three rounds' positions.
4. **Check.** Every ten rounds the network plays the network the run started
   from, on rotated seats; the best one that beats it is saved.

A run continues from the shipped network. `--scratch` starts from random
weights instead, which learns far more slowly: the shipped networks were
first fitted to the scores of an older hand-made evaluator, then trained by
self-play (see the research log). Every round is checkpointed under
`.training/`, so rerunning the same command carries on after a crash;
`--fresh` starts over. Other options: `--rounds`, `--games` (per round),
`--lambda`, `--explore`, `--rate`, `--check-every`, `--check-seeds`,
`--workers`, `--seed`, `--output`.

A 5×5 round of 480 games takes about 6 seconds on 15 cores; 7×7 about 16.

## Comparing engines

```sh
npm run chowka:arena -- --a=hard --b=easy
npm run chowka:arena -- --a=net:path/to/candidate.json --b=hard --board=7
```

Four-player games, each dice seed played four times with A in a different
seat and B in the other three, so seats and dice are shared. A's placement
score (1 first, 2/3, 1/3, 0 last; an even share is 50%) feeds a sequential
test that stops as soon as the answer is clear. Engines: `hard`, `easy`
(optionally `/style`), `net:<file>`, `nodeal` (Hard, never dealing),
`greedy` and `random`. It also reports deals per game and time per decision.

## Testing

`npm run chowka:smoke` checks the rules on both boards, seeded games,
`moveHits` against `apply` on thousands of moves, both networks and their
packing, Hard's capture-first choice, opponent reading, deals (three against
one, peace splitting a truce, betrayal) and the outlook. The page's deals layer can be tried without
playing up to it: open `/playroom/chowka-bhara/?debug`, start a four-player
game, and run `chowkaDemo('truce-offer')` in the console (also `invite`,
`peace-offer`, `menu`, `betrayal`).

The race replay can be checked the same way: under Testing on the `?debug`
page, choose an ending. The page plays a quick headless game with Easy
computers (`endgame.ts`), keeps its real history and outlook, and resumes one
finishing move before you take 1st, 2nd or 3rd, or before a computer's move
leaves you last. These games are not recorded.
