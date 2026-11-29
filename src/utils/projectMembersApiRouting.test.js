import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import {
  createProjectMembersHandler,
  resolveProjectMembersOp,
} from '../../api/project-members.js';

const createMockRes = () => ({
  statusCode: 200,
  headers: {},
  body: null,
  setHeader(key, value) {
    this.headers[key] = value;
  },
  status(code) {
    this.statusCode = code;
    return this;
  },
  json(payload) {
    this.body = payload;
    return this;
  },
  end() {
    return this;
  },
});

test('resolveProjectMembersOp resolves single and trailing rewritten op query parameters', () => {
  assert.equal(resolveProjectMembersOp({ query: { op: 'invite' } }), 'invite');
  assert.equal(resolveProjectMembersOp({ query: { op: ['remove', 'invite'] } }), 'invite');
  assert.equal(resolveProjectMembersOp({ url: '/api/project-members?op=remove&op=accept-pending' }), 'accept-pending');
  assert.equal(resolveProjectMembersOp({ url: '/api/project-members' }), '');
});

test('createProjectMembersHandler dispatches invite, remove, accept-pending, and rejects unknown operations', async () => {
  const calls = [];
  const handler = createProjectMembersHandler({
    handleInvite: async (req, res) => { calls.push(['invite', req.url]); return res.status(200).json({ op: 'invite' }); },
    handleRemove: async (req, res) => { calls.push(['remove', req.url]); return res.status(200).json({ op: 'remove' }); },
    handleAcceptPending: async (req, res) => { calls.push(['accept-pending', req.url]); return res.status(200).json({ op: 'accept-pending' }); },
    applyCors: (_req, res) => { res.setHeader('Vary', 'Origin'); },
  });

  const inviteRes = createMockRes();
  await handler({ method: 'POST', url: '/api/project-members?op=invite' }, inviteRes);
  assert.equal(inviteRes.statusCode, 200);
  assert.deepEqual(inviteRes.body, { op: 'invite' });

  const removeRes = createMockRes();
  await handler({ method: 'POST', query: { op: 'remove' } }, removeRes);
  assert.equal(removeRes.statusCode, 200);
  assert.deepEqual(removeRes.body, { op: 'remove' });

  const acceptRes = createMockRes();
  await handler({ method: 'POST', url: '/api/project-members?op=invite&op=accept-pending' }, acceptRes);
  assert.equal(acceptRes.statusCode, 200);
  assert.deepEqual(acceptRes.body, { op: 'accept-pending' });

  const optionsRes = createMockRes();
  await handler({ method: 'OPTIONS', url: '/api/project-members' }, optionsRes);
  assert.equal(optionsRes.statusCode, 200);
  assert.equal(optionsRes.headers.Vary, 'Origin');

  const unknownRes = createMockRes();
  await handler({ method: 'POST', url: '/api/project-members?op=other' }, unknownRes);
  assert.equal(unknownRes.statusCode, 404);
  assert.deepEqual(unknownRes.body, { error: 'Unknown project members operation.' });

  assert.deepEqual(calls.map(([op]) => op), ['invite', 'remove', 'accept-pending']);
});

test('api directory stays within Vercel Hobby 12-function cap and rewrites legacy project-members endpoints', () => {
  const apiDir = new URL('../../api/', import.meta.url);
  const topLevelFunctions = readdirSync(apiDir)
    .filter((name) => name.endsWith('.js') && !name.startsWith('_'));

  assert.ok(topLevelFunctions.length <= 12, `Expected <= 12 top-level Vercel functions, found ${topLevelFunctions.length}: ${topLevelFunctions.join(', ')}`);
  assert.equal(topLevelFunctions.includes('project-members.js'), true);

  const vercelConfig = JSON.parse(readFileSync(new URL('../../vercel.json', import.meta.url), 'utf8'));
  const rewrites = vercelConfig.rewrites || [];
  const spaFallbackIndex = rewrites.findIndex((rule) => rule.source === '/((?!api/).*)');
  assert.notEqual(spaFallbackIndex, -1);

  for (const [source, destination] of [
    ['/api/project-members-invite', '/api/project-members?op=invite'],
    ['/api/project-members-remove', '/api/project-members?op=remove'],
    ['/api/project-members-accept-pending', '/api/project-members?op=accept-pending'],
  ]) {
    const index = rewrites.findIndex((rule) => rule.source === source && rule.destination === destination);
    assert.ok(index >= 0 && index < spaFallbackIndex, `Missing rewrite for ${source} before SPA fallback`);
  }
});
