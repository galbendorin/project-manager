# Disaster Recovery Runbook — PM Workspace

This runbook documents PM Workspace backup coverage, recovery objectives, automated verification, and step-by-step recovery procedures. For detailed Q12 household data export and isolated local restore instructions, see [household-backup-restore.md](household-backup-restore.md).

---

## 1. Recovery Objectives & Verification Cadence

| Tier | Target RPO | Target RTO | Source & Schedule |
| --- | --- | --- | --- |
| **Core Supabase database** | Managed Supabase daily backup (or PITR on Pro+) | < 2 hours | Supabase Platform Backups |
| **Project JSON snapshots** | 24 hours (daily) | < 30 minutes | Automated daily 03:00 UTC workflow (`.github/workflows/scheduled-backup.yml`) or `scripts/weekly_backup.sh` |
| **Household full-schema export (Q12)** | Monthly manual export | < 1 hour (isolated target) | `scripts/household-backup.mjs` + `scripts/verify-household-restore.mjs` |
| **Application & serverless runtime** | 0 (Git `main` + Vercel immutable deploys) | < 10 minutes | `vercel rollback` / `git revert` on `main` |

### Automated Daily Schedule
Every day at **03:00 UTC** (or on manual dispatch via Actions → **Scheduled Backup & DR Rehearsal**):
1. Installs isolated PostgreSQL (`@electric-sql/pglite@0.5.8`) and runs the full Q12 export/restore rehearsal + checksum verification tests (`scripts/household-backup.test.mjs`, `src/utils/backupTools.test.js`).
2. Probes live `https://pmworkspace.com/api/health` (or `vars.PRODUCTION_HEALTH_URL`) to confirm `status === "ok"` and live Supabase connectivity.
3. If the GitHub backup secrets are configured, runs `npm run backup:projects` and `npm run backup:workspace` (writing the 39 readable workspace tables under `workspace-data/`), validates checksums for both projects and workspace tables via `npm run backup:verify`, encrypts the archive (`AES-256-CBC` with PBKDF2 `100000` iterations), deletes plaintext files immediately, and uploads `pmw-projects-backup.tar.gz.enc` with 30-day retention.

---

## 2. Backup & Configuration Inventory

### What Each Backup Covers
| Backup Layer | Covered Data | Not Covered / Limits |
| --- | --- | --- |
| **Supabase Managed Backup / PITR** | Full PostgreSQL cluster (`public.*` including `organizations`, `auth.*`, Storage metadata) | Storage object bytes (file uploads), Vercel/Stripe env vars |
| **Q12 Household Export (`household-backup.mjs`)** | 43 `public` product tables + composite household FKs (`docs/household-backup-restore.md`) | `organizations`, `organization_members`, `organization_invites`, organisation-scoped projects (`organization_id IS NOT NULL`), `user_profiles`, `billing_checkout_sessions`, `ai_generation_reservations`, `api_rate_limits`, `push_subscriptions`, `meal_ingredient_calorie_cache`, Auth passwords, Storage bytes |
| **Encrypted Project & Workspace JSON (`backup:projects` + `backup:workspace`)** | Rows in `projects` where `projects.user_id` equals the configured `BACKUP_USER_EMAIL` user (`tasks`, `registers`, `baseline`, `tracker`, `status_report`, `version`, `organization_id`) **plus** all 39 RLS-readable personal/household workspace tables under `workspace-data/` (Tasks/Shopping `manual_todos`, Matrix/Calendar `task_eisenhower_preferences`, Checklists, Kanban boards, Meal Planner, Timesheets, Habits, Weight Tracker, Baby Tracker, Finance Planner, `profiles`, `project_members`, `project_member_invites`) with SHA-256 manifests (`projects-v1` + `workspace-tables-v1`) | Other users' isolated rows, non-owned organisation projects, 4 server-only ledger tables (`finance_household_members`, `shopping_contribution_intents`, `shopping_contributions`, `shopping_list_operation_receipts`) whose `authenticated` grants are revoked |

### Critical External Configuration (Back Up Secret Values Offline in a Password Manager)
Active Vercel project: **`project-manager-app`** (do **not** use the legacy `project-manager` project):
- `NEXT_PUBLIC_APP_URL`, `VITE_SUPABASE_URL`, `VITE_SUPABASE_ANON_KEY`, `SUPABASE_SERVICE_ROLE_KEY`
- `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET`
- `WEB_PUSH_VAPID_PUBLIC_KEY`, `WEB_PUSH_VAPID_PRIVATE_KEY`, `WEB_PUSH_CONTACT_EMAIL`
- `PLATFORM_AI_KEY` (set in Production)

---

## 3. Recovery Playbooks

### Playbook A — Single Project Corrupt or Accidentally Deleted Data
Use this when one project's tasks, schedule, registers, or baseline need restoring without touching the rest of the database.

1. **Obtain and decrypt the latest backup**:
   - If using the encrypted GitHub Actions artifact (`pmw-projects-backup-encrypted`):
     ```sh
     mkdir -m 0700 -p backups/recovered-restore
     openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
       -in pmw-projects-backup.tar.gz.enc \
       | tar -xzf - -C backups/recovered-restore
     ```
2. **Verify integrity before restoring**:
   ```sh
   npm run backup:verify -- backups/recovered-restore
   ```
   Confirm exit code `0` and `"ok": true` with the expected file count.
3. **List target owned project IDs**:
   ```sh
   npm run backup:list
   ```
4. **Restore the single project (saving an automatic pre-restore safety snapshot)**:
   ```sh
   node scripts/restore_project.cjs \
     --file backups/recovered-restore/<name>__<project-uuid>.json \
     --backup-current
   ```
   `restore_project.cjs` writes an automatic `_pre_restore_<timestamp>` safety copy first and applies optimistic locking (`version`) on update. Keep decrypted files inside gitignored `backups/` (`0700`/`0600`) and delete temporary copies after verification.

---

### Playbook B — Bad Production Deployment / Client Runtime Error
Use this when `/api/health` fails, `/api/client-error` spikes in Vercel Logs, or a regression ships on `main`.

1. **Check live health immediately**:
   ```sh
   curl -fsS https://pmworkspace.com/api/health
   ```
2. **Rollback instantly on Vercel** (takes seconds while reverting Git):
   ```sh
   vercel ls project-manager-app
   vercel rollback <previous-ready-deployment-url>
   ```
3. **Follow up in Git**:
   - Revert the offending commit on a branch, verify with `npm run release:preflight -- --skip-smoke`, open a PR, and merge cleanly to `main`.
4. **Mobile PWA Rule**:
   - **Never** instruct users to clear Safari website data or delete/reinstall the Home Screen PWA as a troubleshooting step — PM Workspace preserves offline drafts and sync journals locally in IndexedDB. Pushing a fixed build or rolling back triggers the service worker update prompt cleanly.

---

### Playbook C — SQL Migration or Permission Regression in Supabase
1. **Before running any manual SQL**:
   - Never modify or run archived scripts in `scripts/sql/` (especially legacy `scripts/sql/2026-04-15_share_meal_planner_with_shopping_list.sql` — Q08 household authorization evolved past it).
   - Always create a forward fix in `supabase/migrations/` and run `npm run check:sql-migrations`.
   - For any `SECURITY DEFINER` or trigger/RPC helper, explicitly execute:
     ```sql
     revoke all on function public.<fn_name>(...) from public, anon, authenticated;
     ```
     before granting back only what is required.
2. **If a forward migration must be rolled back**:
   - Write an additive compensating migration under `supabase/migrations/` restoring previous constraints/functions rather than editing applied historical migrations.
   - Install isolated PostgreSQL (`npm install --prefix /tmp/pmw-pglite --no-audit --no-fund @electric-sql/pglite@0.5.8`) and run the SQL regression suites listed in `.github/workflows/ci.yml` (`PGLITE_MODULE=/tmp/pmw-pglite/node_modules/@electric-sql/pglite/dist/index.js node --test scripts/investigations/<suite>.test.mjs`) before re-applying.

---

### Playbook D — Catastrophic Supabase Database Loss
1. Restore the database to the target recovery timestamp in **Supabase Dashboard → Database → Backups** (into the project or a new recovery instance).
2. If validating schema/data compatibility beforehand, export/rehearse the latest Q12 bundle locally using [household-backup-restore.md](household-backup-restore.md).
3. Verify critical schema invariants before opening traffic:
   - Check forward migrations under `supabase/migrations/` (which start at `20261127000000_baseline_marker.sql`) alongside historical baseline scripts in `scripts/sql/`, and confirm critical production RPCs (`check_api_rate_limit`, `apply_shopping_list_add_v3`, `reconcile_shopping_contribution_v1`, `update_meal_recipe_atomic`, `promote_task_to_project_plan_v1`, `claim_ai_generation_allowance`, `begin_checkout_session`).
   - Hit `https://pmworkspace.com/api/health` and confirm `{ "ok": true, "checks": { "supabase": "ok" } }`.
4. Reconcile Stripe subscription state if billing events occurred after the backup point (trigger webhook replay from Stripe Dashboard or inspect `user_profiles.subscription_status`).

---

### Playbook E — Secret / Credential Rotation
| Credential | Where to Rotate | Redeploy Needed? |
| --- | --- | --- |
| `SUPABASE_SERVICE_ROLE_KEY` | Supabase API Settings → Vercel `project-manager-app` Production & Preview envs | Yes |
| `STRIPE_SECRET_KEY` / `STRIPE_WEBHOOK_SECRET` | Stripe Dashboard → Vercel `project-manager-app` envs | Yes |
| `WEB_PUSH_VAPID_PUBLIC_KEY` / `PRIVATE_KEY` | Generate new VAPID pair → Vercel envs (users re-tap **Enable phone alerts**) | Yes |
| `PLATFORM_AI_KEY` | AI Provider console → Vercel `project-manager-app` Production env | Yes |
| `BACKUP_ENCRYPTION_PASSPHRASE` / `BACKUP_USER_PASSWORD` | Dedicated backup account password + GitHub Repo Secrets | No (next workflow run) |

---

## 4. Setup Checklist for Automated Backups

### Option 1 — GitHub Actions Encrypted Daily Artifact (Recommended)
Configure these **GitHub Repository Secrets** (`Settings → Secrets and variables → Actions`):
1. `VITE_SUPABASE_URL` — Supabase project URL
2. `VITE_SUPABASE_ANON_KEY` — Supabase anon public key
3. `BACKUP_USER_EMAIL` — Target project-owner email (`backup_projects.cjs` only exports `projects` rows where `projects.user_id` equals this user's Auth UUID; an empty service account exports `0` projects, and other users' or non-owned organisation projects are excluded; password sign-in obtains an AAL1 session, which works under opt-in MFA RLS — if RLS ever enforces `aal2` on `projects`, migrate automated exports to a server-side/service-role runner)
4. `BACKUP_USER_PASSWORD` — Password for that account
5. `BACKUP_ENCRYPTION_PASSPHRASE` — High-entropy passphrase stored in your password manager (required; the workflow refuses to run unencrypted if any backup credential is set)

*(Optional Repository Variable)*:
- `PRODUCTION_HEALTH_URL` — Overrides the default `https://pmworkspace.com/api/health` target probed on scheduled runs.

### Option 2 — Local macOS `launchd` Schedule
`scripts/weekly_backup.sh` resolves the repo directory dynamically, keeps the newest 8 timestamped folders under `backups/`, runs `npm run backup:verify`, and logs to `backups/logs/weekly-backup.log` using credentials in `.env` (gitignored).

---

## 5. Backup Coverage & Verification Status (6 December 2026)

| Layer | What It Covers | Last Verified | Current Status & Owner Follow-Up |
| --- | --- | --- | --- |
| **Encrypted Project JSON Artifact** (`.github/workflows/scheduled-backup.yml`) | Owned `projects` rows (`user_id = BACKUP_USER_EMAIL` user) as SHA-256-verified JSON (`projects-v1`) | **6 Dec 2026** (synthetic round-trip + isolated PGlite restore test in `src/utils/backupTools.test.js`); scheduled run [`47643317103`](https://github.com/galbendorin/project-manager/actions/runs/47643317103) passed health/rehearsal but skipped artifact upload | **Skipped in production** — all 5 GitHub repository/environment secrets are currently unset (0 repo secrets, 0 env secrets, 0 repo variables; no local `.env`). **Owner action**: decide which project-owner account `BACKUP_USER_EMAIL` should cover (a dedicated empty account exports 0 projects), add the 5 GitHub secrets, trigger **Scheduled Backup & DR Rehearsal**, and verify `pmw-projects-backup-encrypted` artifact download/decryption. |
| **Q12 Household Export & Isolated Restore** (`scripts/household-backup.mjs`, `scripts/verify-household-restore.mjs`) | 43 `public` tables + composite household FKs (`docs/household-backup-restore.md`); excludes `organizations`, `organization_members`, `organization_invites`, `organization_id IS NOT NULL` projects, 6 operational tables, auth credentials, and Storage bytes | **6 Dec 2026** (automated PGlite rehearsal in run [`47643317103`](https://github.com/galbendorin/project-manager/actions/runs/47643317103)); **30 Sep 2026** (last live production snapshot rehearsal: 2,587 rows, 42 tables, 96 FKs) | Automated synthetic rehearsal is green; schedule a periodic live SQL Editor Q12 export/rehearsal whenever household or organisation coverage expands. |
| **Supabase Managed Database Backups / PITR** | Full PostgreSQL cluster (`public.*` including `organizations`, `auth.*`, Storage metadata); excludes Storage object bytes and Vercel/Stripe env vars | **Not independently verified** | **Owner action**: verify the active Supabase project's plan tier and automated backup/PITR status in **Supabase Dashboard → Database → Backups** (Supabase Free tier does not include automated daily backups; Pro+ provides daily backups and optional PITR), and record a test restore into a recovery instance. |
| **Supabase Storage Backups** | Uploaded Storage object bytes (`storage.objects`) | **Not configured / N/A if unused** | Postgres backups do not include Storage object bytes. Repository code currently contains no `supabase.storage` upload/download calls (only account-deletion checks against `storage.objects`). **Owner action**: confirm `storage.objects` is empty in production; if objects are added later, configure external object replication. |
