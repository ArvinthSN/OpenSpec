/**
 * Propose-All Phase 1 Types
 *
 * Shared data structures for TypeScript-controlled preparation,
 * schema instruction caching, batched generation, safe file writing,
 * and validation orchestration.
 */

import type {
  ContextBudgetReport,
  ModelContextConfig,
  TokenAwareBatchDecision,
  TokenUsageRecord,
  TokenUsageReport,
} from './tokenization/types.js';

export const DEFAULT_PROPOSE_ALL_BATCH_SIZE = 3;
export const DEFAULT_PROPOSE_ALL_MAX_RETRIES = 2;
export const CHECKPOINT_SCHEMA_VERSION = 1;

export type RunStatus = 'pending' | 'in_progress' | 'interrupted' | 'failed' | 'completed';
export type BatchStatus = 'pending' | 'in_progress' | 'completed' | 'failed';
export type ArtifactStatus = 'pending' | 'generated' | 'written' | 'failed' | 'validated';

export interface ProposeAllArtifactCheckpoint {
  artifactType: string;
  outputPath: string;
  status: ArtifactStatus;
  contentHash?: string;
  stagedFile?: string;
  retryCount: number;
  lastError?: string;
  updatedAt: string;
}

export interface ProposeAllChangeCheckpoint {
  changeId: string;
  status: BatchStatus;
  retryCount: number;
  lastError?: string;
  artifacts: Record<string, ProposeAllArtifactCheckpoint>;
}

export interface ProposeAllBatchCheckpoint {
  batchId: string;
  batchIndex: number;
  changeIds: string[];
  status: BatchStatus;
  retryCount: number;
  lastError?: string;
  completedAt?: string;
}

export interface ProposeAllCheckpoint {
  version: number;
  runId: string;
  projectIdentity: string;
  projectRoot: string;
  schemaName: string;
  batchSize: number;
  maxRetries: number;
  totalSpecs: number;
  totalBatches: number;
  changeIds: string[];
  status: RunStatus;
  lastSuccessfulBatchId?: string;
  lastError?: string;
  createdAt: string;
  updatedAt: string;
  batches: ProposeAllBatchCheckpoint[];
  changes: Record<string, ProposeAllChangeCheckpoint>;
  /** Phase 3 intelligence, planning, traceability, and quality review metadata */
  planFingerprint?: string;
  dependencyAnalysis?: DependencyGraphAnalysis;
  semanticGroups?: SemanticGroup[];
  batchPlan?: AdaptiveBatchPlan;
  traceability?: RequirementCoverageReport;
  reviewReport?: ConsistencyReviewReport;
  /** Phase 4 token-aware context budget, batching, and usage tracking */
  modelContextConfig?: ModelContextConfig;
  contextBudget?: ContextBudgetReport;
  tokenBatches?: TokenAwareBatchDecision[];
  tokenUsageRecords?: TokenUsageRecord[];
  tokenUsageReport?: TokenUsageReport;
}

export type ComplexityLevel = 'low' | 'medium' | 'high';

export interface SourceRequirement {
  id: string;
  text: string;
  category?: string;
  sourceLocation: string;
  inferredId: boolean;
}

export interface SpecificationMetadata {
  id: string;
  name: string;
  domain?: string;
  description?: string;
  dependencies: string[];
  softDependencies?: string[];
  uncertainDependencies?: string[];
  relatedSpecifications?: string[];
  sharedEntities?: string[];
  requirements: string[];
  scenariosCount?: number;
  acceptanceCriteriaCount?: number;
  businessRulesCount?: number;
  priority?: 'high' | 'medium' | 'low';
  complexity?: ComplexityLevel;
  estimatedEffort?: string;
  proposalPrompt?: string;
}

export interface DependencyEdge {
  from: string;
  to: string;
  kind: 'hard' | 'soft' | 'uncertain';
}

export interface DependencyGraphAnalysis {
  specsById: Record<string, SpecificationMetadata>;
  executionOrder: string[];
  levels: string[][];
  hardEdges: DependencyEdge[];
  softEdges: DependencyEdge[];
  uncertainEdges: DependencyEdge[];
  cycles: string[][];
  missingReferences: Array<{ specId: string; missingDependency: string }>;
  valid: boolean;
}

export interface SemanticGroup {
  groupId: string;
  name: string;
  domain: string;
  rationale: string;
  specIds: string[];
  totalWorkload: number;
}

export interface ComplexityEstimate {
  specId: string;
  complexity: ComplexityLevel;
  workloadScore: number;
  factors: {
    requirementsCount: number;
    scenariosCount: number;
    acceptanceCriteriaCount: number;
    businessRulesCount: number;
    dependenciesCount: number;
    sharedEntitiesCount: number;
  };
}

export type BatchStrategy = 'fixed' | 'adaptive' | 'token-aware';

export interface AdaptiveBatchConfig {
  strategy: BatchStrategy;
  batchSize?: number;
  minBatchSize: number;
  maxBatchSize: number;
  maxWorkloadPerBatch: number;
  contextBudget?: number;
}

export interface PlannedBatch extends ChangeBatch {
  groupId?: string;
  estimatedWorkload: number;
  complexityBreakdown: Record<ComplexityLevel, number>;
  rationale: string;
}

export interface AdaptiveBatchPlan {
  strategy: BatchStrategy;
  config: AdaptiveBatchConfig;
  estimates: Record<string, ComplexityEstimate>;
  batches: PlannedBatch[];
  planFingerprint: string;
}

export type ConsistencySeverity = 'critical' | 'warning' | 'info';

export interface ConsistencyFinding {
  id: string;
  severity: ConsistencySeverity;
  category:
    | 'terminology-mismatch'
    | 'business-rule-conflict'
    | 'dependency-mismatch'
    | 'data-inconsistency'
    | 'duplicate-requirement'
    | 'traceability-gap'
    | 'completeness';
  specifications: string[];
  description: string;
  evidence: string[];
  recommendation: string;
  status: 'open' | 'resolved' | 'accepted';
}

export interface ConsistencyReviewReport {
  status: 'clean' | 'issues_found';
  summary: {
    critical: number;
    warning: number;
    info: number;
  };
  findings: ConsistencyFinding[];
  reviewedAt: string;
}

export interface RequirementCoverageReport {
  totalSourceRequirements: number;
  mappedRequirements: number;
  unmappedRequirements: number;
  unmappedIds: string[];
  unsupportedSpecs: string[];
  duplicateCoverage: Array<{ requirementId: string; specifications: string[] }>;
  coveragePercent: number;
}

export interface ProposeAllConfig {
  batchSize: number;
}

export interface ApprovedChangeSpec {
  changeId: string;
  title?: string;
  purpose?: string;
  requirements?: string[];
  dependencies?: string[];
  prompt?: string;
}

export interface CachedArtifactInstruction {
  id: string;
  instruction: string;
  template?: string;
  description?: string;
  outputPathPattern: string;
  dependencies: string[];
  rules?: string[];
}

/**
 * Reusable, execution-scoped schema instruction pack.
 * Contains ONLY schema-level instructions, rules, templates, and build order
 * (no change-specific paths or dependency content).
 */
export interface SchemaInstructionPack {
  schemaName: string;
  projectRoot: string;
  buildOrder: string[];
  applyRequires: string[];
  context?: string;
  artifacts: Record<string, CachedArtifactInstruction>;
  reusableRules: Record<string, string[]>;
}

/**
 * Change-specific generation context prepared for a single change.
 */
export interface ChangeGenerationContext {
  changeId: string;
  changeDir: string;
  schemaName: string;
  artifactPaths: Record<string, string>;
  dependencies: Record<string, string[]>;
  status: Record<string, 'done' | 'ready' | 'blocked'>;
  alreadyExisted: boolean;
}

export interface ChangeBatch {
  batchId: string;
  batchIndex: number;
  changeIds: string[];
}

export interface PreparedChangeFailure {
  changeId: string;
  error: string;
}

export interface PreparationResult {
  projectRoot: string;
  changesDir: string;
  specsDir: string;
  schemaName: string;
  config: ProposeAllConfig;
  instructionPack: SchemaInstructionPack;
  preparedChanges: Record<string, ChangeGenerationContext>;
  batches: ChangeBatch[];
  preparationFailures: PreparedChangeFailure[];
}

export interface GeneratedArtifact {
  changeId: string;
  artifactType: string;
  outputPath: string;
  content: string;
}

export interface GeneratedBatch {
  batchId: string;
  artifacts: GeneratedArtifact[];
}

export interface ArtifactWriteError {
  changeId: string;
  artifactType: string;
  outputPath: string;
  error: string;
}

export interface BatchWriteResult {
  batchId: string;
  writtenFiles: string[];
  skippedExistingFiles: string[];
  errors: ArtifactWriteError[];
  failedChangeIds: string[];
}

export interface ChangeValidationOutcome {
  changeId: string;
  valid: boolean;
  errors: string[];
  warnings: string[];
}

export interface ProposeAllExecutionSummary {
  schemaName: string;
  batchSize: number;
  totalRequested: number;
  generatedChangeIds: string[];
  validatedChangeIds: string[];
  preparationFailures: PreparedChangeFailure[];
  generationFailures: Array<{ changeId: string; error: string }>;
  writeFailures: ArtifactWriteError[];
  validationFailures: ChangeValidationOutcome[];
}

