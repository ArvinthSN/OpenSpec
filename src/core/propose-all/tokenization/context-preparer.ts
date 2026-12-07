/**
 * Intelligent Context Preparation & Safe Reduction
 *
 * Selects only relevant context for each specification (active requirements,
 * direct hard dependencies, shared entities, and schema instructions),
 * optionally summarizing completed dependencies without dropping mandatory rules.
 */

import type { DependencyGraphAnalysis, SpecificationMetadata } from '../types.js';
import type {
  ContextPreparationRecord,
  EstimationMode,
  RuntimeContextProvider,
} from './types.js';
import { countTokensWithAbstraction, type TokenizerRegistry } from './tokenizer.js';

export interface PrepareContextOptions {
  tokenizerId?: string;
  model?: string;
  estimationMode?: EstimationMode;
  registry?: TokenizerRegistry;
  runtimeProvider?: RuntimeContextProvider;
  summarizeCompletedDeps?: boolean;
  completedDepSummaries?: Record<string, string>;
}

/**
 * Builds a structured summary of a specification preserving capabilities,
 * entities, interfaces, rules, and dependencies.
 */
export function summarizeSpecificationContext(spec: SpecificationMetadata): string {
  const parts = [`### Dependency Summary: ${spec.id}`];
  if (spec.description) parts.push(`- Capability: ${spec.description}`);
  if (spec.sharedEntities?.length) {
    parts.push(`- Shared Entities: ${spec.sharedEntities.join(', ')}`);
  }
  if (spec.requirements.length) {
    parts.push(`- Requirements: ${spec.requirements.join(', ')}`);
  }
  if (spec.dependencies.length) {
    parts.push(`- Upstream Dependencies: ${spec.dependencies.join(', ')}`);
  }
  return parts.join('\n');
}

/**
 * Prepares deterministic, relevance-filtered context for a single specification.
 */
export async function prepareSpecificationContext(
  spec: SpecificationMetadata,
  analysis: DependencyGraphAnalysis,
  options: PrepareContextOptions = {}
): Promise<ContextPreparationRecord> {
  const includedSources: ContextPreparationRecord['includedSources'] = [];
  const excludedSources: ContextPreparationRecord['excludedSources'] = [];
  const sections: string[] = [];

  // 1. Always include active specification requirements and prompt
  sections.push(
    `## Specification: ${spec.id}\n` +
      (spec.description ? `Purpose: ${spec.description}\n` : '') +
      `Requirements: ${spec.requirements.join(', ')}\n` +
      (spec.proposalPrompt ? `Prompt:\n${spec.proposalPrompt}` : '')
  );
  includedSources.push({
    source: `spec:${spec.id}`,
    reason: 'Active specification requirements and prompt (mandatory)',
  });

  // 2. Include direct hard dependencies (summarized if completed and enabled)
  const hardDeps = new Set(spec.dependencies);
  for (const depId of spec.dependencies) {
    const depSpec = analysis.specsById[depId];
    if (!depSpec) continue;

    if (options.summarizeCompletedDeps) {
      const customSummary = options.completedDepSummaries?.[depId];
      sections.push(customSummary ?? summarizeSpecificationContext(depSpec));
      includedSources.push({
        source: `dep:${depId}`,
        reason: 'Direct hard dependency (structured summary)',
        summarized: true,
      });
    } else {
      sections.push(
        `### Hard Dependency: ${depSpec.id}\n` +
          (depSpec.description ? `Purpose: ${depSpec.description}\n` : '') +
          `Requirements: ${depSpec.requirements.join(', ')}\n` +
          (depSpec.sharedEntities?.length
            ? `Shared Entities: ${depSpec.sharedEntities.join(', ')}\n`
            : '') +
          (depSpec.proposalPrompt ? `Details:\n${depSpec.proposalPrompt}` : '')
      );
      includedSources.push({
        source: `dep:${depId}`,
        reason: 'Direct hard dependency (full context)',
        summarized: false,
      });
    }
  }

  // 3. Include shared entities summary from related specs; exclude unrelated specs
  const relatedIds = new Set([
    ...(spec.softDependencies ?? []),
    ...(spec.relatedSpecifications ?? []),
  ]);

  for (const [otherId, otherSpec] of Object.entries(analysis.specsById)) {
    if (otherId === spec.id || hardDeps.has(otherId)) continue;
    if (relatedIds.has(otherId)) {
      sections.push(summarizeSpecificationContext(otherSpec));
      includedSources.push({
        source: `related:${otherId}`,
        reason: 'Related specification summary',
        summarized: true,
      });
    } else {
      excludedSources.push({
        source: `spec:${otherId}`,
        reason: 'Unrelated to active specification and not a direct hard dependency',
      });
    }
  }

  const preparedText = sections.join('\n\n');
  const count = await countTokensWithAbstraction(preparedText, {
    tokenizerId: options.tokenizerId,
    model: options.model,
    estimationMode: options.estimationMode,
    registry: options.registry,
    runtimeProvider: options.runtimeProvider,
  });

  return {
    specId: spec.id,
    includedSources,
    excludedSources,
    preparedText,
    estimatedInputTokens: count.tokens,
    measurement: count.measurement,
  };
}

