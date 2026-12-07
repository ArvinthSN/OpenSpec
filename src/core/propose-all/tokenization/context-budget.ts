/**
 * Model Context Configuration & Context Budget Calculation
 */

import * as fs from 'node:fs';
import * as path from 'node:path';
import { parse as parseYaml } from 'yaml';
import type { SchemaInstructionPack, SpecificationMetadata } from '../types.js';
import type {
  ContextBudgetReport,
  EstimationMode,
  ModelContextConfig,
  PricingConfig,
  RuntimeContextInfo,
  RuntimeContextProvider,
  RuntimeContextUsage,
} from './types.js';
import { countTokensWithAbstraction, type TokenizerRegistry } from './tokenizer.js';

export const DEFAULT_SAFETY_MARGIN = 0.15;
export const DEFAULT_ESTIMATION_MODE: EstimationMode = 'auto';

export class TokenBudgetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TokenBudgetError';
  }
}

export interface ProjectProposeAllContextYaml {
  model?: string;
  tokenizer?: string;
  contextWindow?: number;
  maxInputTokens?: number;
  maxOutputTokens?: number;
  safetyMargin?: number;
  outputReservation?: number;
  estimationMode?: EstimationMode;
  pricing?: PricingConfig;
}

/**
 * Reads optional `proposeAll.context` settings from `openspec/config.yaml` (or `.yml`).
 */
export function readProjectProposeAllContextConfig(
  projectRoot: string
): ProjectProposeAllContextYaml | undefined {
  for (const name of ['config.yaml', 'config.yml']) {
    const filePath = path.join(path.resolve(projectRoot), 'openspec', name);
    try {
      if (!fs.existsSync(filePath)) continue;
      const parsed = parseYaml(fs.readFileSync(filePath, 'utf8')) as Record<string, unknown> | null;
      const proposeAll = parsed?.proposeAll as Record<string, unknown> | undefined;
      if (proposeAll?.context && typeof proposeAll.context === 'object') {
        return proposeAll.context as ProjectProposeAllContextYaml;
      }
    } catch {
      // Ignore unparseable config here; validator handles config errors
    }
  }
  return undefined;
}

function assertPositiveIntOrUndefined(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num <= 0) {
    throw new TokenBudgetError(`Invalid ${name} '${String(value)}'. Expected a positive integer.`);
  }
  return num;
}

function assertNonNegativeIntOrUndefined(value: unknown, name: string): number | undefined {
  if (value === undefined) return undefined;
  const num = Number(value);
  if (!Number.isFinite(num) || !Number.isInteger(num) || num < 0) {
    throw new TokenBudgetError(`Invalid ${name} '${String(value)}'. Expected a non-negative integer.`);
  }
  return num;
}

/**
 * Resolves ModelContextConfig using strict precedence:
 * 1. Explicit CLI overrides
 * 2. Host-runtime info
 * 3. Project config (`openspec/config.yaml`)
 * 4. Safe defaults (never inventing model window limits)
 */
export function resolveModelContextConfig(options: {
  cliOverrides?: Partial<ModelContextConfig>;
  runtimeInfo?: RuntimeContextInfo;
  projectConfig?: ProjectProposeAllContextYaml;
}): ModelContextConfig {
  const cli = options.cliOverrides ?? {};
  const rt = options.runtimeInfo ?? {};
  const proj = options.projectConfig ?? {};

  const safetyMargin = cli.safetyMargin ?? proj.safetyMargin ?? DEFAULT_SAFETY_MARGIN;
  if (typeof safetyMargin !== 'number' || Number.isNaN(safetyMargin) || safetyMargin < 0 || safetyMargin >= 0.8) {
    throw new TokenBudgetError(
      `Invalid safetyMargin '${String(safetyMargin)}'. Expected a number in [0, 0.8).`
    );
  }

  const estimationMode = (cli.estimationMode ?? proj.estimationMode ?? DEFAULT_ESTIMATION_MODE) as EstimationMode;
  if (!['auto', 'exact', 'estimated'].includes(estimationMode)) {
    throw new TokenBudgetError(
      `Invalid estimationMode '${String(estimationMode)}'. Expected 'auto', 'exact', or 'estimated'.`
    );
  }

  const contextWindow = assertPositiveIntOrUndefined(
    cli.contextWindow ?? rt.contextWindow ?? proj.contextWindow,
    'contextWindow'
  );
  const maxInputTokens = assertPositiveIntOrUndefined(
    cli.maxInputTokens ?? rt.maxInputTokens ?? proj.maxInputTokens,
    'maxInputTokens'
  );
  const maxOutputTokens = assertPositiveIntOrUndefined(
    cli.maxOutputTokens ?? rt.maxOutputTokens ?? proj.maxOutputTokens,
    'maxOutputTokens'
  );
  const outputReservation = assertNonNegativeIntOrUndefined(
    cli.outputReservation ?? proj.outputReservation,
    'outputReservation'
  );

  if (contextWindow && maxInputTokens && maxInputTokens > contextWindow) {
    throw new TokenBudgetError(
      `Impossible budget: maxInputTokens (${maxInputTokens}) exceeds contextWindow (${contextWindow}).`
    );
  }
  if (contextWindow && outputReservation !== undefined && outputReservation >= contextWindow) {
    throw new TokenBudgetError(
      `Impossible budget: outputReservation (${outputReservation}) must be less than contextWindow (${contextWindow}).`
    );
  }

  return {
    model: cli.model ?? rt.model ?? proj.model,
    tokenizer: cli.tokenizer ?? rt.tokenizer ?? proj.tokenizer,
    ...(contextWindow !== undefined ? { contextWindow } : {}),
    ...(maxInputTokens !== undefined ? { maxInputTokens } : {}),
    ...(maxOutputTokens !== undefined ? { maxOutputTokens } : {}),
    safetyMargin,
    ...(outputReservation !== undefined ? { outputReservation } : {}),
    estimationMode,
    ...(cli.pricing ?? proj.pricing ? { pricing: cli.pricing ?? proj.pricing } : {}),
  };
}

/**
 * Estimates required output tokens for a specification based on schema artifacts,
 * requirement count, scenarios, acceptance criteria, and business rules.
 */
export function estimateArtifactOutputTokens(
  spec: SpecificationMetadata,
  instructionPack: SchemaInstructionPack
): number {
  const artifactCount = Math.max(1, instructionPack.buildOrder.length);
  const reqCount = Math.max(1, spec.requirements.length);
  const scenarios = spec.scenariosCount ?? reqCount * 2;
  const criteria = spec.acceptanceCriteriaCount ?? reqCount;
  const rules = spec.businessRulesCount ?? 0;

  // Base per-artifact structure + content scaled by requirements/scenarios/rules
  const basePerArtifact = 220;
  const contentTokens = reqCount * 160 + scenarios * 85 + criteria * 45 + rules * 65;
  return artifactCount * basePerArtifact + contentTokens;
}

/**
 * Calculates the usable input context budget before executing a batch.
 * Never double-counts system instructions if runtime already reports total input tokens.
 */
export async function calculateContextBudget(options: {
  config: ModelContextConfig;
  instructionPack?: SchemaInstructionPack;
  runtimeProvider?: RuntimeContextProvider;
  runtimeInfo?: RuntimeContextInfo;
  runtimeUsage?: RuntimeContextUsage;
  registry?: TokenizerRegistry;
  plannedOutputReservation?: number;
}): Promise<ContextBudgetReport> {
  const { config } = options;
  const runtimeInfo = options.runtimeInfo ?? (await options.runtimeProvider?.getModelInfo?.());
  const runtimeUsage = options.runtimeUsage ?? (await options.runtimeProvider?.getContextUsage?.());

  // Measure schema/system instruction overhead locally unless runtime already reports aggregate input
  let systemInstructionTokens = 0;
  let measurement: ContextBudgetReport['measurement'] = 'estimated';
  let tokenizerId = config.tokenizer ?? 'fallback-heuristic';
  let tokenizerVersion = '1.0.0';

  if (options.instructionPack) {
    const schemaText = [
      options.instructionPack.context ?? '',
      ...Object.values(options.instructionPack.artifacts).map(
        (a) => `${a.instruction}\n${a.template ?? ''}\n${(a.rules ?? []).join('\n')}`
      ),
    ].join('\n');

    const count = await countTokensWithAbstraction(schemaText, {
      tokenizerId: config.tokenizer,
      model: config.model,
      estimationMode: config.estimationMode,
      registry: options.registry,
      runtimeProvider: options.runtimeProvider,
    });
    systemInstructionTokens = count.tokens;
    measurement = count.measurement;
    tokenizerId = count.tokenizerId;
    tokenizerVersion = count.tokenizerVersion;
  }

  const effectiveWindow = config.contextWindow ?? runtimeInfo?.contextWindow ?? null;
  const effectiveMaxInput = config.maxInputTokens ?? runtimeInfo?.maxInputTokens ?? null;
  const effectiveMaxOutput = config.maxOutputTokens ?? runtimeInfo?.maxOutputTokens ?? null;
  const reservedOutputTokens = options.plannedOutputReservation ?? config.outputReservation ?? 0;

  if (effectiveMaxOutput !== null && reservedOutputTokens > effectiveMaxOutput) {
    throw new TokenBudgetError(
      `Reserved output tokens (${reservedOutputTokens}) exceed maxOutputTokens (${effectiveMaxOutput}).`
    );
  }

  const safetyMarginTokens = effectiveWindow
    ? Math.round(effectiveWindow * config.safetyMargin)
    : effectiveMaxInput
      ? Math.round(effectiveMaxInput * config.safetyMargin)
      : 0;

  const runtimeContextTokens =
    runtimeUsage?.inputTokens !== undefined ? runtimeUsage.inputTokens : null;

  let availableInputBudget: number | null = null;
  if (runtimeInfo?.remainingContextTokens !== undefined) {
    // Host runtime explicitly reported remaining capacity; subtract only safety & output reservation
    availableInputBudget =
      runtimeInfo.remainingContextTokens - safetyMarginTokens - reservedOutputTokens;
  } else if (effectiveWindow !== null) {
    // Avoid double-counting systemInstructionTokens when runtimeUsage already includes full request
    const fixedInputOverhead =
      runtimeContextTokens !== null ? runtimeContextTokens : systemInstructionTokens;
    availableInputBudget =
      effectiveWindow - fixedInputOverhead - safetyMarginTokens - reservedOutputTokens;
  } else if (effectiveMaxInput !== null) {
    const fixedInputOverhead =
      runtimeContextTokens !== null ? runtimeContextTokens : systemInstructionTokens;
    availableInputBudget = effectiveMaxInput - fixedInputOverhead - safetyMarginTokens;
  }

  if (availableInputBudget !== null && availableInputBudget <= 0) {
    throw new TokenBudgetError(
      `Impossible context budget: availableInputBudget is ${availableInputBudget} (window=${String(effectiveWindow)}, maxInput=${String(effectiveMaxInput)}, reservedOutput=${reservedOutputTokens}, safetyMargin=${safetyMarginTokens}, overhead=${runtimeContextTokens ?? systemInstructionTokens}).`
    );
  }

  const unknownOverheadNote =
    runtimeContextTokens === null && runtimeInfo?.remainingContextTokens === undefined
      ? 'External host runtime conversation/tool overhead is not exposed by the CLI and is excluded from this calculation.'
      : undefined;

  return {
    model: config.model ?? runtimeInfo?.model ?? 'unknown',
    tokenizer: tokenizerId,
    tokenizerVersion,
    contextWindow: effectiveWindow,
    maxInputTokens: effectiveMaxInput,
    maxOutputTokens: effectiveMaxOutput,
    runtimeContextTokens,
    systemInstructionTokens,
    safetyMarginTokens,
    reservedOutputTokens,
    availableInputBudget,
    measurement: runtimeUsage?.measurement ?? measurement,
    ...(unknownOverheadNote ? { unknownOverheadNote } : {}),
  };
}

