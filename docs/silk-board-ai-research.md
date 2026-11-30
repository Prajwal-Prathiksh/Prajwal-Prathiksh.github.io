# Silk Board AI: plan and research log

How Silk Board's computer players will be built and trained, what carries over from Chowka
Bhara, the literature behind the choices, and (as work proceeds) what each experiment showed.
The rules are in `src/games/silk-board/rules.ts`; the computers that ship today
(`src/games/silk-board/ai.ts`) pick plausible legal actions at random.

## Goals

1. **One engine for every setup.** Setup offers two to six players, last-one-standing or timed
   games of any length, three Cubbon Park rules, a classic, unlimited or custom bank, the
   shortage rule and two bankruptcy rules. The number of combinations grows with every option,
   and custom bank counts and game lengths are continuous, so a model per combination is not an
   option. One model must play well in all of them, including combinations it never trained on.
2. **Strong, and fair to play against.** Hard should beat a sound rule-based player clearly in
   every setup; Easy and Medium should feel like people, not like a random or a perfect player.
   Trades proposed to a person should be sensible, rare enough not to nag, and not exploitable by
   a person who keeps probing with lopsided offers.
3. **Fast on a phone.** A routine decision under 5 ms, a turn's trade search under 30 ms, on the
   main thread, like Chowka Bhara's computers.
4. **Explainable.** The same model gives every player's chance of winning, for an outlook bar
   like Chowka Bhara's and for testing.

## Why one model can cover every setup

The settings change payoffs and stocks, not the board, the dice or the kinds of decision. Two
choices make one model enough:

- **The rules engine decides what an action does; the model only judges positions.** Every
  decision is made by trying each candidate action on a copy of the state with the real `act`
  (`cloneState` plus `act` costs about 0.1 µs per action) and asking the model how good the
  resulting position is for the player. Bank limits, shortage auctions, tax on worth, the park
  pot and both bankruptcy rules then apply exactly, with no learning needed to get them right.
  This is the afterstate method that Chowka Bhara's planner and TD-Gammon use [R1][R2].
- **The model is told the setup.** The rules are inputs (one-hot for each discrete option, the
  bank's stock and the game's remaining length as numbers), and their consequences are visible
  in the state itself: flats and towers left in the bank, the money in the park, the turns left.
  Training samples a setup for every game from a distribution over all of them. In the
  reinforcement learning literature this is a contextual MDP, one environment family indexed by
  a context, and training on a broad mix of contexts with the context as input is the standard
  route to zero-shot generalisation [R11][R12][R13]. DeepMind's XLand agents, trained on a
  generated space of games and told the game's goal, handled held-out games they had never seen
  [R14].

A setup the model plays poorly is fixed by giving it more weight in the training mix (a
curriculum), not by a separate model. The arena checks a fixed suite of setups, including some
held out of training, so a weakness shows up as a number (see Evaluation).

## What carries over from Chowka Bhara

| From Chowka Bhara | Use here |
| --- | --- |
| Value network on end-of-decision positions (`net.ts`) | Same idea: the model scores positions, the search picks the action. |
| Sparse first layer: only the inputs that are on are added up | Same; most of Silk Board's inputs are one-hot (owner, buildings, mortgage per space). |
| 16-bit weights with one scale per input, JSON files under `data/` | Same format and packing. |
| TD(λ) self-play in rounds over worker threads, Adam, checkpoints in `.training/` (`tools/train.ts`) | Same loop; new game runner, rules sampler and targets. |
| Arena with seats rotated over shared dice and a sequential test (`tools/arena.ts`) | Same; a run plays a suite of setups instead of one board. |
| Deals: accept only if the model says the deal raises my chances, by a margin (`diplomacy.ts`) | The rule for trades, auctions and every owner action. |
| Plackett-Luce outlook from per-player strengths (`outlook.ts`) | The win outlook, and the model's output layer (below). |
| Lessons in [chowka-bhara-research.md](chowka-bhara-research.md) | See below. |

The lessons that matter most:

- **Learn from your own play.** Networks trained on games played by a different, weaker bot
  stalled; TD self-play with the same decision procedure the game uses was the first thing to
  beat the hand-made Hard computer.
- **Fit to outcomes alone judges moves badly.** With dice, the difference between two candidate
  actions is a tiny part of an outcome's variance. Bootstrapped TD targets remove most of the
  noise.
- **A warm start saves most of the training time.** Chowka's networks from random weights
  learned far more slowly than ones first fitted to a hand-made evaluator.
- **Evolution strategies stall beyond a few dozen parameters.** Use them only for a heuristic
  player's handful of weights.
- **Measure with paired games.** Seat rotation over the same seeds and a sequential test make
  small gains visible; Silk Board's luck is larger than Chowka's, so this matters more.

The shared pieces (sparse forward and backward pass, quantisation, Adam, the sequential test,
the worker pool) can move into one module under `src/shared/` used by both games, with Chowka's
smoke test and an arena match against its shipped network as the check that nothing changed.

## What is new

- **The input encoding**, for 2–6 players and every setup.
- **Decision makers for very different choices**: buy or auction, bids, building and selling,
  mortgaging and redeeming, raising money in debt, leaving Silk Board, and trades, which are the
  hardest: the space of offers is combinatorial and the other side is a person or another model.
- **A rule-based Medium player**, as the first real opponent, the baseline for the arena, a warm
  start and a member of the training pool.
- **Timed games in simulation.** `act` takes the time as an argument, so headless games pass a
  synthetic clock (turn number × a fixed time per turn) and end exactly as the page would. The
  model is given the share of the game left, which the page estimates from the clock and the
  game's own pace.
- **Long games.** Without trades nobody completes a group and a last-one-standing game can run
  for a very long time. Training caps games at a generous turn limit and scores a capped game by
  net worth; the share of capped games is reported every round and should fall as play improves.

## The model

### Output: everyone's chance of winning

The network maps (state, viewer) to one number, the viewer's strength. It runs once per player
still in the game, and a softmax over the strengths gives each player's chance of winning; with
more places to settle the same strengths feed a Plackett-Luce race, as Chowka's outlook does.
This keeps the chances consistent (they sum to 1), gives every player's view from one model, and
lets a trade be judged from both sides: the model estimates whether the other player would
accept, which is the theory of mind trading needs.

### Inputs

Seats are listed in turn order from the viewer, in six slots, with a flag for each slot in use,
so one network serves two to six players (Chowka lays out four slots the same way). Approximate
layout, about 800 inputs, a few dozen to a hundred on at once:

- **Per ownable space (28):** owner as a slot one-hot (none or one of six), buildings as a
  thermometer (at least one flat, two, three, four, a tower), mortgaged.
- **Per player slot (6):** in use, still playing; cash as a thermometer over a few levels plus a
  scaled number; position (one-hot over 40); at Silk Board and for how many turns; passes held;
  net worth; derived features: groups owned whole, the rent they would pay on the next roll and
  the rent they would collect from the others' next rolls (from the dice odds and current
  rents).
- **Game:** whose turn is next (slot), flats and towers left in the bank (scaled, plus an
  unlimited flag), money in the park, players left, the share of a timed game left.
- **Setup:** end rule, park rule, bank kind, shortage rule, both bankruptcy rules, one-hot.

The derived rent features follow TD-Gammon's finding that a few expert features on top of raw
inputs help a lot [R1], and the landing odds come from the board's Markov chain [R6][R7], which
the rules engine can sample directly. One hidden layer of 64–128 ReLU units, as in Chowka. If
generalisation across setups is weak, the next step is to let the setup modulate the hidden
layer (a FiLM-style scale and shift per hidden unit from the setup inputs [R15]) rather than
only adding to it.

## The decisions

Every decision compares candidate actions by the model's value of the position each one leads
to, computed with `cloneState` and `act`. The deterministic part of a turn is searched; dice are
averaged only where a choice depends on them.

- **Leaving Silk Board** (roll, pay or use a pass): the value after each choice, averaged over
  the 21 distinct rolls with their odds.
- **Buy or auction:** the value of owning it at its price against the value of the auction
  outcome, estimated by running the auction with every bidder's reservation price.
- **Bids:** a reservation price, the highest price at which owning it is still worth more than
  letting the current leader have it, found by bisection over price (about six model calls).
  Bid the minimum raise while the next bid is under it. Shortage auctions for the bank's last
  flats and towers work the same way.
- **Owner actions** (build, sell, mortgage, redeem) in the act phase: greedy improvement. Try
  every legal single action, take the best if it beats ending the turn by a margin, repeat. The
  rules engine enforces even building, bank stock and shortage auctions.
- **Raising money in debt:** sell or mortgage in the order that loses the least value per rupee
  raised, until the debt can be paid; go bankrupt only when nothing is left.
- **Trades, proposing:** generate a short list of candidates per opponent, aimed at what trades
  are for: a property that completes a group for one side or both, a swap of two such properties,
  either with cash to balance. For each, find by bisection the cash that leaves the other side
  just above its acceptance margin by the model's estimate from their view, and keep the best for
  the proposer. Propose only if the gain clears a margin, at most one offer per turn, and never
  the same offer twice to the same player.
- **Trades, answering:** accept when the model says the trade raises my chance of winning by a
  margin. Because the output is a share of one win, a trade that helps the partner much more than
  me already lowers my value when it hands them the lead; the margin and a memory of declined
  offers keep a person from walking the computer into a bad deal one small step at a time.

Bonjour et al. trained policy networks (PPO, DDQN) over Monopoly's actions and found that rare
actions such as trades skewed learning, so their best agent used learned policies for frequent
actions and a fixed policy for rare ones [R4]. Scoring positions avoids the problem: rare actions
need no policy of their own, only positions the model has learned to judge from every game.
Earlier work framed Monopoly as an MDP and trained Q-learning against fixed-policy players [R3].
Both studies, and the four-player simulator built for this line of work [R5], measure agents
against fixed-policy opponents only, which says little about play against learning opponents or
people; hence the league seats in training and the probing opponent in the arena.
Catan trading agents learned offers and replies with deep RL and beat rule-based traders and
people [R8][R9]; scoring offers with the game's own value model is the simpler version of the
same idea, and the one Chowka's deals already use.

### Levels

- **Easy:** the model with noise added to each option's value and no trade proposals.
- **Medium:** the rule-based player.
- **Hard:** the model with the full decision search.
- **Personalities** (later): small tilts on the margins and on derived features, as Chowka's
  styles do (a builder, a hoarder, a trader).

## The rule-based player

Written first, from the known strategy of the game and the board's landing odds: buy nearly
everything early; value groups by return on investment at three buildings, where rent rises
most [R6][R7]; build to three as soon as a group is whole; keep a cash reserve sized to the
largest rent that could be due on the next roll; mortgage single properties to fund building;
leave Silk Board early in the game and stay late, once others have built; bid up to price times
a factor that rises if the property completes or blocks a group; trade to complete a group when
the partner also gains. A handful of weights, tuned by an evolution strategy against itself
across the setup mix (the scale where evolution strategies work well).

It replaces the random computers on the page as soon as it is clearly better, which gives
players a real opponent before any training finishes.

## Training

TD(λ) self-play in rounds, as `chowka:train`:

1. **Setup.** Each game samples a setup: two to six players (weighted towards three and four),
   last-one-standing or timed with a random length, every park, bank, shortage and bankruptcy
   option, custom banks with random counts. Classic four-player games get extra weight, since
   most people play them.
2. **Play.** Worker threads play with the decision procedure the page uses. Most seats use the
   current model; to keep play robust, a share of seats are taken by earlier checkpoints and by
   the rule-based player and its styles (a small league, as AlphaStar's prioritised fictitious
   self-play uses against strategy cycles [R16]). Exploration: a softmax over candidates' values
   with a small temperature.
3. **Targets.** For every recorded position, the λ-return of every player's win chance, worked
   back from the actual winner (or the net-worth winner of a timed or capped game).
4. **Fit.** Cross-entropy between the softmax of the model's strengths and the target
   distribution, minibatch Adam over the last few rounds.
5. **Check.** Every few rounds the arena suite against the round's reference; the best model
   that beats it is kept.

Warm start: fit the model to the rule-based player's games first (both its outcomes and the
λ-returns of its play), then switch to self-play.

More than two players breaks the zero-sum guarantees of two-player self-play, but Pluribus showed
that self-play produces strong six-player poker in practice [R10], and Chowka's four-player TD
training worked. The risks particular to trading are collusion between copies of the same model
and a model that accepts its own kind of offer too readily; the league seats and a probing
opponent in the arena (below) are there to catch both.

## Evaluation

- **Paired games.** A seed fixes the dice and both shuffles, so every seat rotation of a match
  sees the same luck. The engine under test takes one seat, the reference the rest, and a
  sequential test stops as soon as the result is clear (Chowka's `arena.ts`).
- **A setup suite.** Classic two, four and six players; unlimited bank; a small custom bank;
  park pot; simple bankruptcy; timed 20 and 60 minutes; and two setups held out of training (an
  unusual custom bank, an unusual length). A result per setup, so a weakness in one shows.
- **Probing.** A scripted opponent that offers a long series of slightly lopsided trades; Hard
  must not lose value overall to it.
- **Game health.** Average length, the share of capped games, trades per game, bankruptcies.
- **Time.** Milliseconds per decision and per trade search, on the laptop and checked once on a
  phone.

## Milestones

1. **Headless runner, rule-based player, arena.** Synthetic clock, game caps, the setup suite,
   `npm run silk-board:arena`. Ship the rule-based player as the page's computer.
2. **Encoding and model.** Inputs, forward pass and packing, decision makers using the model,
   tests that every decision is legal and fast enough.
3. **Self-play training.** `npm run silk-board:train`, warm start, league seats, per-setup
   checks. Ship Hard when it beats the rule-based player in every setup of the suite.
4. **Trades with people.** Offer rate limits, memory of declined offers, the probing test, the
   trade sheet showing a computer's offer clearly.
5. **Outlook and polish.** Win-chance bar, Easy and Medium tuning, personalities, one profiling
   pass on a phone.

## Open questions

- How a timed game's remaining share is best estimated on the page, where the pace changes with
  speed settings and people's thinking time.
- Whether position needs a one-hot per space or whether the derived rent features carry enough.
- Whether trade candidates need more than group-completing swaps (three-way effects, buying a
  blocker to deny a group).
- Whether Easy should come from the model with noise or from a weakened rule-based player:
  whichever plays more like a casual person.

## References

- [R1] G. Tesauro, "Temporal Difference Learning and TD-Gammon", Communications of the ACM,
  1995. Afterstate values from self-play; expert features on top of raw inputs.
- [R2] R. Sutton, A. Barto, *Reinforcement Learning: An Introduction*, 2nd ed., 2018. TD(λ),
  afterstates.
- [R3] P. Bailis, A. Fachantidis, I. Vlahavas, "Learning to play Monopoly: A Reinforcement
  Learning approach", AISB 2014. Monopoly as an MDP with a compact state; Q-learning against
  fixed-policy players.
  https://www.doc.gold.ac.uk/aisb50/AISB50-S02/AISB50-S2-Bailis-paper.pdf
- [R4] T. Bonjour, M. Haliem, A. Alsalem et al., "Decision Making in Monopoly using a Hybrid
  Deep Reinforcement Learning Approach", IEEE Transactions on Emerging Topics in Computational
  Intelligence 6(6), 2022. Learned policies for frequent actions and a fixed policy for rare
  ones; the hybrid PPO agent won 91% against fixed-policy players. https://arxiv.org/abs/2103.00683
- [R5] M. Kejriwal, S. Thomas, "A Multi-Agent Simulator for Generating Novelty in Monopoly"
  (GNOME), 2021; "Generating Novelty in Open-World Multi-Agent Strategic Board Games", 2025.
  A four-player Monopoly simulator for testing agents against rule changes they did not
  expect. https://arxiv.org/abs/2507.03802
- [R6] R. Ash, R. Bishop, "Monopoly as a Markov Process", Mathematics Magazine, 1972. Landing
  odds from the board's Markov chain; some spaces are landed on far more than others.
- [R7] Later analyses of landing odds and return on investment per group, e.g. the Stanford
  MS&E 220 notes (https://web.stanford.edu/class/msande220/monopoly2.pdf) and the Society of
  Actuaries' "Actuarial Monopoly" (2012). They agree that three buildings is where returns jump,
  and differ on the best group with the rules and edition.
- [R8] H. Cuayáhuitl, S. Keizer, O. Lemon, "Strategic Dialogue Management via Deep
  Reinforcement Learning", 2015. Learned trade offers and replies in Settlers of Catan beat
  random, rule-based and supervised traders. https://arxiv.org/abs/1511.08099
- [R9] S. Keizer et al., "Evaluating Persuasion Strategies and Deep Reinforcement Learning
  methods for Negotiation Dialogue agents", EACL 2017. Learned traders raised win rates against
  people. https://aclanthology.org/E17-2077/
- [R10] N. Brown, T. Sandholm, "Superhuman AI for multiplayer poker", Science 365, 2019.
  Six-player self-play without equilibrium guarantees, judged by results.
- [R11] R. Kirk, A. Zhang, E. Grefenstette, T. Rocktäschel, "A Survey of Zero-shot
  Generalisation in Deep Reinforcement Learning", JAIR 2023. Contextual MDPs and how training
  over contexts generalises. https://arxiv.org/abs/2111.09794
- [R12] A. Hallak, D. Di Castro, S. Mannor, "Contextual Markov Decision Processes", 2015.
- [R13] J. Tobin et al., "Domain Randomization for Transferring Deep Neural Networks from
  Simulation to the Real World", IROS 2017. Training over randomised parameters instead of
  one setting.
- [R14] Open Ended Learning Team (DeepMind), "Open-Ended Learning Leads to Generally Capable
  Agents", 2021. Agents trained over generated games, conditioned on the goal, handled held-out
  games. https://arxiv.org/abs/2107.12808
- [R15] E. Perez et al., "FiLM: Visual Reasoning with a General Conditioning Layer", AAAI 2018.
  Feature-wise scale and shift from a conditioning input.
- [R16] O. Vinyals et al., "Grandmaster level in StarCraft II using multi-agent reinforcement
  learning", Nature 2019. League training with prioritised fictitious self-play and exploiters
  against strategy cycles.
- Chowka Bhara's own review: [chowka-bhara-literature.md](chowka-bhara-literature.md).

## Log

Experiments are recorded here as they run: what was tried, the numbers, what was learned.

### 1. Rules-engine speed for search

Copying a game state for every candidate action dominated the search: `cloneState` took about
980 ns against about 100 ns for `act` itself. `copyState` copies into a preallocated state
(typed arrays with `.set`, scalars assigned, the parts `act` replaces rather than edits shared):
126 ns. The smoke test checks that it matches `cloneState` and leaves the original alone.

### 2. The Medium evaluator

First version: Medium built almost nothing (one flat in 400 turns) and games between Medium
players never ended. The evaluator credited a whole group with its future three-flat rent at
the *average* gain per flat, and rent is convex (8, 74, 222, 504 on a cheap group), so the first
flat added less than the credit it used up and building always looked like a loss. Counting the
potential from each space's current rent, as a share of the remaining gain, makes a real flat
always worth more than its potential. After the fix:

| Medium against random players, 24–30 seeds per setup | Score (1.0 is an even share) |
| --- | --- |
| classic 2 / 3 / 4 / 6 players | 1.83 / 2.30 / 3.40 / 4.83 |
| unlimited, scarce bank, park pot, simple bankruptcy | 3.40 / 3.30 / 3.47 / 3.43 |
| timed 20 / 60 minutes | 2.47 / 3.40 |
| held out: odd bank, 5 players; timed 37 minutes, 3 players | 4.17 / 2.30 |

Games between Medium players last about 130 player turns (33 rounds at four players); 0.2 ms per
decision.

### 3. Network speed

About 930 inputs, about 100 on per position. Encoding the shared parts of a position once and
then each player's view: 1.8 µs per view. The first layer runs eight hidden units at a time in
local variables across every input that is on (V8 keeps them in registers), 1.5 times faster
than accumulating into an array: a four-player position judged in 11.7 µs with 64 hidden units.

### 4. A loop in a shortage auction

With a scarce bank, Hard built a flat, which started the bank's shortage auction; it then passed
in that auction (winning was worth less than losing at its own judgement), nobody else bid, the
flat stayed with the bank, and Hard built again, forever. A build that starts a shortage auction
is now judged as winning it at the opening price, and a player does not start the same shortage
auction twice in a turn. Headless games also stop a turn that passes 2,000 actions and report it,
so a loop shows up in a training log instead of hanging the run.

### 5. A network learned from scratch plateaus at Medium

Setup: a network with its own judgement (no link to the evaluator), 30 warm-up rounds fitted to
Medium's judgement, then TD(λ = 0.8) self-play, 240 games a round across sampled setups, a
quarter of games with one Medium seat.

| Round | Check against Medium (1.0 is level) |
| --- | --- |
| 10, 20, 30 (warm-up) | 0.74, 0.79, 0.76 |
| 40, 50, 60, 70 (self-play) | 0.99, 0.88, 0.81, 0.92 |
| 80, 90 (rate 0.0003, half the games with a Medium seat) | 0.93 ± 0.12, 0.94 ± 0.13 |

Games also grew longer (150 player turns in warm-up, up to 236 in self-play) with more games
reaching the turn cap. Two causes fit: the decision layer tries dozens of positions that never
occur in play (a bid at every price, every mortgage, every trade), the network is never
corrected on them, and choosing the best-rated one picks its overestimates (the maximisation
bias of value-based search, Thrun and Schwartz 1993); and the network could not see what Medium
values most (groups one short of whole, the gain still to come from building).

### 6. A correction on top of Medium

The network's output is now added to Medium's own judgement of each player (its softmax logit),
with the output layer starting at zero and an L2 penalty on the correction; Medium's parts and
judgement are inputs too. A new network gives exactly Medium's chances, so no warm-up is needed,
and the penalty keeps the network near Medium where it has little data. This is residual
learning on top of a hand-made controller (Johannink et al. 2018, Silver et al. 2018). Games
stopped at the turn cap now share the outcome by a softmax over net worth instead of giving it
all to the richest player. Rounds are pipelined (the workers play the next round while the main
thread fits the last), which halves the time per round.

| Round | Check against Medium |
| --- | --- |
| 2 | 1.29 ± 0.17 |
| 4 | 1.35 ± 0.19 |
| 10, 20, 30 | 1.40 ± 0.14, 1.42 ± 0.14, 1.49 ± 0.14 (144 seeds each) |

### 7. Shortlisting options for speed

Hard spent most of its time rating every build, sale, mortgage and redemption, and searching
offers at many prices, with the network (about 1 s per self-play game against 0.06 s for
Medium). Medium's evaluator (about 1 µs a position) can shortlist options for the network
(about 14 µs). With the round-30 network against Medium on four setups (classic 3 and 4
players, scarce bank, timed 20 minutes), 30–45 seeds each:

| Hard variant | Against Medium |
| --- | --- |
| Network rates every option | 1.35 ± 0.15 |
| Shortlist of 5 owner actions; offers searched with Medium, confirmed by the network | 0.81 ± 0.11 |
| Shortlist of 12; offers searched with Medium | 0.75 ± 0.11 |
| Shortlist of 5 owner actions; offers searched with the network | 1.44 ± 0.16 |

Most of the network's edge over Medium is in which trades it offers: an offer search run by
Medium's evaluator finds Medium's trades, and confirming them with the network only filters
them. Hard shortlists owner actions and searches offers with the network: 0.18 s per classic
four-player game, 5.5 times faster than rating everything, and as strong.

### 8. Training throughput

Fitting moved from the main thread into every worker at once, on shared weights and shared Adam
moments without locks ("Hogwild"), each worker fitting the positions it played: about 1 s a
round instead of about 10. Games go to whichever worker is free, two at a time. A round of 240
games across sampled setups now takes 7–11 s, almost all of it play (about 0.35 s per sampled
game per thread; sampled setups run longer than classic ones).

### 9. Overnight run: a peak, then drift

Continuing from round 39 (rate 0.001, a Medium seat in a quarter of the games), checks against
Medium every 20 rounds, 144 seeds each:

| Round | 40 | 60 | 80 | 100 | 120 | 140 | 160 | 180 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Score | 1.58 | 1.51 | 1.46 | **1.60** | 1.47 | 1.48 | 1.41 | 1.30 |

(± 0.13–0.15 each.) After round 100 the network drifted: it kept improving against copies of
itself while losing ground against Medium. The round-100 network ships. Training resumed from it
(`--from`) with rate 0.0003 and a Medium seat in half of the games, so the network meets a style
other than its own more often.

### 10. A lower rate holds, then plateaus

From the round-100 network, rate 0.0003, a Medium seat in half of the games, checks every 20
rounds (144 seeds):

| Round | 200 | 220 | 240 | 260 | 280 | 300 | 320 | 340 | 360 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Score | 1.60 | 1.62 | 1.56 | **1.65** | 1.64 | 1.53 | 1.56 | 1.63 | 1.51 |

No drift this time, but no gain after round 260 either. The round-260 network ships. Next: the
network may be too small for every setup at once (64 hidden units), so it was widened to 128
without changing what it computes (old units copied, new ones with zero output weights), and
training continued from it with checks on 48 seeds per setup (about ±0.10).

The best of many noisy checks overstates the network it picks. Re-measured in the arena on fresh
seeds (32–48 per setup), the round-260 network scores 1.45 ± 0.12 against Medium, not 1.65:
classic 4 / 2 / 3 players 1.53 / 1.63 / 1.38, scarce bank 1.69, timed 20 minutes 1.23,
held-out odd bank with 5 players 1.34. The widened network's first 48-seed check (round 380)
was 1.47 ± 0.10, level with it. Training continues with the bar for writing a new network
reset to the honest figure (`--best=1.45`); a network that beats it is re-measured in the arena
before it ships.

### 11. The wider network, and two-step plans (no gain from either)

The widened network's 48-seed checks from round 380 to 440: 1.47, 1.47, 1.40, 1.37 (± 0.10),
level with or below the round-260 network's honest 1.45. Doubling the hidden layer did not lift
the plateau.

A one-step search never mortgages a lone property to pay for a flat on a whole group, since the
mortgage alone loses rent. Two-step plans (mortgage, then build, judged together) made no
difference, 48 seeds per setup on the six check setups: Hard with plans 1.45 ± 0.12 against
Medium (the same as without), and Medium with plans against plain Medium 1.01 ± 0.05. They
were removed.

Allowing one offer per partner per turn, instead of one offer a turn, made no difference either:
1.42 ± 0.11 against Medium on the same seeds (1.45 with one). Reverted.

### 12. League training

Self-play against copies of itself and Medium had plateaued around 1.45. League seats (as in
AlphaStar's league) add frozen earlier networks as opponents: a pool seeded with the round-100
and round-260 networks plus a snapshot every 25 rounds (the last eight kept), one league seat in
half of the games, a Medium seat in 30%, rate 0.0003, starting from the round-260 network.

| Round | 480 | 500 |
| --- | --- | --- |
| Check against Medium (288 seeds) | 1.61 ± 0.10 | 1.57 ± 0.10 |

Re-measured in the arena on fresh seeds, the round-480 network scores 1.53 ± 0.11 against
Medium (classic 4 / 2 / 3 players 1.72 / 1.50 / 1.31, scarce bank 1.63, timed 20 minutes 1.34,
held-out odd bank 1.69), and head-to-head, one seat against the round-260 network in every other
seat, 1.27 ± 0.11 (scarce bank 1.69, classic 4 and 2 players 1.38 each; the other three level
or better within noise). It ships.

The first league run drifted after round 480 (checks 1.57, 1.56, 1.59, 1.53, 1.50, 1.50, 1.46
by round 620) as snapshots of the drifting network filled the pool. A second run started from
the round-480 network with rate 0.0001 and a pool of the three proven networks (rounds 100, 260
and 480): checks 1.51 and 1.60 at rounds 640 and 660. Head-to-head against round 480, the
round-660 network scores 1.23 ± 0.11 (classic 4 players 1.41, scarce bank 1.34, held-out odd
bank 1.42; the rest level or better within noise). It ships.

Round 700 (check 1.63 ± 0.10) against round 660, head-to-head: 1.23 ± 0.10 (scarce bank 1.75,
timed 20 minutes 1.44, held-out odd bank 1.27; classic 2–4 players level within noise). It
ships. Each shipped network so far has beaten the previous one head-to-head: round 260 over
round 100, league round 480 over round 260 (1.27), round 660 over 480 (1.23), round 700 over 660
(1.23).

After round 700 the second league run held steady without further gains (checks 1.49–1.62,
rounds 720–900). A third run starts from the round-700 network with a pool of only the shipped
networks (rounds 100, 260, 480, 660, 700) and no automatic snapshots, so the pool holds only
networks that were proven better, never a drifting one.

The third run's round-960 network (check 1.62 ± 0.09) against round 700, head-to-head:
1.22 ± 0.09 (classic 4 and 3 players 1.41 and 1.23, scarce bank 1.33; classic 2 players, timed
20 minutes and the held-out odd bank level or better within noise). It ships, and joins the
pool of shipped networks.

Round 1040 (check 1.62 ± 0.09) against round 960, head-to-head: 1.03 ± 0.09, level in every
setup. Not shipped: a high check alone is noise until a head-to-head confirms it.

Round 1100 (check 1.64 ± 0.10) against round 960, head-to-head: 1.16 ± 0.10 over the six check
setups, but mixed: three players 1.29, scarce bank 1.31, held-out odd bank with five players
1.56, timed 20 minutes 1.13, while two players came out 0.90 ± 0.15. On 96 fresh seeds of the
classic setups: four players 1.27 ± 0.24, two players 0.88 ± 0.12. Stronger in games of three
or more and weaker one-on-one, a trade rather than a clear gain, so round 960 stays shipped;
the round-1100 network is kept for comparison.

### 13. Later league networks trade one-on-one strength for larger games

The run's weights at round 1421 against round 960, head-to-head: 1.15 ± 0.10 over the six check
setups (four players 1.41, scarce bank 1.33, held-out odd bank 1.28), but on 96 fresh seeds two
players 0.81 ± 0.16, the same pattern as round 1100. Two-player games are about 16% of the
sampled setups, and between two strong networks they often reach the turn cap (a quarter of
them, at about 450 turns), so the network learns little about playing one-on-one. Training
continues from the round-1421 weights with two players at about 30% of the setups
(`--players=4.5:3:4:2:1.5`); candidates are now exported and judged head-to-head, two-player
games included, rather than written by the check.

After about 100 rounds with more two-player games, the round-1542 weights against round 960,
head-to-head: two players on the same 96 fresh seeds 1.04 ± 0.13 (round 1421 had 0.81), and
over the six check setups 1.31 ± 0.12 (four players 1.56, scarce bank 1.53, timed 20 minutes
1.27, held-out odd bank 1.81, two players 1.08; three players 0.94 ± 0.26, level within noise).
Stronger in larger games without losing one-on-one: it ships.

Continuing with round 1542 in the pool. Round 1661 against round 1542: 1.01 ± 0.09 over the six
setups and 1.00 ± 0.12 for two players, level. Round 1802 against round 1542: 1.21 ± 0.11 over
the six setups (four players 1.31, scarce bank 1.53, held-out odd bank 1.47), two players on 96
fresh seeds 1.16 ± 0.14, and three players, which came out 0.81 in the six-setup run, 1.08 ±
0.15 on 96 fresh seeds (held-out timed three players 0.99 ± 0.15). Better overall and one-on-one,
level with three: it ships.

## Where training stands

Training stopped at round 1868. The shipped network (`src/games/silk-board/data/net.json`) is
round 1802. Every network that won its head-to-head on the way is kept in
`src/games/silk-board/data/league/` (rounds 260, 480, 660, 700, 960, 1542 and 1802). They form
the league pool, and the page never loads them. Training continues from the shipped network
with:

```sh
npm run silk-board:train -- --from=src/games/silk-board/data/league/round-1802.json --best=99 \
  --players=4.5:3:4:2:1.5 --rate=0.0001 --league=0.3 --pool=0.5 --snapshot-every=1000000 \
  --pool-files=$(ls src/games/silk-board/data/league/*.json | paste -sd,) \
  --rounds=6000 --games=240 --keep=0.1 --check-every=20 --check-seeds=48
```

A candidate ships only after it beats the shipped network head-to-head over the six check setups
(`npm run silk-board:arena -- --a=net:<candidate> --b=net:src/games/silk-board/data/net.json
--seeds=48 --only=classic-4,classic-2,classic-3,scarce-4,timed-20,odd-bank-5`) and no player
count comes out worse on 96 fresh seeds.
