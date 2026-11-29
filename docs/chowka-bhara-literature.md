# Chowka Bhara AI: literature review

A review of work on dice games, race games, multi-player search and
deal-making, done to choose the next design for the Chowka Bhara computers.
Citations are listed at the end as [Rn]. "(unverified)" marks claims not
checked in the primary text; "(est.)" marks our own estimates. The running
record of our experiments is in [chowka-bhara-research.md](chowka-bhara-research.md).

## Ranked ideas

| # | Idea | Strength | Speed | Cost | Risk |
| --- | --- | --- | --- | --- | --- |
| 1 | **Afterstates plus an exact, memoised turn search.** Plan the whole turn (throws, bonus throws, spending order); score only end-of-turn positions, in one batch. | Medium alone; the base for #2 | Very large: features and network run once per distinct end-of-turn position. 2048 and backgammon engines reach 10⁴–10⁵ decisions/s this way [R9][R24]. | Medium | A hit mid-turn gives a bonus throw, so chance re-enters inside the turn: memoise on (board, held throws). |
| 2 | **On-policy afterstate TD self-play**, using the exact decision procedure the game uses. Sampled one-step targets first, then exact expected targets (averaged over every throw) after a plateau. Per-player (vector) outputs. | Highest: every strong dice-game evaluator came from self-play TD (TD-Gammon [R1][R2], PureTD [R24], 2048 [R8][R9]). In Ludo, TD and Q-learning narrowly beat a strong rule-based expert [R4]. | Neutral | Medium | More than two players lacks clean theory; vector values with max^n handle it [R21][R37]. |
| 3 | **Start from Hard**: distil Hard's evaluator into the network, then TD. Keep a few cheap hand features as inputs. | Medium–high: TD-Gammon gained clearly from adding expert features to raw inputs [R1] | Small cost | Low | Distillation only reaches Hard; gains must come from TD. |
| 4 | **Low-noise arena**: same dice with seats rotated, a luck correction at every throw (control variate), and sequential testing (SPRT) to stop early. | Makes 1–2% gains visible (now hidden by ±3.8) | Arena 2–10× cheaper (est.); luck correction cut variance over 10× in poker [R31][R32]; paired games are the basis of Stockfish's Fishtest [R30] | **Low. Do first.** | Needs a deterministic engine. |
| 5 | **Selective one-move lookahead**: keep the top 3–5 end-of-turn positions and average over the next player's throws, with that player answering greedily. | Clear in backgammon: TD-Gammon 2.0 went to 2-ply [R2]; PureTD's error rate halved from 0-ply to 1-ply [R24]; GNU Backgammon's move filters [R10][R11] | Costs k × throw outcomes | Low | Diminishing returns once the evaluator is good [R13]. |
| 6 | **Incremental first layer (NNUE-style)**, quantised weights, typed arrays | None | 2–5× on network cost (est.) [R26][R27] | Low–medium | Only worth it if the network dominates the profile. |
| 7 | **Deals: sanctions for broken promises, plus a few deal parameters tuned against a mixed population** (honest, always-defect, sanctioning and current bots) | Robust, hard-to-exploit deal behaviour [R33][R35] | Negligible | Low–medium | Self-play alone drifts to collusion or no alliances [R35]. |
| 8 | **n-tuple lookup tables** instead of a network | Uncertain here; excellent on 2048, Othello, Connect-4 [R8][R9][R18][R19] | Fastest possible inference | Medium | Table size on phones, generalisation across 4 players. Only if #2 is too slow. |

Not recommended now:
- **AlphaZero-style expert iteration or Stochastic MuZero** [R25][R28][R29]: compute-hungry, and aimed at large action spaces. Value-only TD has been enough for race-type dice games [R1][R24].
- **More evolution-strategy tuning of many weights**: TD clearly beats ES and hill-climbing beyond a few dozen parameters [R5][R20]. Our level-with-Hard result fits this.

## Why our attempts stalled

The literature points to known failure modes:
- **Wrong policy.** The networks learned from games played by a different, weaker bot (off-policy data). TD-Gammon and PureTD learn from their own improving play [R1][R24].
- **Noisy targets.** Final outcomes carry all the dice noise. Bootstrapped targets, and especially expected targets averaged over every throw, remove most of it [R24].
- **Wrong objective.** We optimised calibration, but move choice only needs the right *ranking* among sibling end-of-turn positions. TD-Gammon's absolute estimates were often off by 0.1 while its rankings were accurate [R1].
- **ES at this scale.** ES stalls beyond a few dozen weights [R5][R20].

## Findings by topic

### Backgammon: TD-Gammon, GNU Backgammon, PureTD

- **Afterstates.** TD-Gammon scores every legal result of the roll and picks the best expected one [R1]. That is our end-of-turn position.
- **Encoding.** 198 inputs: for each point and side, a thermometer (unary) count of checkers, plus bar and borne-off units [R2][R3]. Raw inputs alone were roughly level with Neurogammon; adding its hand features "greatly surpassed" it [R1].
- **Sizes and number of games** [R2]: 40 hidden units and 0.2M games at 1-ply; 80 units and 0.8–1.5M games at 2-ply; 160 units and over 6M games at 3-ply. Lookahead and size each added strength.
- **λ.** Small λ performed about equally and large λ degraded play. TD-Gammon used λ = 0 from 1992 [R2] (unverified); early versions are quoted at 0.7 [R3].
- **GNU Backgammon** [R10][R11][R12]:
  - Separate race, contact and crashed networks.
  - Later networks were trained on rollout-labelled position databases.
  - A 5-unit pruning network filters candidate moves.
  - Move filters: evaluate everything at 0-ply, re-evaluate the best few deeper.
- **Search.** A strong evaluator needs little depth. Star2 pruning lets backgammon programs reach depth 5 instead of 3 [R13].
- **PureTD (2026), the closest recent analogue** [R24]:
  - Pure self-play MLP with ReLU, about 563k parameters, thermometer inputs.
  - No TD(λ): sampled one-roll backups first, then exact backups over all 21 rolls after a plateau. Sampled backups are 2–5.5× cheaper per game.
  - Rounds of 1,000 self-play games, then one epoch of Adam. No explicit exploration was needed.
  - The network was grown progressively, from [80] to [512, 512, 256, 256].
  - About 120–250M games, roughly 70 hours on a workstation with a consumer GPU.
  - Error rate 0.80 at 0-ply, 0.40 at 1-ply and 0.29 at 2-ply, against GNU Backgammon's 2.21, 1.25 and 0.51 (lower is better). Strength kept rising through long plateaus.

### Ludo, Pachisi, Parcheesi

- **Ludo.** TD(λ) and Q-learning players beat an enhanced rule-based expert only narrowly [R4] (full text unverified). A good heuristic expert is hard to beat with small networks and short training, which matches our experience.
- **Pachisi and Parcheesi.** TD networks were applied to them, comparing unary encodings with derived features [R15][R16] (unverified).
- **Royal Game of Ur.** Monte Carlo, Q-learning and Expected SARSA all worked; Expected SARSA learned fastest [R40].
- **Overall.** Published Ludo AI is weak next to backgammon's, so backgammon is the template to follow.

### n-tuple networks

- **What they are.** The value is a sum of table entries indexed by the contents of small groups of cells. Inference is a few array lookups.
- **Othello.** About 15k weights learned strong play in hundreds to about 1,250 games [R18]. TD learns far faster than coevolution [R20].
- **2048.** Afterstate TD(λ = 0.5) with adaptive step sizes [R9].
  - Speed: 258k moves/s at 1-ply, 20.5k at 2-ply.
  - Score: 324k at 1-ply, 457k at 2-ply, 512k at 3-ply. Shallow lookahead on a cheap learned evaluator pays well.
- **Any number of players.** Konen and Bagheri give TD n-tuple variants for any number of players [R21].
- **Fit for this game.** A secondary option. Plausible tuples are one player's pawns along their track, or pairs of (own pawn cell, nearest opponent cell). Size on phones is the risk.

### Fast inference in JavaScript

- **NNUE.** Update the first layer incrementally: add or subtract the weight columns of the features that changed [R26][R27].
  - Every end-of-turn position of a turn shares the starting position, so compute the root once.
  - Each option then costs O(changes × hidden) instead of O(inputs × hidden).
- **Practical choices.** Float32 or int16 weights, ReLU or clipped ReLU instead of tanh, one batch for all of a turn's options, and WASM SIMD only if needed.

### Search with more than two players

- **Max^n** (each player maximises their own value) prunes poorly [R22].
- **Paranoid** (everyone else is against you) prunes more but plays too defensively [R22][R23].
- **Best-Reply Search** (only the strongest single opponent replies) beat both in Chinese Checkers, Focus and Rolit [R23].
- **UCT** handles multi-player games well [R36].
- **Vector values.** Multiplayer AlphaZero outputs one value per player [R37].
- **Recommendation.** Max^n at 0-ply. At 1-ply, only the next player replies, maximising their own value; this is cheap and close to Best-Reply Search.

### Search with chance

- **Star1/Star2** prune expectimax using bounds on the evaluator [R13][R39]. Transposition tables cut Star2's effort by about 37% [R39]. These suit two players with values in [0, 1].
- **Monte Carlo \*-Minimax** suits games with many chance outcomes [R41]. Chowka Bhara has only 5–7 throws, so exact enumeration is affordable.
- **Under 50 ms**, the best combination is:
  - an exact, memoised turn search;
  - an exact expectation over the next player's throws for the top few options;
  - iterative deepening.

  MCTS is unlikely to do better at that budget with a good evaluator.

### Sample efficiency and testing

- **TD vs Monte Carlo.** TD bootstraps, so its targets vary less. Expected targets remove the next throw's noise entirely [R24].
- **TD vs ES.** TD wins beyond tens of weights [R5][R6][R20]. ES and CMA-ES are fine for a handful [R44][R45].
- **Fitting to outcomes.** Texel tuning fits weights by logistic regression on outcomes [R46].
- **Learning from search.** TD-Leaf and TreeStrap learn from search results [R47][R48]. With afterstates they become unnecessary.
- **Arena testing with less noise.**
  - Replay each dice seed with every seat rotation, as one paired sample [R30].
  - At every throw, add the expected value of the throw minus the value after the actual throw. This is unbiased even with a poor value estimate [R31][R32].
  - Stop early with an SPRT on the paired statistic, testing 0% against +2% [R30].

### Deals and coalitions

- **Sanctions** [R33][R34]. In Diplomacy, simple contract-breakers win nearly 3× as often as honest peers. Agents that sanction violators reverse that, and learned deviators still honoured more than 99.7% of contracts. Our grudges should work as credible punishment.
- **Alliance dilemmas** [R35]. Plain multi-agent RL provably fails to form alliances in symmetric many-player games. A contract mechanism plus punishment fixes it.
- **Cicero** [R50]. It predicts other players and stays close to human-like policies, which keeps it legible. It was later found more transactional and less deceptive than top humans [R51].
- **No-press Diplomacy and Catan.** Imitation plus regret matching reached the top 2% of humans [R52]. Deep-RL negotiation raised win rates in Catan [R54].
- **Recommendations for Chowka Bhara.**
  - Accept a deal if the value with the deal, weighted by the chance the partner keeps it (from their history), beats the value without it.
  - Betray only if the gain beats the expected sanctions.
  - Use forgiving grim-trigger grudges.
  - Tune 4–6 social parameters against a mixed population.
  - Keep the anti-collusion rules: truces only against the leader, expiry, peace offers.

### Training on the Intel GPU or NPU

- **PyTorch XPU** supports Arrow Lake-H for training as a prototype. It is validated on Ubuntu and Windows, not Arch [R55][R56]. Intel Extension for PyTorch is end-of-life [R57].
- **JAX** on Intel integrated GPUs is not validated [R58].
- **The NPU** (via OpenVINO) runs models only and cannot train [R59][R60].
- **Small networks gain little from a GPU.** Launch overhead dominates [R62][R63], and our time goes into simulating games, not the network.
- **A GPU pays off only with a vectorised simulator** that advances thousands of games in lockstep, as Pgx does on an A100 [R49]. That means rewriting the rules as tensor code, which is high effort and risks diverging from the JS rules.
- **Recommendation.** Keep the simulator in Node, the single source of truth shared with the browser. Use PureTD-style rounds: generate games, then fit. Fit in Node first. Move only the fitting step to Python (CPU or XPU) if it exceeds about 20% of wall clock. Expected end-to-end GPU speed-up for phone-sized networks: about 1× (est.).

## Recommended architecture

**Decision procedure** (Web Worker):
1. Expectimax over the current turn's throws and spends, memoised on (board bitmasks, held throws, bonus state). The leaves are distinct end-of-turn positions, about 10–300 (est.).
2. Score them all in one batch with the value network, using an incremental first layer.
3. Strong levels: for the top 3–5, average over the next player's throws with that player's greedy best reply (max^n), under a time cap.
4. Easier levels: a softmax temperature on the 0-ply values.

**Inputs**, from the mover's view (players rotated so the mover is slot 0):
- Per player and track cell, thermometer units (≥1, ≥2, pair).
- Pawns at home and finished, the inner-ring flag, already placed, current place.
- Social inputs: truce membership, trust, grudges, leader flag.
- 5–10 of Hard's cheapest predictive features, computed only for end-of-turn positions.
- No held-throw features: end-of-turn positions have none.

**Network**: about 300 inputs (5×5) or 600 (7×7) (est.), one or two layers of 64–128 ReLU units, a linear path seeded from Hard, and per-player finishing-place outputs. Utility is expected placement points. Separate networks per board size and player count.

**Training**:
- **Phase 0.** Distil Hard on 1–5M positions and check arena parity.
- **Phase 1.** TD with sampled targets.
  - On-policy self-play at 0-ply, with 10–20% of games against past snapshots and Hard.
  - Vector targets from the next end-of-turn position in a common frame.
  - λ = 0 with exact backups, or 0.5–0.7 with sampled ones.
  - Rounds of 1–5k games, then an Adam epoch at lr ≈ 1e-3.
- **Phase 2.** Exact expected targets after a plateau.
- **Budget.** 0.5–5M games (est. 200–1,000 games/s on 16 cores); TD-Gammon reached expert level at 0.3–1.5M [R2]. Keep runs resumable.

## Experiment plan

Each step must pass a paired SPRT against the current champion before the next.

0. **Low-noise arena.** Same dice with rotated seats, luck correction using Hard as the value estimate, SPRT testing 0% against +2%. Report the variance reduction against today's ±3.8, plus decision speed (p50/p95).
1. **Afterstate engine with Hard's evaluator** at the leaves. Gate: no worse than Hard −1%, and at least 5× faster.
2. **Distil Hard into the network.** Gate: parity with step 1, and top-1 move agreement on held-out positions.
3. **TD with sampled targets**, trying λ = 0, 0.5 and 0.7, with an arena SPRT every 50–100k games. Gate: +2%. Keep training through plateaus.
4. **Exact expected targets.** Same gate.
5. **Ablations.** Raw inputs only vs raw plus features; 32, 64 and 128 hidden units; strength against phone latency.
6. **Selective one-move lookahead**, k = 3 and k = 5. Gate: a gain with p95 under 50 ms.
7. **Speed.** Incremental first layer and int16 weights; n-tuples only if the network still dominates.
8. **Deals.** Sanctions plus value-based acceptance, and the social parameters tuned against a mixed population.
9. **7×7 and 2-player.** Separate networks, warm-started from 5×5. Star2 pruning for 2-player.

## References

- [R1] Tesauro, *Temporal Difference Learning and TD-Gammon*, 1995. https://bkgm.com/articles/tesauro/tdl.html
- [R2] *TD-Gammon*, Wikipedia (version table, λ). https://en.wikipedia.org/wiki/TD-Gammon
- [R3] TD-Gammon lecture slides, TU Chemnitz. https://tu-chemnitz.de/informatik/KI/scripts/ws0910/ml09_tdgammon.pdf
- [R4] Alhajry, Alvi, Ahmed, *TD(λ) and Q-learning based Ludo players*, 2012. https://pure.kfupm.edu.sa/en/publications/td%CE%BB-and-q-learning-based-ludo-players/
- [R5] Pollack, Blair, *Co-Evolution in the Successful Learning of Backgammon Strategy*, 1998. https://cgi.cse.unsw.edu.au/~blair/pubs/1998PollackBlairML.pdf
- [R6] Tesauro, commentary on Pollack and Blair, *Machine Learning* 32, 1998. https://www.doi.org/10.1023/A:1007417214905
- [R7] Wiering, *Self-Play and Using an Expert to Learn to Play Backgammon with TD Learning*, 2010. https://typeset.io/pdf/self-play-and-using-an-expert-to-learn-to-play-backgammon-3c29lbfipn.pdf
- [R8] Szubert, Jaśkowski, *TD Learning of N-Tuple Networks for 2048*, 2014. https://mszubert.github.io/papers/Szubert_2014_CIG.pdf
- [R9] Jaśkowski, *Mastering 2048 with Delayed Temporal Coherence Learning…*, 2016/2018. https://arxiv.org/abs/1604.05085
- [R10] GNU Backgammon manual: move filters. https://www.gnu.org/software/gnubg/manual/html_node/Introduction-to-move-filters.html
- [R11] GNU Backgammon manual: depth and plies. https://www.gnu.org/software/gnubg/manual/html_node/The-depth-to-search-and-plies.html
- [R12] bug-gnubg mailing list. https://lists.gnu.org/archive/html/bug-gnubg/2003-11/msg00104.html, https://lists.gnu.org/archive/html/bug-gnubg/2004-10/msg00003.html
- [R13] Hauk, Buro, Schaeffer, *\*-Minimax Performance in Backgammon*, 2004. https://papersdb.cs.ualberta.ca/~papersdb/view_publication.php?pub_id=824
- [R14] Alvi, Ahmed, *Complexity Analysis and Playing Strategies for Ludo…*, 2011. https://pure.kfupm.edu.sa/en/publications/complexity-analysis-and-playing-strategies-for-ludo-and-its-varia/
- [R15] Matthews, Rasheed, *TD Learning for Nondeterministic Board Games*, 2008. https://researchr.org/publication/MatthewsR08
- [R16] Matthews, MS thesis, 2006. https://openscholar.uga.edu/record/16894
- [R18] Lucas, *Learning to Play Othello with N-Tuple Systems*, 2008. https://repository.essex.ac.uk/3820/1/NTupleOthello.pdf
- [R19] Thill, Koch, Konen, *RL with N-tuples on Connect-4*, 2012; Thill et al. 2014. https://www.gm.th-koeln.de/~konen/Publikationen/ppsn2012_RL-CFour.pdf
- [R20] Szubert, Jaśkowski, Krawiec, *Coevolutionary Learning: A Case Study for Othello*, 2013. https://www.cs.put.poznan.pl/kkrawiec/wiki/uploads/Research/2012TCIAIG.pdf
- [R21] Konen, Bagheri, *Final Adaptation RL for N-Player Games*, 2021. https://arxiv.org/abs/2111.14375
- [R22] Sturtevant, Korf, *On Pruning Techniques for Multi-Player Games*, 2000. https://www.cs.du.edu/~sturtevant/papers/sturtevant2000pruning.html
- [R23] Schadd, Winands, *Best Reply Search for Multiplayer Games*, 2011. https://dke.maastrichtuniversity.nl/m.winands/documents/BestReplySearch.pdf
- [R24] Strehl, *PureTD: RL for Backgammon Money Games with No Evaluation-time Search*, 2026. https://arxiv.org/abs/2608.15146
- [R25] Antonoglou et al., *Stochastic MuZero*, 2022. https://iclr.cc/virtual/2022/poster/6832
- [R26] *Efficiently Updatable Neural Network*, Wikipedia. https://en.wikipedia.org/wiki/Efficiently_updatable_neural_network
- [R27] nnue-pytorch docs. https://github.com/official-stockfish/nnue-pytorch/blob/master/docs/nnue.md
- [R28] Anthony, Tian, Barber, *Thinking Fast and Slow with Deep Learning and Tree Search*, 2017. https://arxiv.org/abs/1705.08439
- [R29] Danihelka et al., *Policy Improvement by Planning with Gumbel*, 2022. https://openreview.net/forum?id=bERaNdoegnO
- [R30] Fishtest Mathematics, Stockfish. https://official-stockfish.github.io/docs/fishtest-wiki/Fishtest-Mathematics.html
- [R31] Burch et al., *AIVAT*, 2018. https://arxiv.org/abs/1612.06915
- [R32] Zinkevich et al., *Optimal Unbiased Estimators for Evaluating Agent Performance*, 2006. https://cdn.aaai.org/AAAI/2006/AAAI06-092.pdf
- [R33] Kramár et al., *Negotiation and Honesty in AI Methods for Diplomacy*, 2022. https://pmc.ncbi.nlm.nih.gov/articles/PMC9726752
- [R34] DeepMind blog, AI for Diplomacy, 2022. https://deepmind.google/discover/blog/ai-for-the-board-game-diplomacy/
- [R35] Hughes et al., *Learning to Resolve Alliance Dilemmas…*, 2020. https://arxiv.org/abs/2003.00799
- [R36] Sturtevant, *An Analysis of UCT in Multi-Player Games*, 2008. https://www.cs.du.edu/~sturtevant/papers/sturtevant2008uct.html
- [R37] Petosa, Balch, *Multiplayer AlphaZero*, 2019. https://arxiv.org/abs/1910.13012
- [R39] Ballard, *The \*-Minimax Search Procedure…*, 1983; Veness, Blair, *Transposition Tables in Stochastic Search*, 2007. https://cgi.cse.unsw.edu.au/~blair/pubs/2007VenessBlairCIG.pdf
- [R40] Malhotra, Malik, *Solving Royal Game of Ur Using RL*, 2022. https://arxiv.org/abs/2208.10669
- [R41] Lanctot et al., *Monte Carlo \*-Minimax Search*, 2013. https://ijcai.org/proceedings/2013/93
- [R44] Hansen, *The CMA Evolution Strategy: A Tutorial*, 2016. https://arxiv.org/abs/1604.00772
- [R45] Salimans et al., *Evolution Strategies as a Scalable Alternative to RL*, 2017. https://arxiv.org/abs/1703.03864
- [R46] Texel's Tuning Method, Chess Programming Wiki. https://www.chessprogramming.org/Texel%27s_Tuning_Method
- [R47] Baxter, Tridgell, Weaver, *TDLeaf(λ)*, 1998. https://arxiv.org/abs/cs/9901001
- [R48] Veness et al., *Bootstrapping from Game Tree Search*, 2009. https://proceedings.nips.cc/paper_files/paper/2009/file/389bc7bb1e1c2a5e7e147703232a88f6-Paper.pdf
- [R49] Koyamada et al., *Pgx*, 2023. https://arxiv.org/abs/2303.17503
- [R50] Bakhtin et al., *Human-level play in Diplomacy* (Cicero), 2022. https://pubmed.ncbi.nlm.nih.gov/36413172/
- [R51] Kummerfeld et al., *More Victories, Less Cooperation*, 2024. https://arxiv.org/abs/2406.04643
- [R52] Gray et al., *Human-Level Performance in No-Press Diplomacy*, 2020. https://arxiv.org/abs/2010.02923
- [R54] Keizer et al., *Persuasion Strategies and Deep RL for Negotiation Dialogue Agents*, 2017. https://aclanthology.org/E17-2077/
- [R55] PyTorch docs, Getting Started on Intel GPU. https://docs.pytorch.org/docs/main/notes/get_start_xpu.html
- [R56] PyTorch blog, PyTorch 2.7 Intel GPUs, 2025. https://pytorch.org/blog/pytorch-2-7-intel-gpus/
- [R57] Intel Extension for PyTorch (end-of-life notice). https://github.com/intel/intel-extension-for-pytorch
- [R58] intel-extension-for-openxla. https://pypi.org/project/intel-extension-for-openxla
- [R59] OpenVINO NPU device docs. https://docs.openvino.ai/2025/openvino-workflow/running-inference/inference-devices-and-modes/npu-device.html
- [R61] Notebookcheck, Intel Arc 140T. https://www.notebookcheck.net/Intel-Arc-140T-Benchmarks-and-Specs.942050.0.html
- [R62] *GPU overhead: why MNIST trains faster on CPU*. https://indepth.dev/posts/2006/en/gpu-overhead-why-mnist-trains-faster-on-cpu
- [R63] Gleeson et al., *RL-Scope*, 2021. https://arxiv.org/abs/2102.04285
- [R64] Weng et al., *EnvPool*, 2022. https://arxiv.org/abs/2206.10558
