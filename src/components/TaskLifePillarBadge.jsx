import React from 'react';
import { extractLifePillarMeta } from '../utils/lifePlan';

export default function TaskLifePillarBadge({ todo, compact = false }) {
  const pillar = extractLifePillarMeta(todo);
  if (!pillar) return null;

  return (
    <span
      className={`inline-flex max-w-full items-center gap-1 rounded-full border border-slate-200 bg-slate-50 font-medium text-slate-700 ${
        compact ? 'px-1.5 py-0.5 text-[10px] leading-tight' : 'px-2 py-0.5 text-[11px] leading-tight'
      }`}
      title={`Life Pillar: ${pillar.name}`}
      aria-label={`Life Pillar: ${pillar.name}`}
    >
      <span
        className="h-2 w-2 shrink-0 rounded-full"
        style={{ backgroundColor: pillar.color }}
        aria-hidden="true"
      />
      <span className="truncate max-w-[10rem]">{pillar.name}</span>
    </span>
  );
}
