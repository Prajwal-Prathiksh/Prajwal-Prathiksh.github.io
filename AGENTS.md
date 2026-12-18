# AGENTS.md

Guidance for coding agents working in this repository (a personal site built with Astro and
TypeScript, and Pocket Arcade: browser games with computer players, online and nearby play, and
the tools that train those players).

## Commands

Run from the repository root (Node 22.12 or newer).

| Command | What it does |
| --- | --- |
| `npm run dev` | Live-reloading site at http://localhost:4321. |
| `npm run check` | Type and template errors (`astro check`); must report 0 errors before a commit. |
| `npm run build` | Builds the static site into `dist/`, with the service worker. |
| `npm run preview` | Serves `dist/` (only one preview per project runs at a time). |
| `npm run screenshots [-- --only=wordling]` | After a build: every page (or one) at phone and laptop sizes, light and dark, in `scratch/screenshots/`, using the machine's Chromium (`CHROMIUM_PATH` to choose one). Look at these after any layout or visual change. |
| `npm run icons` | Renders Pocket Arcade's app icon (`src/icons/pocket-arcade.svg`) to the home-screen and install icons in `public/icons/` (needs Chromium, as screenshots do). The browser tab's icon is `public/favicon.svg`. |
| `npm run engines:figures` | Rebuilds the companions' worked examples (`src/engines/<game>/figures/example.json`) from the real engines. The companions themselves build with the site and need the `typst` CLI (0.15) on the PATH; they use the epiphany package (README, The Engines). |
| `npm run chowka:smoke` | Chowka Bhara rules, computers, deals and outlook on both boards, in a few seconds. |
| `npm run chowka:train -- --board=5` | Continues training Chowka's network (checkpoints in `.training/`). |
| `npm run chowka:arena -- --a=hard --b=easy` | Compares two Chowka computers. |
| `npm run silk-board:smoke` | Silk Board rules: invariants over 300 computer games, seed replay, snapshots, and actions per second. |
| `npm run hexapur:smoke` | Hexapur rules: invariants over 300 games between computers of every level, seed replay, wins by level, and actions per second. |
| `npm run hexapur:train -- --rounds=200` | Trains Hexapur's network by self-play into `src/games/hexapur/data/net.json` (checkpoints in `.training/hexapur/`; `--fresh` starts over). |
| `npm run hexapur:arena -- --a=hard --b=medium` | One Hexapur computer against three of another (`easy`, `medium`, `hard`, `search` for Hard without the network, `net:<file>`). |
| `npm run hexapur:calibrate` | Checks Hexapur's win chances against how headless games end and reports the best temperature for `outlook.ts`. Rerun after retraining the network. |
| `npm run hide-and-sink:smoke` | Hide & Sink rules, fleet fingerprints, fleets sampled to fit half-played seas, and each computer level's shots to sink a fleet and head-to-head record, in a few seconds. |
| `npm run silk-board:calibrate` | Checks Silk Board's win chances against 3,600 headless games (`-- --end=rounds --games=1200` for games of so many rounds): reliability, scores and the best temperature for `outlook.ts`; `-- --json=src/engines/silk-board/figures/calibration.json` (or `calibration-rounds.json`) refreshes the companion's calibration figures. Rerun after retraining the network. |
| `npm run silk-board:pieces` | Re-renders Silk Board's token pictures, every token in every player colour, after changing a model or `colours.ts` (needs Chromium, as screenshots do). |
| `npm run test:gift-exchange` | The gift-exchange counting tests. |
| `npm run four-in-a-row:book` | Rebuilds Four in a Row's opening book. |
| `npm run signal:dev` | The room relay locally on port 8787, for testing Play with friends against `npm run preview -- --port 4324`. |
| `npx wrangler deploy` | Publishes the room relay (`worker/`) to Cloudflare; needed after changing `worker/room-relay.ts`. |
| `python3 src/games/wordling/tools/words.py` | Regenerates Wordling's word lists. |

A one-off TypeScript script runs with `node scripts/run-ts-tool.mjs <file.ts>` (see below).

## Breaking changes are fine

This is a personal hobby project with no outside users to protect. Rename, move, reshape and
reinvent freely: change URLs, file layouts, names, data formats and saved-data keys whenever it
makes the project better.

- Do not keep backward compatibility: no redirects from old URLs, no aliases or shims for old
  names, no migration code for old saved data or settings, no leftover references to what a
  thing used to be called.
- Do tell the owner about every breaking change (what changes, what stops working, such as
  installed apps, shared links or saved scores) when presenting the work for review, before
  it is committed.

## Scratch directory

Put everything temporary in `scratch/` at the repository root: one-off scripts, experiment
results, logs, generated files, screenshots, downloaded data. It is git-ignored, so nothing in it
is ever committed.

- Never use the operating system's temporary directory (`/tmp`, `$TMPDIR`, `%TEMP%`) or a
  scratch location outside the project for work on this repository. Temporary files left there
  outlive the task and nobody finds them again.
- Create `scratch/` when you first need it, and a subfolder per task (`scratch/deal-margins/`),
  so files from different tasks do not mix.
- Run a one-off TypeScript script from there with the repository's runner, which bundles it with
  esbuild into `scratch/.bundles/` and runs it:
  `node scripts/run-ts-tool.mjs scratch/deal-margins/probe.ts`. Import project code with relative
  paths (`../../src/games/chowka-bhara/rules`).
- Committed code never reads from or writes to `scratch/`, except tools writing their own
  temporary files there (as `scripts/run-ts-tool.mjs` does). A script that turns out to be worth
  keeping moves into the owning game's `tools/` folder and gets an npm command.
- Delete a task's files when the task is done; `scratch/` may be wiped at any time.
- Long training runs keep their resumable checkpoints in `.training/` (also git-ignored), not in
  `scratch/`: they are meant to survive until the run ends.

## Code documentation style

Apply to all TypeScript, JavaScript and Astro code you create, and to existing code you edit
once you understand it.

Doc comments are written for the reader who hovers over a name in an editor, or an agent that
reads one file without the rest: they should learn what they cannot see from the signature and
the call site. Type annotations and descriptive names already state the parameters, their
types and the return type; restating them adds length without information.

Use TSDoc (`/** ... */` directly above the declaration). Editors show it on hover and in
completion lists, for the declaration and for every place it is used; a `//` comment above a
declaration shows nowhere else.

- **Module:** every file starts with a short comment saying what the module is for and what it
  owns, and, when it is not obvious, who uses it (the page, a worker, a training tool). In
  `.astro` files, put it at the top of the frontmatter or of the main `<script>`.
- **Exports:** every exported function, class, constant, type and interface gets a `/** */`
  comment. Prefer one useful sentence; write more only when the contract needs it.
- **Fields:** document an interface or type field with its own `/** */` when its unit,
  convention or meaning is not obvious from its name (whose view a value is from, 0-based or
  1-based, which end is "first"), so it shows on hover wherever the field is used.
- **Tags:** add `@param` only for a parameter whose meaning the name and type do not give (a
  unit, a range, what `null` means), `@returns` only when the return value needs more than the
  summary says, `@throws` when callers must handle an error, and `@example` when usage is not
  obvious. Do not add tags that repeat the type.
- **Skip** the comment when the name and a short body already say everything: a getter, a
  one-line helper whose name is the whole story, a test check named after the behaviour it
  verifies. Once an edit makes such code non-trivial, add the comment in the same edit.
- **Say what the code cannot:** contracts, invariants, design reasons, side effects
  (mutation, storage, network), ownership, units and conventions, performance limits, failure
  behaviour (what happens on invalid input, what is returned when nothing applies).
- **Inline comments** (`//`) go only where a local decision would otherwise be easy to misread
  or "fix" wrongly, and explain why, not what the next line does.
- Keep documentation next to the behaviour it governs, and update it when that behaviour
  changes.

```ts
// Bad: repeats the name and the signature
/** Plans the turn. */
export function planTurn(...)

// Good: what a caller needs and cannot see
/** The best move to play now and the expected value of the rest of the turn; `move` is null while a throw is owed. */
export function planTurn(...)


// Bad
/**
 * Gets the outlook.
 * @param s - the state
 * @param placed - the placed players
 * @returns the outlook
 */
export function outlook(s: State, ..., placed: number[] = []): number[]

// Good
/**
 * Each player's chance of taking the next open place; 0 for players already placed or finished.
 * A turn that will roll back is judged from where it began.
 * @param placed - players who already have a place, in finishing order.
 */
export function outlook(s: State, ..., placed: number[] = []): number[]


// Good: a field whose convention is not in its name
export interface NetModel {
  /** Input-major first-layer weights: input i's column is `w1[i * hidden .. (i + 1) * hidden)`. */
  w1: number[];
}


// Bad
if (t.owed > 0) return { kind: 'throw' }; // throw if a throw is owed

// Good: explain the decision, not the line
// Throwing every owed throw first is never worse: there is no bust rule, and any plan that
// moves first can be replayed after seeing the extra throws.
if (t.owed > 0) return { kind: 'throw' };
```

### Committed documentation stands on its own

Working names, experiment labels and progress notes are fine while prototyping. Before
committing, rewrite every comment, doc comment, user-facing message and current-state document
(README, docs/, AGENTS) so that it describes the code as it is, in technical terms, readable
without knowing how it was built. The history belongs in commit messages and in research logs
such as `docs/chowka-bhara-research.md`.

- No working or experiment names: write "the value network" or `chooseAction(..., 'hard', ...)`,
  not "v2", "the new engine" or "experiment 7".
- No change narrative: "previously", "used to", "now", "as before", "the evaluator it
  replaces", "renamed from", "kept for older saves", "TEMPORARY".
- No pointers to log entries or reviews ("see experiment 5", "per the review"): state the
  reason itself. Cite a stable source (a paper, a library's documentation) only for what the
  comment cannot hold.
- No one-off measurements as decoration ("70x faster on my laptop"). Keep a number only when it
  justifies a constant or a limit, and give the condition it depends on.
- When a reason really depends on a past state, make it self-contained: name the alternative and
  why it fails, so the comment is true without the history.

```ts
// Bad: needs the project's history to make sense
// Now plans only one bonus throw (was 3, 40x slower on the laptop in round 2).

// Good: the reason, standalone
// One level of bonus throws after a hit: deeper chains are rare, and expanding them scores
// many times more end-of-turn positions for almost no change in the chosen move.


// Bad
// TEMPORARY: kept so older saves still load.

// Good: either the code has a lasting purpose, stated plainly, or it is deleted.


// Bad
/** 16-bit weights; replaces the old 8-bit format, which was worse. */

// Good
/**
 * First-layer weights as 16-bit integers with one scale per input: values stay within 1e-4 of
 * the trained network's. 8 bits would move them by up to 0.013, more than the gains deal
 * decisions are judged by.
 */
```
