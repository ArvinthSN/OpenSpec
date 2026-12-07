/**
 * Intelligent Specification Dependency Analysis, Semantic Grouping, and Adaptive Batching
 */

import * as crypto from 'node:crypto';
import {
  DEFAULT_PROPOSE_ALL_BATCH_SIZE,
  type AdaptiveBatchConfig,
  type AdaptiveBatchPlan,
  type ComplexityEstimate,
  type ComplexityLevel,
  type DependencyEdge,
  type DependencyGraphAnalysis,
  type PlannedBatch,
  type SemanticGroup,
  type SpecificationMetadata,
} from './types.js';

export const DEFAULT_ADAPTIVE_CONFIG: AdaptiveBatchConfig = {
  strategy: 'adaptive',
  minBatchSize: 1,
  maxBatchSize: 4,
  maxWorkloadPerBatch: 40,
};

/**
 * Analyzes hard, soft, and uncertain dependencies among specifications,
 * detects missing references and cycles, and computes deterministic topological order.
 */
export function analyzeDependencies(
  specifications: readonly SpecificationMetadata[]
): DependencyGraphAnalysis {
  const specsById: Record<string, SpecificationMetadata> = {};
  const inputOrder = new Map<string, number>();

  specifications.forEach((spec, idx) => {
    specsById[spec.id] = spec;
    inputOrder.set(spec.id, idx);
  });

  const hardEdges: DependencyEdge[] = [];
  const softEdges: DependencyEdge[] = [];
  const uncertainEdges: DependencyEdge[] = [];
  const missingReferences: Array<{ specId: string; missingDependency: string }> = [];

  const inDegree = new Map<string, number>();
  const dependents = new Map<string, string[]>();

  for (const spec of specifications) {
    inDegree.set(spec.id, 0);
    dependents.set(spec.id, []);
  }

  for (const spec of specifications) {
    const seenHard = new Set<string>();
    for (const dep of spec.dependencies) {
      if (dep === spec.id) {
        hardEdges.push({ from: dep, to: spec.id, kind: 'hard' });
        continue;
      }
      if (!specsById[dep]) {
        missingReferences.push({ specId: spec.id, missingDependency: dep });
        continue;
      }
      if (!seenHard.has(dep)) {
        seenHard.add(dep);
        hardEdges.push({ from: dep, to: spec.id, kind: 'hard' });
        dependents.get(dep)!.push(spec.id);
        inDegree.set(spec.id, (inDegree.get(spec.id) ?? 0) + 1);
      }
    }

    for (const softDep of [...(spec.softDependencies ?? []), ...(spec.relatedSpecifications ?? [])]) {
      if (softDep !== spec.id && specsById[softDep]) {
        softEdges.push({ from: softDep, to: spec.id, kind: 'soft' });
      }
    }

    for (const uncertainDep of spec.uncertainDependencies ?? []) {
      if (uncertainDep !== spec.id && specsById[uncertainDep]) {
        uncertainEdges.push({ from: uncertainDep, to: spec.id, kind: 'uncertain' });
      }
    }
  }

  // Detect cycles using 3-color DFS
  const color = new Map<string, 0 | 1 | 2>();
  for (const spec of specifications) color.set(spec.id, 0);
  const stack: string[] = [];
  const cycles: string[][] = [];

  const dfs = (node: string) => {
    color.set(node, 1);
    stack.push(node);

    const spec = specsById[node];
    for (const dep of spec.dependencies) {
      if (!specsById[dep]) continue;
      if (dep === node) {
        cycles.push([node, node]);
        continue;
      }
      const c = color.get(dep);
      if (c === 1) {
        const startIdx = stack.indexOf(dep);
        if (startIdx !== -1) {
          cycles.push([...stack.slice(startIdx), dep]);
        }
      } else if (c === 0) {
        dfs(dep);
      }
    }

    stack.pop();
    color.set(node, 2);
  };

  for (const spec of specifications) {
    if (color.get(spec.id) === 0) {
      dfs(spec.id);
    }
  }

  // Kahn's topological sort + wave levels (deterministic via input order)
  const compareOrder = (a: string, b: string) =>
    (inputOrder.get(a) ?? 0) - (inputOrder.get(b) ?? 0);

  let currentWave = specifications
    .map((s) => s.id)
    .filter((id) => (inDegree.get(id) ?? 0) === 0)
    .sort(compareOrder);

  const executionOrder: string[] = [];
  const levels: string[][] = [];

  while (currentWave.length > 0) {
    levels.push([...currentWave]);
    const nextWave: string[] = [];

    for (const id of currentWave) {
      executionOrder.push(id);
      for (const nextId of dependents.get(id) ?? []) {
        const deg = (inDegree.get(nextId) ?? 1) - 1;
        inDegree.set(nextId, deg);
        if (deg === 0) {
          nextWave.push(nextId);
        }
      }
    }

    nextWave.sort(compareOrder);
    currentWave = nextWave;
  }

  const valid = cycles.length === 0 && missingReferences.length === 0 && executionOrder.length === specifications.length;

  return {
    specsById,
    executionOrder,
    levels,
    hardEdges,
    softEdges,
    uncertainEdges,
    cycles,
    missingReferences,
    valid,
  };
}

/**
 * Estimates deterministic complexity and workload score for a single specification.
 */
export function estimateSpecComplexity(spec: SpecificationMetadata): ComplexityEstimate {
  const requirementsCount = spec.requirements.length;
  const scenariosCount = spec.scenariosCount ?? Math.max(1, requirementsCount * 2);
  const acceptanceCriteriaCount = spec.acceptanceCriteriaCount ?? 0;
  const businessRulesCount = spec.businessRulesCount ?? 0;
  const dependenciesCount = spec.dependencies.length;
  const sharedEntitiesCount = spec.sharedEntities?.length ?? 0;

  const workloadScore = Math.round(
    requirementsCount * 4 +
      scenariosCount * 2 +
      acceptanceCriteriaCount * 1.5 +
      businessRulesCount * 2 +
      dependenciesCount * 3 +
      sharedEntitiesCount * 1.5
  );

  let complexity: ComplexityLevel;
  if (spec.complexity) {
    complexity = spec.complexity;
  } else if (workloadScore >= 32) {
    complexity = 'high';
  } else if (workloadScore >= 16) {
    complexity = 'medium';
  } else {
    complexity = 'low';
  }

  return {
    specId: spec.id,
    complexity,
    workloadScore: Math.max(4, workloadScore),
    factors: {
      requirementsCount,
      scenariosCount,
      acceptanceCriteriaCount,
      businessRulesCount,
      dependenciesCount,
      sharedEntitiesCount,
    },
  };
}

function areSpecsSemanticallyRelated(
  a: SpecificationMetadata,
  b: SpecificationMetadata
): { related: boolean; reason: string } {
  if (a.domain && b.domain && a.domain.toLowerCase() === b.domain.toLowerCase()) {
    return { related: true, reason: `shared domain '${a.domain}'` };
  }
  const aRelated = new Set([...(a.softDependencies ?? []), ...(a.relatedSpecifications ?? [])]);
  const bRelated = new Set([...(b.softDependencies ?? []), ...(b.relatedSpecifications ?? [])]);
  if (aRelated.has(b.id) || bRelated.has(a.id)) {
    return { related: true, reason: 'explicit soft relationship' };
  }
  const aEntities = new Set((a.sharedEntities ?? []).map((e) => e.toLowerCase()));
  const shared = (b.sharedEntities ?? []).filter((e) => aEntities.has(e.toLowerCase()));
  if (shared.length >= 2) {
    return { related: true, reason: `shared entities (${shared.join(', ')})` };
  }
  return { related: false, reason: '' };
}

/**
 * Groups specifications semantically while strictly respecting topological dependency order.
 */
export function groupSpecificationsSemantically(
  specifications: readonly SpecificationMetadata[],
  analysis: DependencyGraphAnalysis,
  options: { maxGroupSize?: number } = {}
): SemanticGroup[] {
  const maxGroupSize = options.maxGroupSize ?? 4;
  const order = analysis.executionOrder.length > 0
    ? analysis.executionOrder
    : specifications.map((s) => s.id);

  const estimates: Record<string, ComplexityEstimate> = {};
  for (const spec of specifications) {
    estimates[spec.id] = estimateSpecComplexity(spec);
  }

  // Build groups sequentially along topological order so hard dependencies are never violated.
  const groups: SemanticGroup[] = [];

  for (const specId of order) {
    const spec = analysis.specsById[specId];
    if (!spec) continue;

    const workload = estimates[specId]?.workloadScore ?? 8;
    const domain = spec.domain ?? 'General';
    const currentGroup = groups[groups.length - 1];

    // Check if spec can join the current trailing group without violating hard deps or maxGroupSize
    let canJoinCurrent = false;
    let joinReason = '';
    if (currentGroup && currentGroup.specIds.length < maxGroupSize) {
      const hasHardDepInCurrent = spec.dependencies.some((d) => currentGroup.specIds.includes(d));
      // Allow joining if semantically related AND no hard dependency conflict (or direct chain in same domain)
      for (const memberId of currentGroup.specIds) {
        const member = analysis.specsById[memberId];
        if (!member) continue;
        const rel = areSpecsSemanticallyRelated(member, spec);
        if (rel.related && !hasHardDepInCurrent) {
          canJoinCurrent = true;
          joinReason = rel.reason;
          break;
        }
        if (rel.related && hasHardDepInCurrent && spec.domain && member.domain === spec.domain) {
          canJoinCurrent = true;
          joinReason = `${rel.reason} in topological sequence`;
          break;
        }
      }
    }

    if (canJoinCurrent && currentGroup) {
      currentGroup.specIds.push(specId);
      currentGroup.totalWorkload += workload;
      if (!currentGroup.rationale.includes(joinReason)) {
        currentGroup.rationale += `; ${joinReason}`;
      }
    } else {
      const groupIndex = groups.length + 1;
      groups.push({
        groupId: `group-${groupIndex}`,
        name: `${domain} Group ${groupIndex}`,
        domain,
        rationale: spec.domain
          ? `Grouped by functional domain '${spec.domain}'`
          : `Independent specification '${spec.id}'`,
        specIds: [specId],
        totalWorkload: workload,
      });
    }
  }

  return groups;
}

/**
 * Computes a stable SHA-256 fingerprint for an execution plan + schema + config.
 */
export function computePlanFingerprint(
  schemaName: string,
  executionOrder: readonly string[],
  analysis: DependencyGraphAnalysis,
  config: AdaptiveBatchConfig
): string {
  const canonical = JSON.stringify({
    schemaName,
    executionOrder,
    hardEdges: analysis.hardEdges,
    config,
  });
  return crypto.createHash('sha256').update(canonical, 'utf8').digest('hex').slice(0, 16);
}

/**
 * Creates either fixed or adaptive batches respecting dependency order and complexity limits.
 */
export function createAdaptiveBatches(
  specifications: readonly SpecificationMetadata[],
  analysis: DependencyGraphAnalysis,
  groups: readonly SemanticGroup[],
  options: {
    schemaName?: string;
    strategy?: 'fixed' | 'adaptive';
    batchSize?: number;
    minBatchSize?: number;
    maxBatchSize?: number;
    maxWorkloadPerBatch?: number;
    contextBudget?: number;
  } = {}
): AdaptiveBatchPlan {
  const strategy = options.batchSize !== undefined
    ? 'fixed'
    : (options.strategy ?? 'fixed');

  const minBatchSize = Math.max(1, options.minBatchSize ?? 1);
  const maxBatchSize = Math.max(minBatchSize, options.maxBatchSize ?? 4);

  // If host runtime supplies contextBudget (in approximate chars/tokens), cap workload proportionally
  const budgetWorkloadCap = options.contextBudget
    ? Math.max(12, Math.floor(options.contextBudget / 500))
    : undefined;
  const maxWorkloadPerBatch = Math.min(
    options.maxWorkloadPerBatch ?? DEFAULT_ADAPTIVE_CONFIG.maxWorkloadPerBatch,
    budgetWorkloadCap ?? Number.MAX_SAFE_INTEGER
  );

  const config: AdaptiveBatchConfig = {
    strategy,
    ...(options.batchSize !== undefined ? { batchSize: options.batchSize } : {}),
    minBatchSize,
    maxBatchSize,
    maxWorkloadPerBatch,
    ...(options.contextBudget !== undefined ? { contextBudget: options.contextBudget } : {}),
  };

  const estimates: Record<string, ComplexityEstimate> = {};
  for (const spec of specifications) {
    estimates[spec.id] = estimateSpecComplexity(spec);
  }

  const orderedIds = analysis.executionOrder.length > 0
    ? analysis.executionOrder
    : specifications.map((s) => s.id);

  const specToGroup = new Map<string, SemanticGroup>();
  for (const g of groups) {
    for (const id of g.specIds) {
      specToGroup.set(id, g);
    }
  }

  const batches: PlannedBatch[] = [];
  const makeBreakdown = (ids: readonly string[]): Record<ComplexityLevel, number> => {
    const counts: Record<ComplexityLevel, number> = { low: 0, medium: 0, high: 0 };
    for (const id of ids) {
      const level = estimates[id]?.complexity ?? 'medium';
      counts[level] += 1;
    }
    return counts;
  };

  if (strategy === 'fixed') {
    const fixedSize = options.batchSize ?? DEFAULT_PROPOSE_ALL_BATCH_SIZE;
    if (!Number.isInteger(fixedSize) || fixedSize < 1) {
      throw new Error(`Invalid batchSize "${String(fixedSize)}". Expected a positive integer.`);
    }
    for (let i = 0; i < orderedIds.length; i += fixedSize) {
      const slice = orderedIds.slice(i, i + fixedSize);
      const batchIndex = batches.length + 1;
      const estimatedWorkload = slice.reduce(
        (sum, id) => sum + (estimates[id]?.workloadScore ?? 8),
        0
      );
      batches.push({
        batchId: `batch-${batchIndex}`,
        batchIndex,
        changeIds: slice,
        groupId: specToGroup.get(slice[0])?.groupId,
        estimatedWorkload,
        complexityBreakdown: makeBreakdown(slice),
        rationale: `Fixed batch size ${fixedSize} in topological dependency order`,
      });
    }
  } else {
    // Adaptive complexity-aware packing in topological + semantic order
    let currentIds: string[] = [];
    let currentWorkload = 0;
    let currentGroupId: string | undefined;

    const flush = (rationale: string) => {
      if (currentIds.length === 0) return;
      const batchIndex = batches.length + 1;
      batches.push({
        batchId: `batch-${batchIndex}`,
        batchIndex,
        changeIds: [...currentIds],
        groupId: currentGroupId,
        estimatedWorkload: currentWorkload,
        complexityBreakdown: makeBreakdown(currentIds),
        rationale,
      });
      currentIds = [];
      currentWorkload = 0;
      currentGroupId = undefined;
    };

    for (const id of orderedIds) {
      const est = estimates[id] ?? {
        specId: id,
        complexity: 'medium' as ComplexityLevel,
        workloadScore: 16,
      };
      const group = specToGroup.get(id);

      // Oversized or high-complexity spec gets dedicated batch if current batch already has work
      if (currentIds.length > 0) {
        const wouldExceedCount = currentIds.length >= maxBatchSize;
        const wouldExceedWorkload = currentWorkload + est.workloadScore > maxWorkloadPerBatch;
        const isHighComplexitySplit = est.complexity === 'high' && currentIds.length >= minBatchSize;
        const hasHighInCurrent = currentIds.some((cid) => estimates[cid]?.complexity === 'high');

        if (wouldExceedCount || wouldExceedWorkload || isHighComplexitySplit || hasHighInCurrent) {
          flush(
            hasHighInCurrent
              ? 'Isolated high-complexity specification batch'
              : `Adaptive batch bounded by workload (${currentWorkload}/${maxWorkloadPerBatch})`
          );
        }
      }

      currentIds.push(id);
      currentWorkload += est.workloadScore;
      currentGroupId = currentGroupId ?? group?.groupId;

      if (est.complexity === 'high' || currentWorkload >= maxWorkloadPerBatch) {
        flush(
          est.complexity === 'high'
            ? `High-complexity specification '${id}' isolated (workload ${est.workloadScore})`
            : `Adaptive workload threshold reached (${currentWorkload}/${maxWorkloadPerBatch})`
        );
      }
    }

    flush(`Adaptive batch (workload ${currentWorkload}/${maxWorkloadPerBatch})`);
  }

  const planFingerprint = computePlanFingerprint(
    options.schemaName ?? 'spec-driven',
    orderedIds,
    analysis,
    config
  );

  return {
    strategy,
    config,
    estimates,
    batches,
    planFingerprint,
  };
}

