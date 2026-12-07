import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'fs/promises';
import path from 'path';
import os from 'os';
import { crc32 } from 'zlib';
import ExcelJS from 'exceljs';
import {
  parseDocument,
  resolveDocumentFormat,
  formatMarkdownTable,
  htmlToMarkdown,
} from '../../src/core/doc-parser.js';
import { parseDocCommand } from '../../src/commands/parse-doc.js';

/**
 * Builds a minimal valid PDF 1.4 buffer containing the given ASCII text.
 */
function createMinimalPdfBuffer(text: string): Buffer {
  const escaped = text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
  const streamContent = `BT\n/F1 12 Tf\n72 720 Td\n(${escaped}) Tj\nET`;

  const objects: string[] = [
    '1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n',
    '2 0 obj\n<< /Type /Pages /Kids [3 0 R] /Count 1 >>\nendobj\n',
    '3 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 612 792] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>\nendobj\n',
    `4 0 obj\n<< /Length ${Buffer.byteLength(streamContent, 'utf8')} >>\nstream\n${streamContent}\nendstream\nendobj\n`,
    '5 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n',
  ];

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [];
  for (const obj of objects) {
    offsets.push(Buffer.byteLength(pdf, 'utf8'));
    pdf += obj;
  }

  const xrefOffset = Buffer.byteLength(pdf, 'utf8');
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (const offset of offsets) {
    pdf += `${String(offset).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;

  return Buffer.from(pdf, 'utf8');
}

/**
 * Creates a minimal uncompressed (STORE) ZIP archive buffer using Node's built-in crc32.
 */
function createZipBuffer(entries: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;

  for (const entry of entries) {
    const nameBuf = Buffer.from(entry.name, 'utf8');
    const dataBuf = Buffer.from(entry.content, 'utf8');
    const crc = crc32(dataBuf);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0); // Local file header signature
    localHeader.writeUInt16LE(20, 4); // Version needed
    localHeader.writeUInt16LE(0, 6); // Flags
    localHeader.writeUInt16LE(0, 8); // Compression: STORE
    localHeader.writeUInt16LE(0, 10); // Mod time
    localHeader.writeUInt16LE(0, 12); // Mod date
    localHeader.writeUInt32LE(crc, 14);
    localHeader.writeUInt32LE(dataBuf.length, 18);
    localHeader.writeUInt32LE(dataBuf.length, 22);
    localHeader.writeUInt16LE(nameBuf.length, 26);
    localHeader.writeUInt16LE(0, 28); // Extra length

    localParts.push(localHeader, nameBuf, dataBuf);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0); // Central directory signature
    centralHeader.writeUInt16LE(20, 4); // Version made by
    centralHeader.writeUInt16LE(20, 6); // Version needed
    centralHeader.writeUInt16LE(0, 8); // Flags
    centralHeader.writeUInt16LE(0, 10); // Compression: STORE
    centralHeader.writeUInt16LE(0, 12); // Mod time
    centralHeader.writeUInt16LE(0, 14); // Mod date
    centralHeader.writeUInt32LE(crc, 16);
    centralHeader.writeUInt32LE(dataBuf.length, 20);
    centralHeader.writeUInt32LE(dataBuf.length, 24);
    centralHeader.writeUInt16LE(nameBuf.length, 28);
    centralHeader.writeUInt16LE(0, 30); // Extra length
    centralHeader.writeUInt16LE(0, 32); // Comment length
    centralHeader.writeUInt16LE(0, 34); // Disk start
    centralHeader.writeUInt16LE(0, 36); // Internal attrs
    centralHeader.writeUInt32LE(0, 38); // External attrs
    centralHeader.writeUInt32LE(offset, 42); // Local header offset

    centralParts.push(centralHeader, nameBuf);
    offset += localHeader.length + nameBuf.length + dataBuf.length;
  }

  const centralDir = Buffer.concat(centralParts);
  const endRecord = Buffer.alloc(22);
  endRecord.writeUInt32LE(0x06054b50, 0); // EOCD signature
  endRecord.writeUInt16LE(0, 4);
  endRecord.writeUInt16LE(0, 6);
  endRecord.writeUInt16LE(entries.length, 8);
  endRecord.writeUInt16LE(entries.length, 10);
  endRecord.writeUInt32LE(centralDir.length, 12);
  endRecord.writeUInt32LE(offset, 16);
  endRecord.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDir, endRecord]);
}

/**
 * Builds a minimal valid DOCX (OOXML) buffer containing a heading, paragraph, and table.
 */
function createMinimalDocxBuffer(): Buffer {
  return createZipBuffer([
    {
      name: '[Content_Types].xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
</Types>`,
    },
    {
      name: '_rels/.rels',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`,
    },
    {
      name: 'word/document.xml',
      content: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
    <w:p>
      <w:pPr><w:pStyle w:val="Heading1"/></w:pPr>
      <w:r><w:t>Project Requirements</w:t></w:r>
    </w:p>
    <w:p>
      <w:r><w:t>The system shall support single sign-on.</w:t></w:r>
    </w:p>
    <w:tbl>
      <w:tr>
        <w:tc><w:p><w:r><w:t>ID</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>Requirement</w:t></w:r></w:p></w:tc>
      </w:tr>
      <w:tr>
        <w:tc><w:p><w:r><w:t>FR-001</w:t></w:r></w:p></w:tc>
        <w:tc><w:p><w:r><w:t>OAuth2 Login</w:t></w:r></w:p></w:tc>
      </w:tr>
    </w:tbl>
  </w:body>
</w:document>`,
    },
  ]);
}

describe('doc-parser', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-doc-parser-'));
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe('resolveDocumentFormat', () => {
    it('resolves all supported extensions case-insensitively', () => {
      expect(resolveDocumentFormat('spec.PDF')).toBe('pdf');
      expect(resolveDocumentFormat('spec.docx')).toBe('docx');
      expect(resolveDocumentFormat('matrix.XLSX')).toBe('xlsx');
      expect(resolveDocumentFormat('data.csv')).toBe('csv');
      expect(resolveDocumentFormat('prd.md')).toBe('markdown');
      expect(resolveDocumentFormat('prd.markdown')).toBe('markdown');
      expect(resolveDocumentFormat('notes.txt')).toBe('text');
    });

    it('gives helpful guidance for legacy .xls and .doc extensions', () => {
      expect(() => resolveDocumentFormat('legacy.xls')).toThrow(/Legacy binary format "\.xls".*\.xlsx/);
      expect(() => resolveDocumentFormat('legacy.doc')).toThrow(/Legacy binary format "\.doc".*\.docx/);
    });

    it('rejects unsupported extensions', () => {
      expect(() => resolveDocumentFormat('archive.zip')).toThrow(/Unsupported document format "\.zip"/);
    });
  });

  describe('formatMarkdownTable & htmlToMarkdown', () => {
    it('formats rows as a Markdown table and escapes pipes', () => {
      const md = formatMarkdownTable([
        ['ID', 'Description'],
        ['FR-1', 'Allow A | B'],
      ]);
      expect(md).toBe('| ID | Description |\n| --- | --- |\n| FR-1 | Allow A \\| B |');
    });

    it('converts headings, lists, and tables from HTML to Markdown', () => {
      const html =
        '<h1>Overview</h1><p>Intro text &amp; details.</p><ul><li>Item 1</li><li>Item 2</li></ul>' +
        '<table><tr><th>Key</th><th>Val</th></tr><tr><td>A</td><td>1</td></tr></table>';
      const md = htmlToMarkdown(html);
      expect(md).toContain('# Overview');
      expect(md).toContain('Intro text & details.');
      expect(md).toContain('- Item 1');
      expect(md).toContain('| Key | Val |');
      expect(md).toContain('| A | 1 |');
    });
  });

  describe('parseDocument', () => {
    it('parses Markdown and TXT files', async () => {
      const mdPath = path.join(tempDir, 'reqs.md');
      const txtPath = path.join(tempDir, 'reqs.txt');
      await fs.writeFile(mdPath, '# PRD\n\nFR-001: Login\n', 'utf8');
      await fs.writeFile(txtPath, 'Plain text requirement\n', 'utf8');

      const mdResult = await parseDocument(mdPath);
      expect(mdResult.format).toBe('markdown');
      expect(mdResult.content).toBe('# PRD\n\nFR-001: Login');

      const txtResult = await parseDocument(txtPath);
      expect(txtResult.format).toBe('text');
      expect(txtResult.content).toBe('Plain text requirement');
    });

    it('parses CSV files into Markdown tables', async () => {
      const csvPath = path.join(tempDir, 'reqs.csv');
      await fs.writeFile(csvPath, 'ID,Title,Priority\nFR-1,"User, Login",High\nFR-2,Logout,Low\n', 'utf8');

      const result = await parseDocument(csvPath);
      expect(result.format).toBe('csv');
      expect(result.content).toContain('| ID | Title | Priority |');
      expect(result.content).toContain('| FR-1 | User, Login | High |');
    });

    it('parses real XLSX workbooks with multiple sheets and rich values', async () => {
      const xlsxPath = path.join(tempDir, 'reqs.xlsx');
      const workbook = new ExcelJS.Workbook();

      const sheet1 = workbook.addWorksheet('Functional');
      sheet1.addRow(['ID', 'Requirement', 'Formula']);
      sheet1.addRow(['FR-001', 'User authentication', { formula: '1+1', result: 2 }]);

      const sheet2 = workbook.addWorksheet('Links');
      sheet2.addRow(['Doc', 'URL']);
      sheet2.addRow(['Spec', { text: 'OpenSpec', hyperlink: 'https://example.com' }]);

      await workbook.xlsx.writeFile(xlsxPath);

      const result = await parseDocument(xlsxPath);
      expect(result.format).toBe('xlsx');
      expect(result.metadata.sheets).toEqual(['Functional', 'Links']);
      expect(result.content).toContain('## Sheet: Functional');
      expect(result.content).toContain('| FR-001 | User authentication | 2 |');
      expect(result.content).toContain('## Sheet: Links');
      expect(result.content).toContain('[OpenSpec](https://example.com)');
    });

    it('parses real DOCX files including headings and tables', async () => {
      const docxPath = path.join(tempDir, 'reqs.docx');
      const buffer = createMinimalDocxBuffer();
      await fs.writeFile(docxPath, buffer);

      const result = await parseDocument(docxPath);
      expect(result.format).toBe('docx');
      expect(result.content).toContain('# Project Requirements');
      expect(result.content).toContain('The system shall support single sign-on.');
      expect(result.content).toContain('| ID | Requirement |');
      expect(result.content).toContain('| FR-001 | OAuth2 Login |');
    });

    it('parses real PDF files and reports page count', async () => {
      const pdfPath = path.join(tempDir, 'reqs.pdf');
      const pdfBuffer = createMinimalPdfBuffer('FR-001: Authenticate users via OAuth2');
      await fs.writeFile(pdfPath, pdfBuffer);

      const result = await parseDocument(pdfPath);
      expect(result.format).toBe('pdf');
      expect(result.metadata.pages).toBe(1);
      expect(result.content).toContain('FR-001: Authenticate users via OAuth2');
    });

    it('throws clear errors for missing, directory, and empty files', async () => {
      await expect(parseDocument(path.join(tempDir, 'missing.pdf'))).rejects.toThrow(/Document not found/);
      await expect(parseDocument(tempDir)).rejects.toThrow(/Path is not a file/);

      const emptyFile = path.join(tempDir, 'empty.md');
      await fs.writeFile(emptyFile, '', 'utf8');
      await expect(parseDocument(emptyFile)).rejects.toThrow(/Document is empty/);
    });
  });

  describe('parseDocCommand', () => {
    it('outputs plain Markdown by default and structured JSON with --json', async () => {
      const mdPath = path.join(tempDir, 'spec.md');
      await fs.writeFile(mdPath, '# Hello\n\nWorld', 'utf8');

      const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});

      await parseDocCommand(mdPath);
      expect(logSpy).toHaveBeenLastCalledWith('# Hello\n\nWorld');

      await parseDocCommand(mdPath, { json: true });
      const jsonArg = logSpy.mock.calls.at(-1)?.[0] as string;
      const parsed = JSON.parse(jsonArg);
      expect(parsed.format).toBe('markdown');
      expect(parsed.fileName).toBe('spec.md');
      expect(parsed.content).toBe('# Hello\n\nWorld');
    });
  });
});

