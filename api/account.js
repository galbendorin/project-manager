import { applyApiCors } from './_auth.js';
import defaultExportHandler from './_accountExport.js';
import defaultDeletionHandler from './_accountDeletion.js';
import defaultPatTokensHandler from './_patTokens.js';
import defaultQuickCaptureHandler from './_quickCapture.js';
import defaultMcpHandler from './_mcpServer.js';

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

export function createAccountHandler({
  handleExport = defaultExportHandler,
  handleDeletion = defaultDeletionHandler,
  handleTokens = defaultPatTokensHandler,
  handleQuickCapture = defaultQuickCaptureHandler,
  handleMcp = defaultMcpHandler,
} = {}) {
  return async function handleAccount(req, res) {
    const operation = resolveAccountOp(req);
    if (operation === 'export') return handleExport(req, res);
    if (operation === 'deletion-check' || operation === 'delete') return handleDeletion(req, res, operation);
    if (operation === 'tokens') return handleTokens(req, res);
    if (operation === 'quick-capture') return handleQuickCapture(req, res);
    if (operation === 'mcp') return handleMcp(req, res);
    applyApiCors(req, res);
    if (req.method === 'OPTIONS') return res.status(200).end();
    return res.status(404).json({ error: 'Unknown account operation.' });
  };
}

export default createAccountHandler();
