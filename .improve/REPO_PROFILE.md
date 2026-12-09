# Repo profile — GitLearn
- Type: interactive Git-teaching web app (React 18 + TS + Vite + Tailwind), faithful in-browser Git simulator.
- Audience: beginners learning Git; returning learners auditing concepts.
- Verified commands: `npm install`, `npm test` (Vitest, 202 tests baseline, node env), `npm run build` (`tsc && vite build`), `npm run dev` (http://localhost:5173/GitLearn/).
- Conventions: engine pure TS, no React under src/engine; lessons self-verifying via curriculum tests (suggested commands replayed); conventional commits; never push (pre-push guard installed).
- Avoid: rewriting history, heavy deps, generated dist/, lockfile churn except audit-driven.
- Pre-existing: after fresh clone `npm test` needs `npm install` first (vitest not found otherwise).
- Verification: full test suite + build + Playwright desktop/mobile screenshots vs baseline.
