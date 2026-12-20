import { applyApiCors, getAdminSupabase } from './_auth.js';
import { authenticateExternalRequest } from './_patAuth.js';
import { createExternalTask } from './_externalTaskOps.js';
import { checkRateLimit, getClientIp, sendRateLimitResponse } from './_rateLimit.js';
import { parseQuickCaptureText } from '../src/utils/quickCaptureParser.js';
import { DEFAULT_TASK_REMINDER_TIMEZONE } from '../src/utils/taskReminders.js';

const parseJsonBody = (body) => {
  if (!body) return {};
  if (typeof body === 'object') return body;
  try {
    const parsed = JSON.parse(String(body));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

export const createQuickCaptureHandler = ({
  supabase = getAdminSupabase(),
  applyCors = applyApiCors,
  authenticate = authenticateExternalRequest,
  rateLimit = checkRateLimit,
  createTask = createExternalTask,
  now = () => new Date(),
} = {}) => async function handleQuickCapture(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed. Use POST.' });
  }

  const ipLimit = await rateLimit({
    key: `quick-capture-ip:${getClientIp(req)}`,
    max: 60,
    windowMs: 15 * 60 * 1000,
    strictShared: true,
  });
  if (!ipLimit.ok) {
    return sendRateLimitResponse(res, ipLimit);
  }

  const auth = await authenticate(req, {
    requiredScope: 'tasks:write',
    allowSupabaseJwt: false,
    supabase,
    now,
  });
  if (!auth.ok) {
    return res.status(auth.status).json({ error: auth.error });
  }

  const userLimit = await rateLimit({
    key: `quick-capture-user:${auth.userId}`,
    max: 60,
    windowMs: 15 * 60 * 1000,
    strictShared: true,
  });
  if (!userLimit.ok) {
    return sendRateLimitResponse(res, userLimit);
  }

  const body = parseJsonBody(req.body);
  if (!body) {
    return res.status(400).json({ error: 'Invalid JSON request body.' });
  }

  const timeZone = String(body.reminderTimezone || body.timezone || DEFAULT_TASK_REMINDER_TIMEZONE).trim();
  const parsed = (!body.title && body.text)
    ? parseQuickCaptureText(body.text, { now: now(), timeZone })
    : { title: '', dueDate: '', remindAt: '', reminderTimezone: '' };

  const result = await createTask(
    supabase,
    auth.userId,
    {
      title: body.title ?? parsed.title,
      description: body.description ?? '',
      projectId: body.projectId ?? null,
      dueDate: body.dueDate ?? parsed.dueDate,
      remindAt: body.remindAt ?? (body.reminderDate || body.reminderTime ? '' : parsed.remindAt),
      reminderDate: body.reminderDate,
      reminderTime: body.reminderTime,
      reminderTimezone: body.reminderTimezone || body.timezone || parsed.reminderTimezone || DEFAULT_TASK_REMINDER_TIMEZONE,
      recurrence: body.recurrence,
    },
    { via: 'quick-capture' },
  );

  if (!result.ok) {
    return res.status(result.status).json({ error: result.error });
  }

  const summary = result.task.remindAt
    ? `Saved "${result.task.title}" with reminder.`
    : `Saved "${result.task.title}".`;
  return res.status(201).json({
    ok: true,
    task: result.task,
    message: summary,
  });
};

export default createQuickCaptureHandler();
