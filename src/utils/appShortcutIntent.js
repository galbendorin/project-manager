const normalizeShortcutValue = (value = '') => String(value || '').trim().toLowerCase();

export const readAppShortcutIntent = (search = '') => {
  const params = new URLSearchParams(String(search || ''));
  const shortcut = normalizeShortcutValue(params.get('shortcut'));

  if (shortcut === 'tasks') {
    const focusTodoId = String(params.get('todoId') || '').trim();
    const intent = {
      key: 'tasks',
      initialTab: 'todo',
      openQuickCapture: false,
    };
    if (focusTodoId) {
      intent.focusTodoId = focusTodoId;
    }
    return intent;
  }

  if (shortcut === 'capture') {
    return {
      key: 'capture',
      initialTab: 'todo',
      openQuickCapture: true,
    };
  }

  return null;
};
