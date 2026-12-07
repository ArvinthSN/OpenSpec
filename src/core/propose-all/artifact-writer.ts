/**
 * TypeScript Artifact File Writer
 *
 * Validates generated artifact metadata and paths against prepared
 * OpenSpec contexts, prevents path traversal and cross-change writes,
 * protects existing non-empty files, and writes Markdown content safely.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import picomatch from 'picomatch';
import { FileSystemUtils } from '../../utils/file-system.js';
import type {
  ArtifactWriteError,
  BatchWriteResult,
  ChangeGenerationContext,
  GeneratedArtifact,
  GeneratedBatch,
  SchemaInstructionPack,
} from './types.js';

export interface WriteGeneratedArtifactsOptions {
  preparedChanges: Record<string, ChangeGenerationContext>;
  instructionPack: SchemaInstructionPack;
  /** Allow overwriting existing non-empty files (defaults to false). */
  overwrite?: boolean;
}

function isGlobPattern(pattern: string): boolean {
  return /[*?[\]{}]/.test(pattern);
}

/**
 * Resolves and validates an artifact's target path against its prepared change context.
 */
export function resolveAndValidateArtifactPath(
  artifact: GeneratedArtifact,
  changeContext: ChangeGenerationContext,
  instructionPack: SchemaInstructionPack
): string {
  const artifactDef = instructionPack.artifacts[artifact.artifactType];
  if (!artifactDef) {
    throw new Error(
      `Unknown artifactType '${artifact.artifactType}' for schema '${instructionPack.schemaName}'.`
    );
  }

  const rawOutputPath = artifact.outputPath?.trim();
  if (!rawOutputPath) {
    throw new Error(`Missing outputPath for artifact '${artifact.artifactType}'.`);
  }

  const changeDir = path.resolve(changeContext.changeDir);
  const resolvedTarget = path.isAbsolute(rawOutputPath)
    ? path.resolve(rawOutputPath)
    : path.resolve(changeDir, rawOutputPath);

  // Prevent path traversal and cross-change directory writes
  FileSystemUtils.assertPathWithin(changeDir, resolvedTarget);

  const pattern = artifactDef.outputPathPattern;
  if (isGlobPattern(pattern)) {
    const relFromChange = path.relative(changeDir, resolvedTarget).replace(/\\/g, '/');
    const matcher = picomatch(pattern.replace(/\\/g, '/'));
    if (!matcher(relFromChange)) {
      throw new Error(
        `Artifact path '${relFromChange}' does not match schema pattern '${pattern}'.`
      );
    }
  } else {
    const expectedPath = path.resolve(
      changeContext.artifactPaths[artifact.artifactType] ??
        path.join(changeDir, pattern)
    );
    if (resolvedTarget !== expectedPath) {
      throw new Error(
        `Artifact path '${resolvedTarget}' does not match expected path '${expectedPath}'.`
      );
    }
  }

  return resolvedTarget;
}

async function isExistingNonEmptyFile(filePath: string): Promise<boolean> {
  try {
    const stat = await fs.stat(filePath);
    return stat.isFile() && stat.size > 0;
  } catch {
    return false;
  }
}

/**
 * Writes a batch of generated artifacts to disk after validating metadata,
 * path containment, duplicates, and existing-file protection.
 */
export async function writeGeneratedArtifacts(
  batch: GeneratedBatch,
  options: WriteGeneratedArtifactsOptions
): Promise<BatchWriteResult> {
  const writtenFiles: string[] = [];
  const skippedExistingFiles: string[] = [];
  const errors: ArtifactWriteError[] = [];
  const failedChangeSet = new Set<string>();
  const seenPaths = new Set<string>();

  for (const artifact of batch.artifacts) {
    const changeContext = options.preparedChanges[artifact.changeId];
    if (!changeContext) {
      errors.push({
        changeId: artifact.changeId,
        artifactType: artifact.artifactType,
        outputPath: artifact.outputPath ?? '',
        error: `Change '${artifact.changeId}' is not in the prepared change manifest.`,
      });
      failedChangeSet.add(artifact.changeId);
      continue;
    }

    if (typeof artifact.content !== 'string' || artifact.content.trim().length === 0) {
      errors.push({
        changeId: artifact.changeId,
        artifactType: artifact.artifactType,
        outputPath: artifact.outputPath ?? '',
        error: `Missing or empty content for '${artifact.artifactType}' in change '${artifact.changeId}'.`,
      });
      failedChangeSet.add(artifact.changeId);
      continue;
    }

    let resolvedPath: string;
    try {
      resolvedPath = resolveAndValidateArtifactPath(
        artifact,
        changeContext,
        options.instructionPack
      );
    } catch (error) {
      errors.push({
        changeId: artifact.changeId,
        artifactType: artifact.artifactType,
        outputPath: artifact.outputPath ?? '',
        error: (error as Error).message,
      });
      failedChangeSet.add(artifact.changeId);
      continue;
    }

    const normalizedKey = process.platform === 'win32' ? resolvedPath.toLowerCase() : resolvedPath;
    if (seenPaths.has(normalizedKey)) {
      errors.push({
        changeId: artifact.changeId,
        artifactType: artifact.artifactType,
        outputPath: resolvedPath,
        error: `Duplicate artifact output path in batch '${batch.batchId}': ${resolvedPath}`,
      });
      failedChangeSet.add(artifact.changeId);
      continue;
    }
    seenPaths.add(normalizedKey);

    try {
      if (!options.overwrite && (await isExistingNonEmptyFile(resolvedPath))) {
        skippedExistingFiles.push(resolvedPath);
        errors.push({
          changeId: artifact.changeId,
          artifactType: artifact.artifactType,
          outputPath: resolvedPath,
          error: `Existing non-empty file protected from overwrite: ${resolvedPath}`,
        });
        failedChangeSet.add(artifact.changeId);
        continue;
      }

      await FileSystemUtils.writeFile(resolvedPath, artifact.content);
      writtenFiles.push(resolvedPath);
    } catch (error) {
      errors.push({
        changeId: artifact.changeId,
        artifactType: artifact.artifactType,
        outputPath: resolvedPath,
        error: (error as Error).message,
      });
      failedChangeSet.add(artifact.changeId);
    }
  }

  return {
    batchId: batch.batchId,
    writtenFiles,
    skippedExistingFiles,
    errors,
    failedChangeIds: [...failedChangeSet],
  };
}

