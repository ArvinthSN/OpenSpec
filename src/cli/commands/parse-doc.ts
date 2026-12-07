import { Command } from 'commander';
import { COMMAND_REGISTRY } from '../../core/completions/command-registry.js';
import type { ParseDocOptions } from '../../commands/parse-doc.js';

export function registerParseDocCommand(program: Command): void {
  const description =
    COMMAND_REGISTRY.find((entry) => entry.name === 'parse-doc')?.description ??
    'Extract structured Markdown/text from a requirement document (.pdf, .docx, .xlsx, .csv, .md, .txt)';

  program
    .command('parse-doc <file>')
    .description(description)
    .option('--json', 'Output extracted document and metadata as JSON')
    .action(async (file: string, options: ParseDocOptions) => {
      try {
        const { parseDocCommand } = await import('../../commands/parse-doc.js');
        await parseDocCommand(file, options);
      } catch (error) {
        if (options.json) {
          const { asStatus } = await import('../../commands/shared-output.js');
          console.log(
            JSON.stringify(
              {
                filePath: file,
                content: null,
                status: [asStatus(error, 'parse_doc_error')],
              },
              null,
              2
            )
          );
          process.exitCode = 1;
          return;
        }
        const { default: ora } = await import('ora');
        ora().fail(`Error: ${(error as Error).message}`);
        process.exit(1);
      }
    });
}

