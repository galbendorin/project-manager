import React, { useEffect, useRef, useState } from 'react';

export default function TaskProjectAssignment({ todo, projects = [], allowUnassigned = true, canEdit, onUpdateTodo }) {
  const savedProject = todo.projectId || 'other';
  const [selection, setSelection] = useState(savedProject);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState('');
  const [failed, setFailed] = useState(false);
  const dirty = useRef(false);
  const busy = useRef(false);
  const selectionInput = useRef(null), saveButton = useRef(null), returnFocus = useRef(false);
  useEffect(() => {
    if (!saving && returnFocus.current) { returnFocus.current = false; selectionInput.current?.focus({ preventScroll: true }); }
  }, [saving]);
  const lifecycle = useRef({ active: true });
  useEffect(() => { const session = lifecycle.current = { active: true }; return () => { session.active = false; }; }, []);
  useEffect(() => { if (!dirty.current) setSelection(savedProject); }, [savedProject]);
  const options = projects.filter(project => project.id && project.name?.trim().toLowerCase() !== 'shopping list');
  const editable = canEdit && !todo.isDerived && !todo.planLink && !todo.meta?.projectPlanLink && todo.status !== 'Done'
    && ((allowUnassigned && savedProject !== 'other') || options.some(project => project.id !== savedProject));
  const validSelection = selection === 'other' ? allowUnassigned : options.some(project => project.id === selection);
  const chosenProject = validSelection ? selection : savedProject;
  const changed = chosenProject !== savedProject;
  const save = async (event) => {
    if (busy.current || !editable || !onUpdateTodo || !changed || !validSelection) return;
    const restoreFocus = event?.detail === 0 && typeof document !== 'undefined' && Boolean(saveButton.current) && document.activeElement === saveButton.current;
    const session = lifecycle.current;
    const projectId = selection === 'other' ? null : selection;
    busy.current = true; setSaving(true); setMessage(''); setFailed(false);
    try {
      const result = await onUpdateTodo(todo._id, 'projectId', projectId, { requireConfirmation: true });
      if (!session.active) return;
      if (result?.confirmed && result.updatedTodo?._id === todo._id && (result.updatedTodo.projectId || null) === projectId) {
        returnFocus.current = restoreFocus && typeof document !== 'undefined' && (document.activeElement === saveButton.current || document.activeElement === document.body);
        dirty.current = false;
        setMessage(`Project saved: ${options.find((project) => project.id === projectId)?.name || 'Other / no project'}.`);
      } else {
        setFailed(true); setMessage('Project was not saved. Your choice is kept; refresh the task or reconnect and retry.');
      }
    } catch {
      if (session.active) { setFailed(true); setMessage('Project was not saved. Your choice is kept; try again.'); }
    } finally {
      busy.current = false;
      if (session.active) setSaving(false);
    }
  };
  return <div className="task-project-assignment">
    <label className="block text-sm font-semibold text-slate-700"><span className="task-project-label">Project</span>
      {editable ? <select ref={selectionInput} aria-label="Task project" value={chosenProject} disabled={saving} onChange={(event) => { dirty.current = true; setSelection(event.target.value); setMessage(''); setFailed(false); }} className="mt-2 min-h-[44px] w-full min-w-0 rounded-lg border bg-white px-3 text-sm font-normal">
        {allowUnassigned ? <option value="other">Other / no project</option> : null}
        {options.map((project) => <option key={project.id} value={project.id}>{project.name}</option>)}
      </select> : <span className="mt-2 block text-sm font-normal">{todo.projectName || options.find((project) => project.id === todo.projectId)?.name || 'Other / no project'}</span>}
    </label>
    {editable ? <>
      {chosenProject !== 'other' && changed ? <p className="mt-2 text-xs text-slate-500">Project collaborators will be able to access this task and its checklists.</p> : null}
      {changed || saving || failed ? <div className="task-project-edit-actions"><button ref={saveButton} type="button" disabled={saving || !changed || !onUpdateTodo} onClick={save} className="task-editor-save">{saving ? 'Saving project…' : 'Save project'}</button></div> : null}
    </> : null}
    {message ? <p role={failed ? 'alert' : 'status'} className="mt-2 text-sm text-slate-600">{message}</p> : null}
  </div>;
}
