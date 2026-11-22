import { describe, expect, it } from 'vitest';
import * as ExcelJS from 'exceljs';
import { PDFDocument } from 'pdf-lib';

import { ReportColumn, ReportMeta, ReportRow, cellText, defuse, pdfSafe, renderCsv, renderPdf, renderXlsx } from './report-files';

const columns: ReportColumn[] = [
  { key: 'name', label: 'Employee', kind: 'text' },
  { key: 'tasks', label: 'Tasks', kind: 'number' },
  { key: 'rate', label: 'Completion', kind: 'percent' },
  { key: 'due', label: 'Due', kind: 'date' },
];
const rows: ReportRow[] = [
  { name: 'Asha, "Ace" Rao', tasks: 12, rate: 66.7, due: new Date('2026-07-01T00:00:00Z') },
  { name: '=HYPERLINK("http://x")', tasks: 0, rate: null, due: null },
];
const meta: ReportMeta = {
  title: 'Employee performance',
  filters: ['Department: Sales'],
  period: '2026-04-01 to 2027-03-31',
  generatedAt: new Date('2026-11-21T10:00:00Z'),
  generatedBy: 'Meera',
  summary: [{ label: 'Employees', value: 2 }, { label: 'Completion', value: null }],
};

describe('csv', () => {
  it('quotes every field, escapes quotes, and keeps a missing value empty rather than zero', () => {
    const text = renderCsv(columns, rows);
    expect(text).toContain('"Asha, ""Ace"" Rao","12","66.7%","2026-07-01"');
    expect(text.split('\r\n')[2]).toContain('"0","",""');
  });

  it('defuses cells a spreadsheet would run as formulas', () => {
    expect(renderCsv(columns, rows)).toContain(`"'=HYPERLINK(""http://x"")"`);
    expect(defuse('-1+1')).toBe("'-1+1");
    expect(defuse('Sales')).toBe('Sales');
  });

  it('formats cells by kind', () => {
    expect(cellText(new Date('2026-07-01T10:30:00Z'), 'datetime')).toBe('2026-07-01 10:30 UTC');
    expect(cellText(null, 'number')).toBe('');
  });
});

describe('xlsx', () => {
  it('has a Summary sheet with the filters and period, and a Data sheet with the rows', async () => {
    const buffer = await renderXlsx(meta, columns, rows);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer as never);
    expect(book.worksheets.map((s) => s.name)).toEqual(['Summary', 'Data']);

    const summary = book.getWorksheet('Summary')!;
    const text = summary.getSheetValues().flat().join('|');
    expect(text).toContain('Employee performance');
    expect(text).toContain('Department: Sales');
    expect(text).toContain('2026-04-01 to 2027-03-31');
    expect(text).toContain('Not available');

    const data = book.getWorksheet('Data')!;
    expect(data.getRow(1).values).toEqual([undefined, 'Employee', 'Tasks', 'Completion', 'Due']);
    expect(data.getRow(2).getCell(2).value).toBe(12);
    expect(data.getRow(3).getCell(1).value).toBe("'=HYPERLINK(\"http://x\")");
    expect(data.getRow(3).getCell(3).value).toBeNull();
  });

  it('says so when the export stopped at the row limit', async () => {
    const buffer = await renderXlsx({ ...meta, truncated: true }, columns, rows);
    const book = new ExcelJS.Workbook();
    await book.xlsx.load(buffer as never);
    expect(book.getWorksheet('Summary')!.getSheetValues().flat().join('|')).toContain('export row limit');
  });
});

describe('pdf', () => {
  it('is a real PDF with the title, and pages when there are many rows', async () => {
    const many = Array.from({ length: 120 }, (_, i) => ({ name: `Person ${i}`, tasks: i, rate: i % 100, due: new Date('2026-07-01T00:00:00Z') }));
    const bytes = await renderPdf(meta, columns, many);
    expect(Buffer.from(bytes).subarray(0, 4).toString()).toBe('%PDF');
    const doc = await PDFDocument.load(bytes);
    expect(doc.getPageCount()).toBeGreaterThan(1);
  });

  it('renders an empty report without failing', async () => {
    const doc = await PDFDocument.load(await renderPdf(meta, columns, []));
    expect(doc.getPageCount()).toBe(1);
  });

  it('replaces characters the standard fonts cannot draw', () => {
    expect(pdfSafe('Target ₹5,000 — done ✓')).toBe('Target Rs 5,000 - done ?');
  });
});
