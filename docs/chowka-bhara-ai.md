# Chowka Bhara: computers, deals and training

How the Chowka Bhara computers play, make deals and learn. The rules
(boards, throws, moves, hits) are described in the README; this page covers
everything built on top of them.

## The pieces

| Module | What it does |
| --- | --- |
| `src/scripts/chowkaBhara.ts` | Rules: boards, throws, legal moves, hits (`moveHits`, `apply`). |
| `src/scripts/chowkaBharaSocial.ts` | Deals and memory: what agreements exist, who may propose them, what accepting, leaving and betraying do. |
| `src/scripts/chowkaBharaDiplomacy.ts` | Decisions about deals: does a player want one, which offer does a computer make. |
| `src/scripts/chowkaBharaValue.ts` | The value model: each player's chances of every finishing place. |
| `src/scripts/chowkaBharaAI.ts` | Choosing moves: Easy, and Hard's lookahead search. |
| `src/scripts/chowkaBharaOpponent.ts` | Reading opponents: a belief over each player's style from the moves they make. |
| `src/scripts/chowkaBharaWin.ts`, `chowkaBharaModel.ts` | The older win model and move evaluator, still used until the value model replaces them. |
| `src/scripts/chowkaBharaMatch.ts` | Headless games for training and tests, using the same rules and deal decisions as the page. |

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

On the page, deals happen over the top of the board, where the player is
already looking: chips for the deals in force, a **Deals** button on your turn
listing every offer you can make or deal you can leave, an offer card with
Accept and Decline when someone makes you an offer, and short notices of what
just happened. Online, guests send their choices to the host like any move.

## Deciding about deals

Every decision asks one question: *am I better off with this deal than
without it?*

- **With a trained value model** the answer is measured: the model's expected
  placing for the player with the deal in place, minus without it. Accept if
  the gain beats a margin; propose the deal that helps you most, weighted by
  the chance the other side agrees (judged from what you have seen of their
  style). Breaking a promise is weighed in the move search: the cost of lost
  trust against the gain from the hit.
- **Until then, rules of thumb**: a truce is worth it when the target is far
  enough ahead; peace is worth it when the leader can really hurt you
  (`danger`, the progress it could take next turn) and is not running away
  with the game.

The numbers that tilt these answers form a `SocialPolicy`
(`src/data/chowka-bhara-social.json`, `-7x7.json`): the margin a deal must
clear, the trust needed to deal at all, the cost of breaking a promise, the
pull of a grudge, and the rule-of-thumb thresholds. Personalities shift them a
little, so cautious computers take deals and defect sooner, while racers and
aggressive players bother less.

## The value model

One small neural network judges positions for everything that needs judging:
the Hard computer's moves, every deal decision, and the win outlook.

Each player gets a feature vector: progress, safety, pairs, mobility, capture
chances and exposure, the state of the current turn (held throws, owed throws,
the best option available), where the player stands socially (in a truce,
allies, targeted, peace deals, grudges against them, trust in them) and the
setup (entry rule, number of players). A one-hidden-layer network turns each
vector into a strength, and the **Plackett-Luce** model turns strengths into a
probability for every finishing order: the strongest is likeliest first, the
strongest of the rest likeliest second, and so on. That gives each player's
chance of 1st, 2nd, 3rd and 4th, the outlook's chance of the next open place,
and an expected placing for decisions.

Each job switches on separately once the trained model has earned it, by
flags in its file (`src/data/chowka-bhara-value.json`, `-7x7.json`):

- `play` and `deals`: the network's Hard computer must beat the current Hard
  computer in four-player games with 95% confidence.
- `outlook`: its first-place predictions must beat the win model's on the same
  held-out four-player home-start positions.

Until then the older evaluator, the rules of thumb and the win model stay in
charge, so a weak model can never make the game worse.

## Training

```sh
npm run value:train -- --board=5
npm run value:train -- --board=7
```

Training runs in generations (`scripts/chowka-value-train.ts`):

1. **Self-play.** Worker threads play thousands of games: four or two players,
   every entry rule, random personalities, with deals. Generation 0 plays the
   older evaluator; later ones play the newest network looking one move ahead,
   with a little randomness so they keep exploring. Positions are sampled with
   every player's features and labelled with how the game actually finished.
2. **Fit.** The network learns the finishing orders from the last three
   generations' positions, stopping when held-out games stop improving.
3. **Arena.** The candidate plays the best so far (the Hard computer, until a
   network beats it) in rounds of four-player games, and stops as soon as the
   95% interval for its placement score is clear of an even share.

Every stage is checkpointed under `.training/`, so a rerun of the same command
carries on after a crash; `--fresh` starts over. Useful options: `--generations`,
`--games` (self-play games per generation), `--arena-games` (most arena games
per generation), `--budget` (search nodes per arena decision), `--hidden`
(network width), `--workers`, `--seed`, `--output`.

### Speed

Profiling a generation found three costs, each now cut:

- **Fitting** ran on one core. Positions are now normalised once into shared
  memory, and each batch's gradient is split across the worker pool with
  Atomics, so fitting runs on every core: 71,000 positions in about 3 seconds,
  about 7 times faster.
- **Arena games** dominated. They now stop as soon as the result is clear,
  often after one round instead of three, and run at a smaller search budget.
- **Evaluating a position** made every capture move on a copy of the board to
  see whom it would hit. `moveHits` reads hits from the occupancy map instead,
  which also speeds up the Hard computer in the browser.

The remaining cost is capture features, computed for every player and throw
at every searched position. A dedicated capture scan that skips building move
lists is the next big step.

## Testing

`npm run selfplay:smoke` checks both boards' rules, turn sequencing, opponent
learning, deals (three-against-one truces, peace splitting a truce, betrayal,
loading saves from before deals existed), that `moveHits` agrees with `apply`
on thousands of moves, and the win outlook. The page's deals layer can be
tried without playing up to it: open `/playroom/chowka-bhara/?debug`, start a
four-player game, and run `chowkaDemo('truce-offer')` in the console (also
`invite`, `peace-offer`, `menu`, `betrayal`).
