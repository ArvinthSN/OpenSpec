import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  CheckpointError,
  assertValidArtifactTransition,
  assertValidBatchTransition,
  assertValidRunTransition,
  buildExecutionStatusReport,
  buildResumePlan,
  buildRetryPlan,
  createRunCheckpoint,
  formatExecutionStatus,
  getCheckpointPath,
  listRunIds,
  loadCheckpoint,
  prepareAllChanges,
  proposeAll,
  readStagedArtifactContent,
  resetRunCheckpoint,
  stageArtifactContent,
  updateCheckpointLocked,
  validateRunId,
} from '../../src/core/propose-all/index.js';
import {
  proposeAllPrepareCommand,
  proposeAllResetCommand,
  proposeAllResumeCommand,
  proposeAllRetryCommand,
  proposeAllStatusCommand,
  proposeAllValidateCommand,
  proposeAllWriteCommand,
} from '../../src/commands/propose-all.js';

function validSpecMarkdown(capability: string): string {
  return `## ADDED Requirements

### Requirement: ${capability} capability
The system SHALL support ${capability} operations.

#### Scenario: Basic ${capability} flow
- **WHEN** a user triggers ${capability}
- **THEN** the system completes ${capability} successfully
`;
}

function makeBatchArtifacts(
  changeIds: readonly string[],
  preparedChanges: Awaited<ReturnType<typeof prepareAllChanges>>['preparedChanges']
) {
  return changeIds.flatMap((changeId) => {
    const ctx = preparedChanges[changeId];
    return [
      {
        changeId,
        artifactType: 'proposal',
        outputPath: ctx.artifactPaths.proposal,
        content: `# Proposal: ${changeId}\n\n## Why\nRequired.\n`,
      },
      {
        changeId,
        artifactType: 'specs',
        outputPath: path.join(ctx.changeDir, 'specs', changeId, 'spec.md'),
        content: validSpecMarkdown(changeId),
      },
      {
        changeId,
        artifactType: 'design',
        outputPath: ctx.artifactPaths.design,
        content: `# Design: ${changeId}\n\nArchitecture.\n`,
      },
      {
        changeId,
        artifactType: 'tasks',
        outputPath: ctx.artifactPaths.tasks,
        content: `# Tasks: ${changeId}\n\n- [ ] 1.1 Implement ${changeId}\n`,
      },
    ];
  });
}

describe('propose-all Phase 2 checkpointing, resume, and retry', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-propose-all-p2-'));
    await fs.mkdir(path.join(tempDir, 'openspec', 'changes', 'archive'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'openspec', 'specs'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'openspec', 'config.yaml'),
      'schema: spec-driven\ncontext: "Phase 2 test"\n',
      'utf8'
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe('Checkpoint persistence & state machine', () => {
    it('creates, loads, updates atomically, and supports multiple independent runs', async () => {
      const prep1 = await prepareAllChanges(['alpha', 'beta'], { projectRoot: tempDir });
      const cp1 = await createRunCheckpoint(prep1, { runId: 'run-one' });
      expect(cp1.version).toBe(1);
      expect(cp1.status).toBe('pending');
      expect(cp1.totalSpecs).toBe(2);

      const prep2 = await prepareAllChanges(['gamma'], { projectRoot: tempDir });
      const cp2 = await createRunCheckpoint(prep2, { runId: 'run-two' });
      expect(cp2.runId).toBe('run-two');

      const runs = await listRunIds(tempDir);
      expect(runs).toEqual(['run-one', 'run-two']);

      const updated = await updateCheckpointLocked(tempDir, 'run-one', (cp) => {
        assertValidRunTransition(cp.status, 'in_progress');
        cp.status = 'in_progress';
      });
      expect(updated.status).toBe('in_progress');
      expect((await loadCheckpoint(tempDir, 'run-one')).status).toBe('in_progress');
    });

    it('enforces valid state transitions and rejects invalid ones', () => {
      expect(() => assertValidRunTransition('completed', 'pending')).toThrow(/Invalid run state/);
      expect(() => assertValidBatchTransition('completed', 'failed')).toThrow(/Invalid batch state/);
      expect(() => assertValidArtifactTransition('validated', 'pending')).toThrow(
        /Invalid artifact state/
      );
    });

    it('rejects corrupted, version-mismatched, and traversal runIds without overwriting', async () => {
      expect(() => validateRunId('../escape')).toThrow(CheckpointError);

      const prep = await prepareAllChanges(['bad-cp'], { projectRoot: tempDir });
      await createRunCheckpoint(prep, { runId: 'run-corrupt' });
      const cpPath = getCheckpointPath(tempDir, 'run-corrupt');
      await fs.writeFile(cpPath, '{ invalid json', 'utf8');

      await expect(loadCheckpoint(tempDir, 'run-corrupt')).rejects.toThrow(/invalid JSON/);
      // Corrupted file is preserved for inspection, not overwritten
      expect(await fs.readFile(cpPath, 'utf8')).toBe('{ invalid json');

      await fs.writeFile(cpPath, JSON.stringify({ version: 99, runId: 'run-corrupt' }), 'utf8');
      await expect(loadCheckpoint(tempDir, 'run-corrupt')).rejects.toThrow(
        /Unsupported checkpoint version/
      );
    });
  });

  describe('Resume & filesystem reconciliation', () => {
    it('resumes a 10-spec run after 2 completed batches without regenerating first 6 specs', async () => {
      const changeIds = Array.from({ length: 10 }, (_, i) => `spec-${i + 1}`);
      const generatedOrder: string[] = [];

      // First run: fail on batch 3 to simulate interruption after 2 completed batches
      const firstRun = await proposeAll({
        projectRoot: tempDir,
        changeIds,
        batchSize: 3,
        checkpointing: { enabled: true, runId: 'run-interrupt-10' },
        generateBatch: async ({ batch, preparedChanges }) => {
          if (batch.batchIndex >= 3) {
            throw new Error('Simulated interruption before batch 3');
          }
          generatedOrder.push(...batch.changeIds);
          return {
            batchId: batch.batchId,
            artifacts: makeBatchArtifacts(batch.changeIds, preparedChanges),
          };
        },
      });

      expect(firstRun.checkpoint?.lastSuccessfulBatchId).toBe('batch-2');
      expect(generatedOrder).toEqual(['spec-1', 'spec-2', 'spec-3', 'spec-4', 'spec-5', 'spec-6']);

      // Resume: only batch-3 and batch-4 should be generated
      const resumedOrder: string[] = [];
      const resumed = await proposeAll({
        projectRoot: tempDir,
        changeIds,
        batchSize: 3,
        checkpointing: { enabled: true, runId: 'run-interrupt-10', resume: true },
        generateBatch: async ({ batch, preparedChanges }) => {
          resumedOrder.push(...batch.changeIds);
          return {
            batchId: batch.batchId,
            artifacts: makeBatchArtifacts(batch.changeIds, preparedChanges),
          };
        },
      });

      expect(resumedOrder).toEqual(['spec-7', 'spec-8', 'spec-9', 'spec-10']);
      expect(resumed.checkpoint?.status).toBe('completed');
      expect(resumed.validatedChangeIds).toHaveLength(10);
    }, 30000);

    it('reconciles files written to disk before checkpoint update (Scenario C) & handles validation-only resume (Scenario D)', async () => {
      const prep = await prepareAllChanges(['reconcile-a'], { projectRoot: tempDir });
      const cp = await createRunCheckpoint(prep, { runId: 'run-sc-c' });
      const ctx = prep.preparedChanges['reconcile-a'];
      const artifacts = makeBatchArtifacts(['reconcile-a'], prep.preparedChanges);

      // Write files and record hashes on checkpoint, but leave status as 'generated' (pre-update crash)
      await updateCheckpointLocked(tempDir, cp.runId, async (c) => {
        for (const art of artifacts) {
          await fs.mkdir(path.dirname(art.outputPath), { recursive: true });
          await fs.writeFile(art.outputPath, art.content, 'utf8');
          const entry = c.changes['reconcile-a'].artifacts[art.artifactType];
          entry.status = 'generated';
          entry.outputPath = art.outputPath;
          const staged = await stageArtifactContent(
            tempDir,
            cp.runId,
            'reconcile-a',
            art.artifactType,
            art.outputPath,
            art.content
          );
          entry.contentHash = staged.contentHash;
          entry.stagedFile = staged.stagedFile;
        }
      });

      const plan = await buildResumePlan(tempDir, { runId: 'run-sc-c', expectedSchema: 'spec-driven' });
      expect(plan.reconciledFromDisk).toHaveLength(4);
      expect(plan.remainingBatches).toEqual([]);
      expect(plan.needsValidationOnly).toBe(true);

      // Repeated resume call is idempotent
      const plan2 = await buildResumePlan(tempDir, { runId: 'run-sc-c', expectedSchema: 'spec-driven' });
      expect(plan2.remainingBatches).toEqual([]);
      expect(plan2.needsValidationOnly).toBe(true);
      expect(ctx.changeId).toBe('reconcile-a');
    });

    it('rejects resume against another project, incompatible schema, or changed spec list', async () => {
      const prep = await prepareAllChanges(['mismatch-a'], { projectRoot: tempDir });
      await createRunCheckpoint(prep, { runId: 'run-mismatch' });

      await expect(
        buildResumePlan(tempDir, { runId: 'run-mismatch', expectedSchema: 'other-schema' })
      ).rejects.toThrow(/incompatible with active schema/);

      await expect(
        buildResumePlan(tempDir, {
          runId: 'run-mismatch',
          expectedSchema: 'spec-driven',
          expectedChangeIds: ['mismatch-a', 'extra-b'],
        })
      ).rejects.toThrow(/different specifications/);

      // Tamper projectIdentity to simulate checkpoint copied from another project
      await updateCheckpointLocked(tempDir, 'run-mismatch', (cp) => {
        cp.projectIdentity = '/some/other/project';
      });
      await expect(buildResumePlan(tempDir, { runId: 'run-mismatch' })).rejects.toThrow(
        /belongs to a different project/
      );
    });

    it('detects user-modified files on disk during reconciliation', async () => {
      const prep = await prepareAllChanges(['user-edit'], { projectRoot: tempDir });
      const cp = await createRunCheckpoint(prep, { runId: 'run-user-edit' });
      const ctx = prep.preparedChanges['user-edit'];
      await fs.writeFile(ctx.artifactPaths.proposal, '# User custom proposal', 'utf8');

      await updateCheckpointLocked(tempDir, cp.runId, (c) => {
        c.changes['user-edit'].artifacts.proposal.status = 'written';
        c.changes['user-edit'].artifacts.proposal.contentHash = 'different-original-hash';
      });

      const plan = await buildResumePlan(tempDir, { runId: 'run-user-edit' });
      expect(plan.userModifiedFiles).toHaveLength(1);
      expect(plan.userModifiedFiles[0].artifactType).toBe('proposal');
    });
  });

  describe('Targeted retry, staging, locking, and CLI integration', () => {
    it('supports targeted artifact retry, enforces maxRetries, and preserves successful artifacts', async () => {
      const prep = await prepareAllChanges(['retry-a', 'retry-b'], {
        projectRoot: tempDir,
        batchSize: 3,
      });
      const cp = await createRunCheckpoint(prep, { runId: 'run-retry', maxRetries: 2 });

      // Stage content for retry-a/proposal and mark it failed
      const staged = await stageArtifactContent(
        tempDir,
        cp.runId,
        'retry-a',
        'proposal',
        prep.preparedChanges['retry-a'].artifactPaths.proposal,
        '# Staged proposal content\n'
      );

      await updateCheckpointLocked(tempDir, cp.runId, (c) => {
        c.status = 'failed';
        c.batches[0].status = 'failed';
        c.changes['retry-b'].status = 'completed';
        for (const art of Object.values(c.changes['retry-b'].artifacts)) {
          art.status = 'written';
        }
        const target = c.changes['retry-a'].artifacts.proposal;
        target.status = 'failed';
        target.lastError = 'Disk busy';
        target.stagedFile = staged.stagedFile;
        target.contentHash = staged.contentHash;
      });

      // Attempt 1
      const retry1 = await buildRetryPlan(tempDir, {
        runId: 'run-retry',
        changeId: 'retry-a',
        artifactType: 'proposal',
      });
      expect(retry1.retryItems).toHaveLength(1);
      expect(retry1.retryItems[0].retryCount).toBe(1);
      expect(retry1.retryItems[0].stagedPayload?.content).toBe('# Staged proposal content\n');
      expect(retry1.checkpoint.changes['retry-b'].status).toBe('completed');

      // Mark failed again -> Attempt 2
      await updateCheckpointLocked(tempDir, cp.runId, (c) => {
        c.changes['retry-a'].artifacts.proposal.status = 'failed';
      });
      const retry2 = await buildRetryPlan(tempDir, { runId: 'run-retry' });
      expect(retry2.retryItems).toHaveLength(1);
      expect(retry2.retryItems[0].retryCount).toBe(2);

      // Mark failed again -> Exhausted (maxRetries = 2)
      await updateCheckpointLocked(tempDir, cp.runId, (c) => {
        c.changes['retry-a'].artifacts.proposal.status = 'failed';
      });
      const retry3 = await buildRetryPlan(tempDir, { runId: 'run-retry' });
      expect(retry3.retryItems).toHaveLength(0);
      expect(retry3.exhaustedItems).toHaveLength(1);

      // Explicit forceRetry overrides limit after user fix
      const forced = await buildRetryPlan(tempDir, { runId: 'run-retry', forceRetry: true });
      expect(forced.retryItems).toHaveLength(1);
      expect(forced.retryItems[0].retryCount).toBe(3);
    });

    it('detects corrupted staging files via checksum verification', async () => {
      const prep = await prepareAllChanges(['stage-corrupt'], { projectRoot: tempDir });
      const cp = await createRunCheckpoint(prep, { runId: 'run-stage' });
      const staged = await stageArtifactContent(
        tempDir,
        cp.runId,
        'stage-corrupt',
        'proposal',
        prep.preparedChanges['stage-corrupt'].artifactPaths.proposal,
        '# Original staged content'
      );

      const fullStagedPath = path.join(tempDir, 'workflows', '.propose-all', 'runs', cp.runId, staged.stagedFile);
      const raw = JSON.parse(await fs.readFile(fullStagedPath, 'utf8'));
      raw.content = '# Tampered staged content';
      await fs.writeFile(fullStagedPath, JSON.stringify(raw), 'utf8');

      await expect(readStagedArtifactContent(tempDir, cp.runId, staged.stagedFile)).rejects.toThrow(
        /checksum mismatch/
      );
    });

    it('blocks concurrent updates when lock exists and requires explicit --yes to reset while preserving changes', async () => {
      const prep = await prepareAllChanges(['lock-test'], { projectRoot: tempDir });
      const cp = await createRunCheckpoint(prep, { runId: 'run-lock' });
      const lockPath = `${getCheckpointPath(tempDir, cp.runId)}.lock`;
      await fs.writeFile(lockPath, 'active-other-pid', 'utf8');

      await expect(resetRunCheckpoint(tempDir, cp.runId, { forceUnlock: false })).rejects.toThrow(
        /Timed out waiting for propose-all checkpoint lock/
      );

      // Explicit reset with forceUnlock succeeds and preserves openspec/changes/lock-test
      const res = await resetRunCheckpoint(tempDir, cp.runId, { forceUnlock: true });
      expect(res.removedRunId).toBe('run-lock');
      const changeStat = await fs.stat(path.join(tempDir, 'openspec', 'changes', 'lock-test'));
      expect(changeStat.isDirectory()).toBe(true);
    });

    it('runs full CLI Phase 2 lifecycle (prepare --checkpoint, write --run-id, status, resume, retry, validate --run-id, reset --yes)', async () => {
      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((msg: unknown) => logs.push(String(msg)));

      await proposeAllPrepareCommand({
        changes: 'cli-a,cli-b',
        checkpoint: true,
        runId: 'run-cli-e2e',
        root: tempDir,
        json: true,
      });

      const prepOut = JSON.parse(logs.at(-1)!);
      expect(prepOut.runId).toBe('run-cli-e2e');

      // Status output
      await proposeAllStatusCommand({ runId: 'run-cli-e2e', root: tempDir, json: true });
      const statusOut = JSON.parse(logs.at(-1)!);
      expect(statusOut.totalSpecs).toBe(2);
      expect(statusOut.pendingBatches).toBe(1);

      const cp = await loadCheckpoint(tempDir, 'run-cli-e2e');
      expect(formatExecutionStatus(cp)).toContain('PROPOSE ALL EXECUTION STATUS');
      expect(buildExecutionStatusReport(cp).runId).toBe('run-cli-e2e');

      // Write batch 1 via CLI
      const batchFile = path.join(tempDir, 'cli-batch.json');
      await fs.writeFile(
        batchFile,
        JSON.stringify({
          batchId: 'batch-1',
          artifacts: makeBatchArtifacts(['cli-a', 'cli-b'], prepOut.preparedChanges),
        }),
        'utf8'
      );
      await proposeAllWriteCommand({
        batch: batchFile,
        runId: 'run-cli-e2e',
        root: tempDir,
        json: true,
      });

      // Resume before validation -> Scenario D
      await proposeAllResumeCommand({ runId: 'run-cli-e2e', root: tempDir, json: true });
      const resumeOut = JSON.parse(logs.at(-1)!);
      expect(resumeOut.needsValidationOnly).toBe(true);

      // Validate via CLI -> marks run completed
      await proposeAllValidateCommand({
        changes: 'cli-a,cli-b',
        runId: 'run-cli-e2e',
        root: tempDir,
        json: true,
      });
      const valOut = JSON.parse(logs.at(-1)!);
      expect(valOut.valid).toBe(2);
      expect((await loadCheckpoint(tempDir, 'run-cli-e2e')).status).toBe('completed');

      // Retry command when nothing failed
      await proposeAllRetryCommand({ runId: 'run-cli-e2e', root: tempDir, json: true });
      const retryOut = JSON.parse(logs.at(-1)!);
      expect(retryOut.retryItems).toEqual([]);

      // Reset requires --yes
      await expect(proposeAllResetCommand({ runId: 'run-cli-e2e', root: tempDir })).rejects.toThrow(
        /requires explicit confirmation/
      );
      await proposeAllResetCommand({ runId: 'run-cli-e2e', yes: true, root: tempDir, json: true });
      expect(await listRunIds(tempDir)).toEqual([]);
    });
  });
});

