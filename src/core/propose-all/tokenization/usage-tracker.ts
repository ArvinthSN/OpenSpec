import type {
  ContextBudgetReport,
  MeasurementType,
  ModelContextConfig,
  PricingConfig,
  TokenAwareBatchDecision,
  TokenUsageRecord,
  TokenUsageReport,
} from './types.js';

export function calculateEstimatedCost(
  inputTokens: number,
  outputTokens: number,
  pricing?: PricingConfig,
): number | undefined {
  if (!pricing) {
    return undefined;
  }
  const hasInputPrice = typeof pricing.inputPerMillion === 'number';
  const hasOutputPrice = typeof pricing.outputPerMillion === 'number';
  if (!hasInputPrice && !hasOutputPrice) {
    return undefined;
  }

  const divisor = pricing.pricingUnit === 'per_thousand' ? 1_000 : 1_000_000;
  const inputCost = ((pricing.inputPerMillion ?? 0) * Math.max(0, inputTokens)) / divisor;
  const outputCost = ((pricing.outputPerMillion ?? 0) * Math.max(0, outputTokens)) / divisor;
  return Number((inputCost + outputCost).toFixed(6));
}

export class TokenUsageTracker {
  private readonly records: TokenUsageRecord[] = [];

  constructor(initialRecords: TokenUsageRecord[] = []) {
    this.records.push(...initialRecords);
  }

  recordBatchUsage(
    record: Omit<TokenUsageRecord, 'timestamp'> & { timestamp?: string },
  ): TokenUsageRecord {
    const entry: TokenUsageRecord = {
      ...record,
      timestamp: record.timestamp ?? new Date().toISOString(),
    };
    const existingIdx = this.records.findIndex(
      (r) => r.batchId === entry.batchId && r.source === entry.source && r.requestId === entry.requestId,
    );
    if (existingIdx >= 0) {
      this.records[existingIdx] = entry;
    } else {
      this.records.push(entry);
    }
    return entry;
  }

  getRecords(): TokenUsageRecord[] {
    return [...this.records];
  }

  buildReport(options: {
    runId?: string;
    config: ModelContextConfig;
    budget?: ContextBudgetReport | null;
    decisions?: TokenAwareBatchDecision[];
    totalSpecs?: number;
  }): TokenUsageReport {
    return buildTokenUsageReport({
      runId: options.runId,
      config: options.config,
      budget: options.budget,
      decisions: options.decisions,
      records: this.records,
      totalSpecs: options.totalSpecs,
    });
  }
}

export function buildTokenUsageReport(options: {
  runId?: string;
  config: ModelContextConfig;
  budget?: ContextBudgetReport | null;
  decisions?: TokenAwareBatchDecision[];
  records?: TokenUsageRecord[];
  totalSpecs?: number;
}): TokenUsageReport {
  const records = options.records ?? [];
  const decisions = options.decisions ?? [];
  const runId = options.runId ?? records[0]?.runId ?? 'untracked';

  const uniqueSpecs = new Set<string>();
  for (const d of decisions) {
    for (const id of d.changeIds) uniqueSpecs.add(id);
  }
  for (const r of records) {
    for (const id of r.specIds) uniqueSpecs.add(id);
  }
  const totalSpecs = options.totalSpecs ?? uniqueSpecs.size;
  const totalBatches = Math.max(decisions.length, new Set(records.map((r) => r.batchId)).size);

  let estimatedIn = decisions.reduce((sum, d) => sum + d.estimatedInputTokens, 0);
  let exactLocalIn = 0;
  let runtimeIn = 0;
  let estimatedOut = decisions.reduce((sum, d) => sum + d.reservedOutputTokens, 0);
  let runtimeOut = 0;

  let runtimeReportedBatches = 0;
  let exactLocalBatches = 0;
  let estimatedOnlyBatches = 0;

  if (records.length > 0) {
    for (const r of records) {
      if (r.measurement === 'runtime_reported' || r.measurement === 'provider_reported') {
        runtimeIn += r.inputTokens;
        runtimeOut += r.outputTokens ?? 0;
        runtimeReportedBatches += 1;
      } else if (r.measurement === 'exact_local') {
        exactLocalIn += r.inputTokens;
        estimatedOut += r.outputTokens ?? 0;
        exactLocalBatches += 1;
      } else {
        if (decisions.length === 0) {
          estimatedIn += r.inputTokens;
          estimatedOut += r.outputTokens ?? 0;
        }
        estimatedOnlyBatches += 1;
      }
    }
  } else {
    estimatedOnlyBatches = decisions.length;
  }

  let primaryMeasurement: MeasurementType = options.budget?.measurement ?? 'estimated';
  let totalInForAvg = estimatedIn;
  let totalOutForAvg = estimatedOut;
  let costBasis: 'estimated_tokens' | 'runtime_reported' | 'provider_reported' = 'estimated_tokens';

  if (records.some((r) => r.measurement === 'provider_reported')) {
    primaryMeasurement = 'provider_reported';
    totalInForAvg = runtimeIn;
    totalOutForAvg = runtimeOut;
    costBasis = 'provider_reported';
  } else if (runtimeReportedBatches > 0) {
    primaryMeasurement = 'runtime_reported';
    totalInForAvg = runtimeIn;
    totalOutForAvg = runtimeOut;
    costBasis = 'runtime_reported';
  } else if (exactLocalBatches > 0) {
    primaryMeasurement = 'exact_local';
    totalInForAvg = exactLocalIn;
  }

  const divisor = Math.max(1, totalSpecs);
  const costAmount = calculateEstimatedCost(totalInForAvg, totalOutForAvg, options.config.pricing);

  return {
    runId,
    model: options.config.model ?? options.budget?.model ?? 'unknown',
    tokenizer: options.config.tokenizer ?? options.budget?.tokenizer ?? 'fallback-heuristic',
    totalSpecs,
    totalBatches,
    inputTokens: {
      estimated: estimatedIn,
      exactLocal: exactLocalIn,
      runtimeReported: runtimeIn,
    },
    outputTokens: {
      estimated: estimatedOut,
      runtimeReported: runtimeOut,
    },
    averageInputPerSpec: {
      value: Math.round(totalInForAvg / divisor),
      measurement: primaryMeasurement,
    },
    averageOutputPerSpec: {
      value: Math.round(totalOutForAvg / divisor),
      measurement: runtimeOut > 0 ? primaryMeasurement : 'estimated',
    },
    contextBudget: options.budget ?? null,
    measurementCoverage: {
      runtimeReportedBatches,
      exactLocalBatches,
      estimatedOnlyBatches,
    },
    ...(costAmount !== undefined
      ? {
          costSummary: {
            totalAmount: costAmount,
            currency: options.config.pricing?.currency ?? 'USD',
            basis: costBasis,
          },
        }
      : {}),
    records,
  };
}

export function formatTokenUsageReport(report: TokenUsageReport): string {
  const lines: string[] = [];
  lines.push('Token Usage & Context Budget Report');
  lines.push(`- Run ID: ${report.runId}`);
  lines.push(`- Model: ${report.model}`);
  lines.push(`- Tokenizer: ${report.tokenizer}`);
  lines.push(`- Specs / Batches: ${report.totalSpecs} spec(s) in ${report.totalBatches} batch(es)`);
  if (report.contextBudget) {
    lines.push(
      `- Context Window: ${report.contextBudget.contextWindow ?? 'unconfigured'} | Available Input Budget: ${report.contextBudget.availableInputBudget ?? 'unbounded'} | Reserved Output: ${report.contextBudget.reservedOutputTokens} (${report.contextBudget.measurement})`,
    );
  }
  lines.push(
    `- Input Tokens: estimated=${report.inputTokens.estimated}, exact_local=${report.inputTokens.exactLocal}, runtime_reported=${report.inputTokens.runtimeReported}`,
  );
  lines.push(
    `- Output Tokens: estimated=${report.outputTokens.estimated}, runtime_reported=${report.outputTokens.runtimeReported}`,
  );
  lines.push(
    `- Average per Spec: ${report.averageInputPerSpec.value} in (${report.averageInputPerSpec.measurement}) / ${report.averageOutputPerSpec.value} out (${report.averageOutputPerSpec.measurement})`,
  );
  if (report.costSummary) {
    lines.push(
      `- Estimated Cost (configured pricing, ${report.costSummary.basis}): ${report.costSummary.totalAmount.toFixed(6)} ${report.costSummary.currency}`,
    );
  }
  return lines.join('\n');
}
