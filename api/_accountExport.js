import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import { applyApiCors, getAdminSupabase, getUserSupabase, requireAuthenticatedUser } from './_auth.js';
import { logServerError, recordServerMetric } from './_observability.js';
import { checkRateLimit, getClientIp, sendRateLimitResponse } from './_rateLimit.js';
import {
  ACCOUNT_EXPORT_MEMBERSHIP_FIELDS,
  ACCOUNT_EXPORT_PROFILE_FIELDS,
  buildAccountExport,
  getAccountExportFilename,
} from '../src/utils/accountExport.js';

const ROUTE = '/api/account-export';
const PAGE_SIZE = 200;
const CONCURRENT_TABLES = 6;
const RESPONSE_CHUNK_BYTES = 256 * 1024;
const MISSING_TABLE_CODES = new Set(['42P01', 'PGRST205']);

const OWNED_TABLES = [
  { name: 'user_profiles', select: ACCOUNT_EXPORT_PROFILE_FIELDS.join(','), ownerKey: 'id', required: true },
  { name: 'projects', required: true },
  { name: 'project_members', select: ACCOUNT_EXPORT_MEMBERSHIP_FIELDS.join(',') },
  ...[
    'manual_todos', 'task_board_columns', 'task_board_cards', 'task_card_checklists',
    'task_card_checklist_items', 'task_eisenhower_preferences', 'time_entries', 'weekly_timesheets',
    'meal_library_meals', 'meal_plan_weeks', 'meal_plan_grocery_batches', 'baby_profiles',
    'baby_feed_entries', 'baby_nappy_entries', 'baby_sleep_blocks', 'baby_weight_entries',
    'habit_items', 'habit_entries', 'habit_reminders', 'weight_entries',
    'life_pillars', 'life_goals', 'life_inbox_items',
  ].map((name) => ({ name })),
  { name: 'weight_tracker_settings', rowKey: 'user_id' },
  { name: 'life_profiles', rowKey: 'user_id' },
  { name: 'life_task_links', rowKey: 'todo_id' },
];

// Finance user_id belongs to the household owner. Finance entitlement
// gates access to the tool even when that owner's data is still retained.
const FINANCE_TABLES = [
  ...[
    'finance_categories', 'finance_budget_items', 'finance_actual_entries', 'finance_balance_snapshots',
    'finance_goals', 'finance_mortgages', 'finance_scenarios', 'finance_scenario_changes',
    'finance_month_reconciliations', 'finance_month_reconciliation_lines',
  ].map((name) => ({ name })),
  { name: 'finance_profiles', rowKey: 'user_id' },
];

const CHILD_TABLES = [
  { name: 'weekly_timesheet_entries', parent: 'weekly_timesheets', foreignKey: 'timesheet_id' },
  { name: 'meal_library_ingredients', parent: 'meal_library_meals', foreignKey: 'meal_id' },
  { name: 'meal_plan_entries', parent: 'meal_plan_weeks', foreignKey: 'week_id' },
  { name: 'baby_sleep_entries', parent: 'baby_profiles', foreignKey: 'baby_id' },
];

async function readOwnedRows(supabase, userId, {
  name, ownerKey = 'user_id', rowKey = 'id', select = '*', parent, foreignKey, required = false,
}) {
  const columns = parent ? `${select},export_owner:${parent}!${name}_${foreignKey}_fkey!inner(user_id)` : select;
  const ownerFilter = parent ? 'export_owner.user_id' : ownerKey;
  const rows = [];
  let cursor;

  for (;;) {
    let query = supabase.from(name).select(columns).eq(ownerFilter, userId).order(rowKey).limit(PAGE_SIZE);
    if (cursor !== undefined) query = query.gt(rowKey, cursor);
    const { data, error } = await query;
    if (error) {
      if (!required && MISSING_TABLE_CODES.has(error.code)) return null;
      throw new Error(`Account export query failed for ${name}.`);
    }
    if (!Array.isArray(data)) throw new Error(`Account export received invalid rows for ${name}.`);
    if (data.length === 0) return rows;

    for (const row of data) {
      const owner = parent ? row.export_owner?.user_id : row[ownerKey];
      if (owner !== userId || typeof row[rowKey] !== 'string' || row[rowKey] <= (cursor ?? '')) {
        throw new Error(`Account export received inconsistent rows for ${name}.`);
      }
      cursor = row[rowKey];
      if (parent) {
        const { export_owner: _owner, ...record } = row;
        rows.push(record);
      } else {
        rows.push(row);
      }
    }
  }
}

async function collectAccountData(supabase, financeSupabase, userId) {
  const tables = {};
  const unavailableTables = [];

  for (const [client, group] of [
    [supabase, OWNED_TABLES], [supabase, CHILD_TABLES], [financeSupabase, FINANCE_TABLES],
  ]) {
    for (let index = 0; index < group.length; index += CONCURRENT_TABLES) {
      const batch = group.slice(index, index + CONCURRENT_TABLES);
      const results = await Promise.all(batch.map((table) => (
        unavailableTables.includes(table.parent) ? null : readOwnedRows(client, userId, table)
      )));
      for (const [offset, table] of batch.entries()) {
        if (results[offset] === null) unavailableTables.push(table.name);
        tables[table.name] = results[offset] ?? [];
      }
    }
  }

  return { tables, unavailableTables };
}

function* responseChunks(body) {
  for (let start = 0; start < body.length; start += RESPONSE_CHUNK_BYTES) {
    yield body.subarray(start, start + RESPONSE_CHUNK_BYTES);
  }
}

export function createAccountExportHandler({
  getSupabaseForUser = getUserSupabase,
  getFinanceSupabase = getAdminSupabase,
  requireUser = requireAuthenticatedUser,
  rateLimit = checkRateLimit,
  logError = logServerError,
  metric = recordServerMetric,
} = {}) {
  return async function handleAccountExport(req, res) {
    applyApiCors(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(200).end();
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST, OPTIONS');
      return res.status(405).json({ error: 'Method not allowed.' });
    }

    const started = Date.now();
    try {
      const user = await requireUser(req, res);
      if (!user) return;

      const limit = await rateLimit({
        key: `account-export:${user.id}:${getClientIp(req)}`,
        max: 3,
        windowMs: 60 * 60_000,
        strictShared: true,
      });
      if (!limit.ok) {
        metric('account_export.blocked', 1, { status: limit.status ?? 429 });
        return sendRateLimitResponse(res, limit, 'Too many downloads. Please try again later.');
      }

      // An author ID can outlive a shared-space membership. Keep RLS active
      // for both the owned rows and embedded parent records.
      const supabase = getSupabaseForUser(req);
      const financeSupabase = getFinanceSupabase();
      if (!supabase || !financeSupabase) {
        return res.status(503).json({ error: 'Data downloads are temporarily unavailable.' });
      }

      const data = await collectAccountData(supabase, financeSupabase, user.id);
      const now = new Date();
      const payload = buildAccountExport({ user, ...data, exportedAt: now.toISOString() });
      const body = Buffer.from(JSON.stringify(payload));
      res.setHeader('Content-Type', 'application/json; charset=utf-8');
      res.setHeader('Content-Disposition', `attachment; filename="${getAccountExportFilename(now)}"`);
      res.status(200);
      await pipeline(Readable.from(responseChunks(body)), res);
      metric('account_export.duration_ms', Date.now() - started, {
        status: 200, partial: data.unavailableTables.length > 0,
      });
    } catch {
      logError({ event: 'account_export.failed', route: ROUTE, status: 500, durationMs: Date.now() - started });
      metric('account_export.failed', 1);
      if (res.headersSent || res.destroyed) return;
      return res.status(500).json({ error: 'Unable to prepare your data download right now.' });
    }
  };
}

export default createAccountExportHandler();
