const ownerError = () => Object.assign(new Error('Your session changed. Sign in again to sync these groceries.'), { code: 'JOURNAL_OWNER_CHANGED' });

const quotePostgrestValue = (value) => (
  `"${String(value ?? '').replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`
);

const buildCursorFilter = ({ createdAt, id }) => {
  const quotedCreatedAt = quotePostgrestValue(createdAt);
  const quotedId = quotePostgrestValue(id);
  return `created_at.lt.${quotedCreatedAt},and(created_at.eq.${quotedCreatedAt},id.lt.${quotedId})`;
};

const parseContentRangeTotal = (header) => {
  const match = typeof header === 'string' ? header.trim().match(/\/(\d+)$/) : null;
  if (!match) return null;
  const total = Number(match[1]);
  return Number.isSafeInteger(total) && total >= 0 ? total : null;
};

// Pin the bearer token at dispatch. Calling the shared Supabase RPC builder
// would allow its internal auth await to select a different user's session.
export function createShoppingSessionTransport({ supabaseClient, userId, getCurrentUserId, url, anonKey,
  fetchImpl = globalThis.fetch, signal, pageSize = 1000, maxPages = 50 } = {}) {
  const safePageSize = Number.isSafeInteger(pageSize) && pageSize > 0 ? pageSize : 1000;
  const safeMaxPages = Number.isSafeInteger(maxPages) && maxPages > 0 ? maxPages : 50;
  const assertOwner = () => {
    if (!userId || signal?.aborted || getCurrentUserId() !== userId) throw ownerError();
  };
  const requestWithResponse = async (path, init = {}) => {
    assertOwner();
    const { data, error } = await supabaseClient.auth.getSession();
    if (error) throw error;
    assertOwner();
    if (data?.session?.user?.id !== userId || !data.session.access_token) throw ownerError();
    const pending = fetchImpl(`${url}/rest/v1/${path}`, { ...init, signal,
      headers: { ...(init.headers || {}), apikey: anonKey, Authorization: `Bearer ${data.session.access_token}`, 'Content-Type': 'application/json' } });
    const response = await pending;
    const body = await response.json();
    assertOwner();
    if (!response.ok) throw Object.assign(new Error(body?.message || 'Unable to sync groceries.'), { code: body?.code, status: response.status });
    return { body, response };
  };
  const request = async (path, init = {}) => (await requestWithResponse(path, init)).body;
  return {
    rpc: async (name, args) => {
      if (!['apply_shopping_list_add_v3', 'reconcile_shopping_contribution_v1'].includes(name)) {
        return { data: null, error: new Error('Unsupported Shopping operation.') };
      }
      try { return { data: await request(`rpc/${name}`, { method: 'POST', body: JSON.stringify(args) }), error: null }; }
      catch (error) { return { data: null, error }; }
    },
    readProject: async projectId => {
      const collected = [];
      const seenIds = new Set();
      let cursor = null;
      for (let page = 0; page < safeMaxPages; page += 1) {
        const query = new URLSearchParams({
          select: '*',
          project_id: `eq.${projectId}`,
          order: 'created_at.desc,id.desc',
          limit: String(safePageSize),
        });
        if (cursor) {
          query.set('or', `(${buildCursorFilter(cursor)})`);
        }
        const { body: rows, response } = await requestWithResponse(`manual_todos?${query}`, {
          headers: { Prefer: 'count=exact' },
        });
        if (!Array.isArray(rows) || rows.some(row => row.project_id !== projectId)) {
          throw new Error('Unable to confirm this grocery list.');
        }
        for (const row of rows) {
          const rowId = row?.id;
          if (rowId) {
            if (seenIds.has(rowId)) continue;
            seenIds.add(rowId);
          }
          collected.push(row);
        }
        if (rows.length === 0) return collected;
        const total = parseContentRangeTotal(response?.headers?.get?.('content-range'));
        if (total !== null) {
          if (rows.length >= total) return collected;
        } else if (rows.length < safePageSize) {
          return collected;
        }
        const lastRow = rows[rows.length - 1];
        const nextCreatedAt = lastRow?.created_at == null ? '' : String(lastRow.created_at);
        const nextId = lastRow?.id == null ? '' : String(lastRow.id);
        if (!nextCreatedAt || !nextId || (cursor && cursor.createdAt === nextCreatedAt && cursor.id === nextId)) {
          throw new Error('Unable to confirm this grocery list.');
        }
        cursor = { createdAt: nextCreatedAt, id: nextId };
      }
      throw new Error('Unable to confirm this grocery list.');
    },
  };
}
