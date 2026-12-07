import { Command } from 'commander';
import {
  DEFAULT_PROPOSE_ALL_BATCH_SIZE,
  DEFAULT_PROPOSE_ALL_MAX_RETRIES,
} from '../../core/propose-all/types.js';
import type {
  ProposeAllAnalyzeOptions,
  ProposeAllEstimateOptions,
  ProposeAllPlanOptions,
  ProposeAllPrepareOptions,
  ProposeAllResetOptions,
  ProposeAllResumeOptions,
  ProposeAllRetryOptions,
  ProposeAllReviewOptions,
  ProposeAllStatusOptions,
  ProposeAllTokenReportOptions,
  ProposeAllValidateOptions,
  ProposeAllWriteOptions,
} from '../../commands/propose-all.js';

export function registerProposeAllCommand(program: Command): void {
  const proposeAllCmd = program
    .command('propose-all')
    .description('Batch preparation, writing, validation, and recovery helpers for /opsx:propose-all');

  proposeAllCmd
    .command('prepare')
    .description('Prepare changes, cache schema instructions, and build batches')
    .requiredOption('--changes <ids>', 'Comma-separated list of kebab-case change IDs')
    .option('--schema <name>', 'Workflow schema override')
    .option(
      '--batch-size <n>',
      `Number of changes per batch (default: ${DEFAULT_PROPOSE_ALL_BATCH_SIZE})`
    )
    .option('--allow-existing', 'Reuse existing change directories instead of failing')
    .option('--checkpoint', 'Create a persistent Phase 2 checkpoint for this run')
    .option('--run-id <id>', 'Explicit run ID for checkpointing')
    .option(
      '--max-retries <n>',
      `Maximum retry attempts per artifact (default: ${DEFAULT_PROPOSE_ALL_MAX_RETRIES})`
    )
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output preparation manifest and cached instructions as JSON')
    .action(async (options: ProposeAllPrepareOptions) => {
      const { proposeAllPrepareCommand } = await import('../../commands/propose-all.js');
      await proposeAllPrepareCommand(options);
    });

  proposeAllCmd
    .command('write')
    .description('Validate and write a generated batch of artifacts to disk')
    .requiredOption('--batch <path>', 'Path to GeneratedBatch JSON file, or "-" for stdin')
    .option('--schema <name>', 'Workflow schema override')
    .option('--overwrite', 'Allow overwriting existing non-empty files')
    .option('--run-id <id>', 'Run ID to stage artifacts and update checkpoint')
    .option('--input-tokens <n>', 'Actual input tokens reported for this batch')
    .option('--output-tokens <n>', 'Actual output tokens reported for this batch')
    .option('--usage-source <source>', 'Measurement source: estimated, exact_local, runtime_reported, or provider_reported')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output write results as JSON')
    .action(async (options: ProposeAllWriteOptions) => {
      const { proposeAllWriteCommand } = await import('../../commands/propose-all.js');
      await proposeAllWriteCommand(options);
    });

  proposeAllCmd
    .command('validate')
    .description('Validate generated changes in batch')
    .requiredOption('--changes <ids>', 'Comma-separated list of change IDs to validate')
    .option('--strict', 'Treat warnings as validation errors')
    .option('--run-id <id>', 'Run ID to mark validated artifacts and complete run')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output validation results as JSON')
    .action(async (options: ProposeAllValidateOptions) => {
      const { proposeAllValidateCommand } = await import('../../commands/propose-all.js');
      await proposeAllValidateCommand(options);
    });

  proposeAllCmd
    .command('status')
    .description('Show checkpoint execution status for a propose-all run')
    .option('--run-id <id>', 'Run ID (defaults to active run)')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output execution status as JSON')
    .action(async (options: ProposeAllStatusOptions) => {
      const { proposeAllStatusCommand } = await import('../../commands/propose-all.js');
      await proposeAllStatusCommand(options);
    });

  proposeAllCmd
    .command('resume')
    .description('Reconcile filesystem and return remaining batches for an interrupted run')
    .option('--run-id <id>', 'Run ID (defaults to active run)')
    .option('--schema <name>', 'Expected schema name for compatibility check')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output resume plan as JSON')
    .action(async (options: ProposeAllResumeOptions) => {
      const { proposeAllResumeCommand } = await import('../../commands/propose-all.js');
      await proposeAllResumeCommand(options);
    });

  proposeAllCmd
    .command('retry')
    .description('Prepare targeted retry for failed artifacts, changes, or batches')
    .option('--run-id <id>', 'Run ID (defaults to active run)')
    .option('--batch <id>', 'Retry only failed items in this batch')
    .option('--change <id>', 'Retry only failed items in this change')
    .option('--artifact <spec>', 'Retry specific artifact (<artifactType> or <changeId>:<artifactType>)')
    .option('--max-retries <n>', 'Override maximum retry limit')
    .option('--force-retry', 'Retry even if maxRetries was reached')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output retry plan as JSON')
    .action(async (options: ProposeAllRetryOptions) => {
      const { proposeAllRetryCommand } = await import('../../commands/propose-all.js');
      await proposeAllRetryCommand(options);
    });

  proposeAllCmd
    .command('reset')
    .description('Reset checkpoint and staging data without deleting OpenSpec changes')
    .option('--run-id <id>', 'Run ID (defaults to active run)')
    .option('--yes', 'Confirm reset of checkpoint metadata')
    .option('--force-unlock', 'Remove a stale checkpoint lock during reset')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output reset result as JSON')
    .action(async (options: ProposeAllResetOptions) => {
      const { proposeAllResetCommand } = await import('../../commands/propose-all.js');
      await proposeAllResetCommand(options);
    });

  proposeAllCmd
    .command('analyze')
    .description('Analyze specification dependencies, complexity, and requirement coverage')
    .option('--doc <path>', 'Path to planning document')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output dependency analysis and coverage as JSON')
    .action(async (options: ProposeAllAnalyzeOptions) => {
      const { proposeAllAnalyzeCommand } = await import('../../commands/propose-all.js');
      await proposeAllAnalyzeCommand(options);
    });

  proposeAllCmd
    .command('plan')
    .description('Build semantic groups and an adaptive, fixed, or token-aware execution plan')
    .option('--doc <path>', 'Path to planning document')
    .option('--strategy <mode>', 'Batching strategy: fixed, adaptive, or token-aware')
    .option('--batch-size <n>', 'Fixed batch size override')
    .option('--min-batch-size <n>', 'Minimum adaptive batch size')
    .option('--max-batch-size <n>', 'Maximum adaptive batch size')
    .option('--context-budget <n>', 'Optional host context budget hint')
    .option('--model <name>', 'Target model identifier for context budgeting')
    .option('--tokenizer <id>', 'Tokenizer identifier override')
    .option('--context-window <n>', 'Model context window limit in tokens')
    .option('--max-input-tokens <n>', 'Explicit max input tokens limit')
    .option('--max-output-tokens <n>', 'Explicit max output tokens limit')
    .option('--output-reserve <n>', 'Reserved output tokens per batch')
    .option('--estimation-mode <mode>', 'Token estimation mode: heuristic, exact_local, or auto')
    .option('--schema <name>', 'Workflow schema override')
    .option('--run-id <id>', 'Persist plan onto an existing checkpoint run')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output execution plan as JSON')
    .action(async (options: ProposeAllPlanOptions) => {
      const { proposeAllPlanCommand } = await import('../../commands/propose-all.js');
      await proposeAllPlanCommand(options);
    });

  proposeAllCmd
    .command('estimate')
    .description('Estimate token budget and token-aware batches for a planning document')
    .option('--doc <path>', 'Path to planning document')
    .option('--batch-size <n>', 'Maximum specifications per batch override')
    .option('--max-batch-size <n>', 'Maximum specifications per batch')
    .option('--model <name>', 'Target model identifier for context budgeting')
    .option('--tokenizer <id>', 'Tokenizer identifier override')
    .option('--context-window <n>', 'Model context window limit in tokens')
    .option('--max-input-tokens <n>', 'Explicit max input tokens limit')
    .option('--max-output-tokens <n>', 'Explicit max output tokens limit')
    .option('--output-reserve <n>', 'Reserved output tokens per batch')
    .option('--estimation-mode <mode>', 'Token estimation mode: heuristic, exact_local, or auto')
    .option('--schema <name>', 'Workflow schema override')
    .option('--run-id <id>', 'Persist token budget and estimates onto an existing checkpoint run')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output token budget and estimates as JSON')
    .action(async (options: ProposeAllEstimateOptions) => {
      const { proposeAllEstimateCommand } = await import('../../commands/propose-all.js');
      await proposeAllEstimateCommand(options);
    });

  proposeAllCmd
    .command('token-report')
    .description('Display estimated and reported token usage for a propose-all run')
    .option('--run-id <id>', 'Checkpoint run ID (defaults to latest)')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output token usage report as JSON')
    .action(async (options: ProposeAllTokenReportOptions) => {
      const { proposeAllTokenReportCommand } = await import('../../commands/propose-all.js');
      await proposeAllTokenReportCommand(options);
    });

  proposeAllCmd
    .command('review')
    .description('Run cross-specification consistency review and requirement traceability checks')
    .option('--changes <ids>', 'Comma-separated list of change IDs to review')
    .option('--doc <path>', 'Path to planning document')
    .option('--run-id <id>', 'Persist review findings onto an existing checkpoint run')
    .option('--root <path>', 'Explicit OpenSpec root path')
    .option('--json', 'Output consistency review report as JSON')
    .action(async (options: ProposeAllReviewOptions) => {
      const { proposeAllReviewCommand } = await import('../../commands/propose-all.js');
      await proposeAllReviewCommand(options);
    });
}
