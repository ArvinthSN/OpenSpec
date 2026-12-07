import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  SchemaInstructionCache,
  buildSchemaInstructionPack,
  createBatches,
  prepareAllChanges,
  writeGeneratedArtifacts,
  validatePreparedChanges,
  proposeAll,
  DEFAULT_PROPOSE_ALL_BATCH_SIZE,
} from '../../src/core/propose-all/index.js';
import { proposeAllWriteCommand } from '../../src/commands/propose-all.js';
import * as instructionLoader from '../../src/core/artifact-graph/instruction-loader.js';

function validSpecMarkdown(capability: string): string {
  return `## ADDED Requirements

### Requirement: ${capability} capability
The system SHALL support ${capability} operations.

#### Scenario: Basic ${capability} flow
- **WHEN** a user triggers ${capability}
- **THEN** the system completes ${capability} successfully
`;
}

describe('propose-all Phase 1 orchestration', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-propose-all-p1-'));
    await fs.mkdir(path.join(tempDir, 'openspec', 'changes', 'archive'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'openspec', 'specs'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'openspec', 'config.yaml'),
      'schema: spec-driven\ncontext: "TypeScript CLI project"\n',
      'utf8'
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe('A. Instruction caching', () => {
    it('loads schema instructions and templates once per execution and reuses across calls', () => {
      const loadTemplateSpy = vi.spyOn(instructionLoader, 'loadTemplate');
      const cache = new SchemaInstructionCache();

      const first = cache.load('spec-driven', tempDir);
      const callsAfterFirst = loadTemplateSpy.mock.calls.length;
      expect(callsAfterFirst).toBe(4); // proposal, specs, design, tasks

      const second = cache.load('spec-driven', tempDir);
      expect(second).toBe(first);
      expect(loadTemplateSpy.mock.calls.length).toBe(callsAfterFirst);
      expect(first.buildOrder).toEqual(['proposal', 'specs', 'design', 'tasks']);
      expect(first.context).toBe('TypeScript CLI project');
    });

    it('keeps change-specific paths separate while sharing schema instruction pack', async () => {
      const cache = new SchemaInstructionCache();
      const prep = await prepareAllChanges(['auth-flow', 'billing-flow'], {
        projectRoot: tempDir,
        instructionCache: cache,
      });

      expect(prep.preparationFailures).toEqual([]);
      expect(prep.preparedChanges['auth-flow'].changeDir).not.toBe(
        prep.preparedChanges['billing-flow'].changeDir
      );
      expect(prep.preparedChanges['auth-flow'].artifactPaths.proposal).toBe(
        path.join(tempDir, 'openspec', 'changes', 'auth-flow', 'proposal.md')
      );
      expect(prep.preparedChanges['billing-flow'].artifactPaths.proposal).toBe(
        path.join(tempDir, 'openspec', 'changes', 'billing-flow', 'proposal.md')
      );
    });

    it('does not reuse cache entries across different schemas or project roots', async () => {
      const cache = new SchemaInstructionCache();
      const customSchemaDir = path.join(tempDir, 'openspec', 'schemas', 'mini-schema');
      await fs.mkdir(path.join(customSchemaDir, 'templates'), { recursive: true });
      await fs.writeFile(
        path.join(customSchemaDir, 'schema.yaml'),
        `name: mini-schema
version: 1
description: Minimal schema
artifacts:
  - id: brief
    generates: brief.md
    description: Brief doc
    template: brief.md
    instruction: Write brief
    requires: []
apply:
  requires: [brief]
`,
        'utf8'
      );
      await fs.writeFile(path.join(customSchemaDir, 'templates', 'brief.md'), '# Brief\n', 'utf8');

      const defaultPack = cache.load('spec-driven', tempDir);
      const miniPack = cache.load('mini-schema', tempDir);

      expect(defaultPack.schemaName).toBe('spec-driven');
      expect(miniPack.schemaName).toBe('mini-schema');
      expect(Object.keys(miniPack.artifacts)).toEqual(['brief']);
      expect(Object.keys(defaultPack.artifacts)).toEqual(['proposal', 'specs', 'design', 'tasks']);
    });

    it('throws clearly when schema cannot be resolved', () => {
      expect(() => buildSchemaInstructionPack('non-existent-schema', tempDir)).toThrow();
    });
  });

  describe('B. Batch generation partitioning', () => {
    it('partitions 12 specifications with default batch size 3 into 4 batches', () => {
      expect(DEFAULT_PROPOSE_ALL_BATCH_SIZE).toBe(3);
      const ids = Array.from({ length: 12 }, (_, i) => `spec-${i + 1}`);
      const batches = createBatches(ids);

      expect(batches).toHaveLength(4);
      expect(batches.map((b) => b.changeIds.length)).toEqual([3, 3, 3, 3]);
      expect(batches.flatMap((b) => b.changeIds)).toEqual(ids);
    });

    it('partitions 10 specifications with batch size 3 into 3, 3, 3, 1', () => {
      const ids = Array.from({ length: 10 }, (_, i) => `spec-${i + 1}`);
      const batches = createBatches(ids, 3);

      expect(batches).toHaveLength(4);
      expect(batches.map((b) => b.changeIds.length)).toEqual([3, 3, 3, 1]);
      expect(batches.flatMap((b) => b.changeIds)).toEqual(ids);
    });

    it('respects custom batch sizes and handles empty lists', () => {
      expect(createBatches([])).toEqual([]);
      const ids = ['a', 'b', 'c', 'd', 'e'];
      const batches = createBatches(ids, 2);
      expect(batches.map((b) => b.changeIds)).toEqual([['a', 'b'], ['c', 'd'], ['e']]);
      expect(() => createBatches(ids, 0)).toThrow(/Invalid batchSize/);
      expect(() => createBatches(ids, -2)).toThrow(/Invalid batchSize/);
    });
  });

  describe('C. TypeScript artifact file writer', () => {
    it('writes artifacts including nested specs directories safely', async () => {
      const prep = await prepareAllChanges(['user-auth'], { projectRoot: tempDir });
      const ctx = prep.preparedChanges['user-auth'];

      const result = await writeGeneratedArtifacts(
        {
          batchId: 'batch-1',
          artifacts: [
            {
              changeId: 'user-auth',
              artifactType: 'proposal',
              outputPath: ctx.artifactPaths.proposal,
              content: '# Proposal\n\nAdd user auth.\n',
            },
            {
              changeId: 'user-auth',
              artifactType: 'specs',
              outputPath: path.join(ctx.changeDir, 'specs', 'user-auth', 'spec.md'),
              content: validSpecMarkdown('user-auth'),
            },
          ],
        },
        {
          preparedChanges: prep.preparedChanges,
          instructionPack: prep.instructionPack,
        }
      );

      expect(result.errors).toEqual([]);
      expect(result.writtenFiles).toHaveLength(2);
      const specContent = await fs.readFile(
        path.join(ctx.changeDir, 'specs', 'user-auth', 'spec.md'),
        'utf8'
      );
      expect(specContent).toContain('The system SHALL support user-auth operations.');
    });

    it('rejects empty content, duplicate paths, path traversal, and cross-change writes', async () => {
      const prep = await prepareAllChanges(['change-a', 'change-b'], { projectRoot: tempDir });
      const ctxA = prep.preparedChanges['change-a'];
      const ctxB = prep.preparedChanges['change-b'];

      const result = await writeGeneratedArtifacts(
        {
          batchId: 'batch-1',
          artifacts: [
            {
              changeId: 'change-a',
              artifactType: 'proposal',
              outputPath: ctxA.artifactPaths.proposal,
              content: '   ', // Empty content
            },
            {
              changeId: 'change-a',
              artifactType: 'design',
              outputPath: path.join(ctxA.changeDir, '..', '..', 'escape.md'), // Path traversal
              content: '# Escape',
            },
            {
              changeId: 'change-a',
              artifactType: 'tasks',
              outputPath: ctxB.artifactPaths.tasks, // Cross-change write
              content: '# Cross-change',
            },
            {
              changeId: 'change-b',
              artifactType: 'proposal',
              outputPath: ctxB.artifactPaths.proposal,
              content: '# Valid B1',
            },
            {
              changeId: 'change-b',
              artifactType: 'proposal',
              outputPath: ctxB.artifactPaths.proposal, // Duplicate in batch
              content: '# Duplicate B2',
            },
          ],
        },
        {
          preparedChanges: prep.preparedChanges,
          instructionPack: prep.instructionPack,
        }
      );

      expect(result.writtenFiles).toEqual([ctxB.artifactPaths.proposal]);
      expect(result.errors.length).toBe(4);
      expect(result.errors.some((e) => e.error.includes('Missing or empty content'))).toBe(true);
      expect(result.errors.some((e) => e.error.includes('escapes') || e.error.includes('outside') || e.error.includes('within'))).toBe(true);
      expect(result.errors.some((e) => e.error.includes('Duplicate artifact output path'))).toBe(true);
    });

    it('protects existing non-empty user files unless overwrite is true', async () => {
      const prep = await prepareAllChanges(['protect-me'], { projectRoot: tempDir });
      const ctx = prep.preparedChanges['protect-me'];
      await fs.writeFile(ctx.artifactPaths.proposal, '# Existing user proposal\n', 'utf8');

      const blocked = await writeGeneratedArtifacts(
        {
          batchId: 'batch-1',
          artifacts: [
            {
              changeId: 'protect-me',
              artifactType: 'proposal',
              outputPath: ctx.artifactPaths.proposal,
              content: '# New generated proposal\n',
            },
          ],
        },
        {
          preparedChanges: prep.preparedChanges,
          instructionPack: prep.instructionPack,
          overwrite: false,
        }
      );

      expect(blocked.skippedExistingFiles).toEqual([ctx.artifactPaths.proposal]);
      expect(blocked.errors).toHaveLength(1);
      expect(await fs.readFile(ctx.artifactPaths.proposal, 'utf8')).toBe('# Existing user proposal\n');
    });
  });

  describe('D. End-to-end Phase 1 orchestration & validation', () => {
    it('orchestrates 10 changes in batches with 1 cached schema load and OpenSpec validation', async () => {
      const loadTemplateSpy = vi.spyOn(instructionLoader, 'loadTemplate');
      const changeIds = Array.from({ length: 10 }, (_, i) => `feature-${i + 1}`);

      const summary = await proposeAll({
        projectRoot: tempDir,
        changeIds,
        batchSize: 3,
        generateBatch: async ({ batch, preparedChanges }) => ({
          batchId: batch.batchId,
          artifacts: batch.changeIds.flatMap((changeId) => {
            const ctx = preparedChanges[changeId];
            return [
              {
                changeId,
                artifactType: 'proposal',
                outputPath: ctx.artifactPaths.proposal,
                content: `# Proposal: ${changeId}\n\n## Why\nNeeded.\n\n## What Changes\n- Add ${changeId}\n`,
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
          }),
        }),
      });

      // Templates loaded only once for the entire 10-change run (4 artifacts in spec-driven)
      expect(loadTemplateSpy.mock.calls.length).toBe(4);
      expect(summary.batchSize).toBe(3);
      expect(summary.totalRequested).toBe(10);
      expect(summary.generatedChangeIds).toHaveLength(10);
      expect(summary.validatedChangeIds).toHaveLength(10);
      expect(summary.preparationFailures).toEqual([]);
      expect(summary.generationFailures).toEqual([]);
      expect(summary.writeFailures).toEqual([]);
      expect(summary.validationFailures).toEqual([]);
    });

    it('isolates batch generation failure without invalidating earlier completed batches', async () => {
      const changeIds = ['batch1-a', 'batch1-b', 'batch1-c', 'batch2-a'];

      const summary = await proposeAll({
        projectRoot: tempDir,
        changeIds,
        batchSize: 3,
        generateBatch: async ({ batch, preparedChanges }) => {
          if (batch.batchIndex === 2) {
            throw new Error('Simulated batch 2 generation failure');
          }
          return {
            batchId: batch.batchId,
            artifacts: batch.changeIds.flatMap((changeId) => {
              const ctx = preparedChanges[changeId];
              return [
                {
                  changeId,
                  artifactType: 'proposal',
                  outputPath: ctx.artifactPaths.proposal,
                  content: `# Proposal: ${changeId}\n`,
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
                  content: `# Design: ${changeId}\n`,
                },
                {
                  changeId,
                  artifactType: 'tasks',
                  outputPath: ctx.artifactPaths.tasks,
                  content: `- [ ] 1.1 Do ${changeId}\n`,
                },
              ];
            }),
          };
        },
      });

      expect(summary.validatedChangeIds).toEqual(['batch1-a', 'batch1-b', 'batch1-c']);
      expect(summary.generationFailures).toEqual([
        { changeId: 'batch2-a', error: 'Simulated batch 2 generation failure' },
      ]);
    });
  });

  describe('E. CLI proposeAllWriteCommand file safety', () => {
    it('rejects traversal, absolute changeId, invalid names, and unprepared directories', async () => {
      await prepareAllChanges(['valid-change'], { projectRoot: tempDir });
      const batchFile = path.join(tempDir, 'batch.json');
      const outsidePath = path.join(tempDir, 'outside.md');

      await fs.writeFile(
        batchFile,
        JSON.stringify({
          batchId: 'batch-sec',
          artifacts: [
            {
              changeId: '../../outside',
              artifactType: 'proposal',
              outputPath: 'proposal.md',
              content: '# Escape via changeId',
            },
            {
              changeId: path.join(tempDir, 'abs-change'),
              artifactType: 'proposal',
              outputPath: outsidePath,
              content: '# Escape via absolute path',
            },
            {
              changeId: 'Invalid_Name',
              artifactType: 'proposal',
              outputPath: 'proposal.md',
              content: '# Invalid name',
            },
            {
              changeId: 'unprepared-change',
              artifactType: 'proposal',
              outputPath: 'proposal.md',
              content: '# Unprepared dir',
            },
            {
              changeId: 'valid-change',
              artifactType: 'proposal',
              outputPath: 'proposal.md',
              content: '# Valid proposal\n',
            },
          ],
        }),
        'utf8'
      );

      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((msg: unknown) => {
        logs.push(String(msg));
      });
      const prevExit = process.exitCode;
      process.exitCode = undefined;

      try {
        await proposeAllWriteCommand({
          batch: batchFile,
          root: tempDir,
          json: true,
        });
        expect(process.exitCode).toBe(1);
      } finally {
        process.exitCode = prevExit;
      }

      const result = JSON.parse(logs.at(-1)!);
      expect(result.writtenFiles).toEqual([
        path.join(tempDir, 'openspec', 'changes', 'valid-change', 'proposal.md'),
      ]);
      expect(result.errors).toHaveLength(4);
      await expect(fs.stat(outsidePath)).rejects.toThrow();
      await expect(
        fs.stat(path.join(tempDir, 'openspec', 'changes', 'unprepared-change'))
      ).rejects.toThrow();
    });
  });

  describe('F. Validation equivalence & schema-required artifacts', () => {
    it('fails validation when required schema artifacts are missing', async () => {
      const prep = await prepareAllChanges(['missing-tasks'], { projectRoot: tempDir });
      const ctx = prep.preparedChanges['missing-tasks'];

      await writeGeneratedArtifacts(
        {
          batchId: 'batch-1',
          artifacts: [
            {
              changeId: 'missing-tasks',
              artifactType: 'proposal',
              outputPath: ctx.artifactPaths.proposal,
              content: '# Proposal\n',
            },
            {
              changeId: 'missing-tasks',
              artifactType: 'specs',
              outputPath: path.join(ctx.changeDir, 'specs', 'missing-tasks', 'spec.md'),
              content: validSpecMarkdown('missing-tasks'),
            },
          ],
        },
        {
          preparedChanges: prep.preparedChanges,
          instructionPack: prep.instructionPack,
        }
      );

      const outcomes = await validatePreparedChanges(['missing-tasks'], { projectRoot: tempDir });
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].valid).toBe(false);
      expect(outcomes[0].errors.some((e) => e.includes('Missing required schema artifact(s)'))).toBe(
        true
      );
    });

    it('respects skip_specs: true when validating schema-required artifacts', async () => {
      const prep = await prepareAllChanges(['infra-chore'], { projectRoot: tempDir });
      const ctx = prep.preparedChanges['infra-chore'];

      await fs.writeFile(
        path.join(ctx.changeDir, '.openspec.yaml'),
        'schema: spec-driven\nskip_specs: true\n',
        'utf8'
      );

      await writeGeneratedArtifacts(
        {
          batchId: 'batch-1',
          artifacts: [
            {
              changeId: 'infra-chore',
              artifactType: 'proposal',
              outputPath: ctx.artifactPaths.proposal,
              content: '# Proposal\n',
            },
            {
              changeId: 'infra-chore',
              artifactType: 'design',
              outputPath: ctx.artifactPaths.design,
              content: '# Design\n',
            },
            {
              changeId: 'infra-chore',
              artifactType: 'tasks',
              outputPath: ctx.artifactPaths.tasks,
              content: '- [ ] 1.1 Internal refactor\n',
            },
          ],
        },
        {
          preparedChanges: prep.preparedChanges,
          instructionPack: prep.instructionPack,
        }
      );

      const outcomes = await validatePreparedChanges(['infra-chore'], { projectRoot: tempDir });
      expect(outcomes).toHaveLength(1);
      expect(outcomes[0].valid).toBe(true);
      expect(outcomes[0].errors).toEqual([]);
    });

    it('rejects invalid config.yaml, bad change names, and nested changes', async () => {
      // Nested change directory
      await fs.mkdir(
        path.join(tempDir, 'openspec', 'changes', 'parent-ns', 'child-change'),
        { recursive: true }
      );
      await fs.writeFile(
        path.join(tempDir, 'openspec', 'changes', 'parent-ns', 'child-change', 'proposal.md'),
        '# Child\n',
        'utf8'
      );

      const nestedAndBad = await validatePreparedChanges(['parent-ns', 'bad/name'], {
        projectRoot: tempDir,
      });
      expect(nestedAndBad[0].valid).toBe(false);
      expect(nestedAndBad[0].errors[0]).toContain('nested');
      expect(nestedAndBad[1].valid).toBe(false);

      // Invalid config.yaml
      await fs.writeFile(path.join(tempDir, 'openspec', 'config.yaml'), 'invalid: [yaml', 'utf8');
      const badConfig = await validatePreparedChanges(['any-change'], { projectRoot: tempDir });
      expect(badConfig[0].valid).toBe(false);
    });
  });
});

