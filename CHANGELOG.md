# Changelog

All notable changes are recorded here. The format follows
[Keep a Changelog](https://keepachangelog.com/), loosely versioned by
improvement rounds on the `improve/auto-*` branches.

## Unreleased

### Round 2 (IMP-063..162)

- Engine: `log --grep/--stat/-p` pathspec and `^rev` exclusion, `diff HEAD`
  and `diff --cached <rev>`, correct `git describe`, `fsck` stash
  reachability, `count-objects`, `update-ref`, `symbolic-ref` writes,
  `rev-list`, `merge-base`, `write-tree`, `ls-files -o/-d/-m`, bisect
  explicit revs + `skip`, `blame -L`, `rev-parse <rev>^{}` / `@{upstream}`,
  fetch refspecs/`--prune`/named remotes, clone `-b`/`--bare` with
  annotated tags, push `src:dst` and `:dst` deletes, `merge -X ours/theirs`,
  octopus refusal, squash preserving staged work, `rebase --onto`/`--root`,
  squash-continue folding, `cherry-pick -m`/ranges, `reset <rev> -- <path>`,
  stash `-u`/`--keep-index`/`show` diffstat, `clean -e`, branch/tag listing
  filters, case-insensitive config keys, shell `rm -r` semantics,
  sequencer status banners.
- UI: focus traps with focus return, palette and completion keyboard
  navigation, persisted UI prefs (rail, terminal font size, focus mode),
  terminal copy/clear/focus controls, multiline paste execution, graph
  keyboard navigation + legend + sim-relative time, deleted files in the
  three-trees panel, inspector type filter / refs search / click-to-fill
  rows, rail lesson search + next-incomplete jump, concept-map filter and
  arrow navigation, welcome resume, per-step “Done when” criteria, print
  stylesheet.
- Content: 11 new lessons (87 total) — patches, describe, fsck, ranges,
  rebase `--onto`, `--no-ff`, HEAD anatomy, path reset, stash options,
  plumbing tour 2, fetch refspecs — plus new scenarios, predictions,
  pitfalls, detail pass, and a practised signing step.
- Quality: flatten/status/hash memoization, heap-based history walk,
  read-only execute fast path, memoized panels, vendor chunk split,
  bundle-size budget in `npm run check`, jsdom component tests (282 tests,
  ~74% statement coverage), CI Node 18/20 matrix with dist artifacts,
  Dependabot, meta/OG tags and a web manifest.
- Dev dependencies updated: Vite 6, Vitest 3, jsdom 24, coverage v8.

### Round 1 (IMP-001..062)

- UI/UX/a11y overhaul: focus rings, contrast, skip links, live regions,
  responsive stacking, terminal keyboard history/completion, tablist
  semantics, prediction radiogroups, click-to-fill panels, conflict editor,
  hardened Markdown, lazy chunks, error boundary.
- Engine correctness: checkout preserving staged work, merge deletions,
  root revert, sequencer guards, `merge --continue`, combined status codes,
  guarded `rm`/`add -f`, `checkout --ours/--theirs`, `stash@{n}` parsing,
  path-safety and input limits, `git help`/`--version`, `git mv`,
  `add -p` first-hunk, `show rev:path`.
- Content: 70 → 76 lessons, prediction rotation, rendered pitfalls,
  honest field-guide concepts, unguided boss level, count-locking test.
- Quality: progress-storage hardening, plumbing/hosting/merging/edge suites,
  CI workflow, production audit gate, `SECURITY.md`.

## Earlier

See git history (`git log --oneline`) — the repository ships as a single
evolving static site with no tagged releases yet.
