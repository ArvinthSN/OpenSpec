/**
 * Phase 2 Resume, Filesystem Reconciliation, Targeted Retry, and Status Reporting
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { validateChangeName } from '../../utils/change-utils.js';
import { discoverSpecFiles } from '../../utils/spec-discovery.js';
import {
  CheckpointError,
  assertValidBatchTransition,
  assertValidRunTransition,
  computeContentHash,
  loadCheckpoint,
  readStagedArtifactContent,
  updateCheckpointLocked,
  type StagedArtifactPayload,
} from './checkpoint-store.js';
import { calculateContextBudget } from './tokenization/context-budget.js';
import type {
  ContextBudgetReport,
  ModelContextConfig,
  TokenAwareBatchDecision,
} from './tokenization/types.js';
import type {
  ChangeBatch,
  ProposeAllArtifactCheckpoint,
  ProposeAllCheckpoint,
} from './types.js';

export interface ReconcileOptions {
  projectRoot: string;
  expectedSchema?: string;
  expectedChangeIds?: readonly string[];
  expectedPlanFingerprint?: string;
}

export interface ReconcileResult {
  checkpoint: ProposeAllCheckpoint;
  reconciledFromDisk: Array<{ changeId: string; artifactType: string; outputPath: string }>;
  userModifiedFiles: Array<{ changeId: string; artifactType: string; outputPath: string }>;
  missingFiles: Array<{ changeId: string; artifactType: string; outputPath: string }>;
}

async function resolveActualArtifactPath(
  projectRoot: string,
  changeId: string,
  artifact: ProposeAllArtifactCheckpoint
): Promise<string | null> {
  if (!/[*?[\]{}]/.test(artifact.outputPath)) {
    return artifact.outputPath;
  }
  const specsDir = path.join(path.resolve(projectRoot), 'openspec', 'changes', changeId, 'specs');
  try {
    const specs = await discoverSpecFiles(specsDir);
    return specs[0]?.specFile ?? null;
  } catch {
    return null;
  }
}

async function readIfFile(filePath: string): Promise<string | null> {
  try {
    const stat = await fs.stat(filePath);
    if (!stat.isFile() || stat.size === 0) {
      return null;
    }
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

/**
 * Reconciles a persisted checkpoint with the actual filesystem state.
 * Validates project identity, schema compatibility, and input compatibility.
 */
export async function reconcileCheckpointWithFilesystem(
  checkpoint: ProposeAllCheckpoint,
  options: ReconcileOptions
): Promise<ReconcileResult> {
  const resolvedRoot = path.resolve(options.projectRoot);
  if (path.resolve(checkpoint.projectIdentity) !== resolvedRoot) {
    throw new CheckpointError(
      `Checkpoint '${checkpoint.runId}' belongs to a different project (${checkpoint.projectIdentity}), not ${resolvedRoot}.`,
      'checkpoint_mismatch'
    );
  }

  if (options.expectedSchema && checkpoint.schemaName !== options.expectedSchema) {
    throw new CheckpointError(
      `Checkpoint '${checkpoint.runId}' uses schema '${checkpoint.schemaName}', which is incompatible with active schema '${options.expectedSchema}'.`,
      'checkpoint_mismatch'
    );
  }

  if (options.expectedChangeIds && options.expectedChangeIds.length > 0) {
    const checkpointSet = new Set(checkpoint.changeIds);
    const missingFromRun = options.expectedChangeIds.filter((id) => !checkpointSet.has(id));
    if (missingFromRun.length > 0 || options.expectedChangeIds.length !== checkpoint.changeIds.length) {
      throw new CheckpointError(
        `Checkpoint '${checkpoint.runId}' has different specifications than the current request.`,
        'checkpoint_mismatch'
      );
    }
  }

  if (
    options.expectedPlanFingerprint &&
    checkpoint.planFingerprint &&
    checkpoint.planFingerprint !== options.expectedPlanFingerprint
  ) {
    throw new CheckpointError(
      `Checkpoint '${checkpoint.runId}' plan fingerprint (${checkpoint.planFingerprint}) does not match current plan (${options.expectedPlanFingerprint}). Re-plan or reset the run explicitly.`,
      'checkpoint_mismatch'
    );
  }

  const reconciledFromDisk: ReconcileResult['reconciledFromDisk'] = [];
  const userModifiedFiles: ReconcileResult['userModifiedFiles'] = [];
  const missingFiles: ReconcileResult['missingFiles'] = [];
  const now = new Date().toISOString();

  for (const [changeId, changeState] of Object.entries(checkpoint.changes)) {
    for (const [artifactType, artifact] of Object.entries(changeState.artifacts)) {
      const actualPath = await resolveActualArtifactPath(resolvedRoot, changeId, artifact);
      const diskContent = actualPath ? await readIfFile(actualPath) : null;

      if (diskContent !== null && actualPath) {
        const diskHash = computeContentHash(diskContent);
        if (
          artifact.status === 'pending' ||
          artifact.status === 'generated' ||
          artifact.status === 'failed'
        ) {
          if (artifact.contentHash && diskHash === artifact.contentHash) {
            artifact.status = 'written';
            artifact.outputPath = actualPath;
            artifact.lastError = undefined;
            artifact.updatedAt = now;
            reconciledFromDisk.push({ changeId, artifactType, outputPath: actualPath });
          } else {
            userModifiedFiles.push({ changeId, artifactType, outputPath: actualPath });
          }
        } else if (artifact.contentHash && diskHash !== artifact.contentHash) {
          userModifiedFiles.push({ changeId, artifactType, outputPath: actualPath });
        }
      } else if (artifact.status === 'written' || artifact.status === 'validated') {
        artifact.status = 'pending';
        artifact.updatedAt = now;
        missingFiles.push({ changeId, artifactType, outputPath: artifact.outputPath });
      }
    }

    const artifactList = Object.values(changeState.artifacts);
    if (artifactList.every((a) => a.status === 'written' || a.status === 'validated')) {
      changeState.status = 'completed';
    } else if (artifactList.some((a) => a.status === 'failed')) {
      changeState.status = 'failed';
    } else {
      changeState.status = 'pending';
    }
  }

  let lastSuccessfulBatchId: string | undefined;
  for (const batch of checkpoint.batches) {
    const batchChanges = batch.changeIds.map((id) => checkpoint.changes[id]).filter(Boolean);
    if (batchChanges.length > 0 && batchChanges.every((c) => c.status === 'completed')) {
      if (batch.status !== 'completed') {
        assertValidBatchTransition(batch.status, 'completed');
        batch.status = 'completed';
        batch.completedAt = batch.completedAt ?? now;
      }
      lastSuccessfulBatchId = batch.batchId;
    } else if (batchChanges.some((c) => c.status === 'failed')) {
      batch.status = 'failed';
    } else if (batch.status === 'in_progress') {
      // Interrupted mid-batch: reset to pending so resume picks up incomplete artifacts
      batch.status = 'pending';
    }
  }

  checkpoint.lastSuccessfulBatchId = lastSuccessfulBatchId;
  checkpoint.updatedAt = now;

  return {
    checkpoint,
    reconciledFromDisk,
    userModifiedFiles,
    missingFiles,
  };
}

export interface ResumePlan {
  runId: string;
  checkpoint: ProposeAllCheckpoint;
  remainingBatches: Array<
    ChangeBatch & {
      pendingChanges: Array<{
        changeId: string;
        missingArtifacts: string[];
        stagedArtifacts: StagedArtifactPayload[];
      }>;
    }
  >;
  needsValidationOnly: boolean;
  alreadyCompleted: boolean;
  reconciledFromDisk: ReconcileResult['reconciledFromDisk'];
  userModifiedFiles: ReconcileResult['userModifiedFiles'];
  nextAction: string;
  budgetRecalculated?: boolean;
  recalculatedBudget?: ContextBudgetReport;
  pendingTokenBatches?: TokenAwareBatchDecision[];
}

function hasContextConfigChanged(
  prev: ModelContextConfig | undefined,
  next: ModelContextConfig | undefined,
): boolean {
  if (!next) return false;
  if (!prev) return true;
  return (
    prev.model !== next.model ||
    prev.tokenizer !== next.tokenizer ||
    prev.contextWindow !== next.contextWindow ||
    prev.maxInputTokens !== next.maxInputTokens ||
    prev.maxOutputTokens !== next.maxOutputTokens ||
    prev.outputReservation !== next.outputReservation ||
    prev.safetyMargin !== next.safetyMargin
  );
}

/**
 * Builds a deterministic resume plan from the persisted checkpoint + disk state.
 */
export async function buildResumePlan(
  projectRoot: string,
  options: {
    runId?: string;
    expectedSchema?: string;
    expectedChangeIds?: readonly string[];
    expectedPlanFingerprint?: string;
    contextConfig?: ModelContextConfig;
  } = {}
): Promise<ResumePlan> {
  const resolvedRoot = path.resolve(projectRoot);
  const loaded = await loadCheckpoint(resolvedRoot, options.runId);
  const reconciled = await reconcileCheckpointWithFilesystem(loaded, {
    projectRoot: resolvedRoot,
    expectedSchema: options.expectedSchema,
    expectedChangeIds: options.expectedChangeIds,
    expectedPlanFingerprint: options.expectedPlanFingerprint,
  });

  // Persist reconciled state if anything changed on disk
  if (reconciled.reconciledFromDisk.length > 0 || reconciled.missingFiles.length > 0) {
    await updateCheckpointLocked(resolvedRoot, loaded.runId, async (cp) => {
      Object.assign(cp, reconciled.checkpoint);
    });
  }

  const remainingBatches: ResumePlan['remainingBatches'] = [];
  for (const batch of reconciled.checkpoint.batches) {
    if (batch.status === 'completed') {
      continue;
    }

    const pendingChanges: ResumePlan['remainingBatches'][number]['pendingChanges'] = [];
    for (const changeId of batch.changeIds) {
      const changeState = reconciled.checkpoint.changes[changeId];
      if (!changeState || changeState.status === 'completed') {
        continue;
      }

      const missingArtifacts: string[] = [];
      const stagedArtifacts: StagedArtifactPayload[] = [];

      for (const [artifactType, art] of Object.entries(changeState.artifacts)) {
        if (art.status === 'written' || art.status === 'validated') {
          continue;
        }
        missingArtifacts.push(artifactType);
        if (art.stagedFile) {
          try {
            const staged = await readStagedArtifactContent(resolvedRoot, loaded.runId, art.stagedFile);
            stagedArtifacts.push(staged);
          } catch {
            // Corrupted/missing staging file: will be regenerated
          }
        }
      }

      if (missingArtifacts.length > 0) {
        pendingChanges.push({ changeId, missingArtifacts, stagedArtifacts });
      }
    }

    if (pendingChanges.length > 0) {
      remainingBatches.push({
        batchId: batch.batchId,
        batchIndex: batch.batchIndex,
        changeIds: pendingChanges.map((c) => c.changeId),
        pendingChanges,
      });
    }
  }

  const allArtifactsValidated = Object.values(reconciled.checkpoint.changes).every((c) =>
    Object.values(c.artifacts).every((a) => a.status === 'validated')
  );
  const alreadyCompleted =
    reconciled.checkpoint.status === 'completed' &&
    remainingBatches.length === 0 &&
    allArtifactsValidated;
  const needsValidationOnly = remainingBatches.length === 0 && !alreadyCompleted;

  let budgetRecalculated = false;
  let recalculatedBudget: ContextBudgetReport | undefined;
  let pendingTokenBatches: TokenAwareBatchDecision[] | undefined;

  if (
    options.contextConfig &&
    hasContextConfigChanged(reconciled.checkpoint.modelContextConfig, options.contextConfig) &&
    remainingBatches.length > 0
  ) {
    budgetRecalculated = true;
    recalculatedBudget = await calculateContextBudget({
      config: options.contextConfig,
    });

    const pendingChangeSet = new Set(remainingBatches.flatMap((b) => b.changeIds));
    const existingPendingDecisions = (reconciled.checkpoint.tokenBatches ?? []).filter((d) =>
      d.changeIds.some((id) => pendingChangeSet.has(id)),
    );
    pendingTokenBatches = remainingBatches.map((batch, idx) => {
      const prevDecision = existingPendingDecisions[idx];
      const estIn = prevDecision?.estimatedInputTokens ?? recalculatedBudget!.systemInstructionTokens;
      const reservedOut = recalculatedBudget!.reservedOutputTokens;
      return {
        batchId: batch.batchId,
        batchIndex: batch.batchIndex,
        changeIds: batch.changeIds,
        estimatedInputTokens: estIn,
        reservedOutputTokens: reservedOut,
        measurement: recalculatedBudget!.measurement,
        rationale: `Recalculated for updated context config (${options.contextConfig!.model ?? 'custom'}) while preserving completed batches`,
      };
    });
  }

  let nextAction: string;
  if (alreadyCompleted) {
    nextAction = 'Run already completed and validated. Nothing to resume.';
  } else if (needsValidationOnly) {
    nextAction = 'All batches written. Run validation to complete the run.';
  } else if (budgetRecalculated) {
    nextAction = `Context budget recalculated. Resume from ${remainingBatches[0].batchId} (${remainingBatches.length} remaining batch(es)).`;
  } else {
    nextAction = `Resume from ${remainingBatches[0].batchId} (${remainingBatches.length} remaining batch(es)).`;
  }

  return {
    runId: reconciled.checkpoint.runId,
    checkpoint: reconciled.checkpoint,
    remainingBatches,
    needsValidationOnly,
    alreadyCompleted,
    reconciledFromDisk: reconciled.reconciledFromDisk,
    userModifiedFiles: reconciled.userModifiedFiles,
    nextAction,
    budgetRecalculated,
    recalculatedBudget,
    pendingTokenBatches,
  };
}

export interface RetryTarget {
  batchId?: string;
  changeId?: string;
  artifactType?: string;
  forceRetry?: boolean;
  maxRetries?: number;
}

export interface RetryItem {
  batchId: string;
  changeId: string;
  artifactType: string;
  outputPath: string;
  retryCount: number;
  lastError?: string;
  stagedPayload?: StagedArtifactPayload;
}

export interface RetryPlan {
  runId: string;
  retryItems: RetryItem[];
  exhaustedItems: Array<{ changeId: string; artifactType: string; retryCount: number; maxRetries: number; lastError?: string }>;
  permanentlyInvalidItems: Array<{ changeId: string; artifactType: string; reason: string }>;
  checkpoint: ProposeAllCheckpoint;
}

/**
 * Builds a targeted retry plan for failed artifacts, changes, or batches
 * while preserving all successful artifacts and enforcing `maxRetries`.
 */
export async function buildRetryPlan(
  projectRoot: string,
  options: { runId?: string } & RetryTarget = {}
): Promise<RetryPlan> {
  const resolvedRoot = path.resolve(projectRoot);
  const loaded = await loadCheckpoint(resolvedRoot, options.runId);
  const maxRetries = options.maxRetries ?? loaded.maxRetries;

  const retryItems: RetryItem[] = [];
  const exhaustedItems: RetryPlan['exhaustedItems'] = [];
  const permanentlyInvalidItems: RetryPlan['permanentlyInvalidItems'] = [];

  const updated = await updateCheckpointLocked(resolvedRoot, loaded.runId, async (cp) => {
    if (cp.status === 'failed' || cp.status === 'interrupted') {
      assertValidRunTransition(cp.status, 'in_progress');
      cp.status = 'in_progress';
    }

    for (const batch of cp.batches) {
      if (options.batchId && batch.batchId !== options.batchId) {
        continue;
      }

      let batchHasRetryable = false;
      for (const changeId of batch.changeIds) {
        if (options.changeId && changeId !== options.changeId) {
          continue;
        }
        const changeState = cp.changes[changeId];
        if (!changeState) continue;

        const nameCheck = validateChangeName(changeId);
        if (!nameCheck.valid) {
          permanentlyInvalidItems.push({
            changeId,
            artifactType: '*',
            reason: nameCheck.error ?? `Invalid change name '${changeId}'`,
          });
          continue;
        }

        for (const [artifactType, art] of Object.entries(changeState.artifacts)) {
          if (options.artifactType && artifactType !== options.artifactType) {
            continue;
          }
          if (art.status !== 'failed') {
            continue;
          }

          if (!options.forceRetry && art.retryCount >= maxRetries) {
            exhaustedItems.push({
              changeId,
              artifactType,
              retryCount: art.retryCount,
              maxRetries,
              lastError: art.lastError,
            });
            continue;
          }

          let stagedPayload: StagedArtifactPayload | undefined;
          if (art.stagedFile) {
            try {
              stagedPayload = await readStagedArtifactContent(resolvedRoot, cp.runId, art.stagedFile);
            } catch {
              stagedPayload = undefined;
            }
          }

          art.retryCount += 1;
          art.status = stagedPayload ? 'generated' : 'pending';
          art.updatedAt = new Date().toISOString();
          changeState.retryCount = Math.max(changeState.retryCount, art.retryCount);
          changeState.status = 'pending';
          batchHasRetryable = true;

          retryItems.push({
            batchId: batch.batchId,
            changeId,
            artifactType,
            outputPath: art.outputPath,
            retryCount: art.retryCount,
            lastError: art.lastError,
            stagedPayload,
          });
        }
      }

      if (batchHasRetryable && batch.status === 'failed') {
        assertValidBatchTransition(batch.status, 'pending');
        batch.retryCount += 1;
        batch.status = 'pending';
      }
    }
  });

  return {
    runId: updated.runId,
    retryItems,
    exhaustedItems,
    permanentlyInvalidItems,
    checkpoint: updated,
  };
}

export interface ExecutionStatusReport {
  runId: string;
  status: ProposeAllCheckpoint['status'];
  schemaName: string;
  totalSpecs: number;
  batchSize: number;
  totalBatches: number;
  completedBatches: number;
  pendingBatches: number;
  failedBatches: number;
  completedSpecs: number;
  pendingSpecs: number;
  failedSpecs: number;
  lastSuccessfulBatchId?: string;
  nextAction: string;
}

export function buildExecutionStatusReport(checkpoint: ProposeAllCheckpoint): ExecutionStatusReport {
  const completedBatches = checkpoint.batches.filter((b) => b.status === 'completed').length;
  const failedBatches = checkpoint.batches.filter((b) => b.status === 'failed').length;
  const pendingBatches = checkpoint.batches.length - completedBatches - failedBatches;

  const changeList = Object.values(checkpoint.changes);
  const completedSpecs = changeList.filter((c) => c.status === 'completed').length;
  const failedSpecs = changeList.filter((c) => c.status === 'failed').length;
  const pendingSpecs = changeList.length - completedSpecs - failedSpecs;

  let nextAction = 'All batches completed and validated.';
  if (checkpoint.status !== 'completed') {
    const firstFailed = checkpoint.batches.find((b) => b.status === 'failed');
    const firstPending = checkpoint.batches.find((b) => b.status !== 'completed');
    if (firstFailed) {
      nextAction = `Retry failed artifacts in ${firstFailed.batchId}.`;
    } else if (firstPending) {
      nextAction = `Resume from ${firstPending.batchId}.`;
    } else {
      nextAction = 'Run validation to complete the run.';
    }
  }

  return {
    runId: checkpoint.runId,
    status: checkpoint.status,
    schemaName: checkpoint.schemaName,
    totalSpecs: checkpoint.totalSpecs,
    batchSize: checkpoint.batchSize,
    totalBatches: checkpoint.totalBatches,
    completedBatches,
    pendingBatches,
    failedBatches,
    completedSpecs,
    pendingSpecs,
    failedSpecs,
    lastSuccessfulBatchId: checkpoint.lastSuccessfulBatchId,
    nextAction,
  };
}

export function formatExecutionStatus(checkpoint: ProposeAllCheckpoint): string {
  const report = buildExecutionStatusReport(checkpoint);
  return [
    'PROPOSE ALL EXECUTION STATUS',
    '',
    `Run ID: ${report.runId}`,
    `Status: ${report.status}`,
    `Schema: ${report.schemaName}`,
    '',
    `Total specifications: ${report.totalSpecs}`,
    `Batch size: ${report.batchSize}`,
    `Total batches: ${report.totalBatches}`,
    '',
    `Completed batches: ${report.completedBatches}`,
    `Pending batches: ${report.pendingBatches}`,
    `Failed batches: ${report.failedBatches}`,
    '',
    'Specifications:',
    `- ${report.completedSpecs} completed`,
    `- ${report.pendingSpecs} pending`,
    `- ${report.failedSpecs} failed`,
    '',
    `Last successful checkpoint: ${report.lastSuccessfulBatchId ?? 'None'}`,
    `Next action: ${report.nextAction}`,
  ].join('\n');
}

