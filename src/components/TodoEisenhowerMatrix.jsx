import React, { useEffect, useRef, useState } from "react";
import { deadlineDescription, MATRIX_QUADRANTS, taskViewIdentity } from "../utils/todoEisenhower";
import TaskRecurrenceIndicator, { taskRepeatLabel } from './TaskRecurrenceIndicator';
import TaskReminderBadge from './TaskReminderBadge';
import TaskLifePillarBadge from './TaskLifePillarBadge';
import TaskChecklistBadge from "./TaskChecklistBadge";
import { useTodoMatrixLayout } from '../hooks/useTodoMatrixLayout';
import TodoQuadrantPanel from './TodoQuadrantPanel';
import TaskPlanningControls from './TaskPlanningControls';

const hasActiveTextSelection = () => {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return false;
  const selection = window.getSelection();
  return Boolean(selection && !selection.isCollapsed && selection.toString().length > 0);
};

export default function TodoEisenhowerMatrix({
  matrix,
  currentUserId,
  today,
  isMobile,
  isExternalView,
  onOpenTodo,
  onUpdateTodo,
  onOpenSourceTodo,
  onNotice,
  planningDrafts,
  onPlanningDraftChange,
  deadlineSaves,
  handleCompleteTodo,
  getChecklistSummary,
  transientTodos = [],
  renderCreation,
  readOnly = false,
  canEditTodo = () => true,
  canPlanTodo = canEditTodo,
}) {
  const [openRows, setOpenRows] = useState(new Set());
  const dragged = useRef(null);
  const pointerDrag = useRef(null);
  const titlePointer = useRef(null);
  const [selectableCardKey, setSelectableCardKey] = useState('');
  const [draggingTitle, setDraggingTitle] = useState('');
  const [dropTarget, setDropTarget] = useState("");
  const sections = useRef(new Map());
  const moveControls = useRef(new Map());
  const layout = useTodoMatrixLayout(isExternalView ? null : currentUserId, isMobile);
  const cancelDrag = () => { dragged.current = null; pointerDrag.current = null; setDraggingTitle(''); setDropTarget(''); };
  useEffect(() => { dragged.current = null; pointerDrag.current = null; setDraggingTitle(''); setDropTarget(''); }, [currentUserId, isExternalView, matrix.offline]);
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const cancel = (event) => { if (event.key === 'Escape') { dragged.current = null; pointerDrag.current = null; setDraggingTitle(''); setDropTarget(''); } };
    window.addEventListener('keydown', cancel); return () => window.removeEventListener('keydown', cancel);
  }, []);
  const moveTask = async (todo, quadrant) => {
    if (!canPlanTodo(todo)) return;
    const latest = matrix.groups.flatMap((group) => group.cards).find((card) => taskViewIdentity(card.todo) === taskViewIdentity(todo));
    if (!latest?.reference || latest.quadrant === quadrant || latest.completing || matrix.offline || isExternalView || matrix.pending[latest.reference.task_key]) return;
    if (await matrix.move(todo, quadrant))
      requestAnimationFrame(() =>
        { const control = moveControls.current.get(`${todo.projectId || "personal"}:${todo._id}`); const row = control?.closest('article'); const visible = row?.querySelector('.task-matrix-action'); visible?.focus({ preventScroll: true }); visible?.scrollIntoView({ block: 'nearest' }); },
      );
  };
  const pointerTarget = (event) => document.elementFromPoint(event.clientX, event.clientY)?.closest('[data-matrix-quadrant]')?.getAttribute('data-matrix-quadrant') || '';
  const startPointerDrag = (event, todo) => {
    if (!event.isPrimary || event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    pointerDrag.current = { pointerId: event.pointerId, todo, owner: currentUserId };
    setDraggingTitle(todo.title || 'Untitled');
  };
  const updatePointerDrag = (event) => {
    if (pointerDrag.current?.pointerId !== event.pointerId) return;
    event.preventDefault(); setDropTarget(pointerTarget(event));
  };
  const finishPointerDrag = (event) => {
    const active = pointerDrag.current;
    if (active?.pointerId !== event.pointerId) return;
    const target = pointerTarget(event);
    cancelDrag();
    if (event.currentTarget.hasPointerCapture?.(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId);
    if (active.owner === currentUserId && target) void moveTask(active.todo, target);
  };
  if (!matrix.ready && !isExternalView)
    return (
      <div className="p-4" role="status">
        <p>
          {matrix.loading
            ? "Loading your priorities…"
            : matrix.error || "Loading your priorities…"}
        </p>
        <button
          type="button"
          disabled={matrix.loading || matrix.offline}
          onClick={matrix.reload}
          className="mt-3 min-h-11 rounded-xl border px-4"
        >
          Retry loading
        </button>
      </div>
    );
  return (
    <div className="space-y-4 p-3 sm:p-4">
      <div className="task-matrix-intro text-sm text-slate-500"><details className="task-matrix-help"><summary>How the matrix works</summary><div>
        {readOnly ? "View tasks and priorities across your projects." : isExternalView
          ? "Read-only task overview. Personal priorities are private."
          : "Tasks start in Q2 · Make progress. Choose Q1 · Do now for your main priorities. Deadlines do not move tasks between quadrants."}
        {!isExternalView && !readOnly ? <span className="ml-1">Drag a card or its ⠿ handle to another quadrant, or use Move to.</span> : null}
        </div></details><button type="button" onClick={layout.reset} className="task-matrix-reset">Reset sizes</button>
      </div>
      {matrix.offline ? (
        <p role="status" className="text-sm text-amber-700">
          Offline — reconnect to move tasks. Last confirmed priorities are
          shown.
        </p>
      ) : null}
      {matrix.error ? (
        <div
          role="alert"
          className="rounded-xl border border-amber-200 bg-amber-50 p-3 text-sm"
        >
          {matrix.error}
          <button
            type="button"
            disabled={
              matrix.loading ||
              matrix.offline ||
              Object.keys(matrix.pending).length > 0
            }
            onClick={matrix.reload}
            className="ml-2 min-h-11 px-3 font-semibold underline"
          >
            Reload priorities
          </button>
        </div>
      ) : null}
      {isMobile ? (
        <nav aria-label="Matrix quadrants" className="grid grid-cols-2 gap-2">
          {matrix.groups.map((q, index) => (
            <button
              key={q.id}
              data-matrix-quadrant={q.id}
              type="button"
              className={`min-h-11 rounded-xl border px-3 text-left text-sm ${dropTarget === q.id ? 'border-indigo-500 bg-indigo-50' : 'bg-white'}`}
              onClick={() =>
                sections.current
                  .get(q.id)
                  ?.scrollIntoView({ block: "start", behavior: "smooth" })
              }
            >
              Q{index + 1} · {q.title} ({q.cards.length})
            </button>
          ))}
        </nav>
      ) : null}
      <div className={`grid items-start gap-4 ${isMobile ? "grid-cols-1" : "grid-cols-2"}`}>
        {matrix.groups.map((q, index) => (
            <TodoQuadrantPanel
              data-matrix-quadrant={q.id}
              key={q.id}
              title={`Q${index + 1} · ${q.title}`}
              label={q.label}
              count={q.cards.length}
              height={layout.heights[q.id]}
              limits={layout.limits}
              onHeightChange={(height) => layout.setHeight(q.id, height)}
              isMobile={isMobile}
              composer={renderCreation?.(q)}
              panelRef={(element) => {
                if (element) sections.current.set(q.id, element);
                else sections.current.delete(q.id);
              }}
              onDragOver={(event) => {
                if (!dragged.current) return;
                event.preventDefault();
                setDropTarget(q.id);
              }}
              onDragLeave={() => setDropTarget("")}
              onDrop={(event) => {
                event.preventDefault();
                const todo = dragged.current;
                dragged.current = null;
                setDropTarget("");
                if (todo) void moveTask(todo, q.id);
              }}
              className={dropTarget === q.id ? "border-indigo-400 bg-indigo-50" : "border-slate-200 bg-slate-50"}
            >
              <div className="task-matrix-list">
                {q.cards.map((card) => {
                  const {
                    todo,
                    reference,
                    overdue,
                    dueToday,
                    unclassified,
                    completing,
                  } = card;
                  const covered = !reference || (matrix.isKeyCovered ? matrix.isKeyCovered(reference.task_key) : true);
                  const saving = Boolean(matrix.pending[reference?.task_key]);
                  const cardKey = `${todo.projectId || "personal"}:${todo._id}`;
                  const canMove =
                    !isExternalView && canPlanTodo(todo) &&
                    !matrix.offline &&
                    !completing &&
                    covered &&
                    Boolean(reference) &&
                    !saving;
                  return (
                    <article
                      key={cardKey}
                      className="task-matrix-card"
                      draggable={!isMobile && canMove && selectableCardKey !== cardKey}
                      onPointerDown={(event) => { if (!isMobile && canMove && !event.target.closest('button,input,select,textarea,a,summary,.task-matrix-title')) startPointerDrag(event, todo); }}
                      onPointerMove={updatePointerDrag}
                      onPointerUp={finishPointerDrag}
                      onPointerCancel={cancelDrag}
                      onLostPointerCapture={cancelDrag}
                      onDragStart={(event) => { if (!canMove) { event.preventDefault(); return; } dragged.current = todo; event.dataTransfer.setData('text/plain', reference.task_key); event.dataTransfer.effectAllowed = 'move'; }}
                      onDragEnd={cancelDrag}
                    >
                      <div className="task-matrix-row">
                        {canMove ? <button type="button" draggable={false} style={{ touchAction: 'none' }} onPointerDown={event => startPointerDrag(event,todo)} onPointerMove={updatePointerDrag} onPointerUp={finishPointerDrag} onPointerCancel={cancelDrag} onLostPointerCapture={cancelDrag} aria-label={`Drag ${todo.title} to a quadrant`} title="Drag to a quadrant" className="task-matrix-handle">⠿</button> : <span aria-hidden="true" />}
                        {!isExternalView && canEditTodo(todo) ? <button type="button" aria-label={completing ? `Undo completion for ${todo.title}` : `Complete ${todo.title}`} onClick={() => handleCompleteTodo(todo,`matrix:${q.id}`,0)} className="task-matrix-complete">{completing ? '↶' : <span aria-hidden="true" />}</button> : <span />}
                        <div
                          role="button"
                          tabIndex={0}
                          draggable={false}
                          onMouseEnter={() => setSelectableCardKey(cardKey)}
                          onMouseLeave={(event) => {
                            if ((event.buttons & 1) === 0) {
                              setSelectableCardKey((current) => (current === cardKey ? '' : current));
                            }
                          }}
                          onPointerDown={(event) => {
                            if (event.button !== 0 && event.pointerType === 'mouse') return;
                            setSelectableCardKey(cardKey);
                            titlePointer.current = {
                              key: cardKey,
                              x: event.clientX ?? 0,
                              y: event.clientY ?? 0,
                              hadSelection: hasActiveTextSelection(),
                            };
                          }}
                          onClick={(event) => {
                            const down = titlePointer.current;
                            titlePointer.current = null;
                            if (hasActiveTextSelection()) return;
                            if (down?.key === cardKey) {
                              const dx = (event?.clientX ?? down.x) - down.x;
                              const dy = (event?.clientY ?? down.y) - down.y;
                              if (down.hadSelection || Math.hypot(dx, dy) > 4) return;
                            }
                            onOpenTodo(todo);
                          }}
                          onKeyDown={(event) => {
                            if (event.key === 'Enter' || event.key === ' ') {
                              event.preventDefault();
                              onOpenTodo(todo);
                            }
                          }}
                          title={todo.title || 'Untitled'}
                          aria-describedby={`matrix-info-${todo.projectId || 'personal'}-${todo._id}`}
                          className={`task-matrix-title ${completing ? 'line-through' : ''}`}
                        >
                          <span className="task-matrix-title-text">{todo.title || 'Untitled'}</span>
                        </div>
                        <div className="task-matrix-secondary"><span className="task-matrix-project" title={todo.projectName || 'Other'}>{todo.projectName || 'Other'}</span>
                        <div className="task-matrix-meta">
                          <span className={overdue ? 'task-overdue' : ''} title={deadlineDescription(todo,today)}>{todo.dueDate ? `${new Date(`${todo.dueDate}T12:00:00`).toLocaleDateString('en-GB',{day:'numeric',month:'short'})}${overdue ? ' · Overdue' : dueToday ? ' · Today' : ''}` : 'No deadline'}</span>
                          <TaskRecurrenceIndicator recurrence={todo.recurrence} compact />
                          <TaskReminderBadge todo={todo} compact />
                          <TaskLifePillarBadge todo={todo} compact />
                          <TaskChecklistBadge compact summary={getChecklistSummary?.(todo)} />
                        </div>
                        </div>
                        {!isExternalView && canPlanTodo(todo) && !completing ? <button type="button" className="task-matrix-action" aria-label={`Actions for ${todo.title}`} aria-expanded={openRows.has(taskViewIdentity(todo))} aria-controls={`matrix-actions-${todo.projectId || 'personal'}-${todo._id}`} disabled={saving || Boolean(deadlineSaves?.[todo._id])} onClick={() => setOpenRows(previous => { const next=new Set(previous); const key=taskViewIdentity(todo); if(next.has(key))next.delete(key);else next.add(key);return next; })}>•••</button> : <span />}
                      </div>
                      <span className="sr-only" id={`matrix-info-${todo.projectId || 'personal'}-${todo._id}`}>{deadlineDescription(todo,today)}{taskRepeatLabel(todo.recurrence) ? ` · Repeats ${taskRepeatLabel(todo.recurrence).toLowerCase()}` : ''}</span>
                      {saving || deadlineSaves?.[todo._id] ? <p role="status" className="task-matrix-feedback">Saving… Keep your input until confirmation.</p> : null}
                      <div className="task-matrix-actions" id={`matrix-actions-${todo.projectId || 'personal'}-${todo._id}`} hidden={!canPlanTodo(todo) || !openRows.has(taskViewIdentity(todo))}>
                        <p className="mt-2 text-xs text-slate-600">{todo.source || 'Manual'}{todo.owner ? ` · ${todo.owner}` : ''}{unclassified ? ' · Not prioritised yet' : ''}</p>
                      {!isExternalView && canPlanTodo(todo) && !completing ? (
                        <label className="mt-3 block text-xs text-slate-500">
                          <span>
                            {saving ? "Saving priority…" : "Move to…"}
                          </span>
                          <select
                            ref={(element) => {
                              const key = `${todo.projectId || "personal"}:${todo._id}`;
                              if (element)
                                moveControls.current.set(key, element);
                              else moveControls.current.delete(key);
                            }}
                            aria-label={`Move ${todo.title} to quadrant`}
                            disabled={!canMove}
                            value={card.quadrant}
                            onChange={(event) => {
                              void moveTask(todo, event.target.value);
                            }}
                            className="mt-1 min-h-11 w-full min-w-0 rounded-lg border border-slate-200 bg-white px-2 text-sm text-slate-700 disabled:bg-slate-50"
                          >
                            {MATRIX_QUADRANTS.map((option) => (
                              <option key={option.id} value={option.id}>
                                {option.label}
                              </option>
                            ))}
                          </select>
                          {!reference ? (
                            <span className="mt-1 block">
                              Save this task with a stable source ID before
                              setting its priority.
                            </span>
                          ) : null}
                        </label>
                      ) : null}
                      {!isExternalView && canPlanTodo(todo) && !completing ? <TaskPlanningControls todo={todo} matrix={matrix} today={today} deadlinePending={Boolean(deadlineSaves?.[todo._id])} draft={planningDrafts?.[taskViewIdentity(todo)]} onDraftChange={onPlanningDraftChange ? (field, value, expected) => onPlanningDraftChange(todo, field, value, expected) : undefined} onUpdateTodo={onUpdateTodo} onOpenSourceTodo={onOpenSourceTodo} onNotice={onNotice} /> : null}
                      </div>
                    </article>
                  );
                })}
                {!q.cards.length ? (
                  <p className="rounded-xl border border-dashed p-4 text-sm text-slate-500">
                    No tasks in this quadrant.
                  </p>
                ) : null}
              </div>
            </TodoQuadrantPanel>
        ))}
      </div>
      {!isExternalView && !readOnly && transientTodos.some(entry => canEditTodo(entry.todo)) ? (
        <div role="status" aria-live="polite" className="task-matrix-undo-toast">
          {transientTodos.filter(entry => canEditTodo(entry.todo)).map((entry) => (
            <div key={taskViewIdentity(entry.todo)} className="task-matrix-undo-toast-row">
              <span className="truncate">
                {entry.committing
                  ? `Saving “${entry.todo.title || 'Untitled'}”…`
                  : `Completed “${entry.todo.title || 'Untitled'}”`}
              </span>
              {!entry.committing ? (
                <button
                  type="button"
                  aria-label={`Undo completion for ${entry.todo.title}`}
                  onClick={() => handleCompleteTodo(entry.todo, entry.bucketKey, entry.displayIndex ?? 0)}
                >
                  Undo
                </button>
              ) : null}
            </div>
          ))}
        </div>
      ) : null}
      {draggingTitle ? <div className="fixed inset-x-3 bottom-3 z-[90] rounded-2xl border border-indigo-200 bg-white p-3 pb-[calc(.75rem+env(safe-area-inset-bottom))] shadow-2xl">
        <p role="status" className="mb-2 truncate text-sm font-medium">Drag “{draggingTitle}” to a quadrant, then release.</p>
        <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">{MATRIX_QUADRANTS.map((quadrant) => <div key={quadrant.id} data-matrix-quadrant={quadrant.id} className={`flex min-h-14 items-center justify-center rounded-xl border p-2 text-center text-sm font-semibold ${dropTarget === quadrant.id ? 'border-indigo-600 bg-indigo-100 text-indigo-900' : 'border-slate-200 bg-slate-50'}`}>{quadrant.title}</div>)}</div>
      </div> : null}
    </div>
  );
}
