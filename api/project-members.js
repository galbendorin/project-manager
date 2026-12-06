import { applyApiCors } from './_auth.js';
import defaultInviteHandler, { resolveProjectInviteRpcResponse } from './_projectMembersInvite.js';
import defaultRemoveHandler from './_projectMembersRemove.js';
import defaultAcceptPendingHandler, {
  PENDING_INVITE_ACCEPT_RATE_LIMIT,
  buildPendingInviteAcceptRateLimitKey,
  createPendingInviteAcceptHandler,
  hasVerifiedInviteEmail,
} from './_projectMembersAcceptPending.js';

export {
  PENDING_INVITE_ACCEPT_RATE_LIMIT,
  buildPendingInviteAcceptRateLimitKey,
  createPendingInviteAcceptHandler,
  hasVerifiedInviteEmail,
  resolveProjectInviteRpcResponse,
};

export const resolveProjectMembersOp = (req = {}) => {
  const rawQueryOp = Array.isArray(req.query?.op) ? req.query.op.at(-1) : req.query?.op;
  let requestedOp = String(rawQueryOp || '').trim().toLowerCase();
  if (!requestedOp && req.url) {
    try {
      const ops = new URL(req.url, 'http://localhost').searchParams.getAll('op');
      requestedOp = String(ops.at(-1) || '').trim().toLowerCase();
    } catch {
      requestedOp = '';
    }
  }
  return requestedOp;
};

export const createProjectMembersHandler = ({
  handleInvite = defaultInviteHandler,
  handleRemove = defaultRemoveHandler,
  handleAcceptPending = defaultAcceptPendingHandler,
  applyCors = applyApiCors,
} = {}) => async function handler(req, res) {
  const op = resolveProjectMembersOp(req);

  if (op === 'invite') {
    return handleInvite(req, res);
  }
  if (op === 'remove') {
    return handleRemove(req, res);
  }
  if (op === 'accept-pending') {
    return handleAcceptPending(req, res);
  }

  applyCors(req, res);
  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  return res.status(404).json({ error: 'Unknown project members operation.' });
};

export default createProjectMembersHandler();
