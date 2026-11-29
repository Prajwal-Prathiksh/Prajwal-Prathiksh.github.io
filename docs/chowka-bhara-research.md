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
| 4 | Low-noise arena (same dice, rotated seats, luck correction, SPRT) | Can we see 1–2% gains? | next |
| 5 | Afterstate engine with Hard's evaluator (worktree) | No worse than Hard, at least 5× faster? | planned |
| 6 | Distil Hard into the network | Parity with Hard? | planned |
| 7 | On-policy afterstate TD (λ 0 / 0.5 / 0.7), then expected targets | +2% over Hard? | planned |
| 8 | Selective one-move lookahead (top 3–5) | Gain within 50 ms? | planned |
| 9 | Deals: sanctions + value-based acceptance, mixed-population tuning | Robust, unexploitable? | planned |
| 10 | 7×7 and 2-player networks | Same gains? | planned |
