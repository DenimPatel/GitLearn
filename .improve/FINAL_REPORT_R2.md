# Final report — Round 2 (IMP-063..162)

Branch: `improve/auto-20261209` (continued; never pushed).
Baseline for this round: `ce45d02` (249 tests, 76 lessons).
Final: **282 tests**, 87 lessons, typecheck + build + size budget green,
production audit clean, statement coverage 73.8%.

## What changed (100 items — see FEATURES-R2.md for per-item specs)

### Engine (IMP-063..100, commit 2729c07)
`log --stat/-p/--grep`/pathspec/`^rev`/ranges and `diff HEAD`/`--cached <rev>`/`--stat`
were dead or missing — all real now. `describe` counts commits since the tag and
suffixes HEAD's hash. `fsck` no longer false-reports stash commits (reflog-only
commits correctly remain dangling). New plumbing: `count-objects`, `update-ref`,
`symbolic-ref` writes, `rev-list`, `merge-base`, `write-tree`, `ls-files -o/-d/-m`.
`fetch` honors named remotes, refspecs, `--prune`, tags; `clone -b/--bare` copies
annotated tag objects; `push src:dst` and `:dst` deletes work. `merge -X ours/theirs`,
accurate octopus refusal, squash preserving staged work. `rebase --onto` semantics
fixed, `--root` added, squash-continue folding fixed. `cherry-pick -m`/ranges,
`reset <rev> -- <path>`, stash `-u` cleanup/`--keep-index`/`show` diffstat,
`clean -e`, branch/tag listing filters, case-insensitive config keys, shell `rm -r`,
sequencer status banners. 15 new regressions found 4 bugs (fixed in-batch).

### UI/UX/a11y (IMP-101..124, commit 7c1f7b3)
Focus traps (drawer + concept map) with focus return on Escape; palette and
terminal-completion keyboard navigation; persisted UI prefs (rail, terminal font
size with A−/A+, focus-terminal mode); terminal Copy/Clear buttons; multiline paste
executes line-by-line; graph keyboard rows, sticky legend, sim-relative time;
deleted tracked files visible in three-trees; inspector type filter, refs search,
reflog/stash click-to-fill; rail lesson search + next-incomplete jump; concept-map
filter + arrow navigation; welcome resume; `doneWhen` criteria on core steps;
print stylesheet.

### Content (IMP-125..144, commit 4936535)
76 → **87 lessons**: reading patches, `git describe`, fsck practice, comparing
ranges, `rebase --onto`, `--no-ff`/`--ff-only`, HEAD anatomy, path reset, stash
options, plumbing tour 2, fetch refspecs. New scenarios `tagged-history` and
`onto-base`. Bisect learns explicit start revs + skip; blame learns `-L`; signing
lesson gains a real `commit -S` step (engine refuses without a key, honestly);
clone lesson gains `--bare`. Four 2-step lessons enriched, two new predictions,
three new pitfalls, detail text on 10 thin steps. README count test-locked.

### Quality/perf/tooling (IMP-145..162, commits 98683e0 + final)
flattenTree memoization, ignore-once status + content-hash cache, heap-based
`walkHistory`, single-set hosting reachability, graph tip dedupe; `spec.readonly`
execute fast path (validated by full curriculum replay); `memo()` panels; vendor
chunk split (157KB gzip total, 220KB budget enforced by `npm run check`);
meta/OG/manifest; jsdom component tests (5) + coverage script (73.8% statements);
CI Node 18/20 matrix + dist artifacts; Dependabot; `.nvmrc`; CONTRIBUTING;
CHANGELOG; README screenshots (`docs/img/`).

## Verification evidence
- `npm run check`: 282 tests pass, tsc clean, build clean, size 157.2KB ≤ 220KB.
- `npm run coverage`: 73.83% statements / 78.49% branches.
- `npm audit --omit=dev`: 0 vulnerabilities (dev-only runner advisories remain documented).
- Live preview (Playwright, fresh captures in `docs/img/`): desktop shows rail
  search + Next-jump, terminal Copy/Clear/A± controls, inspector filter; `ls`
  advanced lesson step with “Done when” rendered; `git log --stat` and `git fsck`
  produced real output; mobile (390px) stacks cleanly. Live testing caught two
  defects fixed before sign-off: the graph legend insert had silently not applied
  (sticky legend added properly) and the refs empty-state copy when no query exists.

## Commits (round 2)
1. `2729c07` engine [IMP-063..100]
2. `7c1f7b3` ui [IMP-101..124]
3. `4936535` content [IMP-125..144]
4. `98683e0` perf/tooling [IMP-145..161]
5. final docs/verification commit [IMP-162]

## Known remaining items (deliberately not done)
- `git add -p` still stages the first hunk only (documented in-app).
- `git bisect run <script>` refuses honestly (cannot execute test scripts safely in-page).
- `doneWhen` populated on core steps only; remaining steps show goal + detail.
- Vitest 5 (which clears remaining dev-only advisories) needs Node ≥21; CI/default stays Node 20/18-compatible (Vitest 3 + jsdom 24).
- Nothing pushed: branch is local-only per improver rules.
