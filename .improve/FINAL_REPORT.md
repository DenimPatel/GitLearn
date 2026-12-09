# Final report — improver run 2026-12-09

Branch: `improve/auto-20261209` (never pushed; pre-push guard installed locally).
Baseline: `769c9a2`, 202 tests. Final: 249 tests, clean typecheck/build, production audit clean.

## What changed (62 backlog items, ≥50 requested — see FEATURES.md for per-item specs)

### UI / UX / accessibility (IMP-001..020)
Focus-visible rings everywhere, raised fg-subtle/border contrast; skip links, sr-only h1, aria-current, landmarks; dialog/drawer autofocus + return focus; live regions (terminal log, step status, conflicts, predictions); responsive stacking with dvh and capped palette; terminal Tab-exit, draft-stash history, common-prefix + clickable completions, exit-code markers, sticky scroll, reduced-motion gating; 16px mobile inputs + enterKeyHint; proper Inspector tablist; Prediction radiogroup with persisted choice; click-to-fill three-trees/inspector/remote; ConflictPanel textarea editor with branch names; hardened Markdown (quotes, headings, list markers, table scope); rail progressbar + scroll-into-view; two-step reset confirms; ErrorBoundary; lazy Welcome/ConceptMap chunks.

### Engine correctness & safety (IMP-021..038)
Checkout preserves staged/unstaged work; merges delete removed paths; root revert works; sequencer --continue/--abort guards + `merge --continue`; `clean` pathspec; accurate `--ff-only` errors (exit 128); path normalization with reserved-name/escape protection; alias cycle guard + `!` shell aliases; command/diff/grep size caps; `HEAD^0`; combined `status -s` XY codes; clone copies tags + tag push; remote rename/set-url/get-url/show; parse/tokenize edge errors; `git help`/`--version`/`-h`; `git rm`/`git add -f` guards; `checkout -- <path>`, `--ours/--theirs`, `checkout -`; correct `stash@{n}` parsing; `**`/dir-only/nested `.gitignore` + `git check-ignore`; `git mv`, `add -p` first-hunk, `show rev:path`, rev diffs.

### Content & engagement (IMP-039..050)
76 lessons (was 70), counts locked by test. Six new lessons: rename-and-remove, amend-forgot, rev:path, PR rebase-merge, conflict-sequencer, partial-staging. Prediction answers rotated across indices. Pitfalls now actually render (plus 3 new). Field-guide concepts capped at "encountered" — the map no longer claims you practised worktrees/signing. Boss level is genuinely unguided (suggested/hints emptied, test-asserted).

### Quality, security, tooling (IMP-051..062)
Progress storage deep-validated, flushed on pagehide, cross-tab synced. New plumbing/hosting/merging/edges suites (202 → 249 tests). CI workflow (npm ci, typecheck, prod audit, cache, concurrency, read-only token) + hardened deploy. Vite 6 / Vitest 3 (Vitest 5 needs newer Node than CI's 20), production audit clean; remaining advisories are dev-only and documented. `typecheck`/`check`/`audit:prod` scripts, engines field, `.editorconfig`, `SECURITY.md`, README refresh (shortcuts, counts).

## Verification evidence
- `npm test`: 249 passed (17 files). `npm run typecheck`: clean. `npm run build`: clean, lazy chunks for Welcome/ConceptMap.
- `npm audit --omit=dev`: 0 vulnerabilities.
- Live preview (Playwright): welcome → skip intro → `ls` completed step 1 (live status advanced) → `git init` transition clean after fixing a hooks-order crash in InspectorPanel that live testing caught (ErrorBoundary had contained it). Desktop (1440px) and mobile (390px) screenshots inspected: panels stack, header wraps, no horizontal overflow. Zero console errors on final load.
- Screenshots: `.playwright-mcp/` in the working tree (welcome-desktop, main-desktop, main-mobile).

## Commits (one per batch, IMP-tagged)
1. `00ac7ba` engine [IMP-021..038]
2. `e2ac393` ui [IMP-001..020]
3. `5b42fda` content [IMP-039..050]
4. `69c332a` quality/ci [IMP-051..061]
5. Inspector hooks fix + polish [IMP-062 verification fix]
6. `6539d2e` ff-only/tag-push engine fixes the new suites caught (staged late, landed explicitly)

## Known remaining items (deliberately not done)
- `git add -p` stages the first hunk only (documented in-app); a real per-hunk prompt needs interactive input plumbing.
- `git bisect run <script>` automation not modelled (lessons teach manual bisect honestly).
- Dev-only audit advisories in Vitest ≤4 (fixed upstream in Vitest 5, which needs Node ≥21; CI pins Node 20).
- No `publish` action taken: branch is local-only per improver rules. Merge/push when ready.
