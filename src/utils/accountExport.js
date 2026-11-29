export const ACCOUNT_EXPORT_PROFILE_FIELDS = [
  'id', 'plan', 'subscription_status', 'trial_ends', 'current_period_end',
  'cancel_at_period_end', 'ai_reports_used',
];

export const ACCOUNT_EXPORT_MEMBERSHIP_FIELDS = [
  'id', 'project_id', 'user_id', 'role', 'created_at', 'updated_at',
];

const PROJECT_FIELDS = [
  'id', 'user_id', 'name', 'tasks', 'registers', 'tracker', 'status_report',
  'baseline', 'is_demo', 'created_at', 'updated_at',
];

const SENSITIVE_FIELD = /token|secret|password|passwd|p256dh|api.?key|private.?key|publishable.?key|credential|authorization|cookie|signature|service.?role|stripe.?customer.?id|subscription.?id|billing.?revision|^auth(?:entication)?(?:.?key)?$|^keys$|^encrypted.?password$/i;

function redactExportValue(value) {
  if (Array.isArray(value)) return value.map(redactExportValue);
  if (!value || typeof value !== 'object') return value;
  return Object.fromEntries(
    Object.entries(value)
      .filter(([key]) => !SENSITIVE_FIELD.test(key))
      .map(([key, entry]) => [key, redactExportValue(entry)]),
  );
}

function pickFields(value, fields) {
  return Object.fromEntries(fields
    .filter((field) => Object.hasOwn(value, field))
    .map((field) => [field, redactExportValue(value[field])]));
}

export function getAccountExportFilename(date = new Date()) {
  return `pm-workspace-export-${date.toISOString().slice(0, 10)}.json`;
}

export function buildAccountExport({ user, tables, unavailableTables, exportedAt }) {
  const fullName = user.user_metadata?.full_name;
  const data = Object.fromEntries(Object.entries(tables).map(([table, rows]) => {
    switch (table) {
      case 'user_profiles':
        return [table, rows[0] ? pickFields(rows[0], ACCOUNT_EXPORT_PROFILE_FIELDS) : null];
      case 'projects':
        return [table, rows.map((row) => pickFields(row, PROJECT_FIELDS))];
      case 'project_members':
        return [table, rows.map((row) => pickFields(row, ACCOUNT_EXPORT_MEMBERSHIP_FIELDS))];
      default:
        return [table, redactExportValue(rows)];
    }
  }));

  return {
    schemaVersion: 1,
    exportedAt,
    account: {
      id: user.id,
      email: user.email ?? null,
      created_at: user.created_at ?? null,
      email_confirmed_at: user.email_confirmed_at ?? null,
      user_metadata: { full_name: typeof fullName === 'string' ? fullName : null },
    },
    data,
    unavailableTables,
  };
}
