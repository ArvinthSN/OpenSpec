/**
 * Propose-All CLI Subcommand Handlers
 *
 * Exposes TypeScript preparation, batch file writing, batch validation,
 * and Phase 2 checkpointing/status/resume/retry/reset to `openspec propose-all`.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  SchemaInstructionCache,
  analyzeDependencies,
  assertValidBatchTransition,
  assertValidRunTransition,
  buildExecutionStatusReport,
  buildResumePlan,
  buildRetryPlan,
  buildTokenUsageReport,
  cleanupRunStaging,
  computeContentHash,
  computePlanFingerprint,
  computeRequirementCoverage,
  createAdaptiveBatches,
  createRunCheckpoint,
  createTokenAwareBatches,
  estimateSpecComplexity,
  formatExecutionStatus,
  formatTokenUsageReport,
  groupSpecificationsSemantically,
  loadAndParsePlanningDocument,
  loadCheckpoint,
  prepareAllChanges,
  readProjectProposeAllContextConfig,
  resetRunCheckpoint,
  resolveActiveSchemaName,
  resolveModelContextConfig,
  reviewCrossSpecConsistency,
  stageArtifactContent,
  TokenUsageTracker,
  updateCheckpointLocked,
  validatePreparedChanges,
  writeGeneratedArtifacts,
  type ChangeGenerationContext,
  type DependencyGraphAnalysis,
  type EstimationMode,
  type GeneratedBatch,
  type ModelContextConfig,
  type RequirementCoverageReport,
} from '../core/propose-all/index.js';
import { resolveArtifactOutputPath } from '../core/artifact-graph/outputs.js';
import { ArtifactGraph } from '../core/artifact-graph/graph.js';
import { resolveSchema } from '../core/artifact-graph/resolver.js';
import { detectCompleted } from '../core/artifact-graph/state.js';
import { readProjectConfig } from '../core/project-config.js';
import { resolveRootForCommand } from '../core/root-selection.js';
import { validateChangeName } from '../utils/change-utils.js';
import { FileSystemUtils } from '../utils/file-system.js';

export interface ProposeAllPrepareOptions {
  changes: string;
  schema?: string;
  batchSize?: string | number;
  allowExisting?: boolean;
  checkpoint?: boolean;
  runId?: string;
  maxRetries?: string | number;
  root?: string;
  json?: boolean;
}

export interface ProposeAllWriteOptions {
  batch: string;
  schema?: string;
  overwrite?: boolean;
  runId?: string;
  inputTokens?: string | number;
  outputTokens?: string | number;
  usageSource?: 'estimated' | 'exact_local' | 'runtime_reported' | 'provider_reported';
  root?: string;
  json?: boolean;
}

export interface ProposeAllValidateOptions {
  changes: string;
  strict?: boolean;
  runId?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllStatusOptions {
  runId?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllResumeOptions {
  runId?: string;
  schema?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllRetryOptions {
  runId?: string;
  batch?: string;
  change?: string;
  artifact?: string;
  maxRetries?: string | number;
  forceRetry?: boolean;
  root?: string;
  json?: boolean;
}

export interface ProposeAllResetOptions {
  runId?: string;
  yes?: boolean;
  forceUnlock?: boolean;
  root?: string;
  json?: boolean;
}

export interface ProposeAllAnalyzeOptions {
  doc?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllTokenContextOptions {
  model?: string;
  tokenizer?: string;
  contextWindow?: string | number;
  maxInputTokens?: string | number;
  maxOutputTokens?: string | number;
  outputReserve?: string | number;
  estimationMode?: EstimationMode;
}

export interface ProposeAllPlanOptions extends ProposeAllTokenContextOptions {
  doc?: string;
  strategy?: 'fixed' | 'adaptive' | 'token-aware';
  batchSize?: string | number;
  minBatchSize?: string | number;
  maxBatchSize?: string | number;
  contextBudget?: string | number;
  schema?: string;
  runId?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllEstimateOptions extends ProposeAllTokenContextOptions {
  doc?: string;
  batchSize?: string | number;
  maxBatchSize?: string | number;
  schema?: string;
  runId?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllTokenReportOptions {
  runId?: string;
  root?: string;
  json?: boolean;
}

export interface ProposeAllReviewOptions {
  changes?: string;
  doc?: string;
  runId?: string;
  root?: string;
  json?: boolean;
}

function parseOptionalNumber(val: string | number | undefined): number | undefined {
  if (val === undefined || val === null || val === '') return undefined;
  const n = Number(val);
  return Number.isFinite(n) ? n : undefined;
}

function buildCliModelOverrides(
  options: ProposeAllTokenContextOptions,
): Partial<ModelContextConfig> {
  const overrides: Partial<ModelContextConfig> = {};
  if (options.model) overrides.model = options.model;
  if (options.tokenizer) overrides.tokenizer = options.tokenizer;
  const contextWindow = parseOptionalNumber(options.contextWindow);
  if (contextWindow !== undefined) overrides.contextWindow = contextWindow;
  const maxInputTokens = parseOptionalNumber(options.maxInputTokens);
  if (maxInputTokens !== undefined) overrides.maxInputTokens = maxInputTokens;
  const maxOutputTokens = parseOptionalNumber(options.maxOutputTokens);
  if (maxOutputTokens !== undefined) overrides.maxOutputTokens = maxOutputTokens;
  const outputReservation = parseOptionalNumber(options.outputReserve);
  if (outputReservation !== undefined) overrides.outputReservation = outputReservation;
  if (options.estimationMode) overrides.estimationMode = options.estimationMode;
  return overrides;
}

function parseChangeList(raw: string): string[] {
  return raw
    .split(',')
    .map((item) => item.trim())
    .filter((item) => item.length > 0);
}

async function resolveRoot(
  options: { root?: string; json?: boolean }
): Promise<{ path: string; changesDir: string; specsDir: string } | null> {
  if (options.root) {
    const rootPath = path.resolve(options.root);
    return {
      path: rootPath,
      changesDir: path.join(rootPath, 'openspec', 'changes'),
      specsDir: path.join(rootPath, 'openspec', 'specs'),
    };
  }
  return resolveRootForCommand({}, { json: options.json });
}

export async function proposeAllPrepareCommand(options: ProposeAllPrepareOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const changeIds = parseChangeList(options.changes);
  const batchSize =
    options.batchSize !== undefined ? Number(options.batchSize) : undefined;
  const maxRetries =
    options.maxRetries !== undefined ? Number(options.maxRetries) : undefined;

  const result = await prepareAllChanges(changeIds, {
    projectRoot: root.path,
    changesDir: root.changesDir,
    specsDir: root.specsDir,
    schemaName: options.schema,
    batchSize,
    allowExisting: options.allowExisting,
  });

  let runId: string | undefined;
  if (options.checkpoint || options.runId) {
    const cp = await createRunCheckpoint(result, {
      runId: options.runId,
      maxRetries,
    });
    runId = cp.runId;
  }

  if (options.json) {
    console.log(JSON.stringify({ ...result, ...(runId ? { runId } : {}) }, null, 2));
    return;
  }

  console.log(
    `Prepared ${Object.keys(result.preparedChanges).length} change(s) in ${result.batches.length} batch(es) (schema: ${result.schemaName}, batchSize: ${result.config.batchSize}${runId ? `, runId: ${runId}` : ''}).`
  );
  if (result.preparationFailures.length > 0) {
    for (const failure of result.preparationFailures) {
      console.error(`Failed to prepare '${failure.changeId}': ${failure.error}`);
    }
    process.exitCode = 1;
  }
}

async function readBatchPayload(batchSource: string): Promise<GeneratedBatch> {
  let rawJson: string;
  if (batchSource === '-') {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
      chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
    }
    rawJson = Buffer.concat(chunks).toString('utf8');
  } else {
    rawJson = await fs.readFile(path.resolve(batchSource), 'utf8');
  }

  const parsed = JSON.parse(rawJson) as GeneratedBatch;
  if (!parsed || typeof parsed.batchId !== 'string' || !Array.isArray(parsed.artifacts)) {
    throw new Error('Invalid batch payload: expected { batchId: string, artifacts: GeneratedArtifact[] }.');
  }
  return parsed;
}

export async function proposeAllWriteCommand(options: ProposeAllWriteOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const batch = await readBatchPayload(options.batch);
  const schemaName = resolveActiveSchemaName(root.path, options.schema);
  const projectConfig = readProjectConfig(root.path);
  const instructionPack = new SchemaInstructionCache().load(
    schemaName,
    root.path,
    projectConfig
  );
  const schema = resolveSchema(schemaName, root.path);
  const graph = ArtifactGraph.fromSchema(schema);

  const preparedChanges: Record<string, ChangeGenerationContext> = {};
  const uniqueChangeIds = [...new Set(batch.artifacts.map((a) => a.changeId))];

  for (const changeId of uniqueChangeIds) {
    if (typeof changeId !== 'string') {
      continue;
    }
    const nameValidation = validateChangeName(changeId);
    if (!nameValidation.valid) {
      continue;
    }

    const changeDir = path.join(root.changesDir, changeId);
    try {
      FileSystemUtils.assertPathWithin(root.changesDir, changeDir);
    } catch {
      continue;
    }

    if (!(await FileSystemUtils.directoryExists(changeDir))) {
      continue;
    }

    const completed = await detectCompleted(graph, changeDir);
    const artifactPaths: Record<string, string> = {};
    const dependencies: Record<string, string[]> = {};
    const status: Record<string, 'done' | 'ready' | 'blocked'> = {};

    for (const artifactId of instructionPack.buildOrder) {
      const def = instructionPack.artifacts[artifactId];
      if (!def) continue;
      artifactPaths[artifactId] = resolveArtifactOutputPath(changeDir, def.outputPathPattern);
      dependencies[artifactId] = [...def.dependencies];
      status[artifactId] = completed.has(artifactId)
        ? 'done'
        : def.dependencies.every((dep) => completed.has(dep))
          ? 'ready'
          : 'blocked';
    }

    preparedChanges[changeId] = {
      changeId,
      changeDir,
      schemaName: instructionPack.schemaName,
      artifactPaths,
      dependencies,
      status,
      alreadyExisted: true,
    };
  }

  // Stage valid artifacts before writing when checkpoint runId is provided
  const stagedMap = new Map<string, { stagedFile: string; contentHash: string }>();
  if (options.runId) {
    for (const art of batch.artifacts) {
      if (
        preparedChanges[art.changeId] &&
        typeof art.content === 'string' &&
        art.content.trim().length > 0
      ) {
        try {
          const staged = await stageArtifactContent(
            root.path,
            options.runId,
            art.changeId,
            art.artifactType,
            art.outputPath,
            art.content
          );
          stagedMap.set(`${art.changeId}::${art.artifactType}`, staged);
        } catch {
          // Non-fatal: writer validates and reports errors
        }
      }
    }
  }

  const result = await writeGeneratedArtifacts(batch, {
    preparedChanges,
    instructionPack,
    overwrite: options.overwrite,
  });

  if (options.runId) {
    const errorByArtifact = new Map(
      result.errors.map((e) => [`${e.changeId}::${e.artifactType}`, e.error])
    );
    const failedSet = new Set(result.failedChangeIds);

    await updateCheckpointLocked(root.path, options.runId, (cp) => {
      const now = new Date().toISOString();
      if (cp.status === 'pending' || cp.status === 'interrupted' || cp.status === 'failed') {
        assertValidRunTransition(cp.status, 'in_progress');
        cp.status = 'in_progress';
      }

      for (const art of batch.artifacts) {
        const c = cp.changes[art.changeId];
        const a = c?.artifacts[art.artifactType];
        if (!c || !a) continue;

        const errMsg = errorByArtifact.get(`${art.changeId}::${art.artifactType}`);
        const stagedInfo = stagedMap.get(`${art.changeId}::${art.artifactType}`);
        if (stagedInfo) {
          a.stagedFile = stagedInfo.stagedFile;
          a.contentHash = stagedInfo.contentHash;
        } else if (typeof art.content === 'string' && art.content.trim().length > 0) {
          a.contentHash = computeContentHash(art.content);
        }

        if (errMsg) {
          a.status = 'failed';
          a.lastError = errMsg;
        } else {
          a.status = 'written';
          a.outputPath = art.outputPath;
          a.lastError = undefined;
        }
        a.updatedAt = now;
      }

      for (const changeId of uniqueChangeIds) {
        const c = cp.changes[changeId];
        if (!c) continue;
        const allWritten = Object.values(c.artifacts).every(
          (a) => a.status === 'written' || a.status === 'validated'
        );
        c.status = failedSet.has(changeId) ? 'failed' : allWritten ? 'completed' : 'pending';
      }

      const b = cp.batches.find((item) => item.batchId === batch.batchId);
      if (b) {
        const allDone = b.changeIds.every((id) => cp.changes[id]?.status === 'completed');
        if (result.errors.length > 0 || !allDone) {
          assertValidBatchTransition(b.status, 'failed');
          b.status = 'failed';
          b.lastError = result.errors.map((e) => e.error).join('; ');
        } else {
          assertValidBatchTransition(b.status, 'completed');
          b.status = 'completed';
          b.completedAt = now;
          cp.lastSuccessfulBatchId = b.batchId;
        }
      }

      const actualIn = parseOptionalNumber(options.inputTokens);
      const actualOut = parseOptionalNumber(options.outputTokens);
      if (actualIn !== undefined || actualOut !== undefined) {
        const tracker = new TokenUsageTracker(cp.tokenUsageRecords ?? []);
        const measurement = options.usageSource ?? 'runtime_reported';
        tracker.recordBatchUsage({
          requestId: `${cp.runId}:${batch.batchId}`,
          runId: cp.runId,
          batchId: batch.batchId,
          specIds: uniqueChangeIds,
          model: cp.modelContextConfig?.model ?? 'unknown',
          tokenizerId: cp.modelContextConfig?.tokenizer ?? 'fallback-heuristic',
          tokenizerVersion: cp.contextBudget?.tokenizerVersion ?? '1.0.0',
          inputTokens: actualIn ?? 0,
          outputTokens: actualOut,
          totalTokens: (actualIn ?? 0) + (actualOut ?? 0),
          measurement,
          source: measurement,
        });
        cp.tokenUsageRecords = tracker.getRecords();
        if (cp.modelContextConfig) {
          cp.tokenUsageReport = tracker.buildReport({
            runId: cp.runId,
            config: cp.modelContextConfig,
            budget: cp.contextBudget,
            decisions: cp.tokenBatches,
          });
        }
      }
    });
  }

  if (options.json) {
    console.log(JSON.stringify(result, null, 2));
    if (result.errors.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  console.log(
    `Batch '${result.batchId}': wrote ${result.writtenFiles.length} file(s), ${result.errors.length} error(s).`
  );
  if (result.errors.length > 0) {
    for (const err of result.errors) {
      console.error(`  [${err.changeId}/${err.artifactType}] ${err.error}`);
    }
    process.exitCode = 1;
  }
}

export async function proposeAllValidateCommand(options: ProposeAllValidateOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const changeIds = parseChangeList(options.changes);
  const outcomes = await validatePreparedChanges(changeIds, {
    projectRoot: root.path,
    changesDir: root.changesDir,
    specsDir: root.specsDir,
    strict: options.strict,
  });

  const validCount = outcomes.filter((o) => o.valid).length;
  const invalidCount = outcomes.length - validCount;

  if (options.runId) {
    const validSet = new Set(outcomes.filter((o) => o.valid).map((o) => o.changeId));
    const failedMap = new Map(outcomes.filter((o) => !o.valid).map((o) => [o.changeId, o]));

    const updated = await updateCheckpointLocked(root.path, options.runId, (cp) => {
      const now = new Date().toISOString();
      for (const changeId of validSet) {
        const c = cp.changes[changeId];
        if (!c) continue;
        c.status = 'completed';
        for (const art of Object.values(c.artifacts)) {
          if (art.status === 'written' || art.status === 'validated') {
            art.status = 'validated';
            art.updatedAt = now;
          }
        }
      }
      for (const [changeId, outcome] of failedMap) {
        const c = cp.changes[changeId];
        if (!c) continue;
        c.status = 'failed';
        c.lastError = outcome.errors.join('; ');
      }

      const allComplete =
        invalidCount === 0 &&
        Object.values(cp.changes).every(
          (c) =>
            c.status === 'completed' &&
            Object.values(c.artifacts).every((a) => a.status === 'validated')
        );

      const targetStatus = allComplete ? 'completed' : 'failed';
      if (cp.status !== targetStatus) {
        assertValidRunTransition(cp.status, targetStatus);
        cp.status = targetStatus;
      }
      if (!allComplete) {
        cp.lastError = 'Validation failed for one or more changes.';
      }
    });

    if (updated.status === 'completed') {
      await cleanupRunStaging(root.path, options.runId);
    }
  }

  if (options.json) {
    console.log(
      JSON.stringify(
        {
          total: outcomes.length,
          valid: validCount,
          invalid: invalidCount,
          outcomes,
        },
        null,
        2
      )
    );
    if (invalidCount > 0) {
      process.exitCode = 1;
    }
    return;
  }

  for (const outcome of outcomes) {
    if (outcome.valid) {
      console.log(`✓ ${outcome.changeId}`);
    } else {
      console.error(`✗ ${outcome.changeId}: ${outcome.errors.join('; ')}`);
    }
  }
  if (invalidCount > 0) {
    process.exitCode = 1;
  }
}

export async function proposeAllStatusCommand(options: ProposeAllStatusOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const checkpoint = await loadCheckpoint(root.path, options.runId);
  if (options.json) {
    console.log(JSON.stringify(buildExecutionStatusReport(checkpoint), null, 2));
    return;
  }
  console.log(formatExecutionStatus(checkpoint));
}

export async function proposeAllResumeCommand(options: ProposeAllResumeOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const expectedSchema = options.schema ?? resolveActiveSchemaName(root.path);
  const plan = await buildResumePlan(root.path, {
    runId: options.runId,
    expectedSchema,
  });

  if (options.json) {
    console.log(JSON.stringify(plan, null, 2));
    return;
  }

  console.log(`Run ID: ${plan.runId}`);
  console.log(`Next action: ${plan.nextAction}`);
  if (plan.reconciledFromDisk.length > 0) {
    console.log(`Reconciled ${plan.reconciledFromDisk.length} already-written artifact(s) from disk.`);
  }
  if (plan.userModifiedFiles.length > 0) {
    console.log(
      `Protected ${plan.userModifiedFiles.length} user-modified file(s) from automatic overwrite.`
    );
  }
}

export async function proposeAllRetryCommand(options: ProposeAllRetryOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  let changeId = options.change;
  let artifactType = options.artifact;
  if (options.artifact && options.artifact.includes(':')) {
    const [c, a] = options.artifact.split(':', 2);
    changeId = changeId ?? c;
    artifactType = a;
  }

  const maxRetries = options.maxRetries !== undefined ? Number(options.maxRetries) : undefined;
  const plan = await buildRetryPlan(root.path, {
    runId: options.runId,
    batchId: options.batch,
    changeId,
    artifactType,
    maxRetries,
    forceRetry: options.forceRetry,
  });

  if (options.json) {
    console.log(JSON.stringify(plan, null, 2));
    if (plan.exhaustedItems.length > 0 || plan.permanentlyInvalidItems.length > 0) {
      process.exitCode = 1;
    }
    return;
  }

  console.log(
    `Retry plan for ${plan.runId}: ${plan.retryItems.length} item(s) queued, ${plan.exhaustedItems.length} exhausted, ${plan.permanentlyInvalidItems.length} invalid.`
  );
  if (plan.exhaustedItems.length > 0 || plan.permanentlyInvalidItems.length > 0) {
    process.exitCode = 1;
  }
}

export async function proposeAllResetCommand(options: ProposeAllResetOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  if (!options.yes) {
    throw new Error(
      'Reset requires explicit confirmation. Re-run with --yes (generated OpenSpec changes are preserved).'
    );
  }

  const res = await resetRunCheckpoint(root.path, options.runId, {
    forceUnlock: options.forceUnlock,
  });

  if (options.json) {
    console.log(JSON.stringify(res, null, 2));
    return;
  }

  if (res.removedRunId) {
    console.log(`Reset checkpoint state for run '${res.removedRunId}' (OpenSpec changes preserved).`);
  } else {
    console.log('No active propose-all run found to reset.');
  }
}

export async function proposeAllAnalyzeCommand(options: ProposeAllAnalyzeOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const parsed = await loadAndParsePlanningDocument(root.path, options.doc);
  const dependencyAnalysis = analyzeDependencies(parsed.specifications);
  const estimates = Object.fromEntries(
    parsed.specifications.map((s) => [s.id, estimateSpecComplexity(s)])
  );
  const traceability = computeRequirementCoverage(
    parsed.sourceRequirements,
    parsed.specifications
  );

  const payload = {
    documentPath: parsed.filePath,
    totalSpecifications: parsed.specifications.length,
    dependencyAnalysis,
    estimates,
    traceability,
  };

  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    if (!dependencyAnalysis.valid) {
      process.exitCode = 1;
    }
    return;
  }

  console.log(`Analyzed ${parsed.specifications.length} specification(s) from ${parsed.filePath}`);
  console.log(
    `Execution order: ${dependencyAnalysis.executionOrder.join(' -> ') || '(none)'}`
  );
  console.log(
    `Requirement coverage: ${traceability.mappedRequirements}/${traceability.totalSourceRequirements} (${traceability.coveragePercent}%)`
  );
  if (!dependencyAnalysis.valid) {
    console.error(
      `Dependency issues: ${dependencyAnalysis.cycles.length} cycle(s), ${dependencyAnalysis.missingReferences.length} missing reference(s).`
    );
    process.exitCode = 1;
  }
}

export async function proposeAllPlanCommand(options: ProposeAllPlanOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const parsed = await loadAndParsePlanningDocument(root.path, options.doc);
  const dependencyAnalysis = analyzeDependencies(parsed.specifications);
  if (!dependencyAnalysis.valid) {
    throw new Error(
      `Cannot build execution plan due to ${dependencyAnalysis.cycles.length} cycle(s) and ${dependencyAnalysis.missingReferences.length} missing dependency reference(s).`
    );
  }

  const schemaName = resolveActiveSchemaName(root.path, options.schema);
  const semanticGroups = groupSpecificationsSemantically(
    parsed.specifications,
    dependencyAnalysis
  );
  const traceability = computeRequirementCoverage(
    parsed.sourceRequirements,
    parsed.specifications
  );

  if (options.strategy === 'token-aware') {
    const projectConfig = readProjectProposeAllContextConfig(root.path);
    const contextConfig = resolveModelContextConfig({
      cliOverrides: buildCliModelOverrides(options),
      projectConfig,
    });
    const instructionPack = new SchemaInstructionCache().load(schemaName, root.path);
    const tokenPlan = await createTokenAwareBatches({
      specs: parsed.specifications,
      analysis: dependencyAnalysis,
      semanticGroups,
      instructionPack,
      contextConfig,
      batchSize: parseOptionalNumber(options.batchSize),
      maxBatchSize: parseOptionalNumber(options.maxBatchSize),
      estimationMode: options.estimationMode ?? contextConfig.estimationMode,
    });
    const adaptiveConfig = {
      strategy: 'token-aware' as const,
      minBatchSize: 1,
      maxBatchSize: parseOptionalNumber(options.maxBatchSize) ?? 5,
      maxWorkloadPerBatch: 12,
    };
    const planFingerprint = computePlanFingerprint(
      schemaName,
      dependencyAnalysis.executionOrder,
      dependencyAnalysis,
      adaptiveConfig,
    );
    const estimatesRecord = Object.fromEntries(
      parsed.specifications.map((s) => [s.id, estimateSpecComplexity(s)]),
    );
    const batchPlan = {
      strategy: 'token-aware' as const,
      planFingerprint,
      config: adaptiveConfig,
      estimates: estimatesRecord,
      batches: tokenPlan.batches.map((b) => ({
        batchIndex: b.batchIndex,
        batchId: b.batchId,
        changeIds: b.decision.changeIds,
        estimatedWorkload: b.items.length,
        complexityBreakdown: { low: 0, medium: b.items.length, high: 0 },
        rationale: b.decision.rationale,
      })),
    };

    if (options.runId) {
      await updateCheckpointLocked(root.path, options.runId, (cp) => {
        cp.planFingerprint = planFingerprint;
        cp.dependencyAnalysis = dependencyAnalysis;
        cp.semanticGroups = semanticGroups;
        cp.batchPlan = batchPlan;
        cp.traceability = traceability;
        cp.modelContextConfig = contextConfig;
        cp.contextBudget = tokenPlan.budget;
        cp.tokenBatches = tokenPlan.decisions;
      });
    }

    const payload = {
      schemaName,
      planFingerprint,
      dependencyAnalysis,
      semanticGroups,
      batchPlan,
      traceability,
      contextConfig,
      contextBudget: tokenPlan.budget,
      tokenBatches: tokenPlan.decisions,
      totalEstimatedInputTokens: tokenPlan.totalEstimatedInputTokens,
      totalEstimatedOutputTokens: tokenPlan.totalEstimatedOutputTokens,
      oversizedSplitCount: tokenPlan.oversizedSplitCount,
    };

    if (options.json) {
      console.log(JSON.stringify(payload, null, 2));
      return;
    }

    console.log(
      `Execution plan (token-aware, fingerprint: ${planFingerprint}): ${semanticGroups.length} semantic group(s), ${tokenPlan.batches.length} batch(es), est. ${tokenPlan.totalEstimatedInputTokens} in / ${tokenPlan.totalEstimatedOutputTokens} out (${tokenPlan.budget.measurement}).`
    );
    return;
  }

  const batchPlan = createAdaptiveBatches(
    parsed.specifications,
    dependencyAnalysis,
    semanticGroups,
    {
      schemaName,
      strategy: options.strategy ?? 'adaptive',
      batchSize: options.batchSize !== undefined ? Number(options.batchSize) : undefined,
      minBatchSize: options.minBatchSize !== undefined ? Number(options.minBatchSize) : undefined,
      maxBatchSize: options.maxBatchSize !== undefined ? Number(options.maxBatchSize) : undefined,
      contextBudget:
        options.contextBudget !== undefined ? Number(options.contextBudget) : undefined,
    }
  );

  if (options.runId) {
    await updateCheckpointLocked(root.path, options.runId, (cp) => {
      cp.planFingerprint = batchPlan.planFingerprint;
      cp.dependencyAnalysis = dependencyAnalysis;
      cp.semanticGroups = semanticGroups;
      cp.batchPlan = batchPlan;
      cp.traceability = traceability;
    });
  }

  const payload = {
    schemaName,
    planFingerprint: batchPlan.planFingerprint,
    dependencyAnalysis,
    semanticGroups,
    batchPlan,
    traceability,
  };

  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(
    `Execution plan (${batchPlan.strategy}, fingerprint: ${batchPlan.planFingerprint}): ${semanticGroups.length} semantic group(s), ${batchPlan.batches.length} batch(es).`
  );
}

export async function proposeAllReviewCommand(options: ProposeAllReviewOptions): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  let changeIds: string[] = options.changes ? parseChangeList(options.changes) : [];
  let dependencyAnalysis: DependencyGraphAnalysis | undefined;
  let traceability: RequirementCoverageReport | undefined;

  if (options.doc || changeIds.length === 0) {
    try {
      const parsed = await loadAndParsePlanningDocument(root.path, options.doc);
      dependencyAnalysis = analyzeDependencies(parsed.specifications);
      traceability = computeRequirementCoverage(
        parsed.sourceRequirements,
        parsed.specifications
      );
      if (changeIds.length === 0) {
        changeIds =
          dependencyAnalysis.executionOrder.length > 0
            ? dependencyAnalysis.executionOrder
            : parsed.specifications.map((s) => s.id);
      }
    } catch (error) {
      if (changeIds.length === 0) {
        throw error;
      }
    }
  }

  const report = await reviewCrossSpecConsistency({
    projectRoot: root.path,
    changesDir: root.changesDir,
    changeIds,
    dependencyAnalysis,
    traceability,
  });

  if (options.runId) {
    await updateCheckpointLocked(root.path, options.runId, (cp) => {
      cp.reviewReport = report;
      if (traceability) cp.traceability = traceability;
      if (dependencyAnalysis) cp.dependencyAnalysis = dependencyAnalysis;
    });
  }

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    if (report.summary.critical > 0) {
      process.exitCode = 1;
    }
    return;
  }

  console.log(
    `Consistency review: ${report.status} (critical: ${report.summary.critical}, warning: ${report.summary.warning}, info: ${report.summary.info})`
  );
  for (const f of report.findings) {
    console.log(`  [${f.severity.toUpperCase()}] ${f.id} (${f.category}): ${f.description}`);
  }
  if (report.summary.critical > 0) {
    process.exitCode = 1;
  }
}

export async function proposeAllEstimateCommand(
  options: ProposeAllEstimateOptions
): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const parsed = await loadAndParsePlanningDocument(root.path, options.doc);
  const dependencyAnalysis = analyzeDependencies(parsed.specifications);
  const schemaName = resolveActiveSchemaName(root.path, options.schema);
  const semanticGroups = groupSpecificationsSemantically(
    parsed.specifications,
    dependencyAnalysis
  );
  const projectConfig = readProjectProposeAllContextConfig(root.path);
  const contextConfig = resolveModelContextConfig({
    cliOverrides: buildCliModelOverrides(options),
    projectConfig,
  });
  const instructionPack = new SchemaInstructionCache().load(schemaName, root.path);
  const tokenPlan = await createTokenAwareBatches({
    specs: parsed.specifications,
    analysis: dependencyAnalysis,
    semanticGroups,
    instructionPack,
    contextConfig,
    batchSize: parseOptionalNumber(options.batchSize),
    maxBatchSize: parseOptionalNumber(options.maxBatchSize),
    estimationMode: options.estimationMode ?? contextConfig.estimationMode,
  });

  const report = buildTokenUsageReport({
    runId: options.runId,
    config: contextConfig,
    budget: tokenPlan.budget,
    decisions: tokenPlan.decisions,
  });

  if (options.runId) {
    await updateCheckpointLocked(root.path, options.runId, (cp) => {
      cp.modelContextConfig = contextConfig;
      cp.contextBudget = tokenPlan.budget;
      cp.tokenBatches = tokenPlan.decisions;
      cp.tokenUsageReport = report;
    });
  }

  const payload = {
    schemaName,
    contextConfig,
    budget: tokenPlan.budget,
    oversizedSplitCount: tokenPlan.oversizedSplitCount,
    report,
  };

  if (options.json) {
    console.log(JSON.stringify(payload, null, 2));
    return;
  }

  console.log(formatTokenUsageReport(report));
}

export async function proposeAllTokenReportCommand(
  options: ProposeAllTokenReportOptions
): Promise<void> {
  const root = await resolveRoot(options);
  if (!root) {
    return;
  }

  const cp = await loadCheckpoint(root.path, options.runId);
  const config = cp.modelContextConfig ?? resolveModelContextConfig({});
  const report = buildTokenUsageReport({
    runId: cp.runId,
    config,
    budget: cp.contextBudget,
    decisions: cp.tokenBatches ?? [],
    records: cp.tokenUsageRecords ?? [],
  });

  if (options.json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(formatTokenUsageReport(report));
}
