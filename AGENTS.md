# AGENTS.md

Guidance for coding agents working in this repository (a personal site built with Astro and
TypeScript, and the Playroom: browser games with computer players, online and nearby play, and
the tools that train those players).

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
once you understand it. Do not go hunting for old code to fix when a request needs no edits.

Why not JSDoc tags for everything: type annotations and descriptive names already state the
parameters, types and return values. Restating them adds length without information.
Documentation should carry the context the code cannot express.

- Every module starts with a concise comment stating its purpose. Add usage examples or
  parameter details only when the code does not make them obvious.
- Every exported function, class and type gets a concise `/** */` comment. Prefer one useful
  sentence; write more only when the contract needs it.
- Exception: skip it when the name and a short body already say everything, for example a
  getter, a one-line helper whose name is the whole story, or a test check named after the
  behaviour it verifies. Once an edit makes such code non-trivial, add the comment in the same
  edit.
- Document what the signature and implementation do not say: contracts, invariants, design
  reasons, side effects, ownership, units and conventions (whose view a value is from, which
  board size a constant assumes), performance limits, failure behaviour.
- Do not paraphrase the name, parameters, return type or visible code.
- Comment only where a local decision would otherwise be easy to misread or break, and explain
  why, not what the next line does.
- Keep documentation next to the behaviour it governs, and update it when that behaviour
  changes.

```ts
// Bad
/** Plans the turn. */
export function planTurn(...)

// Good
/** The best move to play now (null while a throw is owed), and the expected value of the rest of the turn. */
export function planTurn(...)


// Bad
/** Gets the outlook for the players. */
export function outlook(...)

// Good
/** Each player's chance of taking the next open place: 0 for those already placed, and a turn that will roll back is judged from where it began. */
export function outlook(...)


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
