# Contributing to GitLearn

Thanks for helping people learn Git. This guide covers getting set up,
verifying a change, and the conventions that keep the simulator honest.

## Setup

```bash
npm install          # Node >= 18 (see .nvmrc for the CI version)
npm run dev          # http://localhost:5173/GitLearn/
npm run check        # npm test && npm run build && npm run size (build typechecks; size = bundle-size budget)
```

## Verifying a change

- `npm test` — engine unit tests, scenario determinism, and the curriculum
  suite (every lesson's suggested commands are replayed end to end).
- `npm run typecheck` — strict TypeScript, no emit.
- `npm run build` then `npm run preview` to click through the real UI.
- `npm run coverage` — optional v8 coverage report (73%+ statements today).
- `npm run audit:prod` — production dependency audit gate (CI runs this).

A change is done when `npm run check` is green. If you touch the UI, also
load the preview and exercise the affected flow by hand — automated tests
here are engine-heavy by design.

## Engine conventions (`src/engine/`)

- Pure TypeScript, no React, no DOM. `World` is the only input;
  `execute(world, command)` is the only entry point and every command is
  atomic (a thrown `GitError` discards the draft).
- New commands register in `src/engine/commands/` with real flags, a
  one-line summary, and the concepts they exercise. Prefer refusing like
  real git over silently succeeding.
- Mark a spec `readonly: true` **only** if its handler provably never
  mutates the world — read-only commands skip the immer draft.
- Content/geometry helpers must not mutate cached objects (trees are
  memoized; callers get copies).

## Writing or changing a lesson (`src/curriculum/lessons/`)

- Every step's `suggested[0]` chain must pass its `check` when replayed by
  the curriculum test — write steps you have actually run.
- Give each step a `goal`, a `detail` (the why), and a `doneWhen` where the
  criterion is not obvious from the goal.
- Use `pitfalls` (state-based checks) for the mistakes you actually see
  learners make; they render as warnings while the step is active.
- Concepts must exist in `src/curriculum/concepts.ts`; field-guide-only
  concepts (worktrees, signing, …) deliberately never reach “practised”.
- Boss-level lessons are intentionally unguided: `suggested: []`,
  `hints: []` (asserted by test).
- Start from an existing scenario, or add one to
  `src/curriculum/scenarios/index.ts` (scenarios must be deterministic).

## Commits

Conventional style with a body explaining *why*, plus verification notes:

```
feat(engine): add git describe distance counting [IMP-070]

Why: describe reported BFS hops and the tag's hash, not HEAD's.
Verified: npm test (277 pass).
```

## Before opening a PR

1. `npm run check` green.
2. Update the lesson count in `README.md` if you added/removed lessons
   (a test enforces this).
3. `CHANGELOG.md` gets a line under *Unreleased*.
