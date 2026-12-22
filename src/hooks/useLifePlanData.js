import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '../lib/supabase';
import {
  MANUAL_TODO_SELECT,
  MANUAL_TODO_WITH_REMINDERS_SELECT,
  TASK_REMINDER_MANUAL_TODO_FIELDS,
  isMissingRelationError,
  isMissingSchemaFieldError,
  mapManualTodoRow,
} from './projectData/manualTodoUtils';
import { isShoppingListProject } from '../utils/todoCommandCentre';
import {
  DEFAULT_KAIZEN_LANES,
  STARTER_LIFE_PILLARS,
  buildLifePillarTodoMeta,
  normalizeKaizenLanes,
  normalizeLifeCadence,
  normalizeLifeColor,
  stripLifePillarTodoMeta,
} from '../utils/lifePlan';
import { readCompleteTodoRows } from '../utils/todoSourceLoading';

const LIFE_PROFILE_SELECT = 'user_id, mission, vision, kaizen_lanes, created_at, updated_at';
const LIFE_PILLAR_SELECT = 'id, user_id, name, why_statement, color, cadence, linked_project_id, sort_order, archived_at, created_at, updated_at';
const LIFE_GOAL_SELECT = 'id, user_id, pillar_id, year, month, title, why_note, status, sort_order, created_at, updated_at';
const LIFE_TASK_LINK_SELECT = 'todo_id, user_id, pillar_id, goal_id, plan_year, plan_month, motivation, kaizen_lane, created_at, updated_at';
const LIFE_INBOX_SELECT = 'id, user_id, title, notes, motivation, mission_fit, pillar_id, drop_reason, status, promoted_todo_id, created_at, updated_at';

const LIFE_TABLE_NAMES = ['life_profiles', 'life_pillars', 'life_goals', 'life_task_links', 'life_inbox_items'];

async function readCompleteKeyedRows(
  makeQuery,
  { keyField = 'id', pageSize = 500, maxRows = 100000, isActive = () => true } = {},
) {
  const rows = [];
  const seen = new Set();
  let expectedCount;
  try {
    while (true) {
      if (!isActive()) return { data: [], count: 0, error: null, aborted: true };
      const result = await makeQuery().range(rows.length, rows.length + pageSize - 1);
      if (result.error) return result;
      if (!Number.isInteger(result.count) || result.count < 0 || result.count > maxRows) {
        return { error: new Error('The complete Life Plan dataset could not be confirmed. Retry loading.') };
      }
      if (expectedCount !== undefined && result.count !== expectedCount) {
        return { error: new Error('Life Plan data changed while loading. Retry loading.') };
      }
      expectedCount = result.count;
      if (!Array.isArray(result.data) || result.data.length > pageSize) {
        return { error: new Error('Life Plan loading returned an incomplete response.') };
      }
      for (const row of result.data) {
        const key = row?.[keyField];
        if (!key || seen.has(key)) {
          return { error: new Error('Life Plan data changed while paging. Retry loading.') };
        }
        seen.add(key);
        rows.push(row);
      }
      if (rows.length === expectedCount) return { data: rows, count: expectedCount, error: null };
      if (rows.length > expectedCount || !result.data.length) {
        return { error: new Error('Life Plan loading was incomplete. Retry loading.') };
      }
    }
  } catch (error) {
    return { error };
  }
}

const isMissingLifePlanTableError = (error) => {
  if (!error) return false;
  if (error.code === '42P01' || error.code === 'PGRST205') return true;
  return LIFE_TABLE_NAMES.some((table) => isMissingRelationError(error, table));
};

const mapProfile = (row = null) => ({
  mission: row?.mission || '',
  vision: row?.vision || '',
  kaizenLanes: normalizeKaizenLanes(row?.kaizen_lanes),
});

const mapPillar = (row = {}) => ({
  id: row.id,
  userId: row.user_id || '',
  name: row.name || '',
  whyStatement: row.why_statement || '',
  color: normalizeLifeColor(row.color),
  cadence: normalizeLifeCadence(row.cadence),
  linkedProjectId: row.linked_project_id || null,
  sortOrder: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0,
  archivedAt: row.archived_at || '',
  createdAt: row.created_at || '',
  updatedAt: row.updated_at || '',
});

const mapGoal = (row = {}) => ({
  id: row.id,
  userId: row.user_id || '',
  pillarId: row.pillar_id || '',
  year: Number(row.year) || new Date().getFullYear(),
  month: row.month === null || row.month === undefined ? null : Number(row.month),
  title: row.title || '',
  whyNote: row.why_note || '',
  status: ['active', 'achieved', 'paused', 'dropped'].includes(row.status) ? row.status : 'active',
  sortOrder: Number.isFinite(Number(row.sort_order)) ? Number(row.sort_order) : 0,
  createdAt: row.created_at || '',
  updatedAt: row.updated_at || '',
});

const mapTaskLink = (row = {}) => ({
  todoId: row.todo_id,
  userId: row.user_id || '',
  pillarId: row.pillar_id,
  goalId: row.goal_id || null,
  planYear: Number(row.plan_year) || new Date().getFullYear(),
  planMonth: Math.max(1, Math.min(12, Number(row.plan_month) || 1)),
  motivation: row.motivation === 'must' ? 'must' : 'want',
  kaizenLane: row.kaizen_lane || DEFAULT_KAIZEN_LANES[0],
  createdAt: row.created_at || '',
  updatedAt: row.updated_at || '',
});

const mapInboxItem = (row = {}) => ({
  id: row.id,
  userId: row.user_id || '',
  title: row.title || '',
  notes: row.notes || '',
  motivation: ['want', 'must', 'delegate'].includes(row.motivation) ? row.motivation : null,
  missionFit: ['aligned', 'not_mine'].includes(row.mission_fit) ? row.mission_fit : null,
  pillarId: row.pillar_id || null,
  dropReason: row.drop_reason || '',
  status: ['inbox', 'dropped', 'promoted'].includes(row.status) ? row.status : 'inbox',
  promotedTodoId: row.promoted_todo_id || null,
  createdAt: row.created_at || '',
  updatedAt: row.updated_at || '',
});

const hasPlanPromotionLink = (todo) => Boolean(todo?.meta && typeof todo.meta === 'object' && todo.meta.projectPlanLink);

export function useLifePlanData({ currentUserId } = {}) {
  const [profile, setProfile] = useState(() => mapProfile(null));
  const [pillars, setPillars] = useState([]);
  const [goals, setGoals] = useState([]);
  const [taskLinks, setTaskLinks] = useState([]);
  const [inboxItems, setInboxItems] = useState([]);
  const [projects, setProjects] = useState([]);
  const [shoppingProjectIds, setShoppingProjectIds] = useState(() => new Set());
  const [todos, setTodos] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const [schemaMissing, setSchemaMissing] = useState(false);

  const supportsRemindersRef = useRef(true);
  const ownerRef = useRef(currentUserId);
  ownerRef.current = currentUserId;

  const isCurrentOwner = useCallback((expectedUserId) => ownerRef.current === expectedUserId, []);

  const readManualTodos = useCallback(async (userId) => {
    const runRead = (selectClause) => readCompleteTodoRows(() => supabase
      .from('manual_todos')
      .select(selectClause, { count: 'exact' })
      .eq('user_id', userId)
      .order('created_at', { ascending: false })
      .order('id', { ascending: false }));

    const selectClause = supportsRemindersRef.current
      ? MANUAL_TODO_WITH_REMINDERS_SELECT
      : MANUAL_TODO_SELECT;

    let response = await runRead(selectClause);

    if (response.error && supportsRemindersRef.current && isMissingSchemaFieldError(response.error, TASK_REMINDER_MANUAL_TODO_FIELDS)) {
      supportsRemindersRef.current = false;
      response = await runRead(MANUAL_TODO_SELECT);
    }
    return response;
  }, []);

  const loadAll = useCallback(async () => {
    const userId = currentUserId;
    if (!userId) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError('');
    setSchemaMissing(false);
    try {
      const [profileRes, pillarsRes, goalsRes, linksRes, inboxRes, projectsRes, todosRes] = await Promise.all([
        supabase.from('life_profiles').select(LIFE_PROFILE_SELECT).eq('user_id', userId).maybeSingle(),
        supabase.from('life_pillars').select(LIFE_PILLAR_SELECT).eq('user_id', userId).order('sort_order', { ascending: true }).order('created_at', { ascending: true }),
        readCompleteTodoRows(() => supabase
          .from('life_goals')
          .select(LIFE_GOAL_SELECT, { count: 'exact' })
          .eq('user_id', userId)
          .order('sort_order', { ascending: true })
          .order('created_at', { ascending: true })
          .order('id', { ascending: true })),
        readCompleteKeyedRows(
          () => supabase
            .from('life_task_links')
            .select(LIFE_TASK_LINK_SELECT, { count: 'exact' })
            .eq('user_id', userId)
            .order('todo_id', { ascending: true }),
          { keyField: 'todo_id', isActive: () => isCurrentOwner(userId) },
        ),
        readCompleteTodoRows(() => supabase
          .from('life_inbox_items')
          .select(LIFE_INBOX_SELECT, { count: 'exact' })
          .eq('user_id', userId)
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })),
        readCompleteTodoRows(() => supabase
          .from('projects')
          .select('id, name, user_id', { count: 'exact' })
          .eq('user_id', userId)
          .order('name', { ascending: true })
          .order('id', { ascending: true })),
        readManualTodos(userId),
      ]);

      if (!isCurrentOwner(userId) || linksRes?.aborted) return;

      const lifeError = profileRes.error || pillarsRes.error || goalsRes.error || linksRes.error || inboxRes.error;
      if (lifeError) {
        if (isMissingLifePlanTableError(lifeError)) {
          setSchemaMissing(true);
          setLoading(false);
          return;
        }
        throw lifeError;
      }
      if (projectsRes.error) throw projectsRes.error;
      if (todosRes.error) throw todosRes.error;

      const allProjects = projectsRes.data || [];
      const shoppingIds = new Set(
        allProjects.filter((project) => isShoppingListProject(project)).map((project) => project.id),
      );
      const nonShoppingProjects = allProjects.filter((project) => !shoppingIds.has(project.id));

      setProfile(mapProfile(profileRes.data));
      setPillars((pillarsRes.data || []).map(mapPillar));
      setGoals((goalsRes.data || []).map(mapGoal));
      setTaskLinks((linksRes.data || []).map(mapTaskLink));
      setInboxItems((inboxRes.data || []).map(mapInboxItem));
      setProjects(nonShoppingProjects);
      setShoppingProjectIds(shoppingIds);
      setTodos((todosRes.data || []).map(mapManualTodoRow));
    } catch (cause) {
      if (isCurrentOwner(userId)) {
        setError(cause?.message || 'Unable to load Life Plan.');
      }
    } finally {
      if (isCurrentOwner(userId)) {
        setLoading(false);
      }
    }
  }, [currentUserId, isCurrentOwner, readManualTodos]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  const activePillars = useMemo(
    () => pillars
      .filter((pillar) => !pillar.archivedAt)
      .sort((a, b) => (a.sortOrder - b.sortOrder) || a.name.localeCompare(b.name)),
    [pillars],
  );

  const pillarsById = useMemo(
    () => new Map(pillars.map((pillar) => [pillar.id, pillar])),
    [pillars],
  );

  const todosById = useMemo(
    () => new Map(todos.map((todo) => [todo._id, todo])),
    [todos],
  );

  const linkedTodoIds = useMemo(
    () => new Set(taskLinks.map((link) => link.todoId)),
    [taskLinks],
  );

  const projectsById = useMemo(
    () => new Map(projects.map((project) => [project.id, project])),
    [projects],
  );

  const openInboxItems = useMemo(
    () => inboxItems.filter((item) => item.status === 'inbox'),
    [inboxItems],
  );

  const droppedInboxItems = useMemo(
    () => inboxItems.filter((item) => item.status === 'dropped'),
    [inboxItems],
  );

  const promotedInboxItems = useMemo(
    () => inboxItems.filter((item) => item.status === 'promoted'),
    [inboxItems],
  );

  const clearFeedback = useCallback(() => {
    setError('');
    setNotice('');
  }, []);

  const syncTodoMeta = useCallback(async (todo, nextMeta) => {
    if (!todo || hasPlanPromotionLink(todo)) return;
    const nowIso = new Date().toISOString();
    const { data, error: updateError } = await supabase
      .from('manual_todos')
      .update({ meta: nextMeta, updated_at: nowIso })
      .eq('id', todo._id)
      .eq('user_id', currentUserId)
      .select(supportsRemindersRef.current ? MANUAL_TODO_WITH_REMINDERS_SELECT : MANUAL_TODO_SELECT)
      .single();
    if (!updateError && data && isCurrentOwner(currentUserId)) {
      const mapped = mapManualTodoRow(data);
      setTodos((prev) => prev.map((item) => (item._id === mapped._id ? mapped : item)));
    }
  }, [currentUserId, isCurrentOwner]);

  const saveProfile = useCallback(async ({ mission, vision }) => {
    const userId = currentUserId;
    if (!userId) return false;
    setSaving(true);
    clearFeedback();
    try {
      const nowIso = new Date().toISOString();
      const { data, error: upsertError } = await supabase
        .from('life_profiles')
        .upsert({
          user_id: userId,
          mission: String(mission || '').trim(),
          vision: String(vision || '').trim(),
          kaizen_lanes: profile.kaizenLanes,
          updated_at: nowIso,
        }, { onConflict: 'user_id' })
        .select(LIFE_PROFILE_SELECT)
        .single();
      if (upsertError) throw upsertError;
      if (!isCurrentOwner(userId)) return false;
      setProfile(mapProfile(data));
      setNotice('Mission saved.');
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to save mission.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, profile.kaizenLanes]);

  const saveKaizenLanes = useCallback(async (nextLanes, { renames = {} } = {}) => {
    const userId = currentUserId;
    if (!userId) return false;
    const normalized = normalizeKaizenLanes(nextLanes);
    const normalizedSet = new Map(normalized.map((lane) => [lane.toLowerCase(), lane]));
    const fallbackLane = normalized[0] || DEFAULT_KAIZEN_LANES[0];

    setSaving(true);
    clearFeedback();
    try {
      const nowIso = new Date().toISOString();
      const { data, error: upsertError } = await supabase
        .from('life_profiles')
        .upsert({
          user_id: userId,
          mission: profile.mission,
          vision: profile.vision,
          kaizen_lanes: normalized,
          updated_at: nowIso,
        }, { onConflict: 'user_id' })
        .select(LIFE_PROFILE_SELECT)
        .single();
      if (upsertError) throw upsertError;
      if (!isCurrentOwner(userId)) return false;

      const idsByTarget = new Map();
      const targetByTodoId = new Map();

      taskLinks.forEach((link) => {
        const currentLane = String(link.kaizenLane || '').trim();
        const renamed = Object.prototype.hasOwnProperty.call(renames, currentLane)
          ? String(renames[currentLane] || '').trim()
          : '';
        let targetLane = '';
        if (renamed && normalizedSet.has(renamed.toLowerCase())) {
          targetLane = normalizedSet.get(renamed.toLowerCase());
        } else if (normalizedSet.has(currentLane.toLowerCase())) {
          targetLane = normalizedSet.get(currentLane.toLowerCase());
        } else {
          targetLane = fallbackLane;
        }
        if (targetLane !== currentLane) {
          targetByTodoId.set(link.todoId, targetLane);
          if (!idsByTarget.has(targetLane)) idsByTarget.set(targetLane, []);
          idsByTarget.get(targetLane).push(link.todoId);
        }
      });

      for (const [targetLane, todoIds] of idsByTarget.entries()) {
        const { error: updateError } = await supabase
          .from('life_task_links')
          .update({ kaizen_lane: targetLane, updated_at: nowIso })
          .in('todo_id', todoIds)
          .eq('user_id', userId);
        if (updateError) throw updateError;
      }

      if (!isCurrentOwner(userId)) return false;
      setProfile(mapProfile(data));
      if (targetByTodoId.size > 0) {
        setTaskLinks((prev) => prev.map((link) => (
          targetByTodoId.has(link.todoId)
            ? { ...link, kaizenLane: targetByTodoId.get(link.todoId), updatedAt: nowIso }
            : link
        )));
      }
      setNotice('Flow lanes saved.');
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to save flow lanes.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, profile.mission, profile.vision, taskLinks]);

  const seedStarterPillars = useCallback(async () => {
    const userId = currentUserId;
    if (!userId || activePillars.length > 0) return false;
    setSaving(true);
    clearFeedback();
    try {
      const payload = STARTER_LIFE_PILLARS.map((pillar, index) => ({
        user_id: userId,
        name: pillar.name,
        why_statement: pillar.whyStatement,
        color: pillar.color,
        cadence: pillar.cadence,
        sort_order: index,
      }));
      const { data, error: insertError } = await supabase
        .from('life_pillars')
        .insert(payload)
        .select(LIFE_PILLAR_SELECT);
      if (insertError) throw insertError;
      if (!isCurrentOwner(userId)) return false;
      const created = (data || []).map(mapPillar);
      setPillars((prev) => [...prev, ...created]);
      setNotice(`Loaded ${created.length} starter life pillars. Rename, recolour, or remove any of them anytime.`);
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to load starter pillars.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [activePillars.length, clearFeedback, currentUserId, isCurrentOwner]);

  const createPillar = useCallback(async ({ name, whyStatement = '', color, cadence = 'monthly', linkedProjectId = null }) => {
    const userId = currentUserId;
    const trimmedName = String(name || '').trim();
    if (!userId || !trimmedName) return null;
    setSaving(true);
    clearFeedback();
    try {
      const nextOrder = activePillars.reduce((max, item) => Math.max(max, item.sortOrder), -1) + 1;
      const { data, error: insertError } = await supabase
        .from('life_pillars')
        .insert({
          user_id: userId,
          name: trimmedName,
          why_statement: String(whyStatement || '').trim(),
          color: normalizeLifeColor(color),
          cadence: normalizeLifeCadence(cadence),
          linked_project_id: linkedProjectId || null,
          sort_order: nextOrder,
        })
        .select(LIFE_PILLAR_SELECT)
        .single();
      if (insertError) throw insertError;
      if (!isCurrentOwner(userId)) return null;
      const created = mapPillar(data);
      setPillars((prev) => [...prev, created]);
      setNotice(`Added pillar "${created.name}".`);
      return created;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to create life pillar.');
      return null;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [activePillars, clearFeedback, currentUserId, isCurrentOwner]);

  const updatePillar = useCallback(async (pillarId, patch = {}) => {
    const userId = currentUserId;
    const existing = pillarsById.get(pillarId);
    if (!userId || !existing) return false;
    setSaving(true);
    clearFeedback();
    try {
      const updatePayload = { updated_at: new Date().toISOString() };
      if (Object.prototype.hasOwnProperty.call(patch, 'name')) {
        const nextName = String(patch.name || '').trim();
        if (!nextName) throw new Error('Pillar name is required.');
        updatePayload.name = nextName;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'whyStatement')) {
        updatePayload.why_statement = String(patch.whyStatement || '').trim();
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'color')) {
        updatePayload.color = normalizeLifeColor(patch.color);
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'cadence')) {
        updatePayload.cadence = normalizeLifeCadence(patch.cadence);
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'linkedProjectId')) {
        updatePayload.linked_project_id = patch.linkedProjectId || null;
      }

      const { data, error: updateError } = await supabase
        .from('life_pillars')
        .update(updatePayload)
        .eq('id', pillarId)
        .eq('user_id', userId)
        .select(LIFE_PILLAR_SELECT)
        .single();
      if (updateError) throw updateError;
      if (!isCurrentOwner(userId)) return false;
      const updated = mapPillar(data);
      setPillars((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));

      if (updated.name !== existing.name || updated.color !== existing.color) {
        const affectedLinks = taskLinks.filter((link) => link.pillarId === updated.id);
        await Promise.all(
          affectedLinks.map((link) => {
            const todo = todosById.get(link.todoId);
            if (!todo || hasPlanPromotionLink(todo)) return Promise.resolve();
            return syncTodoMeta(todo, buildLifePillarTodoMeta(todo.meta, updated));
          }),
        );
      }
      setNotice(`Updated pillar "${updated.name}".`);
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to update life pillar.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, pillarsById, syncTodoMeta, taskLinks, todosById]);

  const reorderPillar = useCallback(async (pillarId, delta) => {
    const userId = currentUserId;
    if (!userId) return false;
    const index = activePillars.findIndex((item) => item.id === pillarId);
    const targetIndex = index + delta;
    if (index < 0 || targetIndex < 0 || targetIndex >= activePillars.length) return false;

    const current = activePillars[index];
    const neighbor = activePillars[targetIndex];
    const currentOrder = current.sortOrder === neighbor.sortOrder ? index : current.sortOrder;
    const neighborOrder = current.sortOrder === neighbor.sortOrder ? targetIndex : neighbor.sortOrder;

    setSaving(true);
    clearFeedback();
    try {
      const nowIso = new Date().toISOString();
      const [resA, resB] = await Promise.all([
        supabase.from('life_pillars').update({ sort_order: neighborOrder, updated_at: nowIso }).eq('id', current.id).eq('user_id', userId).select(LIFE_PILLAR_SELECT).single(),
        supabase.from('life_pillars').update({ sort_order: currentOrder, updated_at: nowIso }).eq('id', neighbor.id).eq('user_id', userId).select(LIFE_PILLAR_SELECT).single(),
      ]);
      if (resA.error) throw resA.error;
      if (resB.error) throw resB.error;
      if (!isCurrentOwner(userId)) return false;
      const updatedA = mapPillar(resA.data);
      const updatedB = mapPillar(resB.data);
      setPillars((prev) => prev.map((item) => {
        if (item.id === updatedA.id) return updatedA;
        if (item.id === updatedB.id) return updatedB;
        return item;
      }));
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to reorder pillars.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [activePillars, clearFeedback, currentUserId, isCurrentOwner]);

  const archivePillar = useCallback(async (pillarId) => {
    const userId = currentUserId;
    const existing = pillarsById.get(pillarId);
    if (!userId || !existing) return false;
    setSaving(true);
    clearFeedback();
    try {
      const nowIso = new Date().toISOString();
      const { data, error: updateError } = await supabase
        .from('life_pillars')
        .update({ archived_at: nowIso, updated_at: nowIso })
        .eq('id', pillarId)
        .eq('user_id', userId)
        .select(LIFE_PILLAR_SELECT)
        .single();
      if (updateError) throw updateError;
      if (!isCurrentOwner(userId)) return false;
      const updated = mapPillar(data);
      setPillars((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      setNotice(`Archived "${existing.name}". Completed history stays in Yearly Done Wall.`);
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to archive pillar.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, pillarsById]);

  const createGoal = useCallback(async ({ pillarId, year, month = null, title, whyNote = '' }) => {
    const userId = currentUserId;
    const trimmedTitle = String(title || '').trim();
    if (!userId || !pillarId || !trimmedTitle) return null;
    setSaving(true);
    clearFeedback();
    try {
      const { data, error: insertError } = await supabase
        .from('life_goals')
        .insert({
          user_id: userId,
          pillar_id: pillarId,
          year: Number(year),
          month: month ? Number(month) : null,
          title: trimmedTitle,
          why_note: String(whyNote || '').trim(),
          status: 'active',
        })
        .select(LIFE_GOAL_SELECT)
        .single();
      if (insertError) throw insertError;
      if (!isCurrentOwner(userId)) return null;
      const created = mapGoal(data);
      setGoals((prev) => [...prev, created]);
      return created;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to add goal.');
      return null;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  const updateGoal = useCallback(async (goalId, patch = {}) => {
    const userId = currentUserId;
    if (!userId || !goalId) return false;
    setSaving(true);
    clearFeedback();
    try {
      const updatePayload = { updated_at: new Date().toISOString() };
      if (Object.prototype.hasOwnProperty.call(patch, 'title')) updatePayload.title = String(patch.title || '').trim();
      if (Object.prototype.hasOwnProperty.call(patch, 'whyNote')) updatePayload.why_note = String(patch.whyNote || '').trim();
      if (Object.prototype.hasOwnProperty.call(patch, 'status')) updatePayload.status = patch.status;
      const { data, error: updateError } = await supabase
        .from('life_goals')
        .update(updatePayload)
        .eq('id', goalId)
        .eq('user_id', userId)
        .select(LIFE_GOAL_SELECT)
        .single();
      if (updateError) throw updateError;
      if (!isCurrentOwner(userId)) return false;
      const updated = mapGoal(data);
      setGoals((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to update goal.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  const deleteGoal = useCallback(async (goalId) => {
    const userId = currentUserId;
    if (!userId || !goalId) return false;
    setSaving(true);
    clearFeedback();
    try {
      const { error: deleteError } = await supabase
        .from('life_goals')
        .delete()
        .eq('id', goalId)
        .eq('user_id', userId);
      if (deleteError) throw deleteError;
      if (!isCurrentOwner(userId)) return false;
      setGoals((prev) => prev.filter((item) => item.id !== goalId));
      setTaskLinks((prev) => prev.map((link) => (link.goalId === goalId ? { ...link, goalId: null } : link)));
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to delete goal.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  const createLifeTask = useCallback(async ({
    pillarId,
    goalId = null,
    year,
    month,
    title,
    description = '',
    dueDate = '',
    remindAt = '',
    reminderTimezone = '',
    motivation = 'want',
    kaizenLane = '',
    projectId = null,
  }) => {
    const userId = currentUserId;
    const pillar = pillarsById.get(pillarId);
    const trimmedTitle = String(title || '').trim();
    if (!userId || !pillar || !trimmedTitle) return null;
    const resolvedLane = String(kaizenLane || profile.kaizenLanes[0] || DEFAULT_KAIZEN_LANES[0]).trim().slice(0, 60) || DEFAULT_KAIZEN_LANES[0];
    setSaving(true);
    clearFeedback();
    let createdTodoId = null;
    try {
      const insertPayload = {
        user_id: userId,
        project_id: projectId || null,
        title: trimmedTitle,
        description: String(description || '').trim(),
        due_date: dueDate || null,
        owner_text: '',
        assignee_user_id: userId,
        status: 'Open',
        recurrence: null,
        meta: buildLifePillarTodoMeta({}, pillar),
      };

      if (supportsRemindersRef.current) {
        insertPayload.remind_at = remindAt || null;
        insertPayload.reminder_timezone = remindAt ? (reminderTimezone || 'Europe/London') : null;
        insertPayload.reminder_sent_at = null;
      }

      let todoRes = await supabase
        .from('manual_todos')
        .insert(insertPayload)
        .select(supportsRemindersRef.current ? MANUAL_TODO_WITH_REMINDERS_SELECT : MANUAL_TODO_SELECT)
        .single();

      if (todoRes.error && supportsRemindersRef.current && isMissingSchemaFieldError(todoRes.error, TASK_REMINDER_MANUAL_TODO_FIELDS)) {
        supportsRemindersRef.current = false;
        delete insertPayload.remind_at;
        delete insertPayload.reminder_timezone;
        delete insertPayload.reminder_sent_at;
        todoRes = await supabase
          .from('manual_todos')
          .insert(insertPayload)
          .select(MANUAL_TODO_SELECT)
          .single();
      }

      if (todoRes.error || !todoRes.data) throw (todoRes.error || new Error('Task create failed.'));
      createdTodoId = todoRes.data.id;

      const linkRes = await supabase
        .from('life_task_links')
        .insert({
          todo_id: createdTodoId,
          user_id: userId,
          pillar_id: pillar.id,
          goal_id: goalId || null,
          plan_year: Number(year),
          plan_month: Number(month),
          motivation: motivation === 'must' ? 'must' : 'want',
          kaizen_lane: resolvedLane,
        })
        .select(LIFE_TASK_LINK_SELECT)
        .single();

      if (linkRes.error || !linkRes.data) {
        await supabase.from('manual_todos').delete().eq('id', createdTodoId).eq('user_id', userId);
        throw (linkRes.error || new Error('Unable to link task to pillar.'));
      }

      if (!isCurrentOwner(userId)) return null;
      const mappedTodo = mapManualTodoRow(todoRes.data);
      const mappedLink = mapTaskLink(linkRes.data);
      setTodos((prev) => [mappedTodo, ...prev]);
      setTaskLinks((prev) => [...prev, mappedLink]);
      setNotice(`Added "${mappedTodo.title}" to ${pillar.name}.`);
      return { todo: mappedTodo, link: mappedLink };
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to create task.');
      return null;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, pillarsById, profile.kaizenLanes]);

  const linkExistingTask = useCallback(async ({
    todoId,
    pillarId,
    goalId = null,
    year,
    month,
    motivation = 'want',
    kaizenLane = '',
  }) => {
    const userId = currentUserId;
    const pillar = pillarsById.get(pillarId);
    const todo = todosById.get(todoId);
    if (!userId || !pillar || !todo) return false;
    const resolvedLane = String(kaizenLane || profile.kaizenLanes[0] || DEFAULT_KAIZEN_LANES[0]).trim().slice(0, 60) || DEFAULT_KAIZEN_LANES[0];
    setSaving(true);
    clearFeedback();
    try {
      const { data, error: linkError } = await supabase
        .from('life_task_links')
        .insert({
          todo_id: todoId,
          user_id: userId,
          pillar_id: pillarId,
          goal_id: goalId || null,
          plan_year: Number(year),
          plan_month: Number(month),
          motivation: motivation === 'must' ? 'must' : 'want',
          kaizen_lane: resolvedLane,
        })
        .select(LIFE_TASK_LINK_SELECT)
        .single();
      if (linkError) throw linkError;
      if (!isCurrentOwner(userId)) return false;
      const mappedLink = mapTaskLink(data);
      setTaskLinks((prev) => [...prev.filter((item) => item.todoId !== todoId), mappedLink]);
      await syncTodoMeta(todo, buildLifePillarTodoMeta(todo.meta, pillar));
      setNotice(`Linked "${todo.title}" to ${pillar.name}.`);
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to link existing task.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, pillarsById, profile.kaizenLanes, syncTodoMeta, todosById]);

  const updateLifeTaskLink = useCallback(async (todoId, patch = {}) => {
    const userId = currentUserId;
    const existing = taskLinks.find((item) => item.todoId === todoId);
    if (!userId || !existing) return false;
    setSaving(true);
    clearFeedback();
    try {
      const nextPillarId = patch.pillarId || existing.pillarId;
      const updatePayload = { updated_at: new Date().toISOString() };
      if (Object.prototype.hasOwnProperty.call(patch, 'pillarId')) updatePayload.pillar_id = nextPillarId;
      if (Object.prototype.hasOwnProperty.call(patch, 'goalId')) updatePayload.goal_id = patch.goalId || null;
      else if (nextPillarId !== existing.pillarId) updatePayload.goal_id = null;
      if (Object.prototype.hasOwnProperty.call(patch, 'planYear')) updatePayload.plan_year = Number(patch.planYear);
      if (Object.prototype.hasOwnProperty.call(patch, 'planMonth')) updatePayload.plan_month = Number(patch.planMonth);
      if (Object.prototype.hasOwnProperty.call(patch, 'motivation')) {
        updatePayload.motivation = patch.motivation === 'must' ? 'must' : 'want';
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'kaizenLane')) {
        const cleanedLane = String(patch.kaizenLane || '').trim().slice(0, 60);
        if (!cleanedLane) throw new Error('Flow lane cannot be empty.');
        updatePayload.kaizen_lane = cleanedLane;
      }

      const { data, error: updateError } = await supabase
        .from('life_task_links')
        .update(updatePayload)
        .eq('todo_id', todoId)
        .eq('user_id', userId)
        .select(LIFE_TASK_LINK_SELECT)
        .single();
      if (updateError) throw updateError;
      if (!isCurrentOwner(userId)) return false;
      const updated = mapTaskLink(data);
      setTaskLinks((prev) => prev.map((item) => (item.todoId === todoId ? updated : item)));
      if (updated.pillarId !== existing.pillarId) {
        const nextPillar = pillarsById.get(updated.pillarId);
        const todo = todosById.get(todoId);
        if (nextPillar && todo) {
          await syncTodoMeta(todo, buildLifePillarTodoMeta(todo.meta, nextPillar));
        }
      }
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to update task link.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, pillarsById, syncTodoMeta, taskLinks, todosById]);

  const unlinkLifeTask = useCallback(async (todoId) => {
    const userId = currentUserId;
    if (!userId || !todoId) return false;
    setSaving(true);
    clearFeedback();
    try {
      const { error: deleteError } = await supabase
        .from('life_task_links')
        .delete()
        .eq('todo_id', todoId)
        .eq('user_id', userId);
      if (deleteError) throw deleteError;
      if (!isCurrentOwner(userId)) return false;
      setTaskLinks((prev) => prev.filter((item) => item.todoId !== todoId));
      const todo = todosById.get(todoId);
      if (todo) {
        await syncTodoMeta(todo, stripLifePillarTodoMeta(todo.meta));
      }
      setNotice('Task removed from Life Plan (the task itself stays in Tasks).');
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to unlink task.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, syncTodoMeta, todosById]);

  const rolloverMonthTasks = useCallback(async ({
    actions = [],
    targetYear,
    targetMonth,
    resetLaneTo = '',
  } = {}) => {
    const userId = currentUserId;
    if (!userId || !Array.isArray(actions) || actions.length === 0) return false;
    const moveIds = actions.filter((entry) => entry?.decision === 'move' && entry.todoId).map((entry) => entry.todoId);
    const unlinkIds = actions.filter((entry) => entry?.decision === 'unlink' && entry.todoId).map((entry) => entry.todoId);
    if (moveIds.length === 0 && unlinkIds.length === 0) {
      setNotice('No rollover changes applied.');
      return true;
    }

    setSaving(true);
    clearFeedback();
    try {
      const nowIso = new Date().toISOString();
      const cleanedResetLane = String(resetLaneTo || '').trim().slice(0, 60);

      if (moveIds.length > 0) {
        const updatePayload = {
          plan_year: Number(targetYear),
          plan_month: Number(targetMonth),
          updated_at: nowIso,
        };
        if (cleanedResetLane) {
          updatePayload.kaizen_lane = cleanedResetLane;
        }
        const { error: moveError } = await supabase
          .from('life_task_links')
          .update(updatePayload)
          .in('todo_id', moveIds)
          .eq('user_id', userId);
        if (moveError) throw moveError;
      }

      if (unlinkIds.length > 0) {
        const { error: unlinkError } = await supabase
          .from('life_task_links')
          .delete()
          .in('todo_id', unlinkIds)
          .eq('user_id', userId);
        if (unlinkError) throw unlinkError;

        await Promise.all(
          unlinkIds.map((id) => {
            const todo = todosById.get(id);
            if (!todo || hasPlanPromotionLink(todo)) return Promise.resolve();
            return syncTodoMeta(todo, stripLifePillarTodoMeta(todo.meta));
          }),
        );
      }

      if (!isCurrentOwner(userId)) return false;
      const moveSet = new Set(moveIds);
      const unlinkSet = new Set(unlinkIds);
      setTaskLinks((prev) => prev
        .filter((link) => !unlinkSet.has(link.todoId))
        .map((link) => (
          moveSet.has(link.todoId)
            ? {
                ...link,
                planYear: Number(targetYear),
                planMonth: Number(targetMonth),
                ...(cleanedResetLane ? { kaizenLane: cleanedResetLane } : {}),
                updatedAt: nowIso,
              }
            : link
        )));

      const summary = [];
      if (moveIds.length > 0) summary.push(`moved ${moveIds.length}`);
      if (unlinkIds.length > 0) summary.push(`unlinked ${unlinkIds.length}`);
      setNotice(`Rollover complete: ${summary.join(', ')}.`);
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to apply rollover.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner, syncTodoMeta, todosById]);

  const createInboxItem = useCallback(async ({
    title,
    notes = '',
    pillarId = null,
    motivation = null,
    missionFit = null,
  }) => {
    const userId = currentUserId;
    const trimmedTitle = String(title || '').trim();
    if (!userId || !trimmedTitle) return null;
    setSaving(true);
    clearFeedback();
    try {
      const { data, error: insertError } = await supabase
        .from('life_inbox_items')
        .insert({
          user_id: userId,
          title: trimmedTitle,
          notes: String(notes || '').trim(),
          pillar_id: pillarId || null,
          motivation: ['want', 'must', 'delegate'].includes(motivation) ? motivation : null,
          mission_fit: ['aligned', 'not_mine'].includes(missionFit) ? missionFit : null,
          status: 'inbox',
          drop_reason: '',
        })
        .select(LIFE_INBOX_SELECT)
        .single();
      if (insertError) throw insertError;
      if (!isCurrentOwner(userId)) return null;
      const created = mapInboxItem(data);
      setInboxItems((prev) => [created, ...prev]);
      setNotice(`Captured "${created.title}" in Kaizen Inbox.`);
      return created;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to add inbox item.');
      return null;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  const updateInboxItem = useCallback(async (itemId, patch = {}) => {
    const userId = currentUserId;
    if (!userId || !itemId) return false;
    setSaving(true);
    clearFeedback();
    try {
      const updatePayload = { updated_at: new Date().toISOString() };
      if (Object.prototype.hasOwnProperty.call(patch, 'title')) {
        const nextTitle = String(patch.title || '').trim();
        if (!nextTitle) throw new Error('Title cannot be empty.');
        updatePayload.title = nextTitle;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'notes')) {
        updatePayload.notes = String(patch.notes || '').trim();
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'motivation')) {
        updatePayload.motivation = ['want', 'must', 'delegate'].includes(patch.motivation) ? patch.motivation : null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'missionFit')) {
        updatePayload.mission_fit = ['aligned', 'not_mine'].includes(patch.missionFit) ? patch.missionFit : null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'pillarId')) {
        updatePayload.pillar_id = patch.pillarId || null;
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'dropReason')) {
        updatePayload.drop_reason = String(patch.dropReason || '').trim().slice(0, 500);
      }
      if (Object.prototype.hasOwnProperty.call(patch, 'status')) {
        updatePayload.status = patch.status;
      }

      const { data, error: updateError } = await supabase
        .from('life_inbox_items')
        .update(updatePayload)
        .eq('id', itemId)
        .eq('user_id', userId)
        .select(LIFE_INBOX_SELECT)
        .single();
      if (updateError) throw updateError;
      if (!isCurrentOwner(userId)) return false;
      const updated = mapInboxItem(data);
      setInboxItems((prev) => prev.map((item) => (item.id === updated.id ? updated : item)));
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to update inbox item.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  const dropInboxItem = useCallback(async (itemId, { dropReason = '', motivation, missionFit } = {}) => {
    const patch = {
      status: 'dropped',
      dropReason,
    };
    if (motivation !== undefined) patch.motivation = motivation;
    if (missionFit !== undefined) patch.missionFit = missionFit;
    const ok = await updateInboxItem(itemId, patch);
    if (ok && isCurrentOwner(currentUserId)) {
      setNotice('Moved to Dropped consciously.');
    }
    return ok;
  }, [currentUserId, isCurrentOwner, updateInboxItem]);

  const restoreInboxItem = useCallback(async (itemId) => {
    const ok = await updateInboxItem(itemId, { status: 'inbox', dropReason: '' });
    if (ok && isCurrentOwner(currentUserId)) {
      setNotice('Restored to Kaizen Inbox.');
    }
    return ok;
  }, [currentUserId, isCurrentOwner, updateInboxItem]);

  const deleteInboxItem = useCallback(async (itemId) => {
    const userId = currentUserId;
    if (!userId || !itemId) return false;
    setSaving(true);
    clearFeedback();
    try {
      const { error: deleteError } = await supabase
        .from('life_inbox_items')
        .delete()
        .eq('id', itemId)
        .eq('user_id', userId);
      if (deleteError) throw deleteError;
      if (!isCurrentOwner(userId)) return false;
      setInboxItems((prev) => prev.filter((item) => item.id !== itemId));
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to delete inbox item.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  const promoteInboxItem = useCallback(async ({
    itemId,
    pillarId,
    goalId = null,
    year,
    month,
    motivation = 'want',
    kaizenLane = '',
    projectId = null,
    dueDate = '',
    remindAt = '',
    reminderTimezone = '',
  }) => {
    const userId = currentUserId;
    const item = inboxItems.find((entry) => entry.id === itemId);
    const pillar = pillarsById.get(pillarId);
    if (!userId || !item || !pillar) return false;

    const resolvedLane = String(kaizenLane || profile.kaizenLanes[0] || DEFAULT_KAIZEN_LANES[0]).trim().slice(0, 60) || DEFAULT_KAIZEN_LANES[0];
    const resolvedMotivation = motivation === 'must' ? 'must' : 'want';

    setSaving(true);
    clearFeedback();
    let createdTodoId = null;
    try {
      const insertPayload = {
        user_id: userId,
        project_id: projectId || null,
        title: item.title,
        description: item.notes || '',
        due_date: dueDate || null,
        owner_text: '',
        assignee_user_id: userId,
        status: 'Open',
        recurrence: null,
        meta: buildLifePillarTodoMeta({}, pillar),
      };
      if (supportsRemindersRef.current) {
        insertPayload.remind_at = remindAt || null;
        insertPayload.reminder_timezone = remindAt ? (reminderTimezone || 'Europe/London') : null;
        insertPayload.reminder_sent_at = null;
      }

      let todoRes = await supabase
        .from('manual_todos')
        .insert(insertPayload)
        .select(supportsRemindersRef.current ? MANUAL_TODO_WITH_REMINDERS_SELECT : MANUAL_TODO_SELECT)
        .single();

      if (todoRes.error && supportsRemindersRef.current && isMissingSchemaFieldError(todoRes.error, TASK_REMINDER_MANUAL_TODO_FIELDS)) {
        supportsRemindersRef.current = false;
        delete insertPayload.remind_at;
        delete insertPayload.reminder_timezone;
        delete insertPayload.reminder_sent_at;
        todoRes = await supabase
          .from('manual_todos')
          .insert(insertPayload)
          .select(MANUAL_TODO_SELECT)
          .single();
      }
      if (todoRes.error || !todoRes.data) throw (todoRes.error || new Error('Task create failed.'));
      createdTodoId = todoRes.data.id;

      const linkRes = await supabase
        .from('life_task_links')
        .insert({
          todo_id: createdTodoId,
          user_id: userId,
          pillar_id: pillar.id,
          goal_id: goalId || null,
          plan_year: Number(year),
          plan_month: Number(month),
          motivation: resolvedMotivation,
          kaizen_lane: resolvedLane,
        })
        .select(LIFE_TASK_LINK_SELECT)
        .single();

      if (linkRes.error || !linkRes.data) {
        await supabase.from('manual_todos').delete().eq('id', createdTodoId).eq('user_id', userId);
        throw (linkRes.error || new Error('Unable to link task to pillar.'));
      }

      const nowIso = new Date().toISOString();
      const inboxRes = await supabase
        .from('life_inbox_items')
        .update({
          status: 'promoted',
          promoted_todo_id: createdTodoId,
          pillar_id: pillar.id,
          motivation: resolvedMotivation,
          mission_fit: item.missionFit || 'aligned',
          updated_at: nowIso,
        })
        .eq('id', itemId)
        .eq('user_id', userId)
        .select(LIFE_INBOX_SELECT)
        .single();

      if (inboxRes.error || !inboxRes.data) {
        await supabase.from('life_task_links').delete().eq('todo_id', createdTodoId).eq('user_id', userId);
        await supabase.from('manual_todos').delete().eq('id', createdTodoId).eq('user_id', userId);
        throw (inboxRes.error || new Error('Unable to mark inbox item promoted.'));
      }
      if (!isCurrentOwner(userId)) return false;

      const mappedTodo = mapManualTodoRow(todoRes.data);
      const mappedLink = mapTaskLink(linkRes.data);
      const mappedInbox = mapInboxItem(inboxRes.data);
      setTodos((prev) => [mappedTodo, ...prev]);
      setTaskLinks((prev) => [...prev, mappedLink]);
      setInboxItems((prev) => prev.map((entry) => (entry.id === itemId ? mappedInbox : entry)));
      setNotice(`Promoted "${item.title}" to ${pillar.name}.`);
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to promote inbox item.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, inboxItems, isCurrentOwner, pillarsById, profile.kaizenLanes]);

  const toggleLifeTaskDone = useCallback(async (todo) => {
    const userId = currentUserId;
    if (!userId || !todo?._id) return false;
    clearFeedback();

    if (hasPlanPromotionLink(todo)) {
      setError('This task is promoted to a Project Plan. Complete or reopen it inside Tasks.');
      return false;
    }
    const nextStatus = todo.status === 'Done' ? 'Open' : 'Done';
    if (todo.recurrence && nextStatus === 'Done') {
      setError('Complete recurring tasks in Tasks so the next occurrence is created atomically.');
      return false;
    }

    setSaving(true);
    try {
      const nowIso = new Date().toISOString();
      const { data, error: updateError } = await supabase
        .from('manual_todos')
        .update({
          status: nextStatus,
          completed_at: nextStatus === 'Done' ? nowIso : null,
          updated_at: nowIso,
        })
        .eq('id', todo._id)
        .eq('user_id', userId)
        .select(supportsRemindersRef.current ? MANUAL_TODO_WITH_REMINDERS_SELECT : MANUAL_TODO_SELECT)
        .single();
      if (updateError) throw updateError;
      if (!isCurrentOwner(userId)) return false;
      const mapped = mapManualTodoRow(data);
      setTodos((prev) => prev.map((item) => (item._id === mapped._id ? mapped : item)));
      return true;
    } catch (cause) {
      if (isCurrentOwner(userId)) setError(cause?.message || 'Unable to update task status.');
      return false;
    } finally {
      if (isCurrentOwner(userId)) setSaving(false);
    }
  }, [clearFeedback, currentUserId, isCurrentOwner]);

  return {
    profile,
    pillars,
    activePillars,
    pillarsById,
    goals,
    taskLinks,
    inboxItems,
    openInboxItems,
    droppedInboxItems,
    promotedInboxItems,
    projects,
    projectsById,
    shoppingProjectIds,
    todos,
    todosById,
    linkedTodoIds,
    loading,
    saving,
    error,
    notice,
    schemaMissing,
    reload: loadAll,
    clearFeedback,
    saveProfile,
    saveKaizenLanes,
    seedStarterPillars,
    createPillar,
    updatePillar,
    reorderPillar,
    archivePillar,
    createGoal,
    updateGoal,
    deleteGoal,
    createLifeTask,
    linkExistingTask,
    updateLifeTaskLink,
    unlinkLifeTask,
    rolloverMonthTasks,
    createInboxItem,
    updateInboxItem,
    dropInboxItem,
    restoreInboxItem,
    deleteInboxItem,
    promoteInboxItem,
    toggleLifeTaskDone,
  };
}
