/**
 * Propose-All Phase 1 Orchestrator & Validation Engine
 *
 * Coordinates TypeScript-controlled preparation, cached schema instructions,
 * batched generation, TypeScript file writing, and OpenSpec validation.
 */

import * as path from 'node:path';
import { Validator } from '../validation/validator.js';
import { readConfigParseError } from '../project-config.js';
import { folderStyleNameProblem } from '../id.js';
import { describeNestedChange, findNestedChangesIn } from '../../utils/nested-change.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import { loadChangeContext } from '../artifact-graph/instruction-loader.js';
import { resolveSchema } from '../artifact-graph/resolver.js';
import type { ArtifactGraph } from '../artifact-graph/graph.js';
import { SchemaInstructionCache } from './instruction-cache.js';
import { prepareAllChanges } from './preparation.js';
import { writeGeneratedArtifacts } from './artifact-writer.js';
import {
  assertValidBatchTransition,
  assertValidRunTransition,
  cleanupRunStaging,
  computeContentHash,
  createRunCheckpoint,
  stageArtifactContent,
  updateCheckpointLocked,
} from './checkpoint-store.js';
import { buildResumePlan } from './recovery.js';
import type {
  ArtifactWriteError,
  ChangeBatch,
  ChangeGenerationContext,
  ChangeValidationOutcome,
  GeneratedBatch,
  ProposeAllCheckpoint,
  ProposeAllExecutionSummary,
  SchemaInstructionPack,
} from './types.js';

export interface ValidateChangesOptions {
  projectRoot: string;
  changesDir?: string;
  specsDir?: string;
  strict?: boolean;
}

/**
 * Computes the transitive set of artifact IDs required by `applyRequires`.
 */
function collectRequiredArtifacts(
  graph: ArtifactGraph,
  applyRequires: readonly string[]
): string[] {
  const required = new Set<string>();
  const queue = [...applyRequires];

  while (queue.length > 0) {
    const id = queue.shift()!;
    if (required.has(id)) continue;
    required.add(id);

    const artifact = graph.getArtifact(id);
    if (artifact) {
      for (const dep of artifact.requires) {
        if (!required.has(dep)) {
          queue.push(dep);
        }
      }
    }
  }

  return [...required];
}

/**
 * Validates prepared/generated changes using OpenSpec's standard Validator,
 * config/name/nested-change guards, and schema-required artifact completeness.
 */
export async function validatePreparedChanges(
  changeIds: readonly string[],
  options: ValidateChangesOptions
): Promise<ChangeValidationOutcome[]> {
  const projectRoot = path.resolve(options.projectRoot);
  const changesDir = options.changesDir ?? path.join(projectRoot, 'openspec', 'changes');
  const specsDir = options.specsDir ?? path.join(projectRoot, 'openspec', 'specs');
  const validator = new Validator(options.strict ?? false);
  const outcomes: ChangeValidationOutcome[] = [];

  const configError = readConfigParseError(projectRoot);
  if (configError) {
    return changeIds.map((changeId) => ({
      changeId,
      valid: false,
      errors: [configError.message],
      warnings: [],
    }));
  }

  for (const changeId of changeIds) {
    const nameProblem = folderStyleNameProblem(changeId, 'Change name');
    if (nameProblem) {
      outcomes.push({
        changeId,
        valid: false,
        errors: [nameProblem],
        warnings: [],
      });
      continue;
    }

    const changeDir = path.join(changesDir, changeId);
    try {
      FileSystemUtils.assertPathWithin(changesDir, changeDir);
    } catch (error) {
      outcomes.push({
        changeId,
        valid: false,
        errors: [(error as Error).message],
        warnings: [],
      });
      continue;
    }

    const nested = await findNestedChangesIn(changesDir, changeId);
    if (nested) {
      outcomes.push({
        changeId,
        valid: false,
        errors: [describeNestedChange(nested)],
        warnings: [],
      });
      continue;
    }

    try {
      const report = await validator.validateChangeDeltaSpecs(changeDir, {
        mainSpecsDir: specsDir,
        projectRoot,
      });
      const errors = report.issues
        .filter((issue) => issue.level === 'ERROR')
        .map((issue) => `${issue.path}: ${issue.message}`);
      const warnings = report.issues
        .filter((issue) => issue.level === 'WARNING')
        .map((issue) => `${issue.path}: ${issue.message}`);

      // Verify schema-required artifacts (respecting skip_specs via loadChangeContext)
      const changeContext = loadChangeContext(projectRoot, changeId, undefined, { changeDir });
      const schema = resolveSchema(changeContext.schemaName, projectRoot);
      const requiredArtifacts = collectRequiredArtifacts(
        changeContext.graph,
        schema.apply?.requires ?? []
      );
      const missingArtifacts = requiredArtifacts.filter(
        (artifactId) => !changeContext.completed.has(artifactId)
      );
      if (missingArtifacts.length > 0) {
        errors.push(
          `Missing required schema artifact(s) for '${changeContext.schemaName}': ${missingArtifacts.join(', ')}`
        );
      }

      outcomes.push({
        changeId,
        valid: report.valid && missingArtifacts.length === 0,
        errors,
        warnings,
      });
    } catch (error) {
      outcomes.push({
        changeId,
        valid: false,
        errors: [(error as Error).message],
        warnings: [],
      });
    }
  }

  return outcomes;
}

export interface BatchGeneratorInput {
  batch: ChangeBatch;
  projectRoot: string;
  instructionPack: SchemaInstructionPack;
  preparedChanges: Record<string, ChangeGenerationContext>;
}

export type BatchGenerator = (input: BatchGeneratorInput) => Promise<GeneratedBatch>;

export interface ProposeAllOrchestrationOptions {
  projectRoot: string;
  changeIds: readonly string[];
  changesDir?: string;
  specsDir?: string;
  schemaName?: string;
  batchSize?: number;
  overwrite?: boolean;
  allowExisting?: boolean;
  strictValidation?: boolean;
  instructionCache?: SchemaInstructionCache;
  checkpointing?: {
    enabled?: boolean;
    runId?: string;
    maxRetries?: number;
    resume?: boolean;
  };
  generateBatch: BatchGenerator;
}

/**
 * High-level orchestration workflow:
 * Preparation -> Cached Schema Instructions -> Batched Generation -> TS File Writing -> Validation.
 * Supports Phase 2 checkpointing and resume when `checkpointing.enabled` is true.
 */
export async function proposeAll(
  options: ProposeAllOrchestrationOptions
): Promise<ProposeAllExecutionSummary & { runId?: string; checkpoint?: ProposeAllCheckpoint }> {
  const useCheckpoint = options.checkpointing?.enabled === true;
  let checkpoint: ProposeAllCheckpoint | undefined;
  let batchesToRun: ChangeBatch[];

  const preparation = await prepareAllChanges(options.changeIds, {
    projectRoot: options.projectRoot,
    changesDir: options.changesDir,
    specsDir: options.specsDir,
    schemaName: options.schemaName,
    batchSize: options.batchSize,
    instructionCache: options.instructionCache,
    allowExisting: options.allowExisting || options.checkpointing?.resume,
  });

  if (useCheckpoint && options.checkpointing?.resume) {
    const resumePlan = await buildResumePlan(preparation.projectRoot, {
      runId: options.checkpointing.runId,
      expectedSchema: preparation.schemaName,
      expectedChangeIds: options.changeIds,
    });
    checkpoint = resumePlan.checkpoint;
    batchesToRun = resumePlan.remainingBatches.map((b) => ({
      batchId: b.batchId,
      batchIndex: b.batchIndex,
      changeIds: b.changeIds,
    }));
  } else {
    batchesToRun = preparation.batches;
    if (useCheckpoint) {
      checkpoint = await createRunCheckpoint(preparation, {
        runId: options.checkpointing?.runId,
        maxRetries: options.checkpointing?.maxRetries,
      });
    }
  }

  if (checkpoint && checkpoint.status !== 'completed') {
    checkpoint = await updateCheckpointLocked(preparation.projectRoot, checkpoint.runId, (cp) => {
      assertValidRunTransition(cp.status, 'in_progress');
      cp.status = 'in_progress';
    });
  }

  const generatedChangeIds: string[] = [];
  const generationFailures: Array<{ changeId: string; error: string }> = [];
  const writeFailures: ArtifactWriteError[] = [];
  const changesToValidate: string[] = [];

  // Include already-completed changes when resuming so final validation covers the full run
  if (checkpoint && options.checkpointing?.resume) {
    for (const [changeId, changeState] of Object.entries(checkpoint.changes)) {
      if (changeState.status === 'completed') {
        changesToValidate.push(changeId);
      }
    }
  }

  for (const batch of batchesToRun) {
    if (checkpoint) {
      checkpoint = await updateCheckpointLocked(preparation.projectRoot, checkpoint.runId, (cp) => {
        const b = cp.batches.find((item) => item.batchId === batch.batchId);
        if (b && b.status !== 'completed') {
          assertValidBatchTransition(b.status, 'in_progress');
          b.status = 'in_progress';
        }
      });
    }

    let generatedBatch: GeneratedBatch;
    try {
      generatedBatch = await options.generateBatch({
        batch,
        projectRoot: preparation.projectRoot,
        instructionPack: preparation.instructionPack,
        preparedChanges: preparation.preparedChanges,
      });
    } catch (error) {
      const message = (error as Error).message;
      for (const changeId of batch.changeIds) {
        generationFailures.push({ changeId, error: message });
      }
      if (checkpoint) {
        checkpoint = await updateCheckpointLocked(preparation.projectRoot, checkpoint.runId, (cp) => {
          const b = cp.batches.find((item) => item.batchId === batch.batchId);
          if (b) {
            b.status = 'failed';
            b.lastError = message;
          }
          for (const changeId of batch.changeIds) {
            const c = cp.changes[changeId];
            if (c && c.status !== 'completed') {
              c.status = 'failed';
              c.lastError = message;
              for (const art of Object.values(c.artifacts)) {
                if (art.status !== 'written' && art.status !== 'validated') {
                  art.status = 'failed';
                  art.lastError = message;
                }
              }
            }
          }
        });
      }
      continue;
    }

    // Stage generated artifacts before writing when checkpointing is enabled
    const stagedMap = new Map<string, { stagedFile: string; contentHash: string }>();
    if (checkpoint) {
      for (const art of generatedBatch.artifacts) {
        if (typeof art.content === 'string' && art.content.trim().length > 0) {
          try {
            const staged = await stageArtifactContent(
              preparation.projectRoot,
              checkpoint.runId,
              art.changeId,
              art.artifactType,
              art.outputPath,
              art.content
            );
            stagedMap.set(`${art.changeId}::${art.artifactType}`, staged);
          } catch {
            // Non-fatal: writer will still validate and write
          }
        }
      }
    }

    const writeResult = await writeGeneratedArtifacts(generatedBatch, {
      preparedChanges: preparation.preparedChanges,
      instructionPack: preparation.instructionPack,
      overwrite: options.overwrite,
    });

    writeFailures.push(...writeResult.errors);
    const failedWriteSet = new Set(writeResult.failedChangeIds);
    const errorByArtifact = new Map(
      writeResult.errors.map((e) => [`${e.changeId}::${e.artifactType}`, e.error])
    );

    if (checkpoint) {
      checkpoint = await updateCheckpointLocked(preparation.projectRoot, checkpoint.runId, (cp) => {
        const now = new Date().toISOString();
        for (const art of generatedBatch.artifacts) {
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

        for (const changeId of batch.changeIds) {
          const c = cp.changes[changeId];
          if (!c) continue;
          const allWritten = Object.values(c.artifacts).every(
            (a) => a.status === 'written' || a.status === 'validated'
          );
          if (failedWriteSet.has(changeId) || !allWritten) {
            c.status = failedWriteSet.has(changeId) ? 'failed' : 'pending';
          } else {
            c.status = 'completed';
          }
        }

        const b = cp.batches.find((item) => item.batchId === batch.batchId);
        if (b) {
          const allChangesDone = batch.changeIds.every((id) => cp.changes[id]?.status === 'completed');
          if (failedWriteSet.size > 0 || !allChangesDone) {
            b.status = 'failed';
            b.lastError = writeResult.errors.map((e) => e.error).join('; ');
          } else {
            b.status = 'completed';
            b.completedAt = now;
            cp.lastSuccessfulBatchId = b.batchId;
          }
        }
      });
    }

    for (const changeId of batch.changeIds) {
      if (!failedWriteSet.has(changeId)) {
        generatedChangeIds.push(changeId);
        changesToValidate.push(changeId);
      }
    }
  }

  const validationOutcomes = await validatePreparedChanges(changesToValidate, {
    projectRoot: preparation.projectRoot,
    changesDir: preparation.changesDir,
    specsDir: preparation.specsDir,
    strict: options.strictValidation,
  });

  const validatedChangeIds: string[] = [];
  const validationFailures: ChangeValidationOutcome[] = [];

  for (const outcome of validationOutcomes) {
    if (outcome.valid) {
      validatedChangeIds.push(outcome.changeId);
    } else {
      validationFailures.push(outcome);
    }
  }

  if (checkpoint) {
    const validatedSet = new Set(validatedChangeIds);
    const failedOutcomeMap = new Map(validationOutcomes.filter((o) => !o.valid).map((o) => [o.changeId, o]));

    checkpoint = await updateCheckpointLocked(preparation.projectRoot, checkpoint.runId, (cp) => {
      const now = new Date().toISOString();
      for (const changeId of validatedSet) {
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
      for (const [changeId, outcome] of failedOutcomeMap) {
        const c = cp.changes[changeId];
        if (!c) continue;
        c.status = 'failed';
        c.lastError = outcome.errors.join('; ');
      }

      const allComplete =
        Object.values(cp.changes).every((c) => c.status === 'completed') &&
        validationFailures.length === 0 &&
        generationFailures.length === 0 &&
        writeFailures.length === 0 &&
        preparation.preparationFailures.length === 0;

      const targetStatus = allComplete ? 'completed' : 'failed';
      assertValidRunTransition(cp.status, targetStatus);
      cp.status = targetStatus;
      if (!allComplete) {
        cp.lastError = 'One or more batches or validations failed.';
      }
    });

    if (checkpoint.status === 'completed') {
      await cleanupRunStaging(preparation.projectRoot, checkpoint.runId);
    }
  }

  return {
    schemaName: preparation.schemaName,
    batchSize: preparation.config.batchSize,
    totalRequested: options.changeIds.length,
    generatedChangeIds,
    validatedChangeIds,
    preparationFailures: preparation.preparationFailures,
    generationFailures,
    writeFailures,
    validationFailures,
    ...(checkpoint ? { runId: checkpoint.runId, checkpoint } : {}),
  };
}

