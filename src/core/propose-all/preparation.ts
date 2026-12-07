/**
 * Preparation & Batching Engine
 *
 * Handles deterministic OpenSpec preparation in TypeScript:
 * - Resolves project root and active schema
 * - Loads cached schema instruction pack once
 * - Scaffolds change directories via existing `createChange()` utility
 * - Resolves change-specific artifact paths and dependency statuses
 * - Divides approved changes into bounded batches (default size: 3)
 */

import * as path from 'node:path';
import { createChange, validateChangeName } from '../../utils/change-utils.js';
import { FileSystemUtils } from '../../utils/file-system.js';
import { readProjectConfig } from '../project-config.js';
import { resolveArtifactOutputPath } from '../artifact-graph/outputs.js';
import { detectCompleted } from '../artifact-graph/state.js';
import { resolveSchema } from '../artifact-graph/resolver.js';
import { ArtifactGraph } from '../artifact-graph/graph.js';
import { SchemaInstructionCache } from './instruction-cache.js';
import {
  DEFAULT_PROPOSE_ALL_BATCH_SIZE,
  type ChangeBatch,
  type ChangeGenerationContext,
  type PreparationResult,
  type PreparedChangeFailure,
  type ProposeAllConfig,
  type SchemaInstructionPack,
} from './types.js';

export function resolveProposeAllConfig(batchSize?: number): ProposeAllConfig {
  const effective = batchSize ?? DEFAULT_PROPOSE_ALL_BATCH_SIZE;
  if (!Number.isInteger(effective) || effective < 1) {
    throw new Error(`Invalid batchSize "${String(batchSize)}". Expected a positive integer.`);
  }
  return { batchSize: effective };
}

/**
 * Divides an ordered list of change IDs into bounded batches.
 */
export function createBatches(
  changeIds: readonly string[],
  batchSize: number = DEFAULT_PROPOSE_ALL_BATCH_SIZE
): ChangeBatch[] {
  const { batchSize: validSize } = resolveProposeAllConfig(batchSize);
  if (changeIds.length === 0) {
    return [];
  }

  const batches: ChangeBatch[] = [];
  for (let i = 0; i < changeIds.length; i += validSize) {
    const slice = changeIds.slice(i, i + validSize);
    const batchIndex = batches.length + 1;
    batches.push({
      batchId: `batch-${batchIndex}`,
      batchIndex,
      changeIds: [...slice],
    });
  }
  return batches;
}

export interface PrepareAllChangesOptions {
  projectRoot: string;
  changesDir?: string;
  specsDir?: string;
  schemaName?: string;
  batchSize?: number;
  instructionCache?: SchemaInstructionCache;
  /** Allow reusing an already-existing change directory instead of failing. */
  allowExisting?: boolean;
}

/**
 * Resolves the effective schema name from explicit override, project config, or `spec-driven`.
 */
export function resolveActiveSchemaName(projectRoot: string, explicitSchema?: string): string {
  if (explicitSchema && explicitSchema.trim().length > 0) {
    return explicitSchema.trim();
  }
  const projectConfig = readProjectConfig(projectRoot);
  return projectConfig?.schema?.trim() || 'spec-driven';
}

/**
 * Prepares all approved changes in TypeScript before LLM artifact generation starts.
 */
export async function prepareAllChanges(
  changeIds: readonly string[],
  options: PrepareAllChangesOptions
): Promise<PreparationResult> {
  const projectRoot = path.resolve(options.projectRoot);
  const changesDir = options.changesDir ?? path.join(projectRoot, 'openspec', 'changes');
  const specsDir = options.specsDir ?? path.join(projectRoot, 'openspec', 'specs');
  const config = resolveProposeAllConfig(options.batchSize);
  const schemaName = resolveActiveSchemaName(projectRoot, options.schemaName);

  const projectConfig = readProjectConfig(projectRoot);
  const cache = options.instructionCache ?? new SchemaInstructionCache();
  const instructionPack: SchemaInstructionPack = cache.load(schemaName, projectRoot, projectConfig);

  const schema = resolveSchema(schemaName, projectRoot);
  const graph = ArtifactGraph.fromSchema(schema);

  const preparedChanges: Record<string, ChangeGenerationContext> = {};
  const preparationFailures: PreparedChangeFailure[] = [];
  const readyChangeIds: string[] = [];
  const seen = new Set<string>();

  for (const rawId of changeIds) {
    const changeId = rawId.trim();
    if (!changeId || seen.has(changeId)) {
      continue;
    }
    seen.add(changeId);

    const validation = validateChangeName(changeId);
    if (!validation.valid) {
      preparationFailures.push({
        changeId,
        error: validation.error ?? `Invalid change name "${changeId}"`,
      });
      continue;
    }

    const changeDir = path.join(changesDir, changeId);
    const alreadyExisted = await FileSystemUtils.directoryExists(changeDir);

    if (alreadyExisted && !options.allowExisting) {
      preparationFailures.push({
        changeId,
        error: `Change '${changeId}' already exists at ${changeDir}`,
      });
      continue;
    }

    try {
      if (!alreadyExisted) {
        await createChange(projectRoot, changeId, {
          schema: schemaName,
          changesDir,
        });
      }

      const completed = await detectCompleted(graph, changeDir);
      const artifactPaths: Record<string, string> = {};
      const dependencies: Record<string, string[]> = {};
      const status: Record<string, 'done' | 'ready' | 'blocked'> = {};

      for (const artifactId of instructionPack.buildOrder) {
        const cachedArtifact = instructionPack.artifacts[artifactId];
        if (!cachedArtifact) continue;

        artifactPaths[artifactId] = resolveArtifactOutputPath(
          changeDir,
          cachedArtifact.outputPathPattern
        );
        dependencies[artifactId] = [...cachedArtifact.dependencies];

        if (completed.has(artifactId)) {
          status[artifactId] = 'done';
        } else if (cachedArtifact.dependencies.every((dep) => completed.has(dep))) {
          status[artifactId] = 'ready';
        } else {
          status[artifactId] = 'blocked';
        }
      }

      preparedChanges[changeId] = {
        changeId,
        changeDir,
        schemaName: instructionPack.schemaName,
        artifactPaths,
        dependencies,
        status,
        alreadyExisted,
      };
      readyChangeIds.push(changeId);
    } catch (error) {
      preparationFailures.push({
        changeId,
        error: (error as Error).message,
      });
    }
  }

  const batches = createBatches(readyChangeIds, config.batchSize);

  return {
    projectRoot,
    changesDir,
    specsDir,
    schemaName: instructionPack.schemaName,
    config,
    instructionPack,
    preparedChanges,
    batches,
    preparationFailures,
  };
}

