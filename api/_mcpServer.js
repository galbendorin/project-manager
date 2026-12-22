import { applyApiCors, getAdminSupabase } from './_auth.js';
import { authenticateExternalRequest } from './_patAuth.js';
import {
  canUserAccessLifePlan,
  captureExternalLifeInboxItem,
  completeExternalTask,
  createExternalTask,
  listAccessibleProjects,
  listExternalLifePillars,
  listExternalTasks,
} from './_externalTaskOps.js';
import { checkRateLimit, getClientIp, sendRateLimitResponse } from './_rateLimit.js';

const MCP_PROTOCOL_VERSION = '2025-03-26';

export const MCP_TOOLS = [
  {
    name: 'list_projects',
    description: 'List PM Workspace projects the signed-in user can access (excluding Shopping List).',
    requiredScope: 'projects:read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'list_tasks',
    description: 'List unlinked manual tasks and upcoming reminders for the signed-in user (promoted project-plan tasks are managed in PM Workspace).',
    requiredScope: 'tasks:read',
    inputSchema: {
      type: 'object',
      properties: {
        projectId: { type: 'string', description: 'Optional project UUID filter.' },
        status: { type: 'string', enum: ['Open', 'Done', 'all'], default: 'Open' },
        onlyReminders: { type: 'boolean', default: false },
        limit: { type: 'integer', minimum: 1, maximum: 100, default: 50 },
      },
      additionalProperties: false,
    },
  },
  {
    name: 'create_task',
    description: 'Create a task or timed reminder in PM Workspace.',
    requiredScope: 'tasks:write',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 280 },
        description: { type: 'string', maxLength: 2000 },
        projectId: { type: 'string', description: 'Optional project UUID. Omit for Other / personal task.' },
        dueDate: { type: 'string', description: 'Optional due date (YYYY-MM-DD).' },
        remindAt: { type: 'string', description: 'Optional ISO-8601 UTC reminder timestamp.' },
        reminderDate: { type: 'string', description: 'Optional local reminder date (YYYY-MM-DD).' },
        reminderTime: { type: 'string', description: 'Optional local reminder time (HH:MM).' },
        reminderTimezone: { type: 'string', description: 'IANA timezone, e.g. Europe/London.' },
        recurrence: { type: 'string', enum: ['none', 'weekdays', 'weekly', 'monthly', 'yearly'] },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
  {
    name: 'complete_task',
    description: 'Mark an existing non-recurring, unlinked task as Done. Recurring and promoted project-plan tasks must be completed in PM Workspace.',
    requiredScope: 'tasks:write',
    inputSchema: {
      type: 'object',
      properties: {
        todoId: { type: 'string', description: 'Task UUID to mark complete.' },
      },
      required: ['todoId'],
      additionalProperties: false,
    },
  },
];

export const LIFE_MCP_TOOLS = [
  {
    name: 'list_life_pillars',
    description: 'List active Life Plan pillars, mission/vision, and Kaizen flow lanes for the signed-in user.',
    requiredScope: 'tasks:read',
    inputSchema: {
      type: 'object',
      properties: {},
      additionalProperties: false,
    },
  },
  {
    name: 'capture_life_inbox',
    description: 'Capture an idea or obligation into the Kaizen Brain Dump Inbox for later triage.',
    requiredScope: 'tasks:write',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', minLength: 1, maxLength: 280 },
        notes: { type: 'string', maxLength: 2000 },
        pillarId: { type: 'string', description: 'Optional active Life Pillar UUID.' },
        pillarName: { type: 'string', description: 'Optional active Life Pillar name (e.g. Health, Personal Growth).' },
        motivation: { type: 'string', enum: ['want', 'must', 'delegate'] },
      },
      required: ['title'],
      additionalProperties: false,
    },
  },
];

const getToolsForUser = (hasLifeAccess) => {
  if (!hasLifeAccess) {
    return MCP_TOOLS.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    }));
  }

  const baseTools = MCP_TOOLS.map(({ name, description, inputSchema }) => {
    if (name !== 'create_task') {
      return { name, description, inputSchema };
    }
    return {
      name,
      description,
      inputSchema: {
        ...inputSchema,
        properties: {
          ...inputSchema.properties,
          lifePillarId: { type: 'string', description: 'Optional active Life Pillar UUID.' },
          lifePillarName: { type: 'string', description: 'Optional active Life Pillar name (e.g. Health, Family).' },
          planYear: { type: 'integer', minimum: 2020, maximum: 2100 },
          planMonth: { type: 'integer', minimum: 1, maximum: 12 },
          motivation: { type: 'string', enum: ['want', 'must'] },
          kaizenLane: { type: 'string', minLength: 1, maxLength: 60 },
        },
      },
    };
  });

  return [
    ...baseTools,
    ...LIFE_MCP_TOOLS.map(({ name, description, inputSchema }) => ({
      name,
      description,
      inputSchema,
    })),
  ];
};

const parseJsonBody = (body) => {
  if (!body) return null;
  if (typeof body === 'object') return body;
  try {
    const parsed = JSON.parse(String(body));
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
};

const jsonRpcResult = (id, result) => ({ jsonrpc: '2.0', id: id ?? null, result });
const jsonRpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

export const createMcpServerHandler = ({
  supabase = getAdminSupabase(),
  applyCors = applyApiCors,
  authenticate = authenticateExternalRequest,
  rateLimit = checkRateLimit,
  ops = {
    listAccessibleProjects,
    listExternalTasks,
    createExternalTask,
    completeExternalTask,
    canUserAccessLifePlan,
    listExternalLifePillars,
    captureExternalLifeInboxItem,
  },
  now = () => new Date(),
} = {}) => async function handleMcp(req, res) {
  applyCors(req, res);
  if (req.method === 'OPTIONS') return res.status(200).end();

  const ipLimit = await rateLimit({
    key: `mcp-ip:${getClientIp(req)}`,
    max: 120,
    windowMs: 15 * 60 * 1000,
    strictShared: true,
  });
  if (!ipLimit.ok) {
    return sendRateLimitResponse(res, ipLimit);
  }

  const auth = await authenticate(req, {
    allowSupabaseJwt: true,
    supabase,
    now,
  });
  if (!auth.ok) {
    res.setHeader('WWW-Authenticate', 'Bearer realm="PM Workspace MCP"');
    return res.status(auth.status).json(jsonRpcError(null, -32001, auth.error));
  }

  const userLimit = await rateLimit({
    key: `mcp-user:${auth.userId}`,
    max: 120,
    windowMs: 15 * 60 * 1000,
    strictShared: true,
  });
  if (!userLimit.ok) {
    return sendRateLimitResponse(res, userLimit);
  }

  if (req.method === 'GET') {
    return res.status(405).json({
      error: 'Use HTTP POST with JSON-RPC 2.0 requests for MCP Streamable HTTP.',
      server: 'pm-workspace',
      protocolVersion: MCP_PROTOCOL_VERSION,
    });
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed.' });
  }

  const rpc = parseJsonBody(req.body);
  if (!rpc || rpc.jsonrpc !== '2.0' || typeof rpc.method !== 'string') {
    return res.status(400).json(jsonRpcError(rpc?.id ?? null, -32600, 'Invalid JSON-RPC 2.0 request.'));
  }

  const { id, method, params } = rpc;

  if (method === 'initialize') {
    return res.status(200).json(jsonRpcResult(id, {
      protocolVersion: MCP_PROTOCOL_VERSION,
      capabilities: { tools: {} },
      serverInfo: {
        name: 'pm-workspace',
        version: '1.0.0',
      },
    }));
  }

  if (method === 'notifications/initialized') {
    return res.status(202).end();
  }

  if (method === 'ping') {
    return res.status(200).json(jsonRpcResult(id, {}));
  }

  if (method === 'tools/list') {
    const checkLifeAccess = ops.canUserAccessLifePlan || canUserAccessLifePlan;
    const hasLifeAccess = await checkLifeAccess(supabase, auth.userId);
    return res.status(200).json(jsonRpcResult(id, {
      tools: getToolsForUser(Boolean(hasLifeAccess)),
    }));
  }

  if (method === 'tools/call') {
    const toolName = String(params?.name || '').trim();
    const args = params?.arguments && typeof params.arguments === 'object' ? params.arguments : {};
    const tool = [...MCP_TOOLS, ...LIFE_MCP_TOOLS].find((entry) => entry.name === toolName);
    if (!tool) {
      return res.status(200).json(jsonRpcError(id, -32602, `Unknown tool: ${toolName}`));
    }

    if (!auth.scopes.includes(tool.requiredScope)) {
      return res.status(403).json(jsonRpcError(id, -32003, `Missing required scope: ${tool.requiredScope}.`));
    }

    const isLifeTool = LIFE_MCP_TOOLS.some((entry) => entry.name === toolName);
    if (isLifeTool) {
      const checkLifeAccess = ops.canUserAccessLifePlan || canUserAccessLifePlan;
      const hasLifeAccess = await checkLifeAccess(supabase, auth.userId);
      if (!hasLifeAccess) {
        return res.status(403).json(jsonRpcError(id, -32003, 'Life Plan is not enabled for this account.'));
      }
    }

    try {
      let payload;
      if (toolName === 'list_projects') {
        const projects = await ops.listAccessibleProjects(supabase, auth.userId);
        payload = { ok: true, projects };
      } else if (toolName === 'list_tasks') {
        payload = await ops.listExternalTasks(supabase, auth.userId, {
          projectId: args.projectId || null,
          status: args.status || 'Open',
          onlyReminders: Boolean(args.onlyReminders),
          limit: args.limit,
        });
      } else if (toolName === 'create_task') {
        payload = await ops.createExternalTask(supabase, auth.userId, args, { via: 'mcp', now });
      } else if (toolName === 'complete_task') {
        payload = await ops.completeExternalTask(supabase, auth.userId, args.todoId);
      } else if (toolName === 'list_life_pillars') {
        const listPillars = ops.listExternalLifePillars || listExternalLifePillars;
        payload = await listPillars(supabase, auth.userId);
      } else if (toolName === 'capture_life_inbox') {
        const captureInbox = ops.captureExternalLifeInboxItem || captureExternalLifeInboxItem;
        payload = await captureInbox(supabase, auth.userId, args, { via: 'mcp' });
      }

      if (!payload?.ok) {
        return res.status(200).json(jsonRpcResult(id, {
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ error: payload?.error || 'Tool execution failed.', status: payload?.status || 400 }) }],
        }));
      }

      return res.status(200).json(jsonRpcResult(id, {
        isError: false,
        content: [{ type: 'text', text: JSON.stringify(payload) }],
      }));
    } catch {
      return res.status(200).json(jsonRpcResult(id, {
        isError: true,
        content: [{ type: 'text', text: JSON.stringify({ error: 'Internal tool execution error.' }) }],
      }));
    }
  }

  return res.status(200).json(jsonRpcError(id, -32601, `Method not found: ${method}`));
};

export default createMcpServerHandler();
