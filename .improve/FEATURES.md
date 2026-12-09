# Improvement backlog (62 items, ≥50 requested)
Status updated as each lands. Verification for all: `npm test` + `npm run build`; UI items also screenshot-checked.

## UI / UX / Accessibility (IMP-001..020)
### IMP-001 — Global focus-visible ring & token contrast
- Status: DONE - raised fg-subtle/border contrast, added `:focus-visible` ring in index.css, removed bare outline-none traps. Files: src/index.css, tailwind.config.js, src/ui/Terminal/Terminal.tsx. Acceptance: keyboard focus visible on every control; subtle text ≥4.5:1.
### IMP-002 — Skip links, aria-current, landmarks, heading order
- Status: DONE - skip links to terminal/lesson, sr-only h1, aria-current on rail/mode, labelled asides, lesson title h2. Files: App.tsx, CurriculumRail.tsx, LessonPanel.tsx.
### IMP-003 — Dialog focus management (drawer + concept map)
- Status: DONE - autofocus close, Escape, backdrop, return focus, visible drawer Close. Files: App.tsx, ConceptMap.tsx.
### IMP-004 — Live-region announcements
- Status: DONE - terminal role=log aria-live, step/conflict/prediction polite/status regions. Files: Terminal.tsx, LessonPanel.tsx, ConflictPanel.tsx, Prediction.tsx.
### IMP-005 — Responsive stacking & dvh layout
- Status: DONE - header wraps, panels stack <md, h-dvh, terminal floor removed, palette width capped. Files: App.tsx, index.css.
### IMP-006 — Terminal keyboard & history correctness
- Status: DONE - Tab exits when no completions, Shift+Tab exits, draft stash for ↑/↓, common-prefix completion, clickable completions, exit-code marker, stick-to-bottom scroll. Files: Terminal.tsx.
### IMP-007 — Mobile input zoom & enterKeyHint
- Status: DONE - 16px inputs on coarse/small screens, enterKeyHint=go. Files: Terminal.tsx, App.tsx.
### IMP-008 — Inspector tabs semantics & targets
- Status: DONE - role=tablist/tab/tabpanel, arrow keys, ≥28px targets, no opacity-60 counts. Files: InspectorPanel.tsx.
### IMP-009 — Prediction as radiogroup with persisted choice
- Status: DONE - fieldset/radiogroup, sr state text, choice persisted in progress v1 field. Files: Prediction.tsx, progress.ts, useLesson.ts, LessonPanel.tsx.
### IMP-010 — Three-trees click-to-fill + sr state
- Status: DONE - file rows are buttons filling `cat`/`git add`, state in accessible name. Files: ThreeTrees.tsx, App.tsx.
### IMP-011 — Conflict panel editor & branch-named choices
- Status: DONE - textarea editor, branch names, Mark-resolved hint when markers remain, safe single-quote write. Files: ConflictPanel.tsx, App.tsx.
### IMP-012 — Markdown renderer hardening
- Status: DONE - escapes quotes, headings, th scope, empty-table guard, list markers restored. Files: Markdown.tsx, motion.css.
### IMP-013 — Curriculum rail state & scrolling
- Status: DONE - aria-current, sr status text, progressbar role, current lesson scrolled into view, larger targets. Files: CurriculumRail.tsx.
### IMP-014 — Concept map state text & focus
- Status: DONE - state in button name, heading level, autofocus close. Files: ConceptMap.tsx.
### IMP-015 — Welcome screen clarity
- Status: DONE - chips labelled "Fill:", beats count real commands (not clear), dvh sizing. Files: Welcome.tsx.
### IMP-016 — Lesson panel flow & reset confirmation
- Status: DONE - active step scrolled into view, completed detail reviewable, two-step reset confirm, sr step state. Files: LessonPanel.tsx.
### IMP-017 — Commit graph usability
- Status: DONE - aria-expanded, selected highlight, copy-full-hash, local/remote labels, undimmed remote, actionable empty. Files: CommitGraph.tsx, RemotePanel.tsx.
### IMP-018 — Remote panel clarity
- Status: DONE - fill button for remote add, full URL title, sr ahead/behind, no-upstream badge. Files: RemotePanel.tsx.
### IMP-019 — Inspector counts, empties, click-to-fill refs
- Status: DONE - "showing X of Y", objects empty state, ref click fills switch. Files: InspectorPanel.tsx, App.tsx.
### IMP-020 — Error boundary, meta, palette robustness
- Status: DONE - ErrorBoundary in main.tsx, theme-color/viewport-fit, palette empty state + aria-expanded + case-insensitive filter. Files: main.tsx, index.html, App.tsx.

## Engine correctness & safety (IMP-021..038)
### IMP-021 — Merge apply deletes removed paths
- Status: DONE. Files: commands/merging.ts (applyMergeResult). Test: merge deleting file leaves no ghost.
### IMP-022 — Checkout preserves staged/unstaged work
- Status: DONE. Files: worktree.ts (checkoutTree). Test: staged change survives branch switch when path unchanged; blocked when changed.
### IMP-023 — git clean respects pathspec
- Status: DONE. Files: commands/undo.ts. Test: clean -f <path> only removes that path.
### IMP-024 — Revert of root commit removes introduced files
- Status: DONE. Files: merge/apply.ts. Test: revert root → empty tree commit.
### IMP-025 — Sequencer guards: cherry-pick/revert continue + abort resets
- Status: DONE. Files: commands/rewrite.ts, undo.ts. Tests: continue with unmerged refused; abort restores HEAD tree.
### IMP-026 — merge --continue works; pull --ff-only error is accurate
- Status: DONE. Files: commands/merging.ts, remotes.ts, errors.ts. Test: ff-only on diverged says fast-forward impossible.
### IMP-027 — Path normalization & proto-pollution safety
- Status: DONE - normalized paths (./, ../ rejected sensibly, trailing slashes), Object.create(null) trees where user paths become keys + file/dir conflict errors. Files: worktree.ts, trees.ts, commands/shell.ts, basics.ts pathspec.
### IMP-028 — Alias cycle guard & quoting-safe expansion
- Status: DONE. Files: execute.ts. Test: cyclic alias errors instead of stack overflow; quoted alias args preserved.
### IMP-029 — Input limits (command/file size) & LCS cap & grep safety
- Status: DONE - execute caps command length & argv count; diff capped lines with clear error; grep pattern length cap. Files: execute.ts, diff/lcs.ts, unified.ts, shell.ts.
### IMP-030 — revparse: HEAD^0, blob/tree internal-error masking
- Status: DONE. Files: revparse.ts, objects.ts. Tests: HEAD^0 == HEAD; cat-file blob works; show <blob> gives git-like error not "internal error".
### IMP-031 — status -s combined XY codes
- Status: DONE - MM/AM/AD combined codes instead of duplicate lines. Files: commands/basics.ts.
### IMP-032 — clone copies tags; remote subcommands (rename/set-url/get-url) & errors
- Status: DONE. Files: commands/remotes.ts. Test: clone has tags; remote rename moves tracking refs.
### IMP-033 — parseArgs/tokenize edge cases
- Status: DONE - negative-number-like values for required flags, boolean --flag=value error, unterminated quote error. Files: parseArgs.ts, tokenize.ts.
### IMP-034 — git --version / git help / git <cmd> -h
- Status: DONE - real help text listing commands. Files: execute.ts, commands/help via registry. Tests.
### IMP-035 — git rm guards (--force for modified, missing operand error)
- Status: DONE. Files: basics.ts. Test: rm modified without -f refuses like git.
### IMP-036 — checkout -- <path> & switch/checkout '-'
- Status: DONE. Files: branching.ts. Test: checkout -- file discards changes; switch - returns.
### IMP-037 — stash index parsing (stash@{n}), apply does not drop message, drop <n>
- Status: DONE. Files: undo.ts. Tests: stash apply stash@{1} correct entry; apply keeps entry w/o "Dropped" line.
### IMP-038 — .gitignore depth: **, dir-only, nested .gitignore, check-ignore command
- Status: DONE. Files: ignore.ts, worktree.ts, plumbing.ts (new check-ignore). Tests.

## Content, depth, engagement (IMP-039..050)
### IMP-039 — Correct counts everywhere (70 lessons) + counts test
- Status: DONE - README says 70; curriculum test asserts lesson/step/concept counts stable & README number matches. Files: README.md, __tests__.
### IMP-040 — New lesson: git mv / git rm / rm --cached practiced
- Status: DONE - new step(s) in undo/toolkit module with checks. Files: lessons/05-toolkit.ts (or new module file), concepts if needed.
### IMP-041 — New lesson content: amend forgot-file + --no-edit
- Status: DONE - extend amend lesson steps. Files: lessons/03-undo.ts.
### IMP-042 — New content: rev:path recovery & restore --source, HEAD~/^syntax
- Status: DONE - steps in investigating/snapshots. Files: lessons/09-investigating.ts.
### IMP-043 — New content: bisect run/skip concept + explicit revs
- Status: DONE - teach `bisect run` script idea as field-guided steps using engine bisect good/bad with explicit revs. Files: lessons/09-investigating.ts. (Engine: bisect start accepts revs if not present — check.)
### IMP-044 — New content: partial staging add -p explained + practiced via restore -p honesty
- Status: DONE - engine adds `git add -p`? If too deep: teach with honest field guide + check via file state? Prefer implement simple first-hunk staging for single-line? Decision: implement `add -p` staging all hunks prompt-less? No — implement interactive via next-line pending? Simplest honest: `git add -p` stages first hunk only and says so. Scope carefully.
### IMP-045 — More predictions (answerIndex variety) + pitfalls
- Status: DONE - rotate prediction correct indices, add pitfalls to high-risk steps (commit -a untracked, add . with secrets, amend pushed, clean -d).
### IMP-046 — PR rebase-merge & delete-branch practiced; force-with-lease completes
- Status: DONE - extend github/teamwork lessons steps that actually run those flows.
### IMP-047 — Conflict depth: merge --abort/--continue, ours/theirs via checkout --ours/--theirs
- Status: DONE - engine supports checkout --ours/--theirs on unmerged paths + lessons steps.
### IMP-048 — Concept honesty: proxy-practiced concepts no longer auto-credited
- Status: DONE - conceptStates only credits practiced for lessons in completedLessons OR steps done count ≥1 AND concept in step.concepts? Minimal honest fix: field-guide-only concepts (worktrees/sparse/signing) credited as 'encountered' unless lesson complete. Files: progress.ts + concepts flags.
### IMP-049 — Boss-level honesty: synthesis lesson truly unguided
- Status: DONE - remove suggested/hints from boss steps OR update text; test allows suggested-empty steps. Files: 13-synthesis.ts, LessonPanel handles empty suggested (hide heading).
### IMP-050 — Keyboard shortcuts & discoverability help (terminal `?` / shortcuts dialog?)
- Status: DONE - `git help` (IMP-034) + Welcome/terminal hint lists Tab/↑/Esc + palette. Files: Terminal.tsx hint, Welcome.tsx.

## Quality, security, tooling, docs (IMP-051..062)
### IMP-051 — Progress storage hardening
- Status: DONE - deep type validation in migrate, flush on unload, storage-event sync, quota error surfaced once. Files: progress.ts.
### IMP-052 — Tests: plumbing commands
- Status: DONE - new plumbing.test.ts (cat-file/hash-object/ls-files/ls-tree/rev-parse/show-ref/check-ignore).
### IMP-053 — Tests: hosting strategies + merging/ff-only/squash
- Status: DONE - new hosting/merging tests.
### IMP-054 — Tests: new engine edge cases (IMP-021..038 regression tests)
- Status: DONE - edges.test.ts covering merge-delete, checkout-preserve, clean pathspec, alias cycle, limits, HEAD^0.
### IMP-055 — CI: PR workflow, npm ci, audit gate, cache, concurrency, least permissions
- Status: DONE - .github/workflows/ci.yml + fix deploy.yml (npm ci, permissions contents:read + pages deploy via actions/deploy-pages? Keep gh-pages action but scope). Files: .github/workflows/*.
### IMP-056 — npm audit fixes / dependency hygiene + engines field
- Status: DONE - run audit, fix if viable without breaking; add engines node>=18. Files: package.json, lockfile only if needed.
### IMP-057 — Scripts: typecheck, build sizes, lint-free checks (tsc already) + format config
- Status: DONE - add `typecheck`, `check` (test+build), .editorconfig. No new deps.
### IMP-058 — tsconfig: include vite.config, no cast hack
- Status: DONE - vite.config typed via defineConfig with test prop via vitest/config. Files: vite.config.ts, tsconfig.json.
### IMP-059 — Bundle: lazy ConceptMap/Welcome chunk split
- Status: DONE - React.lazy for ConceptMap (+Welcome?) reduces initial chunk. Files: App.tsx, vite.config manualChunks maybe.
### IMP-060 — README refresh: shortcuts, what's new, honest counts, contributing tests
- Status: DONE. Files: README.md.
### IMP-061 — SECURITY.md + responsible scope note (no server, localStorage schema)
- Status: DONE. Files: SECURITY.md.
### IMP-062 — Final regression: screenshots desktop+mobile, zero console errors, FINAL_REPORT
- Status: DONE - Playwright welcome/main desktop+mobile verified; live testing caught & fixed an Inspector hooks-order crash; FINAL_REPORT.md written. Verified: npm run check (249 pass).
