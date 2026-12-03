import { applyApiCors } from './_auth.js';
import defaultOrganizationHandler, { ORGANIZATION_OPERATIONS } from './_organizations.js';

export function resolveOrganizationOp(req = {}) {
  const value = req.query?.op;
  const queryOp = Array.isArray(value) ? value.at(-1) : value;
  if (queryOp !== undefined) return String(queryOp ?? '').trim().toLowerCase();
  try {
    const ops = new URL(req.url || '', 'http://localhost').searchParams.getAll('op');
    return String(ops.at(-1) ?? '').trim().toLowerCase();
  } catch {
    return '';
  }
}

export function createOrganizationsDispatcher({ handleOperation = defaultOrganizationHandler } = {}) {
  return async function handleOrganizations(req, res) {
    const op = resolveOrganizationOp(req);
    if (ORGANIZATION_OPERATIONS.includes(op)) return handleOperation(req, res, op);
    applyApiCors(req, res);
    res.setHeader('Cache-Control', 'no-store');
    if (req.method === 'OPTIONS') return res.status(200).end();
    return res.status(404).json({ error: 'Unknown organisation operation.' });
  };
}

export default createOrganizationsDispatcher();
