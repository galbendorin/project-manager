import { useCallback, useState } from 'react';
import { getTodoSectionDefaultDueDate } from '../../utils/todoCalendarSections';
import { matrixPriorityForTask } from '../../utils/todoEisenhower';
import {
  calculateTodoReorderPosition,
  canReorderTodo as canReorderTodoItem,
} from '../../utils/todoManualOrdering';

export function useTodoReorder({
  bucketSections,
  canReorderTodo,
  handleUpdateTodo,
  isExternalView,
  moveCardToPosition,
  onUpdateTodo,
  preferences = {},
  scope,
  today,
}) {
  const [todoDragState, setTodoDragState] = useState({ todo: null, sourceBucketKey: '', target: null });

  const canDragReorderTodo = useCallback((todo) => (
    Boolean(onUpdateTodo)
    && canReorderTodoItem(todo, { isExternalView })
    && canReorderTodo(todo)
    && (!todo?.isDerived || scope === 'project')
  ), [canReorderTodo, isExternalView, onUpdateTodo, scope]);

  const persistTodoReorder = useCallback(async (todo, sourceBucketKey, targetBucketKey, targetIndex) => {
    if (!canDragReorderTodo(todo)) return;
    if (todo.isDerived && sourceBucketKey !== targetBucketKey) return;

    const targetBucket = bucketSections.find((bucket) => bucket.key === targetBucketKey);
    if (!targetBucket) return;

    const sourceBucket = bucketSections.find((bucket) => bucket.key === sourceBucketKey);
    const sourceIndex = sourceBucket
      ? sourceBucket.displayItems.findIndex((item) => item._id === todo._id)
      : -1;
    const itemsWithoutDragged = targetBucket.displayItems.filter((item) => item._id !== todo._id);
    const adjustedTargetIndex = sourceBucketKey === targetBucketKey && sourceIndex >= 0 && sourceIndex < targetIndex
      ? Math.max(0, targetIndex - 1)
      : targetIndex;
    const nextDueDate = sourceBucketKey === targetBucketKey
      ? (todo.dueDate || '')
      : getTodoSectionDefaultDueDate(targetBucketKey, today);
    const todoRank = matrixPriorityForTask(todo, preferences).rank;
    const sameGroupItems = itemsWithoutDragged.filter((item) => (
      (item.dueDate || '') === nextDueDate
      && matrixPriorityForTask(item, preferences).rank === todoRank
    ));
    const groupTargetIndex = itemsWithoutDragged.slice(0, adjustedTargetIndex).filter((item) => (
      (item.dueDate || '') === nextDueDate
      && matrixPriorityForTask(item, preferences).rank === todoRank
    )).length;
    const nextPosition = calculateTodoReorderPosition(sameGroupItems, groupTargetIndex);

    if (!todo.isDerived && sourceBucketKey !== targetBucketKey && (todo.dueDate || '') !== nextDueDate) {
      await handleUpdateTodo(todo._id, 'dueDate', nextDueDate);
    }
    await moveCardToPosition(todo, nextPosition);
  }, [bucketSections, canDragReorderTodo, handleUpdateTodo, moveCardToPosition, preferences, today]);

  const getFlattenedReorderItems = useCallback(() => (
    bucketSections.flatMap((bucket) => (
      bucket.displayItems.map((item, index) => ({
        bucketKey: bucket.key,
        index,
        item,
      }))
    ))
  ), [bucketSections]);

  const canMoveTodoByOffset = useCallback((todo, direction) => {
    if (!canDragReorderTodo(todo)) return false;
    const items = getFlattenedReorderItems();
    const currentIndex = items.findIndex((entry) => entry.item._id === todo._id);
    if (currentIndex < 0) return false;
    const targetIndex = currentIndex + direction;
    if (targetIndex < 0 || targetIndex >= items.length) return false;
    if (items[targetIndex]?.bucketKey === items[currentIndex]?.bucketKey
      && ((items[targetIndex]?.item.dueDate || '') !== (todo.dueDate || '')
        || matrixPriorityForTask(items[targetIndex]?.item, preferences).rank !== matrixPriorityForTask(todo, preferences).rank)) return false;
    if (todo.isDerived && items[targetIndex]?.bucketKey !== items[currentIndex]?.bucketKey) return false;
    return true;
  }, [canDragReorderTodo, getFlattenedReorderItems, preferences]);

  const handleTodoReorderMove = useCallback(async (todo, sourceBucketKey, displayIndex, direction) => {
    if (!canMoveTodoByOffset(todo, direction)) return;

    const items = getFlattenedReorderItems();
    const currentIndex = items.findIndex((entry) => entry.item._id === todo._id);
    const resolvedCurrentIndex = currentIndex >= 0
      ? currentIndex
      : items.findIndex((entry) => (
          entry.bucketKey === sourceBucketKey
          && entry.index === displayIndex
          && entry.item._id === todo._id
        ));
    const targetFlatIndex = resolvedCurrentIndex + direction;
    if (resolvedCurrentIndex < 0 || targetFlatIndex < 0 || targetFlatIndex >= items.length) return;

    const targetEntry = items[targetFlatIndex];
    if (todo.isDerived && targetEntry.bucketKey !== items[resolvedCurrentIndex]?.bucketKey) return;
    const targetIndex = direction < 0 ? targetEntry.index : targetEntry.index + 1;
    await persistTodoReorder(todo, sourceBucketKey, targetEntry.bucketKey, targetIndex);
  }, [canMoveTodoByOffset, getFlattenedReorderItems, persistTodoReorder]);

  const handleTodoReorderDragStart = useCallback((event, todo, sourceBucketKey) => {
    if (!canDragReorderTodo(todo)) return;
    event.dataTransfer.effectAllowed = 'move';
    event.dataTransfer.setData('text/plain', todo._id);
    setTodoDragState({ todo, sourceBucketKey, target: null });
  }, [canDragReorderTodo]);

  const handleTodoReorderDragOver = useCallback((event, bucketKey, index) => {
    if (!todoDragState.todo) return;
    if (todoDragState.todo.isDerived && bucketKey !== todoDragState.sourceBucketKey) return;
    event.preventDefault();
    event.stopPropagation();
    event.dataTransfer.dropEffect = 'move';
    setTodoDragState((prev) => {
      if (!prev.todo) return prev;
      if (prev.target?.bucketKey === bucketKey && prev.target?.index === index) return prev;
      return {
        ...prev,
        target: { bucketKey, index },
      };
    });
  }, [todoDragState.sourceBucketKey, todoDragState.todo]);

  const handleTodoReorderDrop = useCallback(async (event, bucketKey, index) => {
    if (!todoDragState.todo) return;
    if (todoDragState.todo.isDerived && bucketKey !== todoDragState.sourceBucketKey) return;
    event.preventDefault();
    event.stopPropagation();
    await persistTodoReorder(todoDragState.todo, todoDragState.sourceBucketKey, bucketKey, index);
    setTodoDragState({ todo: null, sourceBucketKey: '', target: null });
  }, [persistTodoReorder, todoDragState.sourceBucketKey, todoDragState.todo]);

  const handleTodoReorderDragEnd = useCallback(() => {
    setTodoDragState({ todo: null, sourceBucketKey: '', target: null });
  }, []);

  return {
    todoDragState,
    canDragReorderTodo,
    canMoveTodoByOffset,
    handleTodoReorderMove,
    handleTodoReorderDragStart,
    handleTodoReorderDragOver,
    handleTodoReorderDrop,
    handleTodoReorderDragEnd,
  };
}
