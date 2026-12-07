import {
  DEFAULT_PROPOSE_ALL_BATCH_SIZE,
  type DependencyGraphAnalysis,
  type SchemaInstructionPack,
  type SemanticGroup,
  type SpecificationMetadata,
} from '../types.js';
import { calculateContextBudget, estimateArtifactOutputTokens, TokenBudgetError } from './context-budget.js';
import { prepareSpecificationContext } from './context-preparer.js';
import type { TokenizerRegistry } from './tokenizer.js';
import type {
  ContextBudgetReport,
  ContextPreparationRecord,
  EstimationMode,
  ModelContextConfig,
  RuntimeContextProvider,
  TokenAwareBatchDecision,
} from './types.js';

export interface TokenAwareBatchingOptions {
  specs: SpecificationMetadata[];
  analysis: DependencyGraphAnalysis;
  semanticGroups: SemanticGroup[];
  instructionPack: SchemaInstructionPack;
  contextConfig: ModelContextConfig;
  budget?: ContextBudgetReport;
  batchSize?: number;
  maxBatchSize?: number;
  registry?: TokenizerRegistry;
  runtimeProvider?: RuntimeContextProvider;
  estimationMode?: EstimationMode;
  summarizeCompletedDeps?: boolean;
  allowOversizedSplit?: boolean;
}

export interface TokenAwareBatchItem {
  spec: SpecificationMetadata;
  preparation: ContextPreparationRecord;
  estimatedOutputTokens: number;
  isChunked?: boolean;
  chunkIndex?: number;
  totalChunks?: number;
  parentSpecId?: string;
}

export interface TokenAwareBatchPlan {
  budget: ContextBudgetReport;
  batches: Array<{
    batchIndex: number;
    batchId: string;
    items: TokenAwareBatchItem[];
    decision: TokenAwareBatchDecision;
  }>;
  decisions: TokenAwareBatchDecision[];
  totalEstimatedInputTokens: number;
  totalEstimatedOutputTokens: number;
  oversizedSplitCount: number;
}

function orderSpecsTopologically(
  specs: SpecificationMetadata[],
  analysis: DependencyGraphAnalysis,
  semanticGroups: SemanticGroup[],
): SpecificationMetadata[] {
  const byId = new Map(specs.map((spec) => [spec.id, spec]));
  const groupIndexBySpec = new Map<string, number>();
  semanticGroups.forEach((group, idx) => {
    for (const id of group.specIds) {
      if (!groupIndexBySpec.has(id)) {
        groupIndexBySpec.set(id, idx);
      }
    }
  });

  const orderedIds: string[] = [];
  const seen = new Set<string>();
  for (const id of analysis.executionOrder) {
    if (byId.has(id) && !seen.has(id)) {
      orderedIds.push(id);
      seen.add(id);
    }
  }
  for (const spec of specs) {
    if (!seen.has(spec.id)) {
      orderedIds.push(spec.id);
      seen.add(spec.id);
    }
  }

  return orderedIds.map((id) => byId.get(id)!).filter(Boolean);
}

async function splitSpecIntoRequirementChunks(
  spec: SpecificationMetadata,
  analysis: DependencyGraphAnalysis,
  options: TokenAwareBatchingOptions,
  budget: ContextBudgetReport,
): Promise<TokenAwareBatchItem[]> {
  const requirements = spec.requirements.length > 0 ? spec.requirements : [spec.description || spec.id];
  const maxInput = budget.availableInputBudget ?? Number.MAX_SAFE_INTEGER;
  const maxOutput = budget.maxOutputTokens ?? (budget.reservedOutputTokens > 0 ? budget.reservedOutputTokens : Number.MAX_SAFE_INTEGER);

  const chunks: string[][] = [];
  let currentChunk: string[] = [];

  for (const req of requirements) {
    const candidateSpec: SpecificationMetadata = {
      ...spec,
      requirements: [...currentChunk, req],
    };
    const prep = await prepareSpecificationContext(candidateSpec, analysis, {
      tokenizerId: options.contextConfig.tokenizer,
      model: options.contextConfig.model,
      estimationMode: options.estimationMode ?? options.contextConfig.estimationMode,
      registry: options.registry,
      runtimeProvider: options.runtimeProvider,
      summarizeCompletedDeps: options.summarizeCompletedDeps,
    });
    const outTokens = estimateArtifactOutputTokens(candidateSpec, options.instructionPack);

    const fitsInput = prep.estimatedInputTokens <= maxInput;
    const fitsOutput = outTokens <= maxOutput;

    if (fitsInput && fitsOutput) {
      currentChunk.push(req);
      continue;
    }

    if (currentChunk.length > 0) {
      chunks.push(currentChunk);
      currentChunk = [req];
      const singleSpec: SpecificationMetadata = {
        ...spec,
        requirements: currentChunk,
      };
      const singlePrep = await prepareSpecificationContext(singleSpec, analysis, {
        tokenizerId: options.contextConfig.tokenizer,
        model: options.contextConfig.model,
        estimationMode: options.estimationMode ?? options.contextConfig.estimationMode,
        registry: options.registry,
        runtimeProvider: options.runtimeProvider,
        summarizeCompletedDeps: options.summarizeCompletedDeps,
      });
      const singleOut = estimateArtifactOutputTokens(singleSpec, options.instructionPack);
      if (singlePrep.estimatedInputTokens > maxInput || singleOut > maxOutput) {
        throw new TokenBudgetError(
          `Specification "${spec.id}" has a single requirement that exceeds available batch budget (input=${singlePrep.estimatedInputTokens}/${maxInput}, output=${singleOut}/${maxOutput}). Increase context window or reduce fixed prompt overhead.`,
        );
      }
    } else {
      throw new TokenBudgetError(
        `Specification "${spec.id}" exceeds available batch budget even as a single chunk (input=${prep.estimatedInputTokens}/${maxInput}, output=${outTokens}/${maxOutput}). Increase context window or reduce fixed prompt overhead.`,
      );
    }
  }

  if (currentChunk.length > 0) {
    chunks.push(currentChunk);
  }

  const items: TokenAwareBatchItem[] = [];
  for (let idx = 0; idx < chunks.length; idx++) {
    const chunkReqs = chunks[idx];
    const chunkSpec: SpecificationMetadata = {
      ...spec,
      id: chunks.length > 1 ? `${spec.id}-part-${idx + 1}` : spec.id,
      requirements: chunkReqs,
    };
    const preparation = await prepareSpecificationContext(chunkSpec, analysis, {
      tokenizerId: options.contextConfig.tokenizer,
      model: options.contextConfig.model,
      estimationMode: options.estimationMode ?? options.contextConfig.estimationMode,
      registry: options.registry,
      runtimeProvider: options.runtimeProvider,
      summarizeCompletedDeps: options.summarizeCompletedDeps,
    });
    const estimatedOutputTokens = estimateArtifactOutputTokens(chunkSpec, options.instructionPack);
    items.push({
      spec: chunkSpec,
      preparation,
      estimatedOutputTokens,
      isChunked: chunks.length > 1,
      chunkIndex: chunks.length > 1 ? idx + 1 : undefined,
      totalChunks: chunks.length > 1 ? chunks.length : undefined,
      parentSpecId: chunks.length > 1 ? spec.id : undefined,
    });
  }

  return items;
}

export async function createTokenAwareBatches(
  options: TokenAwareBatchingOptions,
): Promise<TokenAwareBatchPlan> {
  const {
    specs,
    analysis,
    semanticGroups,
    instructionPack,
    contextConfig,
    batchSize,
    maxBatchSize = DEFAULT_PROPOSE_ALL_BATCH_SIZE,
    registry,
    runtimeProvider,
    estimationMode = contextConfig.estimationMode,
    summarizeCompletedDeps = true,
    allowOversizedSplit = true,
  } = options;

  const budget =
    options.budget ??
    (await calculateContextBudget({
      config: contextConfig,
      instructionPack,
      registry,
      runtimeProvider,
    }));

  const effectiveMaxBatchSize = Math.max(1, batchSize ?? maxBatchSize);
  const maxInputBudget = budget.availableInputBudget ?? Number.MAX_SAFE_INTEGER;
  const maxOutputBudget =
    budget.maxOutputTokens ??
    (budget.reservedOutputTokens > 0 ? budget.reservedOutputTokens : Number.MAX_SAFE_INTEGER);

  const orderedSpecs = orderSpecsTopologically(specs, analysis, semanticGroups);
  const preparedItems: TokenAwareBatchItem[] = [];
  let oversizedSplitCount = 0;

  for (const spec of orderedSpecs) {
    const preparation = await prepareSpecificationContext(spec, analysis, {
      tokenizerId: contextConfig.tokenizer,
      model: contextConfig.model,
      estimationMode,
      registry,
      runtimeProvider,
      summarizeCompletedDeps,
    });
    const estimatedOutputTokens = estimateArtifactOutputTokens(spec, instructionPack);

    if (
      preparation.estimatedInputTokens <= maxInputBudget &&
      estimatedOutputTokens <= maxOutputBudget
    ) {
      preparedItems.push({
        spec,
        preparation,
        estimatedOutputTokens,
      });
      continue;
    }

    if (!allowOversizedSplit) {
      throw new TokenBudgetError(
        `Specification "${spec.id}" exceeds batch budget (input=${preparation.estimatedInputTokens}/${maxInputBudget}, output=${estimatedOutputTokens}/${maxOutputBudget}).`,
      );
    }

    const chunks = await splitSpecIntoRequirementChunks(spec, analysis, options, budget);
    if (chunks.length > 1) {
      oversizedSplitCount += 1;
    }
    preparedItems.push(...chunks);
  }

  const batches: TokenAwareBatchPlan['batches'] = [];
  let currentItems: TokenAwareBatchItem[] = [];
  let currentInputTokens = 0;
  let currentOutputTokens = 0;
  let currentSpecIds = new Set<string>();

  const flushBatch = (rationale: string) => {
    if (currentItems.length === 0) return;
    const batchIndex = batches.length;
    const batchId = `batch-${batchIndex + 1}`;
    const decision: TokenAwareBatchDecision = {
      batchId,
      batchIndex,
      changeIds: currentItems.map((item) => item.spec.id),
      estimatedInputTokens: budget.systemInstructionTokens + currentInputTokens,
      reservedOutputTokens: Math.max(currentOutputTokens, budget.reservedOutputTokens),
      measurement: budget.measurement,
      ...(currentItems.some((item) => item.isChunked) ? { splitFromOversized: true } : {}),
      rationale,
    };
    batches.push({
      batchIndex,
      batchId,
      items: currentItems,
      decision,
    });
    currentItems = [];
    currentInputTokens = 0;
    currentOutputTokens = 0;
    currentSpecIds = new Set<string>();
  };

  for (const item of preparedItems) {
    const dependsOnCurrentBatch = item.spec.dependencies.some((dep) =>
      currentSpecIds.has(dep),
    );
    const exceedsBatchSize = currentItems.length >= effectiveMaxBatchSize;
    const exceedsInputBudget =
      currentInputTokens + item.preparation.estimatedInputTokens > maxInputBudget;
    const exceedsOutputBudget =
      currentOutputTokens + item.estimatedOutputTokens > maxOutputBudget;

    if (
      currentItems.length > 0 &&
      (dependsOnCurrentBatch ||
        exceedsBatchSize ||
        exceedsInputBudget ||
        exceedsOutputBudget)
    ) {
      const reasons: string[] = [];
      if (dependsOnCurrentBatch) reasons.push('dependency boundary');
      if (exceedsBatchSize) reasons.push(`max batch size (${effectiveMaxBatchSize})`);
      if (exceedsInputBudget) reasons.push('input token budget');
      if (exceedsOutputBudget) reasons.push('output token reservation');
      flushBatch(`Split before ${item.spec.id} due to ${reasons.join(', ')}`);
    }

    currentItems.push(item);
    currentInputTokens += item.preparation.estimatedInputTokens;
    currentOutputTokens += item.estimatedOutputTokens;
    currentSpecIds.add(item.parentSpecId ?? item.spec.id);
  }

  flushBatch('Final token-aware batch');

  return {
    budget,
    batches,
    decisions: batches.map((b) => b.decision),
    totalEstimatedInputTokens: batches.reduce(
      (sum, b) => sum + b.decision.estimatedInputTokens,
      0,
    ),
    totalEstimatedOutputTokens: batches.reduce(
      (sum, b) => sum + b.decision.reservedOutputTokens,
      0,
    ),
    oversizedSplitCount,
  };
}
