import { parseDocument } from '../core/doc-parser.js';

export interface ParseDocOptions {
  json?: boolean;
}

/**
 * Extracts structured Markdown/text from a requirement document (.pdf, .docx, .xlsx, .csv, .md, .txt).
 */
export async function parseDocCommand(
  filePath: string,
  options: ParseDocOptions = {}
): Promise<void> {
  const parsed = await parseDocument(filePath);

  if (options.json) {
    console.log(JSON.stringify(parsed, null, 2));
    return;
  }

  console.log(parsed.content);
}

