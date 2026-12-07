/**
 * Checkpoint Store, State Machine, Concurrency Locking, and Staging
 *
 * Persists versioned `propose-all` run checkpoints under `openspec/.propose-all/`
 * using atomic writes and file locks from `src/core/file-state.ts`.
 */

import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import {
  acquireFileLock,
  makeLockErrorFactory,
  releaseFileLock,
  writeFileAtomically,
} from '../file-state.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import { validateChangeName } from '../../utils/change-utils.js';
import {
  CHECKPOINT_SCHEMA_VERSION,
  DEFAULT_PROPOSE_ALL_MAX_RETRIES,
  type ArtifactStatus,
  type BatchStatus,
  type PreparationResult,
  type ProposeAllBatchCheckpoint,
  type ProposeAllChangeCheckpoint,
  type ProposeAllCheckpoint,
  type RunStatus,
} from './types.js';

export const PROPOSE_ALL_STATE_DIR = '.propose-all';
export const ACTIVE_RUN_FILENAME = 'active-run.json';
export const CHECKPOINT_FILENAME = 'checkpoint.json';
export const STAGING_DIRNAME = 'staging';

const VALID_RUN_TRANSITIONS: Record<RunStatus, ReadonlySet<RunStatus>> = {
  pending: new Set(['pending', 'in_progress', 'interrupted', 'failed']),
  in_progress: new Set(['in_progress', 'interrupted', 'failed', 'completed']),
  interrupted: new Set(['interrupted', 'in_progress', 'failed', 'completed']),
  failed: new Set(['failed', 'in_progress', 'interrupted']),
  completed: new Set(['completed']),
};

const VALID_BATCH_TRANSITIONS: Record<BatchStatus, ReadonlySet<BatchStatus>> = {
  pending: new Set(['pending', 'in_progress', 'completed', 'failed']),
  in_progress: new Set(['in_progress', 'completed', 'failed']),
  failed: new Set(['failed', 'pending', 'in_progress', 'completed']),
  completed: new Set(['completed']),
};

const VALID_ARTIFACT_TRANSITIONS: Record<ArtifactStatus, ReadonlySet<ArtifactStatus>> = {
  pending: new Set(['pending', 'generated', 'written', 'failed']),
  generated: new Set(['generated', 'written', 'failed']),
  written: new Set(['written', 'validated', 'failed']),
  failed: new Set(['failed', 'pending', 'generated', 'written']),
  validated: new Set(['validated']),
};

export function assertValidRunTransition(from: RunStatus, to: RunStatus): void {
  if (!VALID_RUN_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid run state transition: '${from}' -> '${to}'.`);
  }
}

export function assertValidBatchTransition(from: BatchStatus, to: BatchStatus): void {
  if (!VALID_BATCH_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid batch state transition: '${from}' -> '${to}'.`);
  }
}

export function assertValidArtifactTransition(from: ArtifactStatus, to: ArtifactStatus): void {
  if (!VALID_ARTIFACT_TRANSITIONS[from].has(to)) {
    throw new Error(`Invalid artifact state transition: '${from}' -> '${to}'.`);
  }
}

export class CheckpointError extends Error {
  constructor(
    message: string,
    public readonly code:
      | 'checkpoint_not_found'
      | 'checkpoint_corrupted'
      | 'checkpoint_mismatch'
      | 'invalid_run_id'
      | 'lock_timeout'
  ) {
    super(message);
    this.name = 'CheckpointError';
  }
}

export function computeContentHash(content: string): string {
  return crypto.createHash('sha256').update(content, 'utf8').digest('hex');
}

export function validateRunId(runId: string): void {
  if (!/^[a-zA-Z0-9][a-zA-Z0-9_-]{1,80}$/.test(runId)) {
    throw new CheckpointError(
      `Invalid run ID '${runId}'. Run IDs must be alphanumeric with '-' or '_'.`,
      'invalid_run_id'
    );
  }
}

export function generateRunId(): string {
  const now = new Date();
  const stamp = now.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  const rand = crypto.randomBytes(3).toString('hex');
  return `run-${stamp}-${rand}`;
}

export function getProposeAllStateDir(projectRoot: string): string {
  return path.join(path.resolve(projectRoot), 'workflows', PROPOSE_ALL_STATE_DIR);
}

export function getRunsDir(projectRoot: string): string {
  return path.join(getProposeAllStateDir(projectRoot), 'runs');
}

export function getRunDir(projectRoot: string, runId: string): string {
  validateRunId(runId);
  const runsDir = getRunsDir(projectRoot);
  const runDir = path.join(runsDir, runId);
  FileSystemUtils.assertPathWithin(runsDir, runDir);
  return runDir;
}

export function getCheckpointPath(projectRoot: string, runId: string): string {
  const runDir = getRunDir(projectRoot, runId);
  return path.join(runDir, CHECKPOINT_FILENAME);
}

export function getStagingDir(projectRoot: string, runId: string): string {
  const runDir = getRunDir(projectRoot, runId);
  return path.join(runDir, STAGING_DIRNAME);
}

export function getActiveRunPointerPath(projectRoot: string): string {
  return path.join(getProposeAllStateDir(projectRoot), ACTIVE_RUN_FILENAME);
}

const checkpointLockError = makeLockErrorFactory({
  createSubject: 'the propose-all checkpoint lock file',
  busyMessage: 'Timed out waiting for propose-all checkpoint lock; another process may be updating this run.',
  code: 'propose_all_checkpoint_locked',
  target: 'propose-all.checkpoint',
});

/**
 * Validates parsed checkpoint JSON structure and schema version.
 */
export function validateCheckpointStructure(raw: unknown): ProposeAllCheckpoint {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new CheckpointError('Checkpoint file is not a JSON object.', 'checkpoint_corrupted');
  }
  const obj = raw as Record<string, unknown>;
  if (obj.version !== CHECKPOINT_SCHEMA_VERSION) {
    throw new CheckpointError(
      `Unsupported checkpoint version: ${String(obj.version)} (expected ${CHECKPOINT_SCHEMA_VERSION}).`,
      'checkpoint_corrupted'
    );
  }
  if (
    typeof obj.runId !== 'string' ||
    typeof obj.projectRoot !== 'string' ||
    typeof obj.projectIdentity !== 'string' ||
    typeof obj.schemaName !== 'string' ||
    typeof obj.batchSize !== 'number' ||
    !Array.isArray(obj.changeIds) ||
    !Array.isArray(obj.batches) ||
    !obj.changes ||
    typeof obj.changes !== 'object'
  ) {
    throw new CheckpointError(
      'Checkpoint file is missing required fields or has invalid types.',
      'checkpoint_corrupted'
    );
  }
  validateRunId(obj.runId);
  return obj as unknown as ProposeAllCheckpoint;
}

/**
 * Creates and persists an initial checkpoint for a prepared `propose-all` run.
 */
export async function createRunCheckpoint(
  preparation: PreparationResult,
  options: { runId?: string; maxRetries?: number } = {}
): Promise<ProposeAllCheckpoint> {
  const runId = options.runId ?? generateRunId();
  validateRunId(runId);

  const maxRetries = options.maxRetries ?? DEFAULT_PROPOSE_ALL_MAX_RETRIES;
  if (!Number.isInteger(maxRetries) || maxRetries < 0) {
    throw new Error(`Invalid maxRetries '${String(maxRetries)}'. Expected a non-negative integer.`);
  }

  const now = new Date().toISOString();
  const projectRoot = path.resolve(preparation.projectRoot);

  const batches: ProposeAllBatchCheckpoint[] = preparation.batches.map((b) => ({
    batchId: b.batchId,
    batchIndex: b.batchIndex,
    changeIds: [...b.changeIds],
    status: 'pending',
    retryCount: 0,
  }));

  const changes: Record<string, ProposeAllChangeCheckpoint> = {};
  for (const [changeId, ctx] of Object.entries(preparation.preparedChanges)) {
    const artifacts: ProposeAllChangeCheckpoint['artifacts'] = {};
    for (const artifactId of preparation.instructionPack.buildOrder) {
      const def = preparation.instructionPack.artifacts[artifactId];
      if (!def) continue;
      const status: ArtifactStatus = ctx.status[artifactId] === 'done' ? 'written' : 'pending';
      artifacts[artifactId] = {
        artifactType: artifactId,
        outputPath: ctx.artifactPaths[artifactId] ?? path.join(ctx.changeDir, def.outputPathPattern),
        status,
        retryCount: 0,
        updatedAt: now,
      };
    }
    changes[changeId] = {
      changeId,
      status: 'pending',
      retryCount: 0,
      artifacts,
    };
  }

  const checkpoint: ProposeAllCheckpoint = {
    version: CHECKPOINT_SCHEMA_VERSION,
    runId,
    projectIdentity: projectRoot,
    projectRoot,
    schemaName: preparation.schemaName,
    batchSize: preparation.config.batchSize,
    maxRetries,
    totalSpecs: Object.keys(preparation.preparedChanges).length,
    totalBatches: batches.length,
    changeIds: Object.keys(preparation.preparedChanges),
    status: 'pending',
    createdAt: now,
    updatedAt: now,
    batches,
    changes,
  };

  const checkpointPath = getCheckpointPath(projectRoot, runId);
  await writeFileAtomically(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
  await writeFileAtomically(
    getActiveRunPointerPath(projectRoot),
    JSON.stringify({ runId, updatedAt: now }, null, 2) + '\n'
  );

  return checkpoint;
}

/**
 * Resolves the active run ID from `active-run.json` if no explicit `runId` was given.
 */
export async function resolveActiveRunId(projectRoot: string): Promise<string | undefined> {
  const pointerPath = getActiveRunPointerPath(projectRoot);
  try {
    const raw = await fs.readFile(pointerPath, 'utf8');
    const parsed = JSON.parse(raw) as { runId?: unknown };
    if (typeof parsed.runId === 'string') {
      validateRunId(parsed.runId);
      return parsed.runId;
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return undefined;
    }
    throw new CheckpointError(
      `Corrupted active-run pointer at ${pointerPath}: ${(error as Error).message}`,
      'checkpoint_corrupted'
    );
  }
  return undefined;
}

/**
 * Loads and validates a checkpoint from disk without modifying it.
 */
export async function loadCheckpoint(
  projectRoot: string,
  runId?: string
): Promise<ProposeAllCheckpoint> {
  const resolvedRoot = path.resolve(projectRoot);
  const targetRunId = runId ?? (await resolveActiveRunId(resolvedRoot));
  if (!targetRunId) {
    throw new CheckpointError('No active propose-all run found for this project.', 'checkpoint_not_found');
  }

  const checkpointPath = getCheckpointPath(resolvedRoot, targetRunId);
  let rawContent: string;
  try {
    rawContent = await fs.readFile(checkpointPath, 'utf8');
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      throw new CheckpointError(
        `Checkpoint not found for run '${targetRunId}' at ${checkpointPath}.`,
        'checkpoint_not_found'
      );
    }
    throw new CheckpointError(
      `Failed to read checkpoint at ${checkpointPath}: ${(error as Error).message}`,
      'checkpoint_corrupted'
    );
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawContent);
  } catch (error) {
    throw new CheckpointError(
      `Checkpoint file at ${checkpointPath} contains invalid JSON: ${(error as Error).message}`,
      'checkpoint_corrupted'
    );
  }

  return validateCheckpointStructure(parsed);
}

/**
 * Lists all run IDs stored in `workflows/.propose-all/runs/`.
 */
export async function listRunIds(projectRoot: string): Promise<string[]> {
  const runsDir = getRunsDir(projectRoot);
  try {
    const entries = await fs.readdir(runsDir, { withFileTypes: true });
    return entries
      .filter((e) => e.isDirectory())
      .map((e) => e.name)
      .sort();
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return [];
    }
    throw error;
  }
}

/**
 * Executes `mutator` under an exclusive file lock on the run's checkpoint,
 * then atomically writes the updated checkpoint to disk.
 */
export async function updateCheckpointLocked(
  projectRoot: string,
  runId: string,
  mutator: (checkpoint: ProposeAllCheckpoint) => void | Promise<void>
): Promise<ProposeAllCheckpoint> {
  const resolvedRoot = path.resolve(projectRoot);
  const checkpointPath = getCheckpointPath(resolvedRoot, runId);
  const lockPath = `${checkpointPath}.lock`;

  const lock = await acquireFileLock({
    lockPath,
    errorFor: checkpointLockError,
  });

  try {
    const checkpoint = await loadCheckpoint(resolvedRoot, runId);
    await mutator(checkpoint);
    checkpoint.updatedAt = new Date().toISOString();
    await writeFileAtomically(checkpointPath, JSON.stringify(checkpoint, null, 2) + '\n');
    return checkpoint;
  } finally {
    await releaseFileLock(lock, lockPath);
  }
}

export interface StagedArtifactPayload {
  changeId: string;
  artifactType: string;
  outputPath: string;
  content: string;
  contentHash: string;
  stagedAt: string;
}

/**
 * Stages a generated artifact's content in the run-specific staging directory
 * so failed/interrupted writes can retry without regenerating content.
 */
export async function stageArtifactContent(
  projectRoot: string,
  runId: string,
  changeId: string,
  artifactType: string,
  outputPath: string,
  content: string
): Promise<{ stagedFile: string; contentHash: string }> {
  const nameCheck = validateChangeName(changeId);
  if (!nameCheck.valid) {
    throw new Error(nameCheck.error ?? `Invalid changeId '${changeId}'`);
  }
  const safeArtifactType = artifactType.replace(/[^a-zA-Z0-9_-]/g, '_');
  const stagingDir = getStagingDir(projectRoot, runId);
  const changeStageDir = path.join(stagingDir, changeId);
  FileSystemUtils.assertPathWithin(stagingDir, changeStageDir);

  const stagedFileName = `${safeArtifactType}-${computeContentHash(outputPath).slice(0, 12)}.json`;
  const stagedFile = path.join(changeStageDir, stagedFileName);
  FileSystemUtils.assertPathWithin(stagingDir, stagedFile);

  const contentHash = computeContentHash(content);
  const payload: StagedArtifactPayload = {
    changeId,
    artifactType,
    outputPath,
    content,
    contentHash,
    stagedAt: new Date().toISOString(),
  };

  await writeFileAtomically(stagedFile, JSON.stringify(payload, null, 2) + '\n');
  return {
    stagedFile: path.relative(getRunDir(projectRoot, runId), stagedFile).replace(/\\/g, '/'),
    contentHash,
  };
}

/**
 * Reads and validates a staged artifact payload.
 */
export async function readStagedArtifactContent(
  projectRoot: string,
  runId: string,
  stagedRelativePath: string
): Promise<StagedArtifactPayload> {
  const runDir = getRunDir(projectRoot, runId);
  const stagingDir = getStagingDir(projectRoot, runId);
  const fullPath = path.resolve(runDir, stagedRelativePath);
  FileSystemUtils.assertPathWithin(stagingDir, fullPath);

  const raw = await fs.readFile(fullPath, 'utf8');
  const parsed = JSON.parse(raw) as Partial<StagedArtifactPayload>;
  if (
    !parsed ||
    typeof parsed.changeId !== 'string' ||
    typeof parsed.artifactType !== 'string' ||
    typeof parsed.outputPath !== 'string' ||
    typeof parsed.content !== 'string' ||
    typeof parsed.contentHash !== 'string'
  ) {
    throw new CheckpointError(
      `Corrupted staging file at ${fullPath}.`,
      'checkpoint_corrupted'
    );
  }
  if (computeContentHash(parsed.content) !== parsed.contentHash) {
    throw new CheckpointError(
      `Staging file checksum mismatch at ${fullPath}.`,
      'checkpoint_corrupted'
    );
  }
  return parsed as StagedArtifactPayload;
}

/**
 * Cleans up staged artifact payloads for a completed run.
 */
export async function cleanupRunStaging(projectRoot: string, runId: string): Promise<void> {
  const stagingDir = getStagingDir(projectRoot, runId);
  await fs.rm(stagingDir, { recursive: true, force: true });
}

/**
 * Explicitly resets (deletes) a run's checkpoint and staging data without
 * touching any generated OpenSpec changes under `openspec/changes/`.
 */
export async function resetRunCheckpoint(
  projectRoot: string,
  runId?: string,
  options: { forceUnlock?: boolean } = {}
): Promise<{ removedRunId?: string }> {
  const resolvedRoot = path.resolve(projectRoot);
  const targetRunId = runId ?? (await resolveActiveRunId(resolvedRoot));
  if (!targetRunId) {
    return {};
  }

  const runDir = getRunDir(resolvedRoot, targetRunId);
  const lockPath = `${getCheckpointPath(resolvedRoot, targetRunId)}.lock`;

  if (!options.forceUnlock) {
    const lock = await acquireFileLock({
      lockPath,
      errorFor: checkpointLockError,
    });
    await releaseFileLock(lock, lockPath);
  }

  await fs.rm(runDir, { recursive: true, force: true });

  const pointerPath = getActiveRunPointerPath(resolvedRoot);
  try {
    const active = await resolveActiveRunId(resolvedRoot);
    if (active === targetRunId) {
      await fs.rm(pointerPath, { force: true });
    }
  } catch {
    await fs.rm(pointerPath, { force: true }).catch(() => undefined);
  }

  return { removedRunId: targetRunId };
}

