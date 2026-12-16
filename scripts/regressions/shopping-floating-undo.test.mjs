import test from 'node:test';
import assert from 'node:assert/strict';
import { React, act, create, mockTransport, sourceModules } from './react-source-runtime.mjs';

const textContent = (node) => {
  if (typeof node === 'string' || typeof node === 'number') return String(node);
  if (!node || !Array.isArray(node.children)) return '';
  return node.children.map(textContent).join('');
};

async function loadUndoBar() {
  const transport = mockTransport(() => {
    throw new Error('ShoppingListUndoBar must not call Supabase directly');
  });
  const load = await sourceModules(transport, {
    window: {
      setTimeout,
      clearTimeout,
    },
  });
  return (await load('src/components/ShoppingListUndoBar.jsx')).default;
}

test('ShoppingListUndoBar renders empty, single-item, multi-item LIFO, sync-button offset, and truncated long titles', async () => {
  const ShoppingListUndoBar = await loadUndoBar();

  let root;
  let undoCount = 0;
  let dismissCount = 0;
  const renderWith = async (props) => {
    await act(async () => {
      const element = React.createElement(ShoppingListUndoBar, {
        onUndo: () => { undoCount += 1; },
        onDismiss: () => { dismissCount += 1; },
        ...props,
      });
      if (root) root.update(element);
      else root = create(element);
    });
  };

  try {
    // 1. Empty state renders nothing
    await renderWith({ items: [] });
    assert.equal(root.toJSON(), null);

    // 2. Single item state
    await renderWith({
      items: [{ id: 't-1', title: 'Milk' }],
      offsetForSyncButton: false,
    });
    const bar1 = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
    assert.ok(bar1);
    assert.ok(textContent(bar1).includes('Marked Milk as bought'));
    const undoBtn1 = root.root.find((node) => node.type === 'button' && node.props['aria-label'] === 'Undo marking Milk as bought');
    assert.ok(undoBtn1);
    assert.ok(undoBtn1.props.className.includes('min-h-[44px]'));
    const wrapper1 = root.toJSON();
    assert.ok(wrapper1.props.className.includes('bottom-[calc(env(safe-area-inset-bottom,0px)+16px)]'));

    await act(async () => { undoBtn1.props.onClick(); });
    assert.equal(undoCount, 1);

    // 3. Multi-item LIFO stack + MobileSyncCenter offset
    await renderWith({
      items: [
        { id: 't-1', title: 'Milk' },
        { id: 't-2', title: 'Eggs' },
        { id: 't-3', title: 'Bread' },
      ],
      offsetForSyncButton: true,
    });
    const wrapperMulti = root.toJSON();
    assert.ok(wrapperMulti.props.className.includes('bottom-36'));
    const barMulti = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
    const multiText = textContent(barMulti);
    assert.ok(multiText.includes('Marked 3 items as bought'));
    assert.ok(multiText.includes('Undo restores Bread'));

    const dismissBtn = root.root.find((node) => node.type === 'button' && node.props['aria-label'] === 'Dismiss');
    assert.ok(dismissBtn.props.className.includes('h-[44px]'));
    assert.ok(dismissBtn.props.className.includes('w-[44px]'));
    await act(async () => { dismissBtn.props.onClick(); });
    assert.equal(dismissCount, 1);

    // 4. Long unbroken 190-character title truncates inside flex container
    const longTitle = 'SuperLongUnbrokenOrganicLactoseFreeGroceryIngredientName'.repeat(4);
    await renderWith({ items: [{ id: 't-long', title: longTitle }] });
    const barLong = root.root.find((node) => node.props['data-shopping-undo-bar'] === 'true');
    const textCol = barLong.findAll((node) => node.type === 'div' && String(node.props.className || '').includes('min-w-0 flex-1'))[0];
    assert.ok(textCol, 'Text container must shrink within flex bar using min-w-0 flex-1');
    const headline = textCol.findAll((node) => node.type === 'p')[0];
    assert.ok(String(headline.props.className || '').includes('truncate'));
    assert.ok(textContent(headline).includes(longTitle));
  } finally {
    if (root) {
      await act(async () => { root.unmount(); });
    }
  }
});
