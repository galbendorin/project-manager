import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';

const MAX_COMPRESSED_BYTES = 25 * 1024 * 1024;
const MAX_ZIP_ENTRIES = 200;
const MAX_ENTRY_BYTES = 25 * 1024 * 1024;
const MAX_TOTAL_UNZIPPED_BYTES = 50 * 1024 * 1024;
const CELL_REF_PATTERN = /^([A-Za-z]+)([1-9][0-9]*)$/;
const FORBIDDEN_HEADER_KEYS = new Set(['__proto__', 'constructor', 'prototype']);
const BUILTIN_DATE_NUMFMT_IDS = new Set([
  14, 15, 16, 17,
  27, 28, 29, 30, 31, 34, 35, 36,
  50, 51, 52, 53, 54, 57, 58,
  71, 72, 73, 74, 75, 76, 77, 78, 79, 80, 81,
]);
const BUILTIN_DATETIME_FORMATS = new Map([
  [22, 'm/d/yy h:mm'],
  [55, 'yyyy/mm/dd hh:mm'],
  [56, 'yyyy/mm/dd hh:mm'],
]);
const BUILTIN_TIME_FORMATS = new Map([
  [18, 'h:mm AM/PM'],
  [19, 'h:mm:ss AM/PM'],
  [20, 'h:mm'],
  [21, 'h:mm:ss'],
  [32, 'h:mm'],
  [33, 'h:mm:ss'],
  [45, 'mm:ss'],
  [46, '[h]:mm:ss'],
  [47, 'mm:ss.0'],
]);
const BUILTIN_NUMERIC_FORMATS = new Map([
  [1, '0'],
  [2, '0.00'],
  [3, '#,##0'],
  [4, '#,##0.00'],
  [9, '0%'],
  [10, '0.00%'],
  [37, '#,##0;(#,##0)'],
  [38, '#,##0;[Red](#,##0)'],
  [39, '#,##0.00;(#,##0.00)'],
  [40, '#,##0.00;[Red](#,##0.00)'],
]);
const WIN1252_EXTRA = {
  0x80: 0x20ac, 0x82: 0x201a, 0x83: 0x0192, 0x84: 0x201e,
  0x85: 0x2026, 0x86: 0x2020, 0x87: 0x2021, 0x88: 0x02c6,
  0x89: 0x2030, 0x8a: 0x0160, 0x8b: 0x2039, 0x8c: 0x0152,
  0x8e: 0x017d, 0x91: 0x2018, 0x92: 0x2019, 0x93: 0x201c,
  0x94: 0x201d, 0x95: 0x2022, 0x96: 0x2013, 0x97: 0x2014,
  0x98: 0x02dc, 0x99: 0x2122, 0x9a: 0x0161, 0x9b: 0x203a,
  0x9c: 0x0153, 0x9e: 0x017e, 0x9f: 0x0178,
};
const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];
const MS_PER_DAY = 86400000;
const EXCEL_1900_EPOCH_UTC = Date.UTC(1899, 11, 30);
const EXCEL_1904_EPOCH_UTC = Date.UTC(1904, 0, 1);

const XML_ENTITY_MAP = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
};

export function encode_col(colIndex) {
  let index = Math.max(0, Math.floor(Number(colIndex) || 0));
  let result = '';
  while (index >= 0) {
    result = String.fromCharCode((index % 26) + 65) + result;
    index = Math.floor(index / 26) - 1;
  }
  return result;
}

export function decode_col(colLetters) {
  const letters = String(colLetters || '').trim().toUpperCase();
  let result = 0;
  for (let i = 0; i < letters.length; i += 1) {
    const code = letters.charCodeAt(i);
    if (code < 65 || code > 90) {
      throw new Error(`Invalid Excel column reference: ${colLetters}`);
    }
    result = result * 26 + (code - 64);
  }
  return result - 1;
}

export function encode_cell({ r, c }) {
  const row = Math.max(0, Math.floor(Number(r) || 0)) + 1;
  return `${encode_col(c)}${row}`;
}

export function decode_cell(ref) {
  const match = CELL_REF_PATTERN.exec(String(ref || '').trim());
  if (!match) {
    throw new Error(`Invalid Excel cell reference: ${ref}`);
  }
  return {
    r: Number.parseInt(match[2], 10) - 1,
    c: decode_col(match[1]),
  };
}

const isValidXmlCodePoint = (cp) => (
  cp === 0x09
  || cp === 0x0a
  || cp === 0x0d
  || (cp >= 0x20 && cp <= 0xd7ff)
  || (cp >= 0xe000 && cp <= 0xfffd)
  || (cp >= 0x10000 && cp <= 0x10ffff)
);

const stripIllegalXmlChars = (value) => {
  const str = String(value ?? '');
  let out = '';
  for (let i = 0; i < str.length; i += 1) {
    const cp = str.codePointAt(i);
    if (cp === undefined) continue;
    if (isValidXmlCodePoint(cp)) {
      out += String.fromCodePoint(cp);
    }
    if (cp > 0xffff) {
      i += 1;
    }
  }
  return out;
};

const escapeXml = (value) => stripIllegalXmlChars(value)
  .replace(/&/g, '&amp;')
  .replace(/</g, '&lt;')
  .replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;')
  .replace(/'/g, '&apos;');

const escapeXmlAttr = (value) => escapeXml(value)
  .replace(/\r/g, '&#13;')
  .replace(/\n/g, '&#10;')
  .replace(/\t/g, '&#9;');

const decodeXmlEntities = (value) => String(value ?? '').replace(
  /&(#x[0-9a-fA-F]+|#[0-9]+|amp|lt|gt|quot|apos);/gi,
  (match, token) => {
    const lower = token.toLowerCase();
    if (XML_ENTITY_MAP[lower]) {
      return XML_ENTITY_MAP[lower];
    }
    if (lower.startsWith('#x')) {
      const cp = Number.parseInt(lower.slice(2), 16);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    if (lower.startsWith('#')) {
      const cp = Number.parseInt(lower.slice(1), 10);
      return Number.isInteger(cp) && cp >= 0 && cp <= 0x10ffff ? String.fromCodePoint(cp) : match;
    }
    return match;
  }
);

const encodeOoxmlEscapes = (value) => String(value ?? '').replace(
  /_(?=x[0-9A-Fa-f]{4}_)/g,
  '_x005F_'
);

const decodeOoxmlEscapes = (value) => String(value ?? '').replace(
  /_x([0-9A-Fa-f]{4})_/g,
  (match, hex) => {
    const code = Number.parseInt(hex, 16);
    if (!Number.isInteger(code) || code === 0 || !isValidXmlCodePoint(code)) {
      return match;
    }
    return String.fromCharCode(code);
  }
);

const toCellObject = (value) => {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') {
    if (Number.isFinite(value)) {
      return { t: 'n', v: Object.is(value, -0) ? 0 : value };
    }
    return { t: 's', v: String(value) };
  }
  if (typeof value === 'boolean') {
    return { t: 'b', v: value };
  }
  if (value instanceof Date) {
    if (Number.isNaN(value.getTime())) return null;
    return { t: 's', v: value.toISOString().slice(0, 10) };
  }
  return { t: 's', v: String(value) };
};

const updateSheetRef = (ws) => {
  let minR = Infinity;
  let minC = Infinity;
  let maxR = -1;
  let maxC = -1;

  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const match = CELL_REF_PATTERN.exec(key);
    if (!match) continue;
    const { r, c } = decode_cell(key);
    if (r < minR) minR = r;
    if (c < minC) minC = c;
    if (r > maxR) maxR = r;
    if (c > maxC) maxC = c;
  }

  if (maxR < 0 || maxC < 0) {
    delete ws['!ref'];
    return ws;
  }

  ws['!ref'] = `${encode_cell({ r: minR, c: minC })}:${encode_cell({ r: maxR, c: maxC })}`;
  return ws;
};

const collectHeadersFromRows = (rows) => {
  const seen = new Set();
  const headers = [];
  for (const row of rows) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) continue;
    for (const key of Object.keys(row)) {
      if (!seen.has(key)) {
        seen.add(key);
        headers.push(key);
      }
    }
  }
  return headers;
};

const parseOrigin = (origin) => {
  if (!origin) return { r: 0, c: 0 };
  if (typeof origin === 'string') return decode_cell(origin);
  if (typeof origin === 'number' && Number.isFinite(origin) && origin >= 0) {
    return { r: Math.floor(origin), c: 0 };
  }
  if (typeof origin === 'object') {
    return {
      r: Math.max(0, Math.floor(Number(origin.r) || 0)),
      c: Math.max(0, Math.floor(Number(origin.c) || 0)),
    };
  }
  return { r: 0, c: 0 };
};

export function aoa_to_sheet(aoa = []) {
  const ws = {};
  if (!Array.isArray(aoa)) return ws;

  for (let r = 0; r < aoa.length; r += 1) {
    const row = aoa[r];
    if (!Array.isArray(row)) continue;
    for (let c = 0; c < row.length; c += 1) {
      const cell = toCellObject(row[c]);
      if (cell) {
        ws[encode_cell({ r, c })] = cell;
      }
    }
  }

  return updateSheetRef(ws);
}

export function sheet_add_json(ws = {}, rows = [], opts = {}) {
  const target = ws && typeof ws === 'object' ? ws : {};
  const list = Array.isArray(rows) ? rows : [];
  const start = parseOrigin(opts.origin);
  const headers = Array.isArray(opts.header) ? [...opts.header] : collectHeadersFromRows(list);
  let rowCursor = start.r;

  if (!opts.skipHeader && headers.length > 0) {
    for (let c = 0; c < headers.length; c += 1) {
      const cell = toCellObject(headers[c]);
      if (cell) {
        target[encode_cell({ r: rowCursor, c: start.c + c })] = cell;
      }
    }
    rowCursor += 1;
  }

  for (const row of list) {
    if (!row || typeof row !== 'object' || Array.isArray(row)) {
      rowCursor += 1;
      continue;
    }
    for (let c = 0; c < headers.length; c += 1) {
      const header = headers[c];
      if (FORBIDDEN_HEADER_KEYS.has(header)) continue;
      const cell = toCellObject(row[header]);
      if (cell) {
        target[encode_cell({ r: rowCursor, c: start.c + c })] = cell;
      }
    }
    rowCursor += 1;
  }

  return updateSheetRef(target);
}

export function json_to_sheet(rows = [], opts = {}) {
  return sheet_add_json({}, rows, opts);
}

const stripFormatLiterals = (formatCode = '') => {
  let cleaned = '';
  let inQuotes = false;
  let inBracket = false;
  let escaped = false;

  for (let i = 0; i < formatCode.length; i += 1) {
    const ch = formatCode[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuotes) {
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (inBracket) {
      if (ch === ']') inBracket = false;
      continue;
    }
    if (ch === '\\') {
      escaped = true;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === '[') {
      inBracket = true;
    } else {
      cleaned += ch;
    }
  }

  return cleaned;
};

const stripQuotesOnly = (formatCode = '') => {
  let out = '';
  let inQuotes = false;
  let escaped = false;
  for (let i = 0; i < formatCode.length; i += 1) {
    const ch = formatCode[i];
    if (escaped) {
      escaped = false;
      continue;
    }
    if (inQuotes) {
      if (ch === '"') inQuotes = false;
      continue;
    }
    if (ch === '\\') escaped = true;
    else if (ch === '"') inQuotes = true;
    else out += ch;
  }
  return out;
};

const classifyTemporalFormat = (formatCode = '') => {
  const unquoted = stripQuotesOnly(formatCode);
  const stripped = stripFormatLiterals(formatCode);
  const hasElapsed = /\[(?:h+|m+|s+)\]/i.test(unquoted);
  const hasTime = hasElapsed || /[hs]/i.test(stripped) || /:m+|m+:/i.test(stripped);
  const hasDate = /[yd]/i.test(stripped) || (/m/i.test(stripped) && !hasTime && !stripped.includes(':'));
  if (hasDate && hasTime) return 'datetime';
  if (hasDate) return 'date';
  if (hasTime) return 'time';
  return null;
};

const formatTimeSerial = (value, formatCode) => {
  const unquoted = stripQuotesOnly(formatCode);
  const stripped = stripFormatLiterals(formatCode);
  const hasElapsed = /\[(?:h+|m+|s+)\]/i.test(unquoted);
  const hasElapsedHours = /\[h+\]/i.test(unquoted);
  const totalSeconds = Math.round((hasElapsed ? value : value - Math.floor(value)) * 86400);
  const hasHours = hasElapsedHours || /h/i.test(stripped);
  const hasSeconds = /s/i.test(stripped.replace(/am\/pm|a\/p/gi, ''));
  const hasAmPm = /am\/pm|a\/p/i.test(stripped);

  if (hasElapsedHours) {
    const absSeconds = Math.max(0, Math.abs(totalSeconds));
    const hrs = Math.floor(absSeconds / 3600);
    const mins = Math.floor((absSeconds % 3600) / 60);
    const secs = absSeconds % 60;
    const base = `${hrs}:${String(mins).padStart(2, '0')}`;
    const result = hasSeconds ? `${base}:${String(secs).padStart(2, '0')}` : base;
    return totalSeconds < 0 ? `-${result}` : result;
  }

  if (!hasHours) {
    const absSeconds = Math.max(0, Math.abs(totalSeconds));
    const mins = Math.floor(absSeconds / 60);
    const secs = absSeconds % 60;
    const result = `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
    return totalSeconds < 0 ? `-${result}` : result;
  }

  const daySeconds = ((totalSeconds % 86400) + 86400) % 86400;
  const hours24 = Math.floor(daySeconds / 3600);
  const mins = Math.floor((daySeconds % 3600) / 60);
  const secs = daySeconds % 60;
  const padHour = /hh/i.test(stripped);

  if (hasAmPm) {
    const isPm = hours24 >= 12;
    const hours12 = hours24 % 12 || 12;
    const hStr = padHour ? String(hours12).padStart(2, '0') : String(hours12);
    const body = `${hStr}:${String(mins).padStart(2, '0')}${hasSeconds ? `:${String(secs).padStart(2, '0')}` : ''}`;
    const suffix = /am\/pm/i.test(stripped) ? (isPm ? 'PM' : 'AM') : (isPm ? 'P' : 'A');
    return `${body} ${suffix}`;
  }

  const hStr = padHour ? String(hours24).padStart(2, '0') : String(hours24);
  return `${hStr}:${String(mins).padStart(2, '0')}${hasSeconds ? `:${String(secs).padStart(2, '0')}` : ''}`;
};

const formatNumericCellForText = (value, formatCode) => {
  if (typeof value !== 'number' || !Number.isFinite(value) || typeof formatCode !== 'string') {
    return null;
  }
  const stripped = stripFormatLiterals(formatCode);
  const sections = stripped.split(';');
  const picked = value < 0 && sections[1] ? sections[1] : sections[0];

  if (stripped.includes('%')) {
    const section = picked.includes('%') ? picked : stripped;
    const pct = value * 100;
    const decimalMatch = /\.([0#?]+)/.exec(section);

    if (decimalMatch) {
      const decimals = Math.min(10, decimalMatch[1].length);
      const rounded = Number(pct.toFixed(decimals));
      const normalized = Object.is(rounded, -0) ? 0 : rounded;
      return decimalMatch[1].includes('0')
        ? `${normalized.toFixed(decimals)}%`
        : `${String(normalized)}%`;
    }

    const rounded = Math.round(pct);
    return `${Object.is(rounded, -0) ? 0 : rounded}%`;
  }

  const zeroPadSection = picked.replace(/^-/, '').trim();
  if (Number.isInteger(value) && /^0{2,}$/.test(zeroPadSection)) {
    const padded = String(Math.abs(value)).padStart(zeroPadSection.length, '0');
    return value < 0 ? `-${padded}` : padded;
  }

  if (classifyTemporalFormat(formatCode) === 'time') {
    return formatTimeSerial(value, formatCode);
  }

  const trimmedSection = picked.trim();
  if (!trimmedSection || /^general$/i.test(trimmedSection) || trimmedSection === '@' || /e[+-]|\/[?#0]/i.test(trimmedSection)) {
    return null;
  }

  const maskMatch = /[#,0.?]+/.exec(trimmedSection);
  if (!maskMatch || !/[0#]/.test(maskMatch[0])) {
    return null;
  }

  const [intMask = '', decMask = ''] = maskMatch[0].split('.');
  const maxDecimals = Math.min(10, decMask.length);
  const minDecimals = (decMask.match(/0/g) || []).length;
  const minIntDigits = Math.max(1, (intMask.match(/0/g) || []).length);
  const hasGrouping = intMask.includes(',');
  const absFixed = Math.abs(value).toFixed(maxDecimals);
  let [intDigits, decDigits = ''] = absFixed.split('.');
  while (decDigits.length > minDecimals && decDigits.endsWith('0')) {
    decDigits = decDigits.slice(0, -1);
  }
  intDigits = intDigits.padStart(minIntDigits, '0');
  if (hasGrouping) {
    intDigits = intDigits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  }
  const core = decDigits ? `${intDigits}.${decDigits}` : intDigits;
  const isZeroOutput = Number(`${intDigits.replace(/,/g, '')}.${decDigits || '0'}`) === 0;
  if (value < 0 && !isZeroOutput) {
    return picked.includes('(') && picked.includes(')') ? `(${core})` : `-${core}`;
  }
  return core;
};

const formatCellForSheetToJson = (cell, raw) => {
  if (!cell || cell.v === undefined || cell.v === null) return '';
  if (!raw) {
    if (cell.t === 'b') return cell.v ? 'TRUE' : 'FALSE';
    if (cell.t === 'd') {
      return cell.v instanceof Date ? cell.v.toISOString().slice(0, 10) : String(cell.v);
    }
    if (cell.t === 'n' && typeof cell.z === 'string') {
      const formatted = formatNumericCellForText(cell.v, cell.z);
      if (formatted !== null) return formatted;
    }
    return String(cell.v);
  }
  return cell.v;
};

export function sheet_to_json(ws, { raw = true } = {}) {
  if (!ws || typeof ws !== 'object') return [];

  const rowMap = new Map();
  const usedCols = new Set();

  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const match = CELL_REF_PATTERN.exec(key);
    if (!match) continue;
    const cell = ws[key];
    if (!cell || typeof cell !== 'object') continue;
    const { r, c } = decode_cell(key);
    if (!rowMap.has(r)) rowMap.set(r, new Map());
    rowMap.get(r).set(c, cell);
    usedCols.add(c);
  }

  if (rowMap.size === 0) return [];

  const sortedRows = [...rowMap.keys()].sort((a, b) => a - b);
  const headerRowIndex = sortedRows.find((r) => {
    const cells = rowMap.get(r);
    for (const cell of cells.values()) {
      if (cell.t !== 'e' && cell.v !== undefined && cell.v !== null && String(cell.v) !== '') {
        return true;
      }
    }
    return false;
  });

  if (headerRowIndex === undefined) return [];

  const headerCells = rowMap.get(headerRowIndex);
  const sortedCols = [...usedCols].sort((a, b) => a - b);
  const usedHeaders = new Set();
  const columns = [];
  let emptyIndex = 0;

  for (const c of sortedCols) {
    const rawCell = headerCells.get(c);
    const rawText = rawCell && rawCell.t !== 'e' && rawCell.v !== undefined && rawCell.v !== null
      ? String(rawCell.v)
      : '';

    let base = rawText;
    if (!base.trim()) {
      base = emptyIndex === 0 ? '__EMPTY' : `__EMPTY_${emptyIndex}`;
      emptyIndex += 1;
    }

    if (FORBIDDEN_HEADER_KEYS.has(base.trim())) {
      continue;
    }

    let candidate = base;
    let suffix = 1;
    while (usedHeaders.has(candidate) || FORBIDDEN_HEADER_KEYS.has(candidate)) {
      candidate = `${base}_${suffix}`;
      suffix += 1;
    }

    usedHeaders.add(candidate);
    columns.push({ c, header: candidate });
  }

  if (columns.length === 0) return [];

  const results = [];
  for (const r of sortedRows) {
    if (r <= headerRowIndex) continue;
    const rowCells = rowMap.get(r);
    const obj = {};
    let hasValue = false;

    for (const { c, header } of columns) {
      const cell = rowCells.get(c);
      if (!cell || cell.t === 'e' || cell.v === undefined || cell.v === null) continue;
      const val = formatCellForSheetToJson(cell, raw);
      if (val !== '') {
        hasValue = true;
      }
      Object.defineProperty(obj, header, {
        value: val,
        writable: true,
        enumerable: true,
        configurable: true,
      });
    }

    if (hasValue) {
      results.push(obj);
    }
  }

  return results;
}

const sanitizeSheetName = (rawName, existingNames) => {
  const existingLower = new Set(existingNames.map((item) => item.toLowerCase()));
  const cleaned = stripIllegalXmlChars(rawName ?? '')
    .replace(/[:\\/?*[\]]/g, ' ')
    .replace(/^'+|'+$/g, '')
    .trim();

  const fallback = `Sheet${existingNames.length + 1}`;
  const base = (cleaned.slice(0, 31).replace(/'+$/g, '').trim()) || fallback;

  if (!existingLower.has(base.toLowerCase())) {
    return base;
  }

  let index = 1;
  while (index < 1000) {
    const suffix = `_${index}`;
    const candidateBase = base.slice(0, Math.max(1, 31 - suffix.length)).replace(/'+$/g, '');
    const candidate = `${candidateBase}${suffix}`;
    if (!existingLower.has(candidate.toLowerCase())) {
      return candidate;
    }
    index += 1;
  }

  return fallback;
};

const defineSheetProperty = (sheets, name, ws) => {
  Object.defineProperty(sheets, name, {
    value: ws || {},
    writable: true,
    enumerable: true,
    configurable: true,
  });
};

export function book_new() {
  return {
    SheetNames: [],
    Sheets: {},
  };
}

export function book_append_sheet(wb, ws, name) {
  if (!wb || !Array.isArray(wb.SheetNames) || !wb.Sheets) {
    throw new Error('Invalid workbook object.');
  }
  const safeName = sanitizeSheetName(name, wb.SheetNames);
  wb.SheetNames.push(safeName);
  defineSheetProperty(wb.Sheets, safeName, ws || {});
  return wb;
}

const collectNumberFormats = (wb) => {
  const formatToStyleIndex = new Map();
  const formats = [];

  for (const sheetName of wb.SheetNames || []) {
    const ws = wb.Sheets?.[sheetName];
    if (!ws) continue;

    for (const key of Object.keys(ws)) {
      if (key.startsWith('!')) continue;
      const cell = ws[key];
      const fmt = typeof cell?.z === 'string' ? cell.z : '';
      if (!fmt || formatToStyleIndex.has(fmt)) continue;
      formats.push({
        numFmtId: 164 + formats.length,
        formatCode: fmt,
      });
      formatToStyleIndex.set(fmt, formats.length);
    }
  }

  return { formats, formatToStyleIndex };
};

const buildStylesXml = (formats) => {
  const numFmtsXml = formats.length > 0
    ? `<numFmts count="${formats.length}">${formats.map(
      (item) => `<numFmt numFmtId="${item.numFmtId}" formatCode="${escapeXmlAttr(item.formatCode)}"/>`
    ).join('')}</numFmts>`
    : '';

  const xfEntries = [
    '<xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/>',
    ...formats.map(
      (item) => `<xf numFmtId="${item.numFmtId}" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/>`
    ),
  ].join('');

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    numFmtsXml,
    '<fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts>',
    '<fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills>',
    '<borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders>',
    '<cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>',
    `<cellXfs count="${1 + formats.length}">${xfEntries}</cellXfs>`,
    '<cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles>',
    '</styleSheet>',
  ].join('');
};

const needsPreserveSpace = (text) => (
  text.length > 0
  && (/^\s|\s$/.test(text) || text.includes('\n') || text.includes('\r') || text.includes('\t'))
);

const serializeCellXml = (ref, cell, formatToStyleIndex) => {
  const fmt = typeof cell?.z === 'string' ? cell.z : '';
  const styleIdx = fmt ? formatToStyleIndex.get(fmt) : 0;
  const sAttr = styleIdx ? ` s="${styleIdx}"` : '';

  if (cell.t === 'n' && typeof cell.v === 'number' && Number.isFinite(cell.v)) {
    const val = Object.is(cell.v, -0) ? 0 : cell.v;
    return `<c r="${ref}"${sAttr}><v>${val}</v></c>`;
  }

  if (cell.t === 'b') {
    return `<c r="${ref}" t="b"${sAttr}><v>${cell.v ? 1 : 0}</v></c>`;
  }

  const text = encodeOoxmlEscapes(stripIllegalXmlChars(cell.v ?? ''));
  const preserveAttr = needsPreserveSpace(text) ? ' xml:space="preserve"' : '';
  return `<c r="${ref}" t="inlineStr"${sAttr}><is><t${preserveAttr}>${escapeXml(text)}</t></is></c>`;
};

const buildWorksheetXml = (ws = {}, formatToStyleIndex) => {
  const rowMap = new Map();

  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const match = CELL_REF_PATTERN.exec(key);
    if (!match) continue;
    const cell = ws[key];
    if (!cell || cell.v === undefined || cell.v === null) continue;
    const { r, c } = decode_cell(key);
    if (!rowMap.has(r)) rowMap.set(r, []);
    rowMap.get(r).push({ c, ref: encode_cell({ r, c }), cell });
  }

  const dimensionRef = ws['!ref'] || 'A1';
  const colDefs = Array.isArray(ws['!cols'])
    ? ws['!cols']
      .map((col, idx) => ({ idx, wch: Number(col?.wch) }))
      .filter((col) => Number.isFinite(col.wch) && col.wch > 0)
    : [];

  const colsXml = colDefs.length > 0
    ? `<cols>${colDefs.map(
      (col) => `<col min="${col.idx + 1}" max="${col.idx + 1}" width="${(col.wch + 2).toFixed(2)}" customWidth="1"/>`
    ).join('')}</cols>`
    : '';

  const sortedRows = [...rowMap.keys()].sort((a, b) => a - b);
  const rowsXml = sortedRows.map((r) => {
    const cells = rowMap.get(r).sort((a, b) => a.c - b.c);
    const cellsXml = cells.map(({ ref, cell }) => serializeCellXml(ref, cell, formatToStyleIndex)).join('');
    return `<row r="${r + 1}">${cellsXml}</row>`;
  }).join('');

  const autoFilterRef = typeof ws['!autofilter']?.ref === 'string' && ws['!autofilter'].ref.trim()
    ? `<autoFilter ref="${escapeXmlAttr(ws['!autofilter'].ref.trim())}"/>`
    : '';

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">',
    `<dimension ref="${escapeXmlAttr(dimensionRef)}"/>`,
    colsXml,
    `<sheetData>${rowsXml}</sheetData>`,
    autoFilterRef,
    '</worksheet>',
  ].join('');
};

const buildContentTypesXml = (sheetCount) => {
  const sheetOverrides = Array.from({ length: sheetCount }, (_, i) => (
    `<Override PartName="/xl/worksheets/sheet${i + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`
  )).join('');

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">',
    '<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>',
    '<Default Extension="xml" ContentType="application/xml"/>',
    '<Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/>',
    '<Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>',
    sheetOverrides,
    '</Types>',
  ].join('');
};

const buildRootRelsXml = () => [
  '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
  '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
  '<Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/>',
  '</Relationships>',
].join('');

const buildWorkbookXml = (sheetNames) => {
  const sheetsXml = sheetNames.map((name, i) => (
    `<sheet name="${escapeXmlAttr(name)}" sheetId="${i + 1}" r:id="rId${i + 1}"/>`
  )).join('');

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">',
    `<sheets>${sheetsXml}</sheets>`,
    '</workbook>',
  ].join('');
};

const buildWorkbookRelsXml = (sheetCount) => {
  const sheetRels = Array.from({ length: sheetCount }, (_, i) => (
    `<Relationship Id="rId${i + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${i + 1}.xml"/>`
  )).join('');

  return [
    '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>',
    '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">',
    sheetRels,
    `<Relationship Id="rId${sheetCount + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>`,
    '</Relationships>',
  ].join('');
};

export function write(wb, opts = {}) {
  const sheetNames = Array.isArray(wb?.SheetNames) && wb.SheetNames.length > 0
    ? wb.SheetNames
    : ['Sheet1'];
  const effectiveWb = {
    SheetNames: sheetNames,
    Sheets: wb?.Sheets || { Sheet1: {} },
  };

  const { formats, formatToStyleIndex } = collectNumberFormats(effectiveWb);
  const files = {
    '[Content_Types].xml': strToU8(buildContentTypesXml(sheetNames.length)),
    '_rels/.rels': strToU8(buildRootRelsXml()),
    'xl/workbook.xml': strToU8(buildWorkbookXml(sheetNames)),
    'xl/_rels/workbook.xml.rels': strToU8(buildWorkbookRelsXml(sheetNames.length)),
    'xl/styles.xml': strToU8(buildStylesXml(formats)),
  };

  sheetNames.forEach((name, idx) => {
    const ws = effectiveWb.Sheets[name] || {};
    files[`xl/worksheets/sheet${idx + 1}.xml`] = strToU8(buildWorksheetXml(ws, formatToStyleIndex));
  });

  const level = opts?.compression === false ? 0 : 6;
  return zipSync(files, { level });
}

export function writeFile(wb, fileName, opts = {}) {
  const bytes = write(wb, opts);
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    throw new Error('Spreadsheet file download is only available in a browser environment.');
  }

  const blob = new Blob([bytes], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const objectUrl = URL.createObjectURL(blob);
  const anchor = document.createElement('a');
  anchor.href = objectUrl;
  anchor.download = String(fileName || 'export.xlsx');
  anchor.style.display = 'none';
  document.body?.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return bytes;
}

const stripXmlNsPrefix = (name) => {
  const idx = name.indexOf(':');
  return idx === -1 ? name : name.slice(idx + 1);
};

const parseXmlAttributes = (rawAttrText) => {
  const attrs = {};
  let i = 0;
  const len = rawAttrText.length;

  while (i < len) {
    while (i < len && /\s/.test(rawAttrText[i])) i += 1;
    if (i >= len || rawAttrText[i] === '/') break;

    const nameStart = i;
    while (i < len && !/[\s=/>]/.test(rawAttrText[i])) i += 1;
    const attrName = rawAttrText.slice(nameStart, i);
    if (!attrName) break;

    while (i < len && /\s/.test(rawAttrText[i])) i += 1;
    if (rawAttrText[i] !== '=') {
      attrs[attrName] = '';
      continue;
    }
    i += 1;
    while (i < len && /\s/.test(rawAttrText[i])) i += 1;

    const quote = rawAttrText[i];
    let attrVal = '';
    if (quote === '"' || quote === "'") {
      i += 1;
      const valStart = i;
      while (i < len && rawAttrText[i] !== quote) i += 1;
      attrVal = decodeXmlEntities(rawAttrText.slice(valStart, i));
      if (rawAttrText[i] === quote) i += 1;
    } else {
      const valStart = i;
      while (i < len && !/[\s/>]/.test(rawAttrText[i])) i += 1;
      attrVal = decodeXmlEntities(rawAttrText.slice(valStart, i));
    }

    attrs[attrName] = attrVal;
  }

  return attrs;
};

const findTagClose = (xml, startPos) => {
  let quote = '';
  for (let i = startPos; i < xml.length; i += 1) {
    const ch = xml[i];
    if (quote) {
      if (ch === quote) quote = '';
    } else if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (ch === '>') {
      return i;
    }
  }
  return -1;
};

const parseXmlStream = (xml, { onStart, onEnd, onText }) => {
  let pos = 0;
  const len = xml.length;

  while (pos < len) {
    const lt = xml.indexOf('<', pos);
    if (lt === -1) {
      if (pos < len) onText?.(decodeXmlEntities(xml.slice(pos)));
      break;
    }
    if (lt > pos) {
      onText?.(decodeXmlEntities(xml.slice(pos, lt)));
    }

    if (xml.startsWith('<!--', lt)) {
      const close = xml.indexOf('-->', lt + 4);
      if (close === -1) break;
      pos = close + 3;
      continue;
    }

    if (xml.startsWith('<![CDATA[', lt)) {
      const close = xml.indexOf(']]>', lt + 9);
      if (close === -1) break;
      onText?.(xml.slice(lt + 9, close));
      pos = close + 3;
      continue;
    }

    if (xml.startsWith('<?', lt)) {
      const close = xml.indexOf('?>', lt + 2);
      if (close === -1) break;
      pos = close + 2;
      continue;
    }

    if (xml.startsWith('<!', lt)) {
      const close = findTagClose(xml, lt + 2);
      if (close === -1) break;
      pos = close + 1;
      continue;
    }

    const gt = findTagClose(xml, lt + 1);
    if (gt === -1) break;

    const rawTag = xml.slice(lt + 1, gt);
    pos = gt + 1;

    if (rawTag.startsWith('/')) {
      const rawName = rawTag.slice(1).trim();
      onEnd?.(stripXmlNsPrefix(rawName), rawName);
      continue;
    }

    const trimmedEnd = rawTag.endsWith('/');
    const content = trimmedEnd ? rawTag.slice(0, -1) : rawTag;
    let spaceIdx = 0;
    while (spaceIdx < content.length && !/\s/.test(content[spaceIdx])) {
      spaceIdx += 1;
    }

    const rawName = content.slice(0, spaceIdx);
    const localName = stripXmlNsPrefix(rawName);
    const attrText = content.slice(spaceIdx);
    const attrs = attrText ? parseXmlAttributes(attrText) : {};

    onStart?.(localName, attrs, trimmedEnd, rawName);
    if (trimmedEnd) {
      onEnd?.(localName, rawName);
    }
  }
};

const normalizeZipPath = (baseDir, target) => {
  const cleaned = String(target || '').replace(/\\/g, '/').trim();
  if (!cleaned) return null;

  const combined = cleaned.startsWith('/')
    ? cleaned.slice(1)
    : (baseDir ? `${baseDir}/${cleaned}` : cleaned);

  const stack = [];
  for (const part of combined.split('/')) {
    if (!part || part === '.') continue;
    if (part === '..') {
      if (stack.length === 0) return null;
      stack.pop();
    } else {
      stack.push(part);
    }
  }
  return stack.join('/');
};

const parseWorkbookMeta = (xml) => {
  const sheets = [];
  let date1904 = false;

  parseXmlStream(xml, {
    onStart(localName, attrs) {
      if (localName === 'workbookPr') {
        const val = String(attrs.date1904 ?? '').trim().toLowerCase();
        if (val === '1' || val === 'true') date1904 = true;
      } else if (localName === 'sheet') {
        const relId = attrs['r:id'] ?? attrs.id ?? '';
        const name = attrs.name ?? `Sheet${sheets.length + 1}`;
        sheets.push({ name, relId });
      }
    },
  });

  return { sheets, date1904 };
};

const parseRelsMap = (xml) => {
  const rels = new Map();
  parseXmlStream(xml, {
    onStart(localName, attrs) {
      if (localName === 'Relationship' && attrs.Id && attrs.Target) {
        rels.set(attrs.Id, {
          target: attrs.Target,
          type: attrs.Type || '',
        });
      }
    },
  });
  return rels;
};

const parseSharedStringsXml = (xml) => {
  const strings = [];
  let inSi = false;
  let tDepth = 0;
  let rPhDepth = 0;
  let current = '';

  parseXmlStream(xml, {
    onStart(localName) {
      if (localName === 'si') {
        inSi = true;
        current = '';
        tDepth = 0;
        rPhDepth = 0;
      } else if (inSi && localName === 'rPh') {
        rPhDepth += 1;
      } else if (inSi && rPhDepth === 0 && localName === 't') {
        tDepth += 1;
      }
    },
    onText(text) {
      if (inSi && rPhDepth === 0 && tDepth > 0) {
        current += text;
      }
    },
    onEnd(localName) {
      if (localName === 'rPh' && rPhDepth > 0) {
        rPhDepth -= 1;
      } else if (localName === 't' && tDepth > 0) {
        tDepth -= 1;
      } else if (localName === 'si' && inSi) {
        strings.push(decodeOoxmlEscapes(current));
        inSi = false;
      }
    },
  });

  return strings;
};

const parseStylesMeta = (xml) => {
  const customNumFmts = new Map();
  const dateStyleKinds = new Map();
  const styleNumberFormats = new Map();
  let inCellXfs = false;
  let xfIndex = 0;

  parseXmlStream(xml, {
    onStart(localName, attrs) {
      if (localName === 'numFmt' && attrs.numFmtId) {
        const id = Number.parseInt(attrs.numFmtId, 10);
        if (Number.isInteger(id) && typeof attrs.formatCode === 'string') {
          customNumFmts.set(id, attrs.formatCode);
        }
      } else if (localName === 'cellXfs') {
        inCellXfs = true;
        xfIndex = 0;
      } else if (inCellXfs && localName === 'xf') {
        const numFmtId = Number.parseInt(attrs.numFmtId ?? '0', 10);
        const applyFmt = attrs.applyNumberFormat !== '0';
        const customCode = customNumFmts.get(numFmtId);
        const resolvedCode = customCode
          ?? BUILTIN_NUMERIC_FORMATS.get(numFmtId)
          ?? BUILTIN_TIME_FORMATS.get(numFmtId)
          ?? BUILTIN_DATETIME_FORMATS.get(numFmtId);
        if (applyFmt && typeof resolvedCode === 'string' && resolvedCode) {
          styleNumberFormats.set(xfIndex, resolvedCode);
        }

        if (applyFmt) {
          if (BUILTIN_DATE_NUMFMT_IDS.has(numFmtId)) {
            dateStyleKinds.set(xfIndex, 'date');
          } else if (BUILTIN_DATETIME_FORMATS.has(numFmtId)) {
            dateStyleKinds.set(xfIndex, 'datetime');
          } else if (!BUILTIN_TIME_FORMATS.has(numFmtId) && typeof customCode === 'string') {
            const temporalKind = classifyTemporalFormat(customCode);
            if (temporalKind === 'date' || temporalKind === 'datetime') {
              dateStyleKinds.set(xfIndex, temporalKind);
            }
          }
        }
        xfIndex += 1;
      }
    },
    onEnd(localName) {
      if (localName === 'cellXfs') {
        inCellXfs = false;
      }
    },
  });

  return { dateStyleKinds, styleNumberFormats };
};

const excelSerialToIsoDate = (serial, date1904) => {
  const days = Math.floor(serial);
  if (!Number.isFinite(days)) return null;
  const ms = date1904
    ? EXCEL_1904_EPOCH_UTC + days * MS_PER_DAY
    : EXCEL_1900_EPOCH_UTC + (days > 0 && days < 60 ? days + 1 : days) * MS_PER_DAY;
  const date = new Date(ms);
  return Number.isNaN(date.getTime()) ? null : date.toISOString().slice(0, 10);
};

const buildWorksheetCellFromXml = ({
  cellType,
  styleIndex,
  vText,
  isText,
  sharedStrings,
  dateStyleKinds,
  styleNumberFormats,
  date1904,
  cellDates,
}) => {
  if (cellType === 'b') {
    const trimmed = vText.trim().toLowerCase();
    return { t: 'b', v: trimmed === '1' || trimmed === 'true' };
  }

  if (cellType === 's') {
    const idx = Number.parseInt(vText.trim(), 10);
    return { t: 's', v: Number.isInteger(idx) ? (sharedStrings[idx] ?? '') : '' };
  }

  if (cellType === 'inlineStr') {
    return { t: 's', v: decodeOoxmlEscapes(isText || vText) };
  }

  if (cellType === 'str') {
    return { t: 's', v: decodeOoxmlEscapes(vText) };
  }

  if (cellType === 'd') {
    const raw = vText.trim();
    const iso = /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : raw;
    return { t: 'd', v: iso };
  }

  if (cellType === 'e') {
    return vText ? { t: 'e', v: vText } : null;
  }

  const trimmed = vText.trim();
  if (!trimmed) return null;
  const num = Number(trimmed);
  if (!Number.isFinite(num)) {
    return { t: 's', v: trimmed };
  }

  const dateKind = dateStyleKinds?.get(styleIndex);
  const numberFormat = styleNumberFormats?.get(styleIndex);
  if (cellDates && dateKind) {
    const isoDate = excelSerialToIsoDate(num, date1904);
    if (isoDate !== null) {
      if (dateKind === 'datetime' && Math.abs(num - Math.floor(num)) > 1e-6) {
        const timeText = formatTimeSerial(num, numberFormat || 'hh:mm');
        return { t: 'd', v: `${isoDate} ${timeText}` };
      }
      return { t: 'd', v: isoDate };
    }
  }

  return numberFormat ? { t: 'n', v: num, z: numberFormat } : { t: 'n', v: num };
};

const parseWorksheetXml = (xml, { sharedStrings, dateStyleKinds, styleNumberFormats, date1904, cellDates }) => {
  const ws = {};
  let nextRowIndex = 0;
  let currentRowIndex = 0;
  let nextColIndex = 0;

  let currentCell = null;
  let inV = false;
  let inIs = false;
  let inF = false;
  let rPhDepth = 0;
  let tDepth = 0;
  let vText = '';
  let isText = '';

  parseXmlStream(xml, {
    onStart(localName, attrs) {
      if (localName === 'row') {
        const parsedRow = attrs.r ? Number.parseInt(attrs.r, 10) - 1 : NaN;
        currentRowIndex = Number.isInteger(parsedRow) && parsedRow >= 0 ? parsedRow : nextRowIndex;
        nextRowIndex = currentRowIndex + 1;
        nextColIndex = 0;
      } else if (localName === 'c') {
        const pos = attrs.r ? decode_cell(attrs.r) : { r: currentRowIndex, c: nextColIndex };
        nextColIndex = pos.c + 1;
        currentCell = {
          ref: encode_cell(pos),
          cellType: attrs.t || 'n',
          styleIndex: attrs.s ? Number.parseInt(attrs.s, 10) || 0 : 0,
        };
        vText = '';
        isText = '';
        inV = false;
        inIs = false;
        inF = false;
        rPhDepth = 0;
        tDepth = 0;
      } else if (currentCell) {
        if (localName === 'f') {
          inF = true;
        } else if (localName === 'v' && !inF) {
          inV = true;
        } else if (localName === 'is') {
          inIs = true;
        } else if (inIs && localName === 'rPh') {
          rPhDepth += 1;
        } else if (localName === 't' && inIs && rPhDepth === 0) {
          tDepth += 1;
        }
      }
    },
    onText(text) {
      if (!currentCell || inF) return;
      if (inV) vText += text;
      else if (inIs && rPhDepth === 0 && tDepth > 0) isText += text;
    },
    onEnd(localName) {
      if (localName === 'f') {
        inF = false;
      } else if (localName === 'v') {
        inV = false;
      } else if (localName === 'rPh' && rPhDepth > 0) {
        rPhDepth -= 1;
      } else if (localName === 't' && tDepth > 0) {
        tDepth -= 1;
      } else if (localName === 'is') {
        inIs = false;
        rPhDepth = 0;
      } else if (localName === 'c' && currentCell) {
        const built = buildWorksheetCellFromXml({
          cellType: currentCell.cellType,
          styleIndex: currentCell.styleIndex,
          vText,
          isText,
          sharedStrings,
          dateStyleKinds,
          styleNumberFormats,
          date1904,
          cellDates,
        });
        if (built) {
          ws[currentCell.ref] = built;
        }
        currentCell = null;
      }
    },
  });

  return updateSheetRef(ws);
};

const unzipWithGuards = (bytes) => {
  if (bytes.byteLength > MAX_COMPRESSED_BYTES) {
    throw new Error('Spreadsheet archive exceeds the 25 MB size limit.');
  }

  let entryCount = 0;
  let declaredTotal = 0;

  const entries = unzipSync(bytes, {
    filter(file) {
      entryCount += 1;
      if (entryCount > MAX_ZIP_ENTRIES) {
        throw new Error('Spreadsheet archive has too many entries.');
      }
      if (file.originalSize > MAX_ENTRY_BYTES) {
        throw new Error('Spreadsheet archive contains an oversized entry.');
      }
      declaredTotal += file.originalSize;
      if (declaredTotal > MAX_TOTAL_UNZIPPED_BYTES) {
        throw new Error('Spreadsheet archive decompressed size exceeds the 50 MB limit.');
      }
      return true;
    },
  });

  let actualTotal = 0;
  for (const data of Object.values(entries)) {
    if (data.byteLength > MAX_ENTRY_BYTES) {
      throw new Error('Spreadsheet archive contains an oversized entry.');
    }
    actualTotal += data.byteLength;
    if (actualTotal > MAX_TOTAL_UNZIPPED_BYTES) {
      throw new Error('Spreadsheet archive decompressed size exceeds the 50 MB limit.');
    }
  }

  const entryMap = new Map();
  for (const [name, data] of Object.entries(entries)) {
    const normalized = normalizeZipPath('', name);
    if (normalized) {
      entryMap.set(normalized.toLowerCase(), data);
    }
  }
  return entryMap;
};

const findRelTargetPath = (relsMap, typeSuffix, fallbackPath) => {
  for (const rel of relsMap.values()) {
    if (String(rel.type || '').toLowerCase().endsWith(typeSuffix)) {
      const resolved = normalizeZipPath('xl', rel.target);
      if (resolved) return resolved.toLowerCase();
    }
  }
  return fallbackPath;
};

const parseXlsxArchive = (bytes, { cellDates = false } = {}) => {
  const entryMap = unzipWithGuards(bytes);
  const workbookBytes = entryMap.get('xl/workbook.xml');
  if (!workbookBytes) {
    throw new Error('Invalid .xlsx workbook: missing xl/workbook.xml.');
  }

  const { sheets, date1904 } = parseWorkbookMeta(strFromU8(workbookBytes));
  const relsBytes = entryMap.get('xl/_rels/workbook.xml.rels');
  const relsMap = relsBytes ? parseRelsMap(strFromU8(relsBytes)) : new Map();

  const sharedStringsPath = findRelTargetPath(relsMap, '/sharedstrings', 'xl/sharedstrings.xml');
  const sharedStringsBytes = entryMap.get(sharedStringsPath) || entryMap.get('xl/sharedstrings.xml');
  const sharedStrings = sharedStringsBytes ? parseSharedStringsXml(strFromU8(sharedStringsBytes)) : [];

  const stylesPath = findRelTargetPath(relsMap, '/styles', 'xl/styles.xml');
  const stylesBytes = entryMap.get(stylesPath) || entryMap.get('xl/styles.xml');
  const { dateStyleKinds, styleNumberFormats } = stylesBytes
    ? parseStylesMeta(strFromU8(stylesBytes))
    : { dateStyleKinds: new Map(), styleNumberFormats: new Map() };

  const wb = book_new();
  sheets.forEach((sheet, idx) => {
    const rel = relsMap.get(sheet.relId);
    const targetPath = rel
      ? normalizeZipPath('xl', rel.target)
      : `xl/worksheets/sheet${idx + 1}.xml`;
    if (!targetPath) return;

    const wsBytes = entryMap.get(targetPath.toLowerCase());
    if (!wsBytes) return;

    const ws = parseWorksheetXml(strFromU8(wsBytes), {
      sharedStrings,
      dateStyleKinds,
      styleNumberFormats,
      date1904,
      cellDates,
    });

    wb.SheetNames.push(sheet.name);
    defineSheetProperty(wb.Sheets, sheet.name, ws);
  });

  if (wb.SheetNames.length === 0) {
    throw new Error('No readable worksheets were found in this workbook.');
  }

  return wb;
};

const CSV_DELIMITERS = [',', ';', '\t', '|'];

const detectCsvDelimiter = (text) => {
  const sampleLines = [];
  let currentCounts = new Map(CSV_DELIMITERS.map((d) => [d, 0]));
  let hasLineChars = false;
  let inQuotes = false;

  for (let i = 0; i < text.length && sampleLines.length < 10; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          i += 1;
        } else {
          inQuotes = false;
        }
      }
      hasLineChars = true;
      continue;
    }

    if (ch === '"') {
      inQuotes = true;
      hasLineChars = true;
    } else if (ch === '\r' || ch === '\n') {
      if (ch === '\r' && text[i + 1] === '\n') i += 1;
      if (hasLineChars) {
        sampleLines.push(currentCounts);
        currentCounts = new Map(CSV_DELIMITERS.map((d) => [d, 0]));
        hasLineChars = false;
      }
    } else {
      hasLineChars = true;
      if (currentCounts.has(ch)) {
        currentCounts.set(ch, currentCounts.get(ch) + 1);
      }
    }
  }

  if (hasLineChars && sampleLines.length < 10) {
    sampleLines.push(currentCounts);
  }

  if (sampleLines.length === 0) return ',';

  let bestDelimiter = ',';
  let bestLines = 0;
  let bestTotal = 0;

  for (const candidate of CSV_DELIMITERS) {
    let linesWithCandidate = 0;
    let totalCount = 0;
    for (const lineCounts of sampleLines) {
      const count = lineCounts.get(candidate) || 0;
      if (count > 0) linesWithCandidate += 1;
      totalCount += count;
    }
    if (
      linesWithCandidate > bestLines
      || (linesWithCandidate === bestLines && totalCount > bestTotal)
    ) {
      bestDelimiter = candidate;
      bestLines = linesWithCandidate;
      bestTotal = totalCount;
    }
  }

  return bestDelimiter;
};

const CSV_SEP_DIRECTIVE_PATTERN = /^"?sep=([^\r\n"])"?(?:\r\n|\n|\r)/i;

const parseCsvRows = (rawText) => {
  let text = String(rawText ?? '').replace(/^\uFEFF/, '');
  const sepMatch = CSV_SEP_DIRECTIVE_PATTERN.exec(text);
  const delimiter = sepMatch ? sepMatch[1] : detectCsvDelimiter(text);
  if (sepMatch) {
    text = text.slice(sepMatch[0].length);
  }
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;

  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];

    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i += 1;
        } else {
          inQuotes = false;
        }
      } else {
        field += ch;
      }
      continue;
    }

    if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\r') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
      if (text[i + 1] === '\n') i += 1;
    } else if (ch === '\n') {
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }

  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }

  while (rows.length > 0 && rows[rows.length - 1].every((cell) => cell === '')) {
    rows.pop();
  }

  return rows;
};

const createUnsupportedLegacyXlsError = () => {
  const err = new Error('Legacy .xls files are not supported — please save as .xlsx or .csv and re-import.');
  err.code = 'UNSUPPORTED_LEGACY_XLS';
  return err;
};

const hasOle2Magic = (bytes) => (
  bytes.byteLength >= OLE2_MAGIC.length
  && OLE2_MAGIC.every((b, idx) => bytes[idx] === b)
);

const hasZipMagic = (bytes) => (
  bytes.byteLength >= 4
  && bytes[0] === 0x50
  && bytes[1] === 0x4b
  && ((bytes[2] === 0x03 && bytes[3] === 0x04) || (bytes[2] === 0x05 && bytes[3] === 0x06))
);

const toUint8Array = (data) => {
  if (data instanceof Uint8Array) return data;
  if (ArrayBuffer.isView(data)) {
    return new Uint8Array(data.buffer, data.byteOffset, data.byteLength);
  }
  if (data instanceof ArrayBuffer) return new Uint8Array(data);
  if (typeof data === 'string') return strToU8(data);
  throw new Error('Unsupported spreadsheet input type.');
};

const decodeUtf16BeFallback = (payload) => {
  const evenLength = payload.byteLength - (payload.byteLength % 2);
  const swapped = new Uint8Array(evenLength);
  for (let i = 0; i < evenLength; i += 2) {
    swapped[i] = payload[i + 1];
    swapped[i + 1] = payload[i];
  }
  return new TextDecoder('utf-16le').decode(swapped);
};

const decodeWindows1252 = (bytes) => {
  const parts = [];
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    const code = b >= 0x80 && b <= 0x9f ? (WIN1252_EXTRA[b] ?? b) : b;
    parts.push(String.fromCharCode(code));
  }
  return parts.join('');
};

const decodeTextSpreadsheetBytes = (bytes) => {
  if (bytes.byteLength >= 2 && bytes[0] === 0xff && bytes[1] === 0xfe) {
    return new TextDecoder('utf-16le').decode(bytes.subarray(2));
  }

  if (bytes.byteLength >= 2 && bytes[0] === 0xfe && bytes[1] === 0xff) {
    const payload = bytes.subarray(2);
    try {
      return new TextDecoder('utf-16be').decode(payload);
    } catch {
      return decodeUtf16BeFallback(payload);
    }
  }

  if (bytes.includes(0)) {
    throw new Error('Unsupported binary spreadsheet format — please import .xlsx, .csv, or .json.');
  }

  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    return decodeWindows1252(bytes);
  }
};

export function read(data, opts = {}) {
  const fileName = String(opts?.fileName || '').trim().toLowerCase();

  if (typeof data === 'string') {
    const wb = book_new();
    book_append_sheet(wb, aoa_to_sheet(parseCsvRows(data)), 'Sheet1');
    return wb;
  }

  const bytes = toUint8Array(data);
  if (bytes.byteLength > MAX_COMPRESSED_BYTES) {
    throw new Error('Spreadsheet file exceeds the 25 MB size limit.');
  }

  if (hasOle2Magic(bytes)) {
    throw createUnsupportedLegacyXlsError();
  }

  if (hasZipMagic(bytes)) {
    return parseXlsxArchive(bytes, { cellDates: Boolean(opts?.cellDates) });
  }

  if (fileName.endsWith('.xls')) {
    throw createUnsupportedLegacyXlsError();
  }

  const csvText = decodeTextSpreadsheetBytes(bytes);
  const wb = book_new();
  book_append_sheet(wb, aoa_to_sheet(parseCsvRows(csvText)), 'Sheet1');
  return wb;
}

export const utils = {
  encode_col,
  decode_col,
  encode_cell,
  decode_cell,
  book_new,
  book_append_sheet,
  aoa_to_sheet,
  json_to_sheet,
  sheet_add_json,
  sheet_to_json,
};

export default {
  utils,
  read,
  write,
  writeFile,
};
