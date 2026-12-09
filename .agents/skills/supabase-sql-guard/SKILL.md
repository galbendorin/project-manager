---
name: supabase-sql-guard
description: Create, review, or verify Supabase SQL migrations, RLS policies, PostgreSQL RPCs, and function grants in PM Workspace. Enforces Q08 household rules, explicit REVOKE ALL grants, isolated PGlite/PostgreSQL tests, and rollout checklists.
---

# Supabase SQL Guard

Use this skill whenever adding or modifying files under `supabase/migrations/`, `scripts/sql/`, `scripts/investigations/`, `api/`, or Supabase RPC callers in `src/`.

## Cutover & File Placement
- **`scripts/sql/` is a frozen historical archive** (plus PGlite test fixtures). Never renumber, delete, or replay legacy scripts against production—especially `scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql`.
- **All new schema, RLS, RPC, trigger, and grant changes** belong in `supabase/migrations/<YYYYMMDDHHMMSS>_<snake_case>.sql` (after `20261127000000_baseline_marker.sql`).

## Mandatory SQL Safety Rules
1. **Idempotent transactions**: Wrap migrations in `begin; ... commit;` with idempotent DDL (`create or replace`, `if not exists`, `drop ... if exists`).
2. **Explicit function grants**: `REVOKE EXECUTE ON FUNCTION ... FROM PUBLIC` does **not** remove explicit grants to `anon` or `authenticated`. Always run:
   ```sql
   revoke all on function public.my_fn(...) from public, anon, authenticated;
   grant execute on function public.my_fn(...) to service_role;
   ```
   (Grant back to `authenticated` only when the RPC is intentionally callable by signed-in users.)
3. **Search path pinning**: Set `set search_path = ''` (or `set search_path = public` where required) on `SECURITY DEFINER` and trigger functions.
4. **Q08 household boundaries**: Preserve shared recipes and Shopping access alongside personal Meal Plan writes and Q08 composite FKs (`2026-09-30_guard_household_meal_relationships.sql`).
5. **No silent destructive fallbacks**:
   - Shopping `v3` (`apply_shopping_list_add_v3` / `reconcile_shopping_contribution_v1`) must never fall back to `v2` or direct table writes.
   - Recipe editing (`update_meal_recipe_atomic`) must never fall back to delete-then-insert.
   - Task plan promotion (`promote_task_to_project_plan_v1` / `return_task_from_project_plan_v1`) must never bypass reciprocal provenance triggers or trigger a duplicate autosave.
6. **Grocery batch compatibility**: Live Supabase `excluded_draft_signatures` is `jsonb` while the older RPC accepts `text[]`; keep client fallback logic in `src/hooks/useMealPlannerData.js` intact unless DB and client are migrated and verified together.

## Verification
1. Validate migration naming, ordering, baseline marker, and safe `REVOKE` syntax:
   ```bash
   npm run check:sql-migrations
   ```
2. Run the isolated PGlite SQL & RLS suite (or target a specific investigation file):
   ```bash
   npm run test:sql
   npm run test:sql -- scripts/investigations/<your-test>.test.mjs
   ```
3. Add or update an investigation test in `scripts/investigations/` and wire it into `.github/workflows/ci.yml` (and `.github/workflows/shopping-sql.yml` when touching Shopping/Org/Account deletion contracts).

## Mandatory Rollout Handoff
Because remote agents do not push live Supabase migrations automatically, always finish SQL-dependent PRs with an explicit manual rollout checklist:
- `supabase db push --dry-run` then `supabase db push` (or SQL Editor apply + `supabase migration repair --status applied <TIMESTAMP>`) **before** deploying Vercel code that depends on the migration.
- List any required Vercel environment variables on `project-manager-app` (Production and Preview).
