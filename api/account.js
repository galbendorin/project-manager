import { applyApiCors } from './_auth.js';
import defaultExportHandler from './_accountExport.js';

export function resolveAccountOp(req = {}) {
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

export function createAccountHandler({ handleExport = defaultExportHandler } = {}) {
  return async function handleAccount(req, res) {
    if (resolveAccountOp(req) === 'export') return handleExport(req, res);
    applyApiCors(req, res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    return res.status(404).json({ error: 'Unknown account operation.' });
  };
}

export default createAccountHandler();
