/**
 * Schema Instruction Cache
 *
 * Loads and caches reusable schema-level artifact instructions, templates,
 * build order, and project rules once per `propose-all` execution.
 *
 * Strictly separates reusable schema-level data from change-specific paths
 * and dependency content.
 */

import * as path from 'node:path';
import { ArtifactGraph } from '../artifact-graph/graph.js';
import { loadTemplate } from '../artifact-graph/instruction-loader.js';
import { resolveSchema } from '../artifact-graph/resolver.js';
import { readProjectConfig, type ProjectConfig } from '../project-config.js';
import type { CachedArtifactInstruction, SchemaInstructionPack } from './types.js';

export class SchemaInstructionCache {
  private readonly cache = new Map<string, SchemaInstructionPack>();

  private buildCacheKey(schemaName: string, projectRoot: string): string {
    return `${path.resolve(projectRoot)}::${schemaName}`;
  }

  has(schemaName: string, projectRoot: string): boolean {
    return this.cache.has(this.buildCacheKey(schemaName, projectRoot));
  }

  get(schemaName: string, projectRoot: string): SchemaInstructionPack | undefined {
    return this.cache.get(this.buildCacheKey(schemaName, projectRoot));
  }

  clear(): void {
    this.cache.clear();
  }

  /**
   * Loads (or returns cached) reusable schema instruction pack for `schemaName`.
   */
  load(
    schemaName: string,
    projectRoot: string,
    projectConfigOverride?: ProjectConfig | null
  ): SchemaInstructionPack {
    const key = this.buildCacheKey(schemaName, projectRoot);
    const cached = this.cache.get(key);
    if (cached) {
      return cached;
    }

    const pack = buildSchemaInstructionPack(schemaName, projectRoot, projectConfigOverride);
    this.cache.set(key, pack);
    return pack;
  }
}

/**
 * Resolves schema, artifact graph, templates, and rules into a reusable instruction pack.
 */
export function buildSchemaInstructionPack(
  schemaName: string,
  projectRoot: string,
  projectConfigOverride?: ProjectConfig | null
): SchemaInstructionPack {
  const schema = resolveSchema(schemaName, projectRoot);
  const graph = ArtifactGraph.fromSchema(schema);
  const buildOrder = graph.getBuildOrder();

  let projectConfig = projectConfigOverride;
  if (projectConfig === undefined) {
    try {
      projectConfig = readProjectConfig(projectRoot);
    } catch {
      projectConfig = null;
    }
  }

  const context = projectConfig?.context?.trim() || undefined;
  const artifacts: Record<string, CachedArtifactInstruction> = {};
  const reusableRules: Record<string, string[]> = {};

  for (const artifactId of buildOrder) {
    const artifact = graph.getArtifact(artifactId);
    if (!artifact) {
      continue;
    }

    const template = loadTemplate(schema.name, artifact.template, projectRoot);
    const rules =
      projectConfig?.rules && Object.hasOwn(projectConfig.rules, artifactId)
        ? [...projectConfig.rules[artifactId]]
        : undefined;

    if (rules && rules.length > 0) {
      reusableRules[artifactId] = rules;
    }

    artifacts[artifactId] = {
      id: artifact.id,
      instruction: artifact.instruction ?? '',
      template,
      description: artifact.description,
      outputPathPattern: artifact.generates,
      dependencies: [...artifact.requires],
      ...(rules && rules.length > 0 ? { rules } : {}),
    };
  }

  return {
    schemaName: schema.name,
    projectRoot: path.resolve(projectRoot),
    buildOrder,
    applyRequires: [...(schema.apply?.requires ?? [])],
    ...(context ? { context } : {}),
    artifacts,
    reusableRules,
  };
}

