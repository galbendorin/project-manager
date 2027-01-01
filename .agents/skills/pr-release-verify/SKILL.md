---
name: pr-release-verify
description: Run PM Workspace pre-PR, peer-review, merge, and post-merge release checks across unit tests, React regressions, PGlite SQL tests, isolated browser smoke, Vite build, and hosted GitHub Actions CI + Vercel checks.
---

# PR & Release Verify

Use this skill before opening a pull request, before merging to `main`, and immediately after merging to `main`.

## 1. Branch & Diff Hygiene
- Branch from updated `origin/main` using `codex/<topic>`.
- Confirm `git status --short` contains only task-scoped files (no unrelated edits, temporary artifacts, `._*` files, or `.env*` secrets).
- Never push directly to `main`; `main` auto-deploys production on Vercel (`project-manager-app`).

## 2. Local Verification Matrix
Run the applicable checks from the repo root (all must exit `0`):
```bash
npm run test:ci
TZ=Europe/London node --experimental-vm-modules --test scripts/regressions/*.test.mjs
npm run build
```
Run additional checks when touched:
- **SQL / RLS / RPC / backup changes**: `npm run test:sql`
- **Shopping / UI / navigation changes**:
  ```bash
  node --test scripts/shopping-smoke/service.test.mjs
  npm run smoke:shopping
  SHOPPING_SMOKE_OUTPUT=tmp/shopping-smoke-negative npm run smoke:shopping -- --prove-failure
  ```
- **Full local release preflight**: `npm run release:preflight -- --skip-smoke` (or `npm run smoke:local` when live smoke credentials are configured).

## 3. UI & Browser Edge Cases (Synthetic Only)
Follow `.agents/rules/pm-workspace-peer-review.md`:
- Verify phone (`390px`) and desktop (`1280px`) viewports and record measured `scrollWidth` vs `clientWidth` (`0px` horizontal overflow).
- For search inputs: test a 180+ character unbroken pasted query, a no-match state, `Clear`, and normal matching + item actions.
- For jump/scroll shortcuts: test both a changed selection and the same selection after real scrolling, plus an out-of-range target.
- Keep verification strictly on isolated local fixtures—never mutate live/production data unless explicitly authorized.

## 4. Cold Reviewer Audit (Pre-PR)
Before pushing or opening a PR for code changes:
1. Run the read-only `reviewer` subagent (Antigravity: `Model: "pro"`; Codex: `gpt-5.4` / `high` per `.codex/agents/reviewer.toml`) covering all committed and pending/untracked changes (`git diff origin/main` and `git status --short`).
2. Verify it explicitly checks rollback/atomicity, stale mounted React state, Supabase pagination (1,000-row cap), backup/export/deletion parity, B2B/RLS/grant guardrails, and mobile `390px` / `Europe/London` DST edge cases.
3. Fix any valid `P1`/`P2` findings, re-run affected tests, and re-run the `reviewer` audit on the updated changes (committed or full worktree + untracked files).

## 5. Pre-Merge Hosted Gate
Before merging any PR:
1. Check `gh pr view <num> --json headRefOid,statusCheckRollup` and `gh pr checks <num>`.
2. Confirm every required hosted GitHub Actions check (`CI` / `test-and-build`, and `Shopping SQL contract` if triggered) plus `Vercel` preview (`project-manager-app`) finished `SUCCESS` for the **exact current PR head SHA**.
3. Confirm a **completed** CodeRabbit (`coderabbitai[bot]`) review exists for the **exact current PR head SHA** (comment `@coderabbitai review` if skipped on `< 10`-star repos). Inspect all pages using:
   - `gh api --paginate repos/galbendorin/project-manager/pulls/<num>/reviews`
   - `gh api --paginate repos/galbendorin/project-manager/pulls/<num>/comments`
   Resolve any valid findings before merging. If the CodeRabbit review is pending, covers only an earlier commit, or is unavailable, pause and report it before merging.
4. If any hosted check is pending or failing, pause and report it before merging.

## 6. Post-Merge Gate on `main`
Immediately after merging into `main`:
1. Capture the exact merge commit SHA on `main` (`gh pr view <num> --json mergeCommit`).
2. Watch the `CI` push run on `main` for that merge SHA (`gh run list --branch main --workflow ci.yml --limit 5` + `gh run watch <run-id> --exit-status`).
3. Verify Vercel production commit status on that SHA (`gh api repos/galbendorin/project-manager/commits/<MERGE_SHA>/status`).
4. Report the exact merge SHA, GitHub Actions run URL, and Vercel production status (or exact blocker if anything fails).
