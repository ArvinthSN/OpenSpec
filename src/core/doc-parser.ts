/**
 * Document Parser
 *
 * Extracts structured Markdown/text from requirement documents
 * (.pdf, .docx, .xlsx, .csv, .md, .txt) using pure-JS libraries.
 */

import * as fs from 'fs/promises';
import path from 'path';

export type SupportedDocFormat = 'pdf' | 'docx' | 'xlsx' | 'csv' | 'markdown' | 'text';

export interface ParsedDocument {
  filePath: string;
  fileName: string;
  format: SupportedDocFormat;
  content: string;
  metadata: {
    sizeBytes: number;
    pages?: number;
    sheets?: string[];
    warnings?: string[];
  };
}

const EXTENSION_FORMAT_MAP: Record<string, SupportedDocFormat> = {
  '.pdf': 'pdf',
  '.docx': 'docx',
  '.xlsx': 'xlsx',
  '.csv': 'csv',
  '.md': 'markdown',
  '.markdown': 'markdown',
  '.txt': 'text',
};

export const SUPPORTED_DOC_EXTENSIONS = Object.keys(EXTENSION_FORMAT_MAP);

/**
 * Resolves the document format from a file extension, or throws an actionable error.
 */
export function resolveDocumentFormat(filePath: string): SupportedDocFormat {
  const ext = path.extname(filePath).toLowerCase();
  const format = EXTENSION_FORMAT_MAP[ext];
  if (!format) {
    if (ext === '.xls' || ext === '.doc') {
      throw new Error(
        `Legacy binary format "${ext}" is not supported. Please convert "${path.basename(filePath)}" to "${ext}x" and try again.`
      );
    }
    throw new Error(
      `Unsupported document format "${ext || '(none)'}". Supported extensions: ${SUPPORTED_DOC_EXTENSIONS.join(', ')}`
    );
  }
  return format;
}

/**
 * Escapes pipe characters and normalizes whitespace for a Markdown table cell.
 */
function formatTableCell(value: string): string {
  return value.replace(/\r?\n/g, ' ').replace(/\|/g, '\\|').trim();
}

/**
 * Formats a 2D array of string rows as a GitHub-flavored Markdown table.
 */
export function formatMarkdownTable(rows: string[][]): string {
  const nonEmptyRows = rows.filter((row) => row.some((cell) => cell.trim() !== ''));
  if (nonEmptyRows.length === 0) {
    return '';
  }

  const columnCount = Math.max(...nonEmptyRows.map((row) => row.length));
  const normalizeRow = (row: string[]): string[] =>
    Array.from({ length: columnCount }, (_, index) => formatTableCell(row[index] ?? ''));

  const header = normalizeRow(nonEmptyRows[0]);
  const separator = Array.from({ length: columnCount }, () => '---');
  const body = nonEmptyRows.slice(1).map(normalizeRow);

  const lines = [
    `| ${header.join(' | ')} |`,
    `| ${separator.join(' | ')} |`,
    ...body.map((row) => `| ${row.join(' | ')} |`),
  ];
  return lines.join('\n');
}

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'");
}

function stripHtmlTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ''));
}

function convertHtmlTableToMarkdown(tableHtml: string): string {
  const rows: string[][] = [];
  const rowMatches = tableHtml.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi);
  for (const rowMatch of rowMatches) {
    const cells: string[] = [];
    const cellMatches = rowMatch[1].matchAll(/<(?:th|td)\b[^>]*>([\s\S]*?)<\/(?:th|td)>/gi);
    for (const cellMatch of cellMatches) {
      cells.push(stripHtmlTags(cellMatch[1]).replace(/\s+/g, ' ').trim());
    }
    if (cells.length > 0) {
      rows.push(cells);
    }
  }
  const tableMd = formatMarkdownTable(rows);
  return tableMd ? `\n\n${tableMd}\n\n` : '\n\n';
}

/**
 * Converts mammoth HTML output into clean Markdown while preserving headings, lists, and tables.
 */
export function htmlToMarkdown(html: string): string {
  let md = html;

  // Convert tables first before stripping block tags
  md = md.replace(/<table\b[^>]*>[\s\S]*?<\/table>/gi, (tableHtml) =>
    convertHtmlTableToMarkdown(tableHtml)
  );

  // Headings h1-h6
  md = md.replace(/<h([1-6])\b[^>]*>([\s\S]*?)<\/h\1>/gi, (_, level: string, inner: string) => {
    const prefix = '#'.repeat(Number(level));
    return `\n\n${prefix} ${stripHtmlTags(inner).trim()}\n\n`;
  });

  // Inline formatting
  md = md.replace(/<(?:strong|b)\b[^>]*>([\s\S]*?)<\/(?:strong|b)>/gi, '**$1**');
  md = md.replace(/<(?:em|i)\b[^>]*>([\s\S]*?)<\/(?:em|i)>/gi, '*$1*');
  md = md.replace(/<code\b[^>]*>([\s\S]*?)<\/code>/gi, '`$1`');
  md = md.replace(/<br\s*\/?>/gi, '\n');

  // Lists and paragraphs
  md = md.replace(/<li\b[^>]*>([\s\S]*?)<\/li>/gi, (_, inner: string) => {
    return `\n- ${stripHtmlTags(inner).trim()}`;
  });
  md = md.replace(/<\/(?:ul|ol)>/gi, '\n\n');
  md = md.replace(/<p\b[^>]*>([\s\S]*?)<\/p>/gi, (_, inner: string) => {
    return `\n\n${stripHtmlTags(inner).trim()}\n\n`;
  });

  // Strip any remaining tags and decode entities
  md = decodeHtmlEntities(md.replace(/<[^>]+>/g, ''));

  // Normalize excessive blank lines
  return md.replace(/\n{3,}/g, '\n\n').trim();
}

async function parsePdfBuffer(
  buffer: Buffer,
  fileName: string
): Promise<{ content: string; pages: number }> {
  const { extractText } = await import('unpdf');
  const result = await extractText(new Uint8Array(buffer), { mergePages: false });
  const pageTexts = result.text.map((pageText) => pageText.trim());

  const content =
    result.totalPages > 1
      ? pageTexts
          .map((pageText, index) => `## Page ${index + 1}\n\n${pageText}`)
          .filter((section) => section.trim().length > 0)
          .join('\n\n')
      : pageTexts.join('\n\n');

  if (content.trim().length === 0) {
    throw new Error(
      `No extractable text found in PDF "${fileName}". If it is a scanned image-only PDF, OCR is required before parsing.`
    );
  }

  return {
    content: content.trim(),
    pages: result.totalPages,
  };
}

async function parseDocxBuffer(
  buffer: Buffer,
  fileName: string
): Promise<{ content: string; warnings: string[] }> {
  const mammoth = await import('mammoth');
  const result = await mammoth.convertToHtml({ buffer });
  const content = htmlToMarkdown(result.value);

  if (content.trim().length === 0) {
    throw new Error(`No extractable text found in DOCX "${fileName}".`);
  }

  const warnings = result.messages
    .map((msg) => msg.message)
    .filter((msg) => msg.trim().length > 0);

  return { content, warnings };
}

function normalizeExcelCellValue(value: unknown): string {
  if (value === null || value === undefined) {
    return '';
  }
  if (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean') {
    return String(value);
  }
  if (value instanceof Date) {
    return value.toISOString().split('T')[0];
  }
  if (typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    if (Array.isArray(obj.richText)) {
      return obj.richText
        .map((part) => (typeof part === 'object' && part !== null && 'text' in part ? String(part.text) : ''))
        .join('');
    }
    if ('result' in obj && obj.result !== undefined) {
      return normalizeExcelCellValue(obj.result);
    }
    if ('text' in obj) {
      const text = String(obj.text ?? '');
      if ('hyperlink' in obj && obj.hyperlink) {
        return `[${text || String(obj.hyperlink)}](${String(obj.hyperlink)})`;
      }
      return text;
    }
    if ('error' in obj) {
      return String(obj.error);
    }
  }
  return String(value);
}

async function parseXlsxBuffer(
  buffer: Buffer,
  fileName: string
): Promise<{ content: string; sheets: string[] }> {
  const ExcelJS = (await import('exceljs')).default;
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  const sections: string[] = [];
  const sheets: string[] = [];

  for (const worksheet of workbook.worksheets) {
    const rows: string[][] = [];
    worksheet.eachRow({ includeEmpty: false }, (row) => {
      const values = Array.isArray(row.values) ? row.values.slice(1) : [];
      const rowStrings = values.map((cell) => normalizeExcelCellValue(cell));
      if (rowStrings.some((cell) => cell.trim() !== '')) {
        rows.push(rowStrings);
      }
    });

    if (rows.length > 0) {
      sheets.push(worksheet.name);
      const table = formatMarkdownTable(rows);
      sections.push(`## Sheet: ${worksheet.name}\n\n${table}`);
    }
  }

  if (sections.length === 0) {
    throw new Error(`No extractable data found in workbook "${fileName}".`);
  }

  return {
    content: sections.join('\n\n'),
    sheets,
  };
}

/**
 * Parses a CSV string into a 2D array of strings (RFC-4180 style).
 */
function parseCsvRows(csvText: string): string[][] {
  const rows: string[][] = [];
  let currentRow: string[] = [];
  let currentField = '';
  let inQuotes = false;

  for (let i = 0; i < csvText.length; i++) {
    const char = csvText[i];
    const nextChar = csvText[i + 1];

    if (inQuotes) {
      if (char === '"' && nextChar === '"') {
        currentField += '"';
        i++;
      } else if (char === '"') {
        inQuotes = false;
      } else {
        currentField += char;
      }
    } else if (char === '"') {
      inQuotes = true;
    } else if (char === ',') {
      currentRow.push(currentField);
      currentField = '';
    } else if (char === '\r' && nextChar === '\n') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
      i++;
    } else if (char === '\n' || char === '\r') {
      currentRow.push(currentField);
      rows.push(currentRow);
      currentRow = [];
      currentField = '';
    } else {
      currentField += char;
    }
  }

  if (currentField.length > 0 || currentRow.length > 0) {
    currentRow.push(currentField);
    rows.push(currentRow);
  }

  return rows;
}

/**
 * Reads and parses a requirement document into structured Markdown/text.
 */
export async function parseDocument(inputPath: string): Promise<ParsedDocument> {
  const resolvedPath = path.resolve(inputPath);
  const fileName = path.basename(resolvedPath);

  let stat;
  try {
    stat = await fs.stat(resolvedPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new Error(`Document not found: ${resolvedPath}`);
    }
    throw error;
  }

  if (!stat.isFile()) {
    throw new Error(`Path is not a file: ${resolvedPath}`);
  }

  const format = resolveDocumentFormat(resolvedPath);
  const buffer = await fs.readFile(resolvedPath);

  if (buffer.length === 0) {
    throw new Error(`Document is empty: ${fileName}`);
  }

  const metadata: ParsedDocument['metadata'] = {
    sizeBytes: stat.size,
  };

  let content: string;

  switch (format) {
    case 'pdf': {
      const parsed = await parsePdfBuffer(buffer, fileName);
      content = parsed.content;
      metadata.pages = parsed.pages;
      break;
    }
    case 'docx': {
      const parsed = await parseDocxBuffer(buffer, fileName);
      content = parsed.content;
      if (parsed.warnings.length > 0) {
        metadata.warnings = parsed.warnings;
      }
      break;
    }
    case 'xlsx': {
      const parsed = await parseXlsxBuffer(buffer, fileName);
      content = parsed.content;
      metadata.sheets = parsed.sheets;
      break;
    }
    case 'csv': {
      const text = buffer.toString('utf8').trim();
      const rows = parseCsvRows(text);
      content = formatMarkdownTable(rows) || text;
      break;
    }
    case 'markdown':
    case 'text': {
      content = buffer.toString('utf8').trim();
      if (content.length === 0) {
        throw new Error(`Document contains only whitespace: ${fileName}`);
      }
      break;
    }
  }

  return {
    filePath: resolvedPath,
    fileName,
    format,
    content,
    metadata,
  };
}

