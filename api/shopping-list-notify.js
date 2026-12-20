import {
  applyApiCors,
  getAdminSupabase,
  requireAuthenticatedUser,
} from './_auth.js';
import { logServerError, logServerWarn, recordServerMetric } from './_observability.js';
import { checkRateLimit, getClientIp, sendRateLimitResponse } from './_rateLimit.js';
import {
  deactivatePushSubscription,
  isWebPushConfigured,
  sendWebPushNotification,
  validatePushEndpointUrl,
} from './_webPush.js';

const defaultSupabase = getAdminSupabase();

const titleCaseFromEmail = (email = '') => String(email || '')
  .split('@')[0]
  .split(/[._-]+/)
  .filter(Boolean)
  .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
  .join(' ');

const buildActorLabel = (user = {}) => {
  const fullName = String(user?.user_metadata?.full_name || '').trim();
  if (fullName) return fullName;
  return titleCaseFromEmail(user?.email) || 'Someone';
};

const formatShoppingBody = ({ actorLabel, itemTitles = [], eventType = 'added' }) => {
  const titles = itemTitles.slice(0, 3);
  const actionLabel = eventType === 'bought'
    ? 'bought'
    : eventType === 'deleted'
      ? 'removed'
      : 'added';
  if (titles.length === 0) {
    return `${actorLabel} updated the Shopping List.`;
  }

  if (titles.length === 1) {
    return `${actorLabel} ${actionLabel} ${titles[0]}.`;
  }

  if (itemTitles.length > titles.length) {
    return `${actorLabel} ${actionLabel} ${titles.join(', ')} and ${itemTitles.length - titles.length} more item${itemTitles.length - titles.length === 1 ? '' : 's'}.`;
  }

  return `${actorLabel} ${actionLabel} ${titles.join(', ')}.`;
};

export const createShoppingListNotifyHandler = ({
  supabase = defaultSupabase,
  applyCors = applyApiCors,
  requireUser = requireAuthenticatedUser,
  rateLimit = checkRateLimit,
  getIp = getClientIp,
  sendRateLimit = sendRateLimitResponse,
  isPushConfigured = isWebPushConfigured,
  sendPush = sendWebPushNotification,
  deactivatePush = deactivatePushSubscription,
  validateEndpoint = validatePushEndpointUrl,
} = {}) => {
  const hasProjectAccess = async ({ userId, projectId, ownerId }) => {
    if (ownerId === userId) return true;

    const { data, error } = await supabase
      .from('project_members')
      .select('id')
      .eq('project_id', projectId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      throw error;
    }

    return Boolean(data?.id);
  };

  const sendToSubscriptions = async ({ subscriptions = [], payload }) => {
    let sent = 0;
    let failed = 0;

    for (const row of subscriptions || []) {
      try {
        await sendPush({
          subscription: row.subscription,
          payload,
        });
        sent += 1;
      } catch (error) {
        failed += 1;
        const statusCode = Number(error?.statusCode || error?.status || 0);
        if (statusCode === 404 || statusCode === 410) {
          await deactivatePush(row.endpoint);
          continue;
        }
        logServerWarn({
          event: 'shopping_notify.push_failed',
          route: '/api/shopping-list-notify',
          status: statusCode || undefined,
          error,
        });
      }
    }

    return { sent, failed };
  };

  return async function handler(req, res) {
    applyCors(req, res);

    if (req.method === 'OPTIONS') {
      return res.status(200).end();
    }

    if (req.method !== 'POST') {
      return res.status(405).json({ error: 'Method not allowed' });
    }

    if (!supabase) {
      return res.status(500).json({ error: 'Server authentication is not configured.' });
    }

    if (!isPushConfigured()) {
      return res.status(503).json({ error: 'Background alerts are not configured yet.' });
    }

    const startedAt = performance.now();
    try {
      const user = await requireUser(req, res);
      if (!user) return;

      const limitResult = await rateLimit({
        key: `shopping-push:${user.id}:${getIp(req)}`,
        max: 40,
        windowMs: 5 * 60_000,
        strictShared: true,
      });
      if (!limitResult.ok) {
        return sendRateLimit(res, limitResult, 'Too many shopping alerts were requested. Please wait a moment and try again.');
      }

      const isTestRequest = req.body?.test === true;
      const projectId = String(req.body?.projectId || '').trim();
      const rawEndpoint = String(req.body?.endpoint || '').trim();
      const requestedEventType = String(req.body?.eventType || 'added').trim().toLowerCase();
      const eventType = ['added', 'bought', 'deleted'].includes(requestedEventType)
        ? requestedEventType
        : 'added';
      const itemTitles = (Array.isArray(req.body?.itemTitles) ? req.body.itemTitles : [])
        .map((value) => String(value || '').trim())
        .filter(Boolean)
        .slice(0, 10);

      if (isTestRequest) {
        if (!rawEndpoint) {
          return res.status(400).json({ error: 'Enable phone alerts on this device before sending a test alert.' });
        }

        let endpoint;
        try {
          endpoint = validateEndpoint(rawEndpoint);
        } catch (validationError) {
          return res.status(400).json({ error: validationError.message });
        }

        const { data: subscriptions, error: subscriptionError } = await supabase
          .from('push_subscriptions')
          .select('endpoint, subscription')
          .eq('user_id', user.id)
          .eq('endpoint', endpoint)
          .eq('is_active', true);

        if (subscriptionError) {
          logServerError({
            event: 'shopping_notify.load_test_subscription_failed',
            route: '/api/shopping-list-notify',
            req,
            status: 500,
            error: subscriptionError,
          });
          return res.status(500).json({ error: 'Unable to load this device alert subscription.' });
        }

        if (!subscriptions?.length) {
          return res.status(404).json({ error: 'No active alert subscription was found for this device. Turn alerts off and on again, then retry.' });
        }

        const requestedKind = req.body?.kind === 'habit-reminder'
          ? 'habit-reminder'
          : req.body?.kind === 'task-reminder'
            ? 'task-reminder'
            : 'shopping-list';
        const isHabitTest = requestedKind === 'habit-reminder';
        const isTaskTest = requestedKind === 'task-reminder';
        const payload = isHabitTest
          ? {
            title: 'Habit reminder test',
            body: 'Background habit reminders are working on this device.',
            icon: '/pmworkspace-icon-192.png',
            badge: '/pmworkspace-icon-192.png',
            tag: `habit-test:${user.id}`,
            data: {
              url: '/habits',
              kind: 'habit-reminder',
              eventType: 'test',
            },
          }
          : isTaskTest
            ? {
              title: 'Task reminder test',
              body: 'Timed task reminders are working on this device.',
              icon: '/pmworkspace-icon-192.png',
              badge: '/pmworkspace-icon-192.png',
              tag: `task-reminder-test:${user.id}`,
              data: {
                url: '/?shortcut=tasks',
                kind: 'task-reminder',
                eventType: 'test',
              },
            }
            : {
              title: 'Shopping List alert test',
              body: 'Alerts are working on this device.',
              icon: '/pmworkspace-icon-192.png',
              badge: '/pmworkspace-icon-192.png',
              tag: `shopping-test:${user.id}`,
              data: {
                url: '/shopping',
                kind: 'shopping-list',
                eventType: 'test',
              },
            };

        const delivery = await sendToSubscriptions({ subscriptions, payload });
        const testDurationMs = performance.now() - startedAt;
        const testOutcome = delivery.sent > 0 ? 'success' : 'error';
        recordServerMetric('shopping_notify.request', 1, { kind: requestedKind, test: true, outcome: testOutcome });
        recordServerMetric('shopping_notify.duration_ms', Math.round(testDurationMs), { kind: requestedKind, outcome: testOutcome });
        if (delivery.sent === 0) {
          return res.status(502).json({
            ok: false,
            ...delivery,
            error: 'The alert subscription exists, but delivery failed. Turn alerts off and on again, then retry.',
          });
        }

        return res.status(200).json({
          ok: true,
          ...delivery,
          message: isHabitTest
            ? 'Test habit reminder sent to this device.'
            : isTaskTest
              ? 'Test task reminder sent to this device.'
              : 'Test alert sent to this device.',
        });
      }

      if (!projectId || itemTitles.length === 0) {
        return res.status(400).json({ error: 'Missing projectId or grocery item titles.' });
      }

      const { data: project, error: projectError } = await supabase
        .from('projects')
        .select('id, user_id, name')
        .eq('id', projectId)
        .maybeSingle();

      if (projectError) {
        logServerError({
          event: 'shopping_notify.load_project_failed',
          route: '/api/shopping-list-notify',
          req,
          status: 500,
          error: projectError,
        });
        return res.status(500).json({ error: 'Unable to load the Shopping List project.' });
      }

      if (!project) {
        return res.status(404).json({ error: 'Shopping List project not found.' });
      }

      const allowed = await hasProjectAccess({
        userId: user.id,
        projectId,
        ownerId: project.user_id,
      });

      if (!allowed) {
        return res.status(403).json({ error: 'You do not have access to notify this Shopping List.' });
      }

      const { data: members, error: membersError } = await supabase
        .from('project_members')
        .select('user_id')
        .eq('project_id', projectId);

      if (membersError) {
        logServerError({
          event: 'shopping_notify.load_members_failed',
          route: '/api/shopping-list-notify',
          req,
          status: 500,
          error: membersError,
        });
        return res.status(500).json({ error: 'Unable to load Shopping List members.' });
      }

      const recipientIds = [
        project.user_id,
        ...(members || []).map((member) => member?.user_id).filter(Boolean),
      ].filter((value, index, values) => Boolean(value) && values.indexOf(value) === index && value !== user.id);

      if (recipientIds.length === 0) {
        return res.status(200).json({ ok: true, sent: 0 });
      }

      const { data: subscriptions, error: subscriptionError } = await supabase
        .from('push_subscriptions')
        .select('endpoint, subscription')
        .in('user_id', recipientIds)
        .eq('is_active', true);

      if (subscriptionError) {
        logServerError({
          event: 'shopping_notify.load_subscriptions_failed',
          route: '/api/shopping-list-notify',
          req,
          status: 500,
          error: subscriptionError,
        });
        return res.status(500).json({ error: 'Unable to load phone alert subscriptions.' });
      }

      const actorLabel = buildActorLabel(user);
      const payload = {
        title: 'Shopping List updated',
        body: formatShoppingBody({ actorLabel, itemTitles, eventType }),
        icon: '/pmworkspace-icon-192.png',
        badge: '/pmworkspace-icon-192.png',
        tag: `shopping:${projectId}`,
        data: {
          url: '/shopping',
          projectId,
          kind: 'shopping-list',
          eventType,
        },
      };

      const delivery = await sendToSubscriptions({ subscriptions, payload });
      const durationMs = performance.now() - startedAt;
      const outcome = delivery.sent > 0 ? 'success' : delivery.failed > 0 ? 'error' : 'empty';
      recordServerMetric('shopping_notify.request', 1, { kind: eventType, test: false, outcome });
      recordServerMetric('shopping_notify.duration_ms', Math.round(durationMs), { kind: eventType, outcome });
      return res.status(200).json({ ok: true, ...delivery });
    } catch (error) {
      const durationMs = performance.now() - startedAt;
      logServerError({
        event: 'shopping_notify.failed',
        route: '/api/shopping-list-notify',
        req,
        status: 500,
        durationMs,
        error,
      });
      recordServerMetric('shopping_notify.request', 1, { kind: 'shopping-list', outcome: 'error' });
      return res.status(500).json({ error: 'Unable to send Shopping List alerts right now.' });
    }
  };
};

export default createShoppingListNotifyHandler();
