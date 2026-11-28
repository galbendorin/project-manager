import assert from 'node:assert/strict';
import test from 'node:test';
import { strFromU8, strToU8, unzipSync, zipSync } from 'fflate';
import XLSX from './xlsxWorkbook.js';
import {
  findSheet,
  loadXLSX,
  parseRaciSheet,
  parseRegisterSheet,
  parseScheduleSheet,
  parseStatusReportSheet,
  parseTodoSheet,
  parseTrackerSheet,
  REGISTER_IMPORT_COLUMN_MAPS,
} from './importParsers.js';
import {
  buildFinanceAnalysisExportData,
  createFinanceAnalysisWorkbook,
} from './financeAnalysisExport.js';
import {
  buildTimesheetReportRows,
  TIMESHEET_REPORT_COLUMNS,
} from './timesheets.js';

const buildExternalXlsx = (entries) => {
  const encoded = Object.fromEntries(
    Object.entries(entries).map(([name, content]) => [
      name,
      content instanceof Uint8Array ? content : strToU8(content),
    ])
  );
  return zipSync(encoded, { level: 6 });
};

test('loadXLSX resolves self-contained OOXML module with expected API surface', async () => {
  const loaded = await loadXLSX();
  assert.equal(typeof loaded.read, 'function');
  assert.equal(typeof loaded.write, 'function');
  assert.equal(typeof loaded.writeFile, 'function');
  assert.equal(typeof loaded.utils.book_new, 'function');
  assert.equal(typeof loaded.utils.book_append_sheet, 'function');
  assert.equal(typeof loaded.utils.aoa_to_sheet, 'function');
  assert.equal(typeof loaded.utils.json_to_sheet, 'function');
  assert.equal(typeof loaded.utils.sheet_add_json, 'function');
  assert.equal(typeof loaded.utils.sheet_to_json, 'function');
  assert.equal(typeof loaded.utils.encode_cell, 'function');
  assert.equal(typeof loaded.utils.encode_col, 'function');
});

test('multi-sheet round-trip preserves special XML chars, whitespace, numbers, booleans, and empty sheets', () => {
  const wb = XLSX.utils.book_new();
  const specialRows = [
    {
      Title: '  & < > " \' leading/trailing  ',
      Multiline: 'Line 1\nLine 2\tTabbed',
      LiteralOoxml: 'Task _x0041_ and _x000A_ and _x005F_x0041_',
      Control: 'Bad\u0000\u0007Char',
      Amount: 1234.56,
      Zero: 0,
      NegativeZero: -0,
      Active: true,
      Archived: false,
    },
  ];

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(specialRows), 'Special Data');
  XLSX.utils.book_append_sheet(wb, XLSX.utils.aoa_to_sheet([['Col A', 'Col B']]), 'HeaderOnly');

  const bytes = XLSX.write(wb, { type: 'array', compression: true });
  assert.ok(bytes instanceof Uint8Array);

  const parsed = XLSX.read(bytes, { type: 'array', cellDates: true });
  assert.deepEqual(parsed.SheetNames, ['Special Data', 'HeaderOnly']);

  const rawRows = XLSX.utils.sheet_to_json(parsed.Sheets['Special Data'], { raw: true });
  assert.equal(rawRows.length, 1);
  assert.equal(rawRows[0].Title, '  & < > " \' leading/trailing  ');
  assert.equal(rawRows[0].Multiline, 'Line 1\nLine 2\tTabbed');
  assert.equal(rawRows[0].LiteralOoxml, 'Task _x0041_ and _x000A_ and _x005F_x0041_');
  assert.equal(rawRows[0].Control, 'BadChar');
  assert.equal(rawRows[0].Amount, 1234.56);
  assert.equal(rawRows[0].Zero, 0);
  assert.equal(Object.is(rawRows[0].NegativeZero, -0), false);
  assert.equal(rawRows[0].NegativeZero, 0);
  assert.equal(rawRows[0].Active, true);
  assert.equal(rawRows[0].Archived, false);

  const textRows = XLSX.utils.sheet_to_json(parsed.Sheets['Special Data'], { raw: false });
  assert.equal(textRows[0].Amount, '1234.56');
  assert.equal(textRows[0].Active, 'TRUE');
  assert.equal(textRows[0].Archived, 'FALSE');

  assert.deepEqual(XLSX.utils.sheet_to_json(parsed.Sheets.HeaderOnly, { raw: false }), []);
});

test('finance analysis workbook generates valid OOXML styles, column widths, autofilter, and round-trips', () => {
  const output = buildFinanceAnalysisExportData({
    generatedAt: new Date('2026-09-01T09:30:00.000Z'),
    timeZone: 'Europe/London',
    range: 'next_12',
    profile: {
      currencyCode: 'GBP',
      forecastStartMonth: '2026-09',
      openingCashPence: 120000,
      protectedCashFloorPence: 50000,
      emergencyTargetMonths: 6,
      annualExpenseInflationBps: 250,
      annualIncomeGrowthBps: 100,
    },
    categories: [{ id: 'c1', name: 'Housing', flowType: 'expense' }],
    budgetItems: [{
      id: 'b1',
      categoryId: 'c1',
      name: 'Rent & Bills',
      amountPence: 80000,
      flowType: 'expense',
      classification: 'essential',
      cashTreatment: 'cash_outflow',
      frequency: 'monthly',
      startMonth: '2026-01',
    }],
    forecast: [{
      monthKey: '2026-09',
      incomePence: 300000,
      expensePence: 80000,
      essentialPence: 80000,
      discretionaryPence: 0,
      wealthBuildingPence: 0,
      internalTransfersPence: 0,
      surplusPence: 220000,
      savingsRate: 220000 / 300000,
      openingCashPence: 120000,
      closingCashPence: 340000,
      emergencyCoverageMonths: 4.25,
      belowProtectedFloor: false,
      lineItems: [],
    }],
    actualEntries: [{
      id: 'a1',
      monthKey: '2026-09',
      type: 'expense',
      description: 'Groceries',
      categoryName: 'Food',
      classification: 'essential',
      amountPence: 15000,
      occurredOn: '2026-09-05',
    }],
    reconciliations: [{
      id: 'r1',
      monthKey: '2026-09',
      status: 'finalized',
      balanceAsOfDate: '2026-09-30',
      actualOpeningCashPence: 100000,
      actualClosingCashPence: 151600,
      plannedOpeningCashPence: 100000,
      plannedIncomePence: 300000,
      plannedExpensePence: 200000,
      plannedClosingCashPence: 200000,
    }],
  });

  const wb = createFinanceAnalysisWorkbook(XLSX, output);
  const bytes = XLSX.write(wb, { type: 'array', compression: true });
  const archive = unzipSync(bytes);

  const stylesXml = strFromU8(archive['xl/styles.xml']);
  assert.match(stylesXml, /formatCode="#,##0\.00"/);
  assert.match(stylesXml, /formatCode="0\.0%"/);
  assert.match(stylesXml, /formatCode="#,##0\.00;\[Red\]-#,##0\.00"/);
  assert.match(stylesXml, /patternType="none".*patternType="gray125"/);

  // Sheet index 5 is 05_ACTUALS -> sheet6.xml (1-indexed after 00_READ_ME)
  const actualsXml = strFromU8(archive['xl/worksheets/sheet6.xml']);
  const colsIdx = actualsXml.indexOf('<cols>');
  const sheetDataIdx = actualsXml.indexOf('<sheetData>');
  const autoFilterIdx = actualsXml.indexOf('<autoFilter ref="A1:I2"/>');
  assert.ok(colsIdx !== -1);
  assert.ok(sheetDataIdx !== -1);
  assert.ok(autoFilterIdx !== -1);
  assert.ok(colsIdx < sheetDataIdx, '<cols> must appear before <sheetData> per ECMA-376');
  assert.ok(sheetDataIdx < autoFilterIdx, '<autoFilter> must appear after <sheetData> per ECMA-376');

  const reread = XLSX.read(bytes, { type: 'array', cellDates: true });
  assert.deepEqual(reread.SheetNames, wb.SheetNames);
  const summaryRows = XLSX.utils.sheet_to_json(reread.Sheets['02_MONTHLY_SUMMARY'], { raw: true });
  assert.equal(summaryRows[0]['Planned income'], 3000);
  const summaryTextRows = XLSX.utils.sheet_to_json(reread.Sheets['02_MONTHLY_SUMMARY'], { raw: false });
  assert.equal(summaryTextRows[0]['Savings rate'], '73.3%');
});

test('percentage formats (built-in 9/10 and custom) format raw:false strings cleanly for schedule % Complete', () => {
  const pctXlsx = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Schedule" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1"><numFmt numFmtId="164" formatCode="0.0%"/></numFmts>
        <cellXfs count="4">
          <xf numFmtId="0"/>
          <xf numFmtId="9" applyNumberFormat="1"/>
          <xf numFmtId="10" applyNumberFormat="1"/>
          <xf numFmtId="164" applyNumberFormat="1"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>Name</t></is></c>
            <c r="B1" t="inlineStr"><is><t>% Complete</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="inlineStr"><is><t>Half Done</t></is></c>
            <c r="B2" s="1"><v>0.5</v></c>
          </row>
          <row r="3">
            <c r="A3" t="inlineStr"><is><t>Complete</t></is></c>
            <c r="B3" s="1"><v>1</v></c>
          </row>
          <row r="4">
            <c r="A4" t="inlineStr"><is><t>Float Precision</t></is></c>
            <c r="B4" s="2"><v>0.57</v></c>
          </row>
          <row r="5">
            <c r="A5" t="inlineStr"><is><t>Quarter</t></is></c>
            <c r="B5" s="3"><v>0.255</v></c>
          </row>
        </sheetData>
      </worksheet>`,
  });

  const wb = XLSX.read(pctXlsx, { type: 'array', cellDates: true });
  const textRows = XLSX.utils.sheet_to_json(wb.Sheets.Schedule, { raw: false });
  assert.deepEqual(textRows, [
    { Name: 'Half Done', '% Complete': '50%' },
    { Name: 'Complete', '% Complete': '100%' },
    { Name: 'Float Precision', '% Complete': '57.00%' },
    { Name: 'Quarter', '% Complete': '25.5%' },
  ]);

  const parsedSchedule = parseScheduleSheet(textRows);
  assert.equal(parsedSchedule[0].pct, 50);
  assert.equal(parsedSchedule[1].pct, 100);
  assert.equal(parsedSchedule[2].pct, 57);

  const rawRows = XLSX.utils.sheet_to_json(wb.Sheets.Schedule, { raw: true });
  assert.equal(rawRows[0]['% Complete'], 0.5);
  assert.equal(wb.Sheets.Schedule.B2.z, '0%');
});

test('zero-padding numeric formats preserve leading zeros for phone/postcode fields', () => {
  const zeroPadXlsx = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Comms" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="2">
          <numFmt numFmtId="164" formatCode="00000000000"/>
          <numFmt numFmtId="165" formatCode="00000"/>
        </numFmts>
        <cellXfs count="3">
          <xf numFmtId="0"/>
          <xf numFmtId="164" applyNumberFormat="1"/>
          <xf numFmtId="165" applyNumberFormat="1"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>Name</t></is></c>
            <c r="B1" t="inlineStr"><is><t>Mobile</t></is></c>
            <c r="C1" t="inlineStr"><is><t>ID</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="inlineStr"><is><t>Alex</t></is></c>
            <c r="B2" s="1"><v>7123456789</v></c>
            <c r="C2" s="2"><v>42</v></c>
          </row>
        </sheetData>
      </worksheet>`,
  });

  const wb = XLSX.read(zeroPadXlsx, { type: 'array', cellDates: true });
  const textRows = XLSX.utils.sheet_to_json(wb.Sheets.Comms, { raw: false });
  assert.deepEqual(textRows, [
    { Name: 'Alex', Mobile: '07123456789', ID: '00042' },
  ]);

  const parsedComms = parseRegisterSheet(textRows, REGISTER_IMPORT_COLUMN_MAPS.comms);
  assert.equal(parsedComms[0].mobile, '07123456789');
});

test('timesheet export shape works with aoa_to_sheet + sheet_add_json omitting header option', () => {
  const rows = buildTimesheetReportRows(
    [
      {
        id: 't1',
        entry_date: '2026-03-23',
        project_id: 'p1',
        start_minutes: 540,
        duration_minutes: 90,
        description: 'Build spreadsheet module',
      },
    ],
    [{ id: 'p1', name: 'Core Platform' }]
  );

  const wb = XLSX.utils.book_new();
  const ws = XLSX.utils.aoa_to_sheet([TIMESHEET_REPORT_COLUMNS]);
  XLSX.utils.sheet_add_json(ws, rows, { origin: 'A2', skipHeader: true });
  ws['!cols'] = [{ wch: 14 }, { wch: 28 }, { wch: 12 }, { wch: 48 }];
  XLSX.utils.book_append_sheet(wb, ws, 'Timesheet Report');

  const bytes = XLSX.write(wb, { type: 'array' });
  const parsed = XLSX.read(bytes, { type: 'array' });
  const parsedRows = XLSX.utils.sheet_to_json(parsed.Sheets['Timesheet Report'], { raw: false });

  assert.equal(parsedRows.length, 1);
  assert.deepEqual(parsedRows[0], {
    Date: '2026-03-23',
    Project: 'Core Platform',
    Duration: '1.5',
    'Task Worked On': 'Build spreadsheet module',
  });
});

test('full PM Workspace export round-trips cleanly back through importParsers', () => {
  const wb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    {
      id: 1,
      name: 'Launch Milestone',
      type: 'Milestone',
      parent: '',
      depType: 'FS',
      dur: 0,
      start: '2026-10-01',
      pct: 100,
      indent: 0,
      tracked: true,
    },
  ]), 'Schedule');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    {
      ID: 'trk_1',
      'Task ID': 1,
      'Task Name': 'Launch Milestone',
      Notes: 'Ready',
      Status: 'Completed',
      RAG: 'Green',
      'Next Action': 'None',
      Owner: 'PM',
      'Date Added': '2026-09-15',
      'Last Updated': '2026-10-01',
    },
  ]), 'Master Tracker');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    {
      'Overall RAG': 'Green',
      'Overall Narrative': 'On schedule',
      'Main Risks': 'None',
      'Main Issues': 'None',
      'Deliverables This Period': 'Module tested',
      'Deliverables Next Period': 'Release',
      'Additional Notes': 'N/A',
    },
  ]), 'Status Report');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { Activity: 'Design Review', Architect: 'A', Engineer: 'R' },
  ]), 'RACI');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { ID: 'td_1', Title: 'Verify export', 'Due Date': '2026-10-02', Owner: 'Alice', Status: 'Open', Recurrence: '' },
  ]), 'ToDo');

  XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet([
    { ID: 1, Description: 'Mitigate CDN risk', Owner: 'Eng', 'Due Date': '2026-09-30', Status: 'Open', Internal: true },
  ]), 'Actions');

  const bytes = XLSX.write(wb, { type: 'array', compression: true });
  const parsedWb = XLSX.read(bytes, { type: 'array', cellDates: true });

  const scheduleRows = XLSX.utils.sheet_to_json(parsedWb.Sheets[findSheet(parsedWb.SheetNames, ['Schedule'])], { raw: false });
  const schedule = parseScheduleSheet(scheduleRows);
  assert.equal(schedule.length, 1);
  assert.equal(schedule[0].name, 'Launch Milestone');
  assert.equal(schedule[0].tracked, true);

  const tracker = parseTrackerSheet(XLSX.utils.sheet_to_json(parsedWb.Sheets['Master Tracker'], { raw: false }));
  assert.equal(tracker[0].taskId, 1);
  assert.equal(tracker[0].rag, 'Green');

  const sr = parseStatusReportSheet(XLSX.utils.sheet_to_json(parsedWb.Sheets['Status Report'], { raw: false }));
  assert.equal(sr.overallRag, 'Green');

  const raci = parseRaciSheet(XLSX.utils.sheet_to_json(parsedWb.Sheets.RACI, { raw: false }));
  assert.deepEqual(raci.roles, ['Architect', 'Engineer']);
  assert.equal(raci.assignments['custom-0::Engineer'], 'R');

  const todos = parseTodoSheet(XLSX.utils.sheet_to_json(parsedWb.Sheets.ToDo, { raw: false }));
  assert.equal(todos[0].title, 'Verify export');

  const actions = parseRegisterSheet(
    XLSX.utils.sheet_to_json(parsedWb.Sheets.Actions, { raw: false }),
    REGISTER_IMPORT_COLUMN_MAPS.actions
  );
  assert.equal(actions[0].public, false);
});

test('OOXML reader parses sharedStrings (plain, rich-text, rPh skipped, entities, _x000D_), sparse/omitted cells, formulas, ISO dates, and 1900/1904 serial dates', () => {
  const xlsx1900 = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Mixed" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="/xl/worksheets/Sheet1.xml"/>
      </Relationships>`,
    'xl/sharedStrings.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <si><t>Task &amp; Name</t></si>
        <si><r><t>Start</t></r><r><t> Date</t></r><rPh sb="0" eb="2"><t>PHONETIC</t></rPh></si>
        <si><t>FormulaStr</t></si>
        <si><t>Line1_x000D_Line2 &lt;ok&gt;</t></si>
      </sst>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1"><numFmt numFmtId="164" formatCode="yyyy-mm-dd"/></numFmts>
        <cellStyleXfs count="1"><xf numFmtId="14" fontId="0" fillId="0" borderId="0"/></cellStyleXfs>
        <cellXfs count="3">
          <xf numFmtId="0"/>
          <xf numFmtId="14" applyNumberFormat="1"/>
          <xf numFmtId="164" applyNumberFormat="1"/>
        </cellXfs>
      </styleSheet>`,
    'xl/WorkSheets/Sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="s"><v>0</v></c>
            <c t="s"><v>1</v></c>
            <c r="C1" t="s"><v>2</v></c>
            <c r="E1"><v>Extra</v></c>
          </row>
          <row>
            <c r="A2" t="s"><v>3</v></c>
            <c r="B2" s="1"><v>46082</v></c>
            <c r="C2" t="str"><f>A1&amp;"!" </f><v>Computed</v></c>
            <c r="E2" t="d"><v>2026-11-28T10:15:00Z</v></c>
          </row>
          <row r="4">
            <c r="A4" t="s"><v>0</v></c>
            <c r="B4" s="2"><v>59</v></c>
            <c r="C4" t="b"><v>1</v></c>
            <c r="E4"><f>1+1</f><v>2</v></c>
          </row>
        </sheetData>
      </worksheet>`,
  });

  const wb1900 = XLSX.read(xlsx1900, { type: 'array', cellDates: true });
  const rows = XLSX.utils.sheet_to_json(wb1900.Sheets.Mixed, { raw: false });
  assert.equal(rows.length, 2);
  assert.deepEqual(rows[0], {
    'Task & Name': 'Line1\rLine2 <ok>',
    'Start Date': '2026-03-01',
    FormulaStr: 'Computed',
    Extra: '2026-11-28',
  });
  assert.deepEqual(rows[1], {
    'Task & Name': 'Task & Name',
    'Start Date': '1900-02-28',
    FormulaStr: 'TRUE',
    Extra: '2',
  });

  // Verify 1904 epoch workbook
  const xlsx1904 = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <workbookPr date1904="1"/>
        <sheets><sheet name="MacDates" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1"><c r="A1" t="inlineStr"><is><t>Date</t></is></c></row>
          <row r="2"><c r="A2" s="1"><v>0</v></c></row>
        </sheetData>
      </worksheet>`,
  });

  const wb1904 = XLSX.read(xlsx1904, { type: 'array', cellDates: true });
  const macRows = XLSX.utils.sheet_to_json(wb1904.Sheets.MacDates, { raw: false });
  assert.deepEqual(macRows, [{ Date: '1904-01-01' }]);

  const localizedDateXlsx = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="LocalDates" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <cellXfs count="5">
          <xf numFmtId="0"/>
          <xf numFmtId="27" applyNumberFormat="1"/>
          <xf numFmtId="30" applyNumberFormat="1"/>
          <xf numFmtId="50" applyNumberFormat="1"/>
          <xf numFmtId="57" applyNumberFormat="1"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>D27</t></is></c>
            <c r="B1" t="inlineStr"><is><t>D30</t></is></c>
            <c r="C1" t="inlineStr"><is><t>D50</t></is></c>
            <c r="D1" t="inlineStr"><is><t>D57</t></is></c>
          </row>
          <row r="2">
            <c r="A2" s="1"><v>46082</v></c>
            <c r="B2" s="2"><v>46082</v></c>
            <c r="C2" s="3"><v>46082</v></c>
            <c r="D2" s="4"><v>46082</v></c>
          </row>
        </sheetData>
      </worksheet>`,
  });

  const localizedWb = XLSX.read(localizedDateXlsx, { type: 'array', cellDates: true });
  const localizedRows = XLSX.utils.sheet_to_json(localizedWb.Sheets.LocalDates, { raw: false });
  assert.deepEqual(localizedRows, [
    { D27: '2026-03-01', D30: '2026-03-01', D50: '2026-03-01', D57: '2026-03-01' },
  ]);

  // Verify time-only and datetime formats do not turn 0.375 into 1899-12-30
  const timeXlsx = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Comms Plan" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <numFmts count="1"><numFmt numFmtId="164" formatCode="h:mm"/></numFmts>
        <cellXfs count="5">
          <xf numFmtId="0"/>
          <xf numFmtId="20" applyNumberFormat="1"/>
          <xf numFmtId="18" applyNumberFormat="1"/>
          <xf numFmtId="164" applyNumberFormat="1"/>
          <xf numFmtId="22" applyNumberFormat="1"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>Day/Time</t></is></c>
            <c r="B1" t="inlineStr"><is><t>Clock12</t></is></c>
            <c r="C1" t="inlineStr"><is><t>CustomTime</t></is></c>
            <c r="D1" t="inlineStr"><is><t>DateTime</t></is></c>
          </row>
          <row r="2">
            <c r="A2" s="1"><v>0.375</v></c>
            <c r="B2" s="2"><v>0.5625</v></c>
            <c r="C2" s="3"><v>0.375</v></c>
            <c r="D2" s="4"><v>46082.375</v></c>
          </row>
        </sheetData>
      </worksheet>`,
  });

  const timeWb = XLSX.read(timeXlsx, { type: 'array', cellDates: true });
  const timeRows = XLSX.utils.sheet_to_json(timeWb.Sheets['Comms Plan'], { raw: false });
  assert.deepEqual(timeRows, [
    { 'Day/Time': '9:00', Clock12: '1:30 PM', CustomTime: '9:00', DateTime: '2026-03-01 9:00' },
  ]);

  // Verify numeric rounding formats (built-in 1..4) and error cells (t="e") omitted from sheet_to_json
  const numericAndErrorXlsx = buildExternalXlsx({
    'xl/workbook.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships">
        <sheets><sheet name="Schedule" sheetId="1" r:id="rId1"/></sheets>
      </workbook>`,
    'xl/_rels/workbook.xml.rels': `<?xml version="1.0" encoding="UTF-8"?>
      <Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
        <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/>
      </Relationships>`,
    'xl/styles.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <cellXfs count="4">
          <xf numFmtId="0"/>
          <xf numFmtId="1" applyNumberFormat="1"/>
          <xf numFmtId="2" applyNumberFormat="1"/>
          <xf numFmtId="4" applyNumberFormat="1"/>
        </cellXfs>
      </styleSheet>`,
    'xl/worksheets/sheet1.xml': `<?xml version="1.0" encoding="UTF-8"?>
      <worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main">
        <sheetData>
          <row r="1">
            <c r="A1" t="inlineStr"><is><t>Name</t></is></c>
            <c r="B1" t="inlineStr"><is><t>Duration</t></is></c>
            <c r="C1" t="inlineStr"><is><t>Decimal</t></is></c>
            <c r="D1" t="inlineStr"><is><t>Amount</t></is></c>
          </row>
          <row r="2">
            <c r="A2" t="inlineStr"><is><t>Sprint</t></is></c>
            <c r="B2" s="1"><v>4.8</v></c>
            <c r="C2" s="2"><v>4.8</v></c>
            <c r="D2" s="3"><v>3000</v></c>
          </row>
          <row r="3">
            <c r="A3" t="e"><v>#DIV/0!</v></c>
          </row>
        </sheetData>
      </worksheet>`,
  });

  const numWb = XLSX.read(numericAndErrorXlsx, { type: 'array', cellDates: true });
  assert.deepEqual(numWb.Sheets.Schedule.A3, { t: 'e', v: '#DIV/0!' });
  const numRows = XLSX.utils.sheet_to_json(numWb.Sheets.Schedule, { raw: false });
  assert.deepEqual(numRows, [
    { Name: 'Sprint', Duration: '5', Decimal: '4.80', Amount: '3,000.00' },
  ]);
  const parsedSched = parseScheduleSheet(numRows);
  assert.equal(parsedSched.length, 1);
  assert.equal(parsedSched[0].dur, 5);
});

test('CSV reader supports BOM, UTF-16LE/BE BOM, quoted commas, escaped quotes, embedded newlines, blank trailing rows, and semicolon/tab delimiters', () => {
  const csvText = '\uFEFFName,Notes,Status\r\n"Alpha, Phase 1","He said ""Ready""",Open\r\nBeta,"Line 1\nLine 2",Done\r\n\r\n';
  const csvBytes = new TextEncoder().encode(csvText);

  const wb = XLSX.read(csvBytes, { type: 'array', cellDates: true, fileName: 'import.csv' });
  assert.deepEqual(wb.SheetNames, ['Sheet1']);
  const rows = XLSX.utils.sheet_to_json(wb.Sheets.Sheet1, { raw: false });
  assert.deepEqual(rows, [
    { Name: 'Alpha, Phase 1', Notes: 'He said "Ready"', Status: 'Open' },
    { Name: 'Beta', Notes: 'Line 1\nLine 2', Status: 'Done' },
  ]);

  const semicolonCsv = 'ID;Name;Start;Duration\n1;"Kickoff, Phase 1";2026-03-01;5\n2;Build;2026-03-06;10\n';
  const semicolonWb = XLSX.read(new TextEncoder().encode(semicolonCsv), { type: 'array', fileName: 'schedule.csv' });
  const parsedSchedule = parseScheduleSheet(XLSX.utils.sheet_to_json(semicolonWb.Sheets.Sheet1, { raw: false }));
  assert.equal(parsedSchedule.length, 2);
  assert.equal(parsedSchedule[0].name, 'Kickoff, Phase 1');
  assert.equal(parsedSchedule[0].start, '2026-03-01');
  assert.equal(parsedSchedule[0].dur, 5);
  assert.equal(parsedSchedule[1].name, 'Build');

  const encodeUtf16 = (str, littleEndian) => {
    const out = new Uint8Array(2 + str.length * 2);
    out[0] = littleEndian ? 0xff : 0xfe;
    out[1] = littleEndian ? 0xfe : 0xff;
    for (let i = 0; i < str.length; i += 1) {
      const code = str.charCodeAt(i);
      if (littleEndian) {
        out[2 + i * 2] = code & 0xff;
        out[2 + i * 2 + 1] = code >> 8;
      } else {
        out[2 + i * 2] = code >> 8;
        out[2 + i * 2 + 1] = code & 0xff;
      }
    }
    return out;
  };

  const utf16Sample = 'ID\tName\tStart\n1\tUnicode Plan\t2026-04-01\n';
  const utf16LeWb = XLSX.read(encodeUtf16(utf16Sample, true), { type: 'array', fileName: 'unicode-le.csv' });
  const utf16LeRows = XLSX.utils.sheet_to_json(utf16LeWb.Sheets.Sheet1, { raw: false });
  assert.deepEqual(utf16LeRows, [{ ID: '1', Name: 'Unicode Plan', Start: '2026-04-01' }]);

  const utf16BeWb = XLSX.read(encodeUtf16(utf16Sample, false), { type: 'array', fileName: 'unicode-be.csv' });
  const utf16BeRows = XLSX.utils.sheet_to_json(utf16BeWb.Sheets.Sheet1, { raw: false });
  assert.deepEqual(utf16BeRows, [{ ID: '1', Name: 'Unicode Plan', Start: '2026-04-01' }]);

  const sepCsv = 'sep=;\r\nID;Name;Start;Duration\r\n1;Build;2026-03-01;5\r\n';
  const sepWb = XLSX.read(new TextEncoder().encode(sepCsv), { type: 'array', fileName: 'excel-sep.csv' });
  const sepSchedule = parseScheduleSheet(XLSX.utils.sheet_to_json(sepWb.Sheets.Sheet1, { raw: false }));
  assert.deepEqual(sepSchedule.map((item) => ({ id: item.id, name: item.name, start: item.start, dur: item.dur })), [
    { id: 1, name: 'Build', start: '2026-03-01', dur: 5 },
  ]);

  // Windows-1252 encoded "Name,Notes\nCafé,£100 / €50" (é=0xE9, £=0xA3, €=0x80)
  const asciiPart1 = new TextEncoder().encode('Name,Notes\nCaf');
  const win1252Bytes = new Uint8Array([
    ...asciiPart1,
    0xe9, 0x2c, 0xa3, ...new TextEncoder().encode('100 / '), 0x80, ...new TextEncoder().encode('50\n'),
  ]);
  const win1252Wb = XLSX.read(win1252Bytes, { type: 'array', fileName: 'win1252.csv' });
  const win1252Rows = XLSX.utils.sheet_to_json(win1252Wb.Sheets.Sheet1, { raw: false });
  assert.deepEqual(win1252Rows, [{ Name: 'Café', Notes: '£100 / €50' }]);
});

test('security and error guards reject legacy .xls, NUL binaries, path traversal, oversized archives, and prototype pollution headers', () => {
  // 1. OLE2 legacy .xls magic bytes
  const ole2 = new Uint8Array([0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00]);
  assert.throws(
    () => XLSX.read(ole2, { type: 'array', fileName: 'legacy.xls' }),
    (err) => err.code === 'UNSUPPORTED_LEGACY_XLS' && /Legacy \.xls files are not supported/.test(err.message)
  );

  // 2. Non-ZIP file with .xls filename
  const htmlFakeXls = new TextEncoder().encode('<table><tr><td>Fake</td></tr></table>');
  assert.throws(
    () => XLSX.read(htmlFakeXls, { type: 'array', fileName: 'export.XLS' }),
    (err) => err.code === 'UNSUPPORTED_LEGACY_XLS'
  );

  // 3. Random binary with NUL byte
  const binaryBytes = new Uint8Array([0x01, 0x02, 0x00, 0x03]);
  assert.throws(
    () => XLSX.read(binaryBytes, { type: 'array', fileName: 'blob.bin' }),
    /Unsupported binary spreadsheet format/
  );

  // 4. Prototype pollution headers
  const maliciousCsv = '__proto__,constructor,prototype,Safe,Safe,__EMPTY\nadmin,polluted,bad,ok1,ok2,blankVal';
  const maliciousWb = XLSX.read(maliciousCsv, { type: 'string' });
  const parsedMalicious = XLSX.utils.sheet_to_json(maliciousWb.Sheets.Sheet1, { raw: false });
  assert.equal(({}).admin, undefined);
  assert.equal(Object.prototype.admin, undefined);
  assert.equal(Object.keys(parsedMalicious[0]).includes('__proto__'), false);
  assert.equal(Object.keys(parsedMalicious[0]).includes('constructor'), false);
  assert.equal(Object.keys(parsedMalicious[0]).includes('prototype'), false);
  assert.equal(parsedMalicious[0].Safe, 'ok1');
  assert.equal(parsedMalicious[0].Safe_1, 'ok2');

  // 5. ZIP entry count limit (> 200 entries)
  const manyEntries = {};
  for (let i = 0; i < 205; i += 1) {
    manyEntries[`entry_${i}.txt`] = strToU8('x');
  }
  const zipBombEntries = zipSync(manyEntries, { level: 0 });
  assert.throws(
    () => XLSX.read(zipBombEntries, { type: 'array' }),
    /too many entries/
  );

  // 6. Relationship path traversal is ignored cleanly
  const traversalZip = buildExternalXlsx({
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Evil" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="worksheet" Target="../../etc/passwd"/></Relationships>`,
  });
  assert.throws(
    () => XLSX.read(traversalZip, { type: 'array' }),
    /No readable worksheets/
  );

  // 7. Sheet name sanitization
  const sanitizeWb = XLSX.utils.book_new();
  XLSX.utils.book_append_sheet(sanitizeWb, {}, "  'A:B\\C/D?E*F[G]H Very Long Name Over Limit'  ");
  XLSX.utils.book_append_sheet(sanitizeWb, {}, "  'A:B\\C/D?E*F[G]H Very Long Name Over Limit'  ");
  XLSX.utils.book_append_sheet(sanitizeWb, {}, '');
  assert.equal(sanitizeWb.SheetNames[0].length <= 31, true);
  assert.equal(sanitizeWb.SheetNames[1].length <= 31, true);
  assert.notEqual(sanitizeWb.SheetNames[0], sanitizeWb.SheetNames[1]);
  assert.equal(sanitizeWb.SheetNames[2], 'Sheet3');
  assert.doesNotMatch(sanitizeWb.SheetNames[0], /[:\\/?*[\]]/);

  // 8. Out-of-range Excel serial dates, <is><rPh>, and __proto__ sheet name guard
  const edgeXlsx = buildExternalXlsx({
    'xl/workbook.xml': `<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="__proto__" sheetId="1" r:id="rId1"/></sheets></workbook>`,
    'xl/_rels/workbook.xml.rels': `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>`,
    'xl/styles.xml': `<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cellXfs count="2"><xf numFmtId="0"/><xf numFmtId="14" applyNumberFormat="1"/></cellXfs></styleSheet>`,
    'xl/worksheets/sheet1.xml': `<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>BigSerial</t><rPh sb="0" eb="1"><t>SKIP</t></rPh></is></c></row><row r="2"><c r="A2" s="1"><v>99999999999</v></c></row></sheetData></worksheet>`,
  });
  const edgeWb = XLSX.read(edgeXlsx, { type: 'array', cellDates: true });
  assert.equal(Object.getPrototypeOf(edgeWb.Sheets), Object.prototype);
  assert.equal(Object.prototype.hasOwnProperty.call(edgeWb.Sheets, '__proto__'), true);
  const edgeWs = Object.getOwnPropertyDescriptor(edgeWb.Sheets, '__proto__').value;
  assert.deepEqual(XLSX.utils.sheet_to_json(edgeWs, { raw: false }), [{ BigSerial: '99999999999' }]);
});
