import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  FallbackHeuristicTokenizer,
  TokenizerRegistry,
  TokenBudgetError,
  TokenUsageTracker,
  buildResumePlan,
  calculateContextBudget,
  calculateEstimatedCost,
  countTokensWithAbstraction,
  createRunCheckpoint,
  createTokenAwareBatches,
  estimateArtifactOutputTokens,
  formatTokenUsageReport,
  prepareSpecificationContext,
  readProjectProposeAllContextConfig,
  resolveModelContextConfig,
  updateCheckpointLocked,
  type DependencyGraphAnalysis,
  type ModelContextConfig,
  type RuntimeContextProvider,
  type SchemaInstructionPack,
  type SemanticGroup,
  type SpecificationMetadata,
  type Tokenizer,
} from '../../src/core/propose-all/index.js';

function makeSpec(
  id: string,
  opts: {
    dependencies?: string[];
    requirements?: string[];
    description?: string;
    domain?: string;
  } = {},
): SpecificationMetadata {
  return {
    id,
    name: id,
    description: opts.description ?? `Summary for ${id}`,
    domain: opts.domain ?? 'core',
    dependencies: opts.dependencies ?? [],
    softDependencies: [],
    requirements: opts.requirements ?? [`REQ-${id}-1`],
    sharedEntities: [],
    proposalPrompt: `Implement ${id}`,
  };
}

function makeAnalysis(specs: SpecificationMetadata[]): DependencyGraphAnalysis {
  const specsById: Record<string, SpecificationMetadata> = {};
  for (const s of specs) {
    specsById[s.id] = s;
  }
  return {
    specsById,
    executionOrder: specs.map((s) => s.id),
    levels: [specs.map((s) => s.id)],
    hardEdges: [],
    softEdges: [],
    uncertainEdges: [],
    cycles: [],
    missingReferences: [],
    valid: true,
  };
}

const dummyInstructionPack: SchemaInstructionPack = {
  schemaName: 'spec-driven',
  projectRoot: '/tmp',
  buildOrder: ['proposal', 'specs', 'design', 'tasks'],
  applyRequires: ['tasks'],
  reusableRules: {
    proposal: ['Keep scope clear'],
    specs: ['Use GIVEN/WHEN/THEN'],
    design: [],
    tasks: [],
  },
  artifacts: {
    proposal: {
      id: 'proposal',
      outputPathPattern: 'proposal.md',
      instruction: 'Write concise proposal.',
      rules: ['Keep scope clear'],
      dependencies: [],
    },
    specs: {
      id: 'specs',
      outputPathPattern: 'specs/**/*.md',
      instruction: 'Write delta specs.',
      rules: ['Use GIVEN/WHEN/THEN'],
      dependencies: ['proposal'],
    },
    design: {
      id: 'design',
      outputPathPattern: 'design.md',
      instruction: 'Write design.',
      rules: [],
      dependencies: ['proposal'],
    },
    tasks: {
      id: 'tasks',
      outputPathPattern: 'tasks.md',
      instruction: 'Write tasks.',
      rules: [],
      dependencies: ['specs', 'design'],
    },
  },
};

describe('Phase 4: Token-Aware Context Management', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-p4-'));
    await fs.mkdir(path.join(tempDir, 'openspec'), { recursive: true });
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  describe('A. Tokenizer Abstraction', () => {
    it('returns estimated measurement for heuristic fallback and never claims exactness', async () => {
      const heuristic = new FallbackHeuristicTokenizer();
      const result = await countTokensWithAbstraction('Hello world from OpenSpec Phase 4!', {
        tokenizerId: heuristic.id,
        estimationMode: 'estimated',
      });
      expect(result.tokens).toBeGreaterThan(0);
      expect(result.measurement).toBe('estimated');
      expect(result.tokenizerId).toBe(heuristic.id);
    });

    it('uses exact_local when a registered exact tokenizer is selected', async () => {
      const exactTokenizer: Tokenizer = {
        id: 'mock-exact-bpe',
        version: '1.0.0',
        exact: true,
        countTokens: async (text: string) => text.trim().split(/\s+/).filter(Boolean).length,
      };
      const registry = new TokenizerRegistry();
      registry.register(exactTokenizer);

      const result = await countTokensWithAbstraction('one two three four', {
        tokenizerId: 'mock-exact-bpe',
        estimationMode: 'exact',
        registry,
      });
      expect(result.tokens).toBe(4);
      expect(result.measurement).toBe('exact_local');
      expect(result.tokenizerId).toBe('mock-exact-bpe');
    });

    it('throws when exact mode is requested but only heuristic tokenizer is available', () => {
      const registry = new TokenizerRegistry();
      expect(() => registry.resolve({ estimationMode: 'exact' })).toThrow(/exact/i);
    });
  });

  describe('B. Context Budget Calculation & Config Precedence', () => {
    it('resolves precedence: CLI overrides > runtime > project config > safe default', async () => {
      await fs.writeFile(
        path.join(tempDir, 'openspec', 'config.yaml'),
        [
          'schema: spec-driven',
          'proposeAll:',
          '  context:',
          '    model: config-model',
          '    contextWindow: 64000',
          '    outputReservation: 6000',
        ].join('\n'),
        'utf8',
      );

      const projectConfig = readProjectProposeAllContextConfig(tempDir);
      const resolved = resolveModelContextConfig({
        projectConfig,
        runtimeInfo: { model: 'runtime-model', contextWindow: 128000 },
        cliOverrides: { model: 'cli-model', outputReservation: 4000 },
      });

      expect(resolved.model).toBe('cli-model');
      expect(resolved.contextWindow).toBe(128000);
      expect(resolved.outputReservation).toBe(4000);
    });

    it('calculates budget without double-counting when runtime reports aggregate input', async () => {
      const config = resolveModelContextConfig({
        cliOverrides: {
          contextWindow: 10000,
          outputReservation: 2000,
          safetyMargin: 0.1,
        },
      });
      const budget = await calculateContextBudget({
        config,
        instructionPack: dummyInstructionPack,
        runtimeUsage: {
          inputTokens: 1500,
          measurement: 'runtime_reported',
        },
      });

      expect(budget.runtimeContextTokens).toBe(1500);
      expect(budget.safetyMarginTokens).toBe(1000);
      expect(budget.reservedOutputTokens).toBe(2000);
      // 10000 - 1500 (runtime already includes systemInstructionTokens) - 1000 - 2000 = 5500
      expect(budget.availableInputBudget).toBe(5500);
      expect(budget.measurement).toBe('runtime_reported');
    });

    it('rejects impossible budgets when reserves exceed context window', async () => {
      const config = resolveModelContextConfig({
        cliOverrides: {
          contextWindow: 3000,
          outputReservation: 2500,
          safetyMargin: 0.2,
        },
      });
      await expect(
        calculateContextBudget({
          config,
          instructionPack: dummyInstructionPack,
        }),
      ).rejects.toThrow(TokenBudgetError);
    });
  });

  describe('C & D. Token-Aware Batching, Oversized Splitting, and Output Reservation', () => {
    it('splits batches when output token reservation would be exceeded even if input fits', async () => {
      const specs = [
        makeSpec('spec-a', {
          requirements: Array.from({ length: 12 }, (_, i) => `REQ-A-${i}`),
        }),
        makeSpec('spec-b', {
          requirements: Array.from({ length: 12 }, (_, i) => `REQ-B-${i}`),
        }),
      ];
      const analysis = makeAnalysis(specs);
      const groups: SemanticGroup[] = [
        {
          groupId: 'g1',
          name: 'core',
          domain: 'core',
          rationale: 'Core specs',
          specIds: ['spec-a', 'spec-b'],
          totalWorkload: 10,
        },
      ];
      const config = resolveModelContextConfig({
        cliOverrides: {
          contextWindow: 40000,
          maxOutputTokens: 6000,
          outputReservation: 2000,
          safetyMargin: 0.1,
        },
      });

      const outA = estimateArtifactOutputTokens(specs[0], dummyInstructionPack);
      const outB = estimateArtifactOutputTokens(specs[1], dummyInstructionPack);
      expect(outA + outB).toBeGreaterThan(6000);

      const plan = await createTokenAwareBatches({
        specs,
        analysis,
        semanticGroups: groups,
        instructionPack: dummyInstructionPack,
        contextConfig: config,
      });

      expect(plan.batches.length).toBe(2);
      expect(plan.batches[0].decision.changeIds).toEqual(['spec-a']);
      expect(plan.batches[1].decision.changeIds).toEqual(['spec-b']);
    });

    it('splits an oversized multi-requirement specification into requirement chunks without silent truncation', async () => {
      const longReq = 'X'.repeat(1600);
      const oversized = makeSpec('oversized-spec', {
        requirements: [
          `REQ-1-${longReq}`,
          `REQ-2-${longReq}`,
          `REQ-3-${longReq}`,
          `REQ-4-${longReq}`,
        ],
      });
      const analysis = makeAnalysis([oversized]);
      const config = resolveModelContextConfig({
        cliOverrides: {
          contextWindow: 3500,
          outputReservation: 1500,
          safetyMargin: 0.1,
        },
      });

      const plan = await createTokenAwareBatches({
        specs: [oversized],
        analysis,
        semanticGroups: [],
        instructionPack: dummyInstructionPack,
        contextConfig: config,
      });

      expect(plan.oversizedSplitCount).toBe(1);
      expect(plan.batches.length).toBeGreaterThan(1);
      const allReqs = plan.batches.flatMap((b) => b.items.flatMap((i) => i.spec.requirements));
      expect(allReqs).toHaveLength(4);
    });

    it('prepares specification context and records included vs excluded sources', async () => {
      const specA = makeSpec('auth-core', { domain: 'auth' });
      const specB = makeSpec('billing', { dependencies: ['auth-core'], domain: 'billing' });
      const specC = makeSpec('analytics', { domain: 'analytics' });
      const analysis = makeAnalysis([specA, specB, specC]);

      const prep = await prepareSpecificationContext(specB, analysis, {
        summarizeCompletedDeps: true,
      });

      expect(prep.specId).toBe('billing');
      expect(prep.includedSources.some((s) => s.source === 'spec:billing')).toBe(true);
      expect(prep.includedSources.some((s) => s.source === 'dep:auth-core')).toBe(true);
      expect(prep.excludedSources.some((s) => s.source === 'spec:analytics')).toBe(true);
      expect(prep.estimatedInputTokens).toBeGreaterThan(0);
    });
  });

  describe('E & F. Runtime Integration, Usage Tracking & Optional Cost Estimation', () => {
    it('tracks estimated vs runtime_reported usage and omits cost unless pricing is configured', () => {
      const tracker = new TokenUsageTracker();
      tracker.recordBatchUsage({
        requestId: 'req-1',
        runId: 'run-1',
        batchId: 'batch-1',
        specIds: ['spec-a'],
        model: 'test-model',
        tokenizerId: 'fallback-heuristic',
        tokenizerVersion: '1.0.0',
        inputTokens: 1150,
        outputTokens: 760,
        totalTokens: 1910,
        measurement: 'runtime_reported',
        source: 'runtime_reported',
      });

      const noPriceConfig = resolveModelContextConfig({ cliOverrides: { model: 'test-model' } });
      const reportNoPrice = tracker.buildReport({ runId: 'run-1', config: noPriceConfig });
      expect(reportNoPrice.inputTokens.runtimeReported).toBe(1150);
      expect(reportNoPrice.outputTokens.runtimeReported).toBe(760);
      expect(reportNoPrice.costSummary).toBeUndefined();

      expect(calculateEstimatedCost(1_000_000, 1_000_000)).toBeUndefined();

      const pricedConfig: ModelContextConfig = {
        ...noPriceConfig,
        pricing: { inputPerMillion: 3, outputPerMillion: 15, currency: 'USD' },
      };
      const reportWithPrice = tracker.buildReport({ runId: 'run-1', config: pricedConfig });
      expect(reportWithPrice.costSummary?.totalAmount).toBeCloseTo(0.01485, 5);
      expect(reportWithPrice.costSummary?.basis).toBe('runtime_reported');

      const formatted = formatTokenUsageReport(reportWithPrice);
      expect(formatted).toContain('runtime_reported');
      expect(formatted).toContain('Estimated Cost (configured pricing');
    });

    it('supports an optional RuntimeContextProvider without requiring external SDKs', async () => {
      const provider: RuntimeContextProvider = {
        getModelInfo: async () => ({
          model: 'host-runtime-model',
          contextWindow: 200000,
          maxOutputTokens: 8192,
        }),
        getContextUsage: async () => ({
          inputTokens: 2100,
          outputTokens: 900,
          measurement: 'runtime_reported',
        }),
      };

      const runtimeInfo = await provider.getModelInfo?.();
      const resolved = resolveModelContextConfig({ runtimeInfo });
      expect(resolved.model).toBe('host-runtime-model');
      expect(resolved.contextWindow).toBe(200000);

      const usage = await provider.getContextUsage?.();
      expect(usage?.measurement).toBe('runtime_reported');
    });
  });

  describe('G. Checkpoint Persistence & Resume with Changed Budget/Model', () => {
    it('recalculates pending batch budgets on resume when model/context config changes while preserving completed batches', async () => {
      const cp = await createRunCheckpoint(
        {
          projectRoot: tempDir,
          changesDir: path.join(tempDir, 'openspec', 'changes'),
          specsDir: path.join(tempDir, 'openspec', 'specs'),
          schemaName: 'spec-driven',
          config: { batchSize: 1 },
          instructionPack: dummyInstructionPack,
          preparedChanges: {
            'spec-1': {
              changeId: 'spec-1',
              changeDir: path.join(tempDir, 'openspec', 'changes', 'spec-1'),
              schemaName: 'spec-driven',
              alreadyExisted: false,
              artifactPaths: {
                proposal: path.join(tempDir, 'openspec', 'changes', 'spec-1', 'proposal.md'),
                specs: path.join(tempDir, 'openspec', 'changes', 'spec-1', 'specs', 'core', 'spec.md'),
                design: path.join(tempDir, 'openspec', 'changes', 'spec-1', 'design.md'),
                tasks: path.join(tempDir, 'openspec', 'changes', 'spec-1', 'tasks.md'),
              },
              status: { proposal: 'ready', specs: 'ready', design: 'ready', tasks: 'ready' },
              dependencies: {},
            },
            'spec-2': {
              changeId: 'spec-2',
              changeDir: path.join(tempDir, 'openspec', 'changes', 'spec-2'),
              schemaName: 'spec-driven',
              alreadyExisted: false,
              artifactPaths: {
                proposal: path.join(tempDir, 'openspec', 'changes', 'spec-2', 'proposal.md'),
                specs: path.join(tempDir, 'openspec', 'changes', 'spec-2', 'specs', 'core', 'spec.md'),
                design: path.join(tempDir, 'openspec', 'changes', 'spec-2', 'design.md'),
                tasks: path.join(tempDir, 'openspec', 'changes', 'spec-2', 'tasks.md'),
              },
              status: { proposal: 'ready', specs: 'ready', design: 'ready', tasks: 'ready' },
              dependencies: {},
            },
          },
          batches: [
            { batchIndex: 0, batchId: 'batch-1', changeIds: ['spec-1'] },
            { batchIndex: 1, batchId: 'batch-2', changeIds: ['spec-2'] },
          ],
          preparationFailures: [],
        },
        { runId: 'run-phase4-resume' },
      );

      const oldConfig = resolveModelContextConfig({
        cliOverrides: { model: 'small-model', contextWindow: 16000, outputReservation: 4000 },
      });
      const oldBudget = await calculateContextBudget({
        config: oldConfig,
        instructionPack: dummyInstructionPack,
      });

      await updateCheckpointLocked(tempDir, cp.runId, (draft) => {
        draft.batches[0].status = 'completed';
        draft.changes['spec-1'].status = 'completed';
        for (const art of Object.values(draft.changes['spec-1'].artifacts)) {
          art.status = 'validated';
        }
        draft.modelContextConfig = oldConfig;
        draft.contextBudget = oldBudget;
        draft.tokenBatches = [
          {
            batchId: 'batch-1',
            batchIndex: 0,
            changeIds: ['spec-1'],
            estimatedInputTokens: 2000,
            reservedOutputTokens: oldBudget.reservedOutputTokens,
            measurement: 'estimated',
            rationale: 'Initial',
          },
          {
            batchId: 'batch-2',
            batchIndex: 1,
            changeIds: ['spec-2'],
            estimatedInputTokens: 2500,
            reservedOutputTokens: oldBudget.reservedOutputTokens,
            measurement: 'estimated',
            rationale: 'Initial',
          },
        ];
      });

      const newConfig = resolveModelContextConfig({
        cliOverrides: { model: 'larger-model', contextWindow: 64000, outputReservation: 6000 },
      });
      const resumePlan = await buildResumePlan(tempDir, {
        runId: cp.runId,
        contextConfig: newConfig,
      });

      expect(resumePlan.remainingBatches).toHaveLength(1);
      expect(resumePlan.remainingBatches[0].batchId).toBe('batch-2');
      expect(resumePlan.budgetRecalculated).toBe(true);
      expect(resumePlan.recalculatedBudget?.contextWindow).toBe(64000);
      expect(resumePlan.pendingTokenBatches).toHaveLength(1);
      expect(resumePlan.pendingTokenBatches?.[0].reservedOutputTokens).toBe(6000);
    });
  });
});
