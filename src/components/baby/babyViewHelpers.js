import {
  addBabyDays,
  formatBabyDateKey,
  formatBabyDisplayDate,
  formatBabyTime,
} from '../../utils/babyTracker';

export const FEED_TYPES = [
  { value: '', label: 'Not specified' },
  { value: 'breastfeeding', label: 'Breastfeeding' },
  { value: 'expressed_milk', label: 'Expressed milk' },
  { value: 'formula', label: 'Formula' },
  { value: 'other', label: 'Other' },
];

export const BREAST_SIDES = [
  { value: '', label: 'Not specified' },
  { value: 'left', label: 'Left breast' },
  { value: 'right', label: 'Right breast' },
  { value: 'both', label: 'Both sides' },
];

export const NAPPY_TYPES = [
  { value: 'wet', label: 'Wet nappy' },
  { value: 'poo', label: 'Poo nappy' },
  { value: 'mixed', label: 'Mixed nappy' },
];

export const PATTERN_RANGES = [
  { value: 'day', label: '1 day' },
  { value: 'week', label: '7 days' },
  { value: 'fortnight', label: '14 days' },
  { value: 'month', label: 'Month' },
  { value: 'last30', label: 'Last 30 days' },
];

export const SLEEP_GUIDE_CHART_SRC = '/baby-sleep-pattern-plan.png';

export const formatDuration = (minutes = 0) => {
  const total = Number(minutes) || 0;
  if (total < 60) return `${total} min`;
  const hours = Math.floor(total / 60);
  const remaining = total % 60;
  return remaining ? `${hours}h ${remaining}m` : `${hours}h`;
};

export const formatDateTime = (value) => {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return formatBabyTime(date);
};

export const formatGuidanceDateRange = (guidance = null) => {
  if (!guidance?.startDate || !guidance?.endDate) return '';
  return `${formatBabyDisplayDate(guidance.startDate)} to ${formatBabyDisplayDate(guidance.endDate)}`;
};

export const formatBreastSide = (side = '') => {
  const normalized = String(side || '').toLowerCase();
  if (normalized === 'left') return 'Left breast';
  if (normalized === 'right') return 'Right breast';
  if (normalized === 'both') return 'Both sides';
  return '';
};

export const getDefaultFeedStartedAt = () => new Date(Date.now() - (20 * 60 * 1000));

export const getCareBlockIndex = (value) => {
  if (!value) return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return null;
  const minutes = (date.getHours() * 60) + date.getMinutes();
  const index = Math.floor(minutes / 15);
  return Math.max(0, Math.min(95, index));
};

export const getNappyMarker = (type = '') => {
  const normalized = String(type || '').toLowerCase();
  if (normalized === 'wet') return 'W';
  if (normalized === 'poo') return 'S';
  if (normalized === 'mixed') return 'WS';
  return 'N';
};

export const CARE_MARKER_STYLES = {
  F: {
    color: '#c026d3',
    chip: 'bg-fuchsia-50 text-fuchsia-700 ring-1 ring-fuchsia-200',
  },
  W: {
    color: '#059669',
    chip: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200',
  },
  S: {
    color: '#ea580c',
    chip: 'bg-orange-50 text-orange-700 ring-1 ring-orange-200',
  },
  WS: {
    color: '#4f46e5',
    chip: 'bg-violet-50 text-violet-700 ring-1 ring-violet-200',
  },
};

export const buildCareMarkersByBlock = ({ feeds = [], nappies = [] } = {}) => {
  const markers = new Map();
  const addMarker = (index, marker) => {
    if (index === null) return;
    const existing = markers.get(index) || [];
    if (!existing.includes(marker)) existing.push(marker);
    markers.set(index, existing);
  };

  feeds.forEach((feed) => addMarker(getCareBlockIndex(feed.occurredAt), 'F'));
  nappies.forEach((nappy) => addMarker(getCareBlockIndex(nappy.occurredAt), getNappyMarker(nappy.nappyType)));
  return markers;
};

export const getSleepBlockIndexFromPoint = (clientX, clientY) => {
  const target = document.elementFromPoint(clientX, clientY);
  const block = target?.closest?.('[data-sleep-block-index]');
  const blockIndex = Number(block?.dataset?.sleepBlockIndex);
  if (Number.isInteger(blockIndex) && blockIndex >= 0 && blockIndex < 96) return blockIndex;

  const hourElement = target?.closest?.('[data-sleep-hour]');
  const hour = Number(hourElement?.dataset?.sleepHour);
  if (!Number.isInteger(hour) || hour < 0 || hour > 23) return null;

  const rect = hourElement.getBoundingClientRect();
  const relativeX = Math.min(Math.max(clientX - rect.left, 0), rect.width);
  const quarter = Math.min(3, Math.max(0, Math.floor((relativeX / rect.width) * 4)));
  return (hour * 4) + quarter;
};

export const getPointerSleepBlockIndex = (event) => {
  return getSleepBlockIndexFromPoint(event.clientX, event.clientY);
};

export const getDateParts = (dateKey = formatBabyDateKey()) => {
  const [year, month, day] = String(dateKey).split('-').map(Number);
  return { year: year || new Date().getFullYear(), month: month || 1, day: day || 1 };
};

export const getPatternRange = (range, selectedDate) => {
  const { year, month } = getDateParts(selectedDate);

  if (range === 'week') {
    return { startDate: addBabyDays(selectedDate, -6), endDate: selectedDate };
  }

  if (range === 'fortnight') {
    return { startDate: addBabyDays(selectedDate, -13), endDate: selectedDate };
  }

  if (range === 'month') {
    const first = new Date(year, month - 1, 1);
    const last = new Date(year, month, 0);
    return { startDate: formatBabyDateKey(first), endDate: formatBabyDateKey(last) };
  }

  if (range === 'last30') {
    return { startDate: addBabyDays(selectedDate, -29), endDate: selectedDate };
  }

  return { startDate: selectedDate, endDate: selectedDate };
};

export const getDateKeysBetween = (startDate, endDate) => {
  const keys = [];
  let cursor = startDate;
  while (cursor <= endDate && keys.length < 40) {
    keys.push(cursor);
    cursor = addBabyDays(cursor, 1);
  }
  return keys;
};

export const groupByDate = (items, fieldName) => items.reduce((groups, item) => {
  const dateKey = item[fieldName] || '';
  if (!dateKey) return groups;
  if (!groups[dateKey]) groups[dateKey] = [];
  groups[dateKey].push(item);
  return groups;
}, {});
