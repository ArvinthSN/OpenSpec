/**
 * Phase 4 Tokenization, Context Budget, and Usage Tracking Types
 */

export type MeasurementType =
  | 'estimated'
  | 'exact_local'
  | 'runtime_reported'
  | 'provider_reported';

export type EstimationMode = 'auto' | 'exact' | 'estimated';

export interface TokenMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface TokenCountResult {
  tokens: number;
  measurement: MeasurementType;
  tokenizerId: string;
  tokenizerVersion: string;
  method?: string;
}

export interface Tokenizer {
  id: string;
  version: string;
  exact: boolean;
  countTokens(input: string): Promise<number>;
  countMessages?(messages: readonly TokenMessage[]): Promise<number>;
}

export interface PricingConfig {
  inputPerMillion?: number;
  cachedInputPerMillion?: number;
  outputPerMillion?: number;
  currency?: string;
  pricingUnit?: 'per_million' | 'per_thousand';
  version?: string;
  effectiveDate?: string;
}

export interface ModelContextConfig {
  model?: string;
  tokenizer?: string;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  safetyMargin: number;
  outputReservation?: number;
  estimationMode: EstimationMode;
  pricing?: PricingConfig;
}

export interface RuntimeContextInfo {
  model?: string;
  tokenizer?: string;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  remainingContextTokens?: number;
}

export interface RuntimeContextUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  cost?: number;
  source?: string;
  measurement?: 'runtime_reported' | 'provider_reported';
}

export interface RuntimeContextProvider {
  getModelInfo?(): Promise<RuntimeContextInfo | undefined>;
  getContextUsage?(): Promise<RuntimeContextUsage | undefined>;
  countTokens?(input: string | readonly TokenMessage[]): Promise<TokenCountResult | undefined>;
}

export interface ContextBudgetReport {
  model: string;
  tokenizer: string;
  tokenizerVersion: string;
  contextWindow: number | null;
  maxInputTokens: number | null;
  maxOutputTokens: number | null;
  runtimeContextTokens: number | null;
  systemInstructionTokens: number;
  safetyMarginTokens: number;
  reservedOutputTokens: number;
  availableInputBudget: number | null;
  measurement: MeasurementType;
  unknownOverheadNote?: string;
}

export interface ContextPreparationRecord {
  specId: string;
  includedSources: Array<{ source: string; reason: string; summarized?: boolean }>;
  excludedSources: Array<{ source: string; reason: string }>;
  preparedText: string;
  estimatedInputTokens: number;
  measurement: MeasurementType;
}

export interface TokenAwareBatchDecision {
  batchId: string;
  batchIndex: number;
  changeIds: string[];
  estimatedInputTokens: number;
  reservedOutputTokens: number;
  measurement: MeasurementType;
  splitFromOversized?: boolean;
  rationale: string;
}

export interface TokenUsageRecord {
  requestId: string;
  runId: string;
  batchId: string;
  specIds: string[];
  model: string;
  tokenizerId: string;
  tokenizerVersion: string;
  inputTokens: number;
  outputTokens?: number;
  totalTokens?: number;
  cachedInputTokens?: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  measurement: MeasurementType;
  source: string;
  estimationMethod?: string;
  timestamp: string;
  estimatedCost?: {
    amount: number;
    currency: string;
    basis: 'estimated_tokens' | 'runtime_reported' | 'provider_reported';
  };
}

export interface TokenUsageReport {
  runId: string;
  model: string;
  tokenizer: string;
  totalSpecs: number;
  totalBatches: number;
  inputTokens: {
    estimated: number;
    exactLocal: number;
    runtimeReported: number;
  };
  outputTokens: {
    estimated: number;
    runtimeReported: number;
  };
  averageInputPerSpec: {
    value: number;
    measurement: MeasurementType;
  };
  averageOutputPerSpec: {
    value: number;
    measurement: MeasurementType;
  };
  contextBudget: ContextBudgetReport | null;
  measurementCoverage: {
    runtimeReportedBatches: number;
    exactLocalBatches: number;
    estimatedOnlyBatches: number;
  };
  costSummary?: {
    totalAmount: number;
    currency: string;
    basis: 'estimated_tokens' | 'runtime_reported' | 'provider_reported';
  };
  records: TokenUsageRecord[];
}

