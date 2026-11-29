# Chowka Bhara AI: research log

A running record of what we tried for the Chowka Bhara computers, what
happened, and what we plan to try next. The design as built is in
[chowka-bhara-ai.md](chowka-bhara-ai.md).

Every strength result is a four-player arena placement score: 1 for first,
2/3 second, 1/3 third, 0 last, averaged over games where the bot being tested
takes one seat (rotating) and the reference bot the other three. **An even
share is 50%.** Margins are 95% intervals. Unless noted, games are 5×5,
every pawn starting at home, search budget 32 nodes per decision.

## Baseline: the Hard computer

- Within-turn expectimax search (throws are chance nodes, held values can be
  spent in any order), iterative deepening under a node budget, and at the
  end of the turn a one-move look at the next player's best reply.
- Leaf: a linear evaluator over 26 hand-made features (progress, pawns home,
  waiting, inner ring open, safety, gate congestion, pairs, finishing chance,
  mobility, capture chance, exposure, and turn features for held throws).
- Its weights were tuned by an evolution strategy: each generation 16
  candidates play 16 games each and the best is kept if it wins a 96-game
  holdout. Retrained this morning: the new 5×5 weights won 36/96 holdout
  games against the old (even share 24).
- Sanity check of the arena: Hard against itself, **50.0% ± 6.7** (120 games).

## 1. Value network trained on finishing orders (failed)

**Idea.** One network judges everything: move choice, deals, win outlook.
Per player ~47 features (the evaluator's 26, win-model extras, social and
setup features) → one hidden layer → a strength; Plackett-Luce turns the
strengths into a probability for every finishing order. Trained by
maximising the likelihood of real finishing orders from self-play.

**Results.**

| Version | vs Hard |
| --- | --- |
| Self-play by a 1-ply network bot, 10 generations | 33–47% (best 47.3% ± 3.9) |
| Same, plus the Hard search's look at the next player's reply | 40.8% ± 6.6 |
| Outlook (first-place log loss, 4-player home games) | 1.054–1.070 vs old win model 1.064–1.072: slightly better |

**Learning.** A network fitted to *outcomes* learns the big signals (who is
ahead) but not the small differences between candidate moves that decide
games: with dice, those differences are a tiny fraction of outcome variance.
It is a decent win predictor and a poor move judge. The training data also
came from a different (weaker) policy than the one being judged.

## 2. Seed the network with Hard's weights, fine-tune on outcomes (failed)

**Idea.** Add a linear skip path to the network and initialise it with the
Hard evaluator's weights (hidden layer silent), so the untrained network
plays exactly like Hard; then fine-tune on finishing orders from *strong*
games (every seat searching like Hard).

**Results.** Untrained seed: **49.4% ± 6.5**, as intended. After
fine-tuning: **45.8% ± 4.8**, then **47.1% ± 4.7**, worse than the seed.

**Learning.** Confirms 1: outcome-likelihood training moves the weights
away from good move choice, even from a strong start.

## 3. Evolution strategies on the seeded network (failed to beat Hard)

**Idea.** Tune for winning directly, like Hard's own training but more
carefully. Mirrored pairs of nudged weights (linear path and hidden-layer
output) play the same seeded games against the current network, so dice luck
cancels within a pair; the weights step along the average of the
better-placed nudges (NES-style). 6 pairs × 96 games per generation at
search budget 8; every 4 generations a check against Hard at budget 32.

**Results so far.**

| Generation | vs Hard |
| --- | --- |
| 4 | 50.4% ± 3.8 |
| 8 | 51.1% ± 3.8 |
| 12 | 50.2% ± 3.9 |
| 16 | 50.1% ± 3.8 |
| 20 | 51.7% ± 3.8 (best) |
| 24 | 50.1% ± 3.9 |

24 generations (about 28,000 tuning games, 15 minutes) never moved clearly
above Hard. Within a generation, mirrored pairs differ by 3–8 points on the
same dice, so each comparison carries some signal, but the steps did not
add up. The outlook was also worse after tuning (first-place loss 1.185 vs
the win model's 1.141), as expected: tuning for wins ignores calibration.

**Learning.** Hard's evaluator is near a local optimum for this feature set
and search; nudging ~70 weights by playing games is too noisy and too slow
to find gains of a point or two. Bigger gains need a different design, not
more tuning of this one.

## Speed work (done)

Profiled the training games and the bots; the cost was hand-made features
that generate every player's moves for every throw at every searched node.

| Change | 8 arena games |
| --- | --- |
| Start | 15.1 s |
| "Best option" feature measures moves instead of scoring their positions | 7.8 s |
| Opponent-reply step judges only hitting replies in full | 3.8 s |
| Network compiled once per model, number keys for move dedupe | 3.4 s |
| No temporary lists in move checks | 3.2 s |
| Bitmask occupancy (one 32-bit mask per square) and lookup tables | 2.5 s |
| Allocation-free move counts and victim scans in features | 2.0 s |
| Same in the win features | 1.9 s |
| Rational approximation of tanh | 1.6 s |
| Cached throw odds, faster board copy | 1.5 s |

About **10× overall**, and the browser bots share it. An equivalence
harness (old engine snapshot vs new on ~97,000 checks: legal moves, hits,
every feature set, evaluator scores, Hard decisions) confirmed identical
results after each step. Earlier: fitting the network on all cores with
shared memory and Atomics (about 7×), arena early stopping (up to 3×).

Training per generation went from 356 s to about 35 s.

**Learning.** JavaScript has no NumPy, but V8 is fastest with typed arrays,
plain loops, objects of a fixed shape and few short-lived allocations; most
of the gain came from moving the hot paths onto those.

## Other learnings

- **A subtle bundling bug.** The trainer called `main()` before a module
  constant further down was defined; esbuild turns top-level `const` into
  `var`, so the seed weights silently became NaN. Fixed by putting the entry
  point last and making fitting stop with an error on a non-finite loss.
- **Checkpointing.** Every stage (self-play shards, fitted network, each
  arena round, each tuning generation) is saved atomically, keyed by a
  fingerprint of the settings, so a stopped run resumes where it was.
- **Deals.** Rules-of-thumb computers make about 10 truces per 5×5 game
  and 23 per 7×7 game, three-player truces happen, and peace deals are rare
  (5 in 20 games on 5×5).

## Next: a from-scratch design (proposed)

Built in a separate git worktree and compared against the best current bot
in the same arena before anything replaces it.

1. **Afterstates.** Judge only end-of-turn positions. A turn (throws, held
   values, moves) is a small single-player problem with chance: solve it
   exactly by enumerating reachable end-of-turn positions and their odds,
   instead of a budgeted search.
2. **TD(λ) self-play.** The network learns from the value of the next
   end-of-turn position it actually reaches, under its own move choices:
   the targets match the decisions it makes, and bootstrapping removes most
   of the dice noise that defeated outcome training.
3. **Raw-ish inputs.** Pawn squares relative to each seat, pairs, hit flags,
   held throws, deals and grudges, plus a few bitmask-cheap features; no
   move generation per evaluation. One small matrix multiply per position.
4. **Compact state and batching.** Typed-array states with numeric hashes;
   all end-of-turn options of a turn judged in one batch.

Expected: Hard decisions in a few milliseconds, training throughput around
100 games/s, and, judging by backgammon, a clearly stronger bot.

## 4. A low-noise arena (done)

`npm run chowka:arena -- --a=<engine> --b=<engine>` (`src/games/chowka-bhara/tools/arena.ts`).
Each dice seed is played four times with A in a different seat, B in the
other three; A's placement is corrected for luck (at every throw, the value
after that throw minus the value of an average throw, judged by the value
network) and the per-seed means feed an SPRT (even share against +2 points).
Engines are listed in the script; `name@budget` sets a search budget.

| Match (5×5) | Games | Raw | Luck-corrected | ms/decision |
| --- | --- | --- | --- | --- |
| Hard vs Hard | 120 | 50.0% ± 0.0 | 50.0% ± 0.0 | 2.1 |
| Hard@32 vs Hard@8 | 600 | 49.5% ± 3.1 | 48.9% ± 2.7 | 2.0 / 0.9 |
| Hard@8 vs Hard@2 | 600 | 49.3% ± 3.3 | 50.6% ± 2.8 | 0.9 / 0.5 |
| Exact turn planner (Hard leaves) vs Hard@32 | 600 | 48.6% ± 3.0 | 48.3% ± 2.6 | 15.0 / 1.9 |

**Learnings.**
- Identical engines give exactly 50% on rotated seats: the rotation is fair.
- The luck correction cut variance only 1.3–1.4×, far from poker's 10×. The
  value estimate (the ES-tuned network) is rough; a better network should
  sharpen it.
- **Search depth adds almost nothing**: Hard at budget 32, 8 and 2 are level.
  Hard's strength is in its evaluator, so that is where to invest.
- **Exact turn planning adds no strength** with Hard's evaluator and is 7.5×
  slower, because it scores many more end-of-turn positions and Hard's leaf
  (with its look at the next player's reply) is expensive. The planner
  (`src/games/chowka-bhara/plan.ts`: throw while owed, then every spending
  order, with bonus throws from hits as chance nodes) is only worth it with
  a cheap evaluator.

## 5. Raw-input network trained by TD self-play (first to beat Hard)

Following the literature (TD-Gammon, PureTD, 2048) and step 4's lesson that
the evaluator decides strength:

- **Network** (`src/games/chowka-bhara/net.ts`). Judges end-of-turn positions
  from one player's view: the board turned so their home is at the bottom,
  players in turn order from them; per square and player, on/off inputs for
  one pawn, two or more, a committed pair; a few numbers per player
  (waiting, home, hit, finished, progress, inner ring); who moves next;
  deals and grudges with each player; the setup. 359 inputs on 5×5, about
  80 on at once, so the first layer only sums those columns (no move
  generation). 64 ReLU hidden units, a sigmoid output: expected placing.
- **Player** (`netEngine`). Throw while owed, then the exact turn planner
  with the network judging end-of-turn positions.
- **Training** (`src/games/chowka-bhara/tools/train.ts`, `npm run chowka:train`). Rounds of 240
  self-play games (3% random first moves); each game's end-of-turn positions
  get TD(λ = 0.7) targets from every player's view, computed back from the
  real placings; one Adam epoch over the last 3 rounds; a check against
  Hard@8 every 10 rounds (60 seeds × 4 rotated seats). Starts from random
  weights. Checkpointed every round.
- **Speed.** A self-play game with an untrained network takes about 0.9 s on
  one core (numeric position hashes in the planner and reused encode buffers
  halved it from 1.8 s).

### Results

**From random weights**, TD barely learned: 6.0% ± 1.9 against Hard@8 at
round 10, 7.8% ± 2.5 at round 20 (about 9,600 games). For reference, random
legal moves score 2.8% and "go furthest, hit first" 33.3%. The value did
correlate with final placing (0.36) and picked the eventual winner 36% of the
time (chance 25%), so it was learning, just far too slowly: with ~100 turns a
game and λ = 0.7, the final result's signal fades within a few turns.

**Speed fix.** The planner expanded up to 3 nested bonus throws after hits:
232 end-of-turn positions per decision, 2 s a game. One level is 10 positions,
0.05 s a game (40×), and barely changes decisions. Rounds of 480 games now
take about 5 seconds.

**Distillation, then TD.** First fit the network to Hard's evaluator score
(squashed by a sigmoid, temperature 60) on every player's view of positions
from 3,000 Hard-vs-Hard games (1.3M samples, 8 epochs, 159 s), then continue
with TD self-play:

| Stage | vs Hard@8 (240 games) |
| --- | --- |
| Distilled, before TD | 41.1% ± 4.6 |
| TD round 10 (4,800 games) | 57.8% ± 4.2 |
| Rounds 20–130 | 54.4–62.1% |
| TD round 140 (67,000 games) | **66.1% ± 3.7** (best, saved) |
| Rounds 150–200 | 58.3–64.9% |

The whole 200-round run took about 20 minutes after distillation (each
round: about 3.5 s of self-play, 2 s of fitting, ~700,000 samples in the
window). The checks hover around 60–65% after round 40; their ±4 margins
make the differences between rounds mostly noise.

**Full arena against Hard as the browser runs it** (budget 96, rotated
seats, same dice, luck correction):

| Match | Games | Raw | Luck-corrected | ms per decision |
| --- | --- | --- | --- | --- |
| Network (1 seat) vs Hard@96 (3 seats) | 1,200 | 63.6% ± 2.0 | **64.0% ± 2.0** | 0.06 vs 4.3 |
| Hard@96 (1 seat) vs network (3 seats) | 600 | 42.1% ± 3.0 | **41.0% ± 3.0** | 4.9 vs 0.05 |

SPRT already called the first match after 30 seeds. Both directions agree:
the network is clearly stronger than Hard and about **70× faster** per
decision.

**Learnings.**
- Raw inputs plus a cheap network can carry most of Hard's judgement (41%)
  after a few minutes of copying it.
- TD on top of that start improves on Hard quickly; from scratch it would
  need far more games than we can spend. This matches the literature's
  advice to start from an expert.
- Hard's deeper browser search (budget 96 vs 8) does not close the gap,
  consistent with step 4: search depth adds little in this game.
- The luck correction no longer helps (1.0×): its value estimate is the old
  network, which judges these games poorly. The new network could replace it.
- Next: 7×7 with the same recipe, then make the network the only engine.

## 6. Shipping it: one engine

The network became the only engine: Easy and Hard, deals, and the win
outlook. The old evaluator, win model, value model, their trainers and the
rules-of-thumb deal logic were deleted.

**Final networks.** 5×5: round 140 of the run above. 7×7: the same recipe
(fit to Hard's scores from 3,000 games, then 200 rounds of TD self-play);
fitting alone already matched Hard (51.4%), and the best check was **79.6% ±
3.6** against Hard@8 at round 150.

**As shipped, against the old Hard as the browser ran it** (budget 96; deal
side of hits and value-based deals on):

| Board | Games | New Hard | ms per decision (new / old) |
| --- | --- | --- | --- |
| 5×5 | 1,200 | **57.1% ± 2.1** | 0.04 / 3.6 |
| 7×7 | 240 | **80.0% ± 3.6** | 0.05 / 10.7 |

On 5×5 this is below the plain network's 64.0% from section 5. Turning deals
off (56.9% ± 2.9) or the deal side of hits off as well (57.7% ± 2.7) did not
bring it back, so the gap is something else in the shipped player; not
pursued, since it is clearly ahead either way.

**Deals.** The network values almost every truce near zero (median gain
0.0000, 90th percentile 0.005 in expected placing). At a margin of 0.01 the
computers made 0.6 deals a game, so the margin is 0.002: about 7 a game,
close to the 10 the rules of thumb made.

**Easy** adds Gaussian noise to each option's value. Noise 0.04 lost even to
"go furthest, hit first" (17.8%); 0.015 drew with it (48.3%); **0.008** beats
it (60.8% ± 4.1) and loses to Hard (37.8% ± 5.2).

**Smaller files.** First-layer weights as 16-bit integers with a scale per
input: 1.6 MB of JSON became 183 KB, with the same move in 99.98% of
decisions. 8 bits (55 KB) changed 2–4% of moves and moved values by up to
0.013, more than deal decisions can tolerate.

## Literature review

Done: [chowka-bhara-literature.md](chowka-bhara-literature.md). In short:
- **Why we stalled.** Our networks learned from a different bot's games (off-policy), from noisy final outcomes, and for calibration rather than move ranking. ES stalls beyond a few dozen weights. All are known failure modes.
- **What works in dice games.** On-policy afterstate TD self-play: TD-Gammon, PureTD (2026), 2048. Use expected targets over every throw once training plateaus, and a shallow lookahead over the top few options.
- **Speed.** An exact turn search scoring each end-of-turn position once, an incremental first layer, and batched evaluation.
- **Testing.** Same dice with rotated seats, a luck correction, and SPRT early stopping, so 1–2% gains become visible.
- **Deals.** Sanctions for broken promises (Diplomacy research); tune the few deal parameters against a mixed population, not self-play alone.
- **GPU/NPU.** The NPU cannot train. The Arc GPU would help only with a GPU-vectorised simulator, so the simulator stays in Node; fitting could move to Python later if it ever dominates.

## Experiment queue

| # | Experiment | Decides | Status |
| --- | --- | --- | --- |
| 3 | ES on the seeded network | Does direct tuning beat Hard? | done: level (best 51.7% ± 3.8) |
| 4 | Low-noise arena (same dice, rotated seats, luck correction, SPRT) | Can we see 1–2% gains? | done: fair, 1.3–1.4× less variance |
| 5 | Afterstate engine with Hard's evaluator (worktree) | No worse than Hard, at least 5× faster? | done: level, but 7.5× slower with Hard's leaf |
| 6 | Distil Hard into the network | Parity with Hard? | done: 41.1%, a good start for TD |
| 7 | On-policy afterstate TD (λ 0.7) | +2% over Hard? | done: shipped 57% (5×5) and 80% (7×7) vs Hard@96 |
| 8 | Selective one-move lookahead (top 3–5) | Gain within 50 ms? | planned |
| 9 | Deals: sanctions + value-based acceptance, mixed-population tuning | Robust, unexploitable? | value-based deals shipped; sanctions and tuning planned |
| 10 | 7×7 and 2-player networks | Same gains? | 7×7 done (80%); 2-player games are in training but not measured |
