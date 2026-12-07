/**
 * Tokenizer Implementations & Registry
 *
 * Provides a provider-neutral Tokenizer abstraction, a documented fallback
 * heuristic estimator (never labeled as exact), and a registry for exact
 * or model-specific tokenizer adapters.
 */

import type {
  EstimationMode,
  RuntimeContextProvider,
  TokenCountResult,
  TokenMessage,
  Tokenizer,
} from './types.js';

/**
 * Deterministic, provider-neutral fallback estimator.
 * Combines word/punctuation segmentation with Unicode character density.
 * Always reports `exact = false` (`measurement = 'estimated'`).
 */
export class FallbackHeuristicTokenizer implements Tokenizer {
  readonly id = 'fallback-heuristic';
  readonly version = '1.0.0';
  readonly exact = false;

  async countTokens(input: string): Promise<number> {
    if (!input || input.length === 0) {
      return 0;
    }

    // Count ASCII word/number runs, punctuation/symbols, and non-ASCII characters (CJK/emoji)
    const segments = input.match(/[A-Za-z0-9_]+|[^\sA-Za-z0-9_\u0000-\u007F]|[^\sA-Za-z0-9_]+/gu) ?? [];
    let tokenEstimate = 0;
    for (const seg of segments) {
      if (/^[^\u0000-\u007F]+$/u.test(seg)) {
        // Non-ASCII / CJK / emoji characters typically tokenize at ~1-2 tokens per char
        tokenEstimate += Math.ceil(seg.length * 1.5);
      } else if (seg.length > 8) {
        // Long identifiers/URLs split into multiple subwords
        tokenEstimate += Math.ceil(seg.length / 4);
      } else {
        tokenEstimate += 1;
      }
    }

    const charFloor = Math.ceil(input.length / 4.5);
    return Math.max(1, Math.round((tokenEstimate + charFloor) / 2));
  }

  async countMessages(messages: readonly TokenMessage[]): Promise<number> {
    let total = 0;
    for (const msg of messages) {
      total += 4 + (await this.countTokens(msg.content));
    }
    return total;
  }
}

export class TokenizerRegistry {
  private readonly tokenizers = new Map<string, Tokenizer>();
  private readonly modelMappings = new Map<string, string>();
  private readonly fallback = new FallbackHeuristicTokenizer();

  constructor() {
    this.register(this.fallback);
  }

  register(tokenizer: Tokenizer): void {
    this.tokenizers.set(tokenizer.id, tokenizer);
  }

  mapModelToTokenizer(modelPattern: string, tokenizerId: string): void {
    if (!this.tokenizers.has(tokenizerId)) {
      throw new Error(`Cannot map model '${modelPattern}' to unknown tokenizer '${tokenizerId}'.`);
    }
    this.modelMappings.set(modelPattern.toLowerCase(), tokenizerId);
  }

  get(tokenizerId: string): Tokenizer | undefined {
    return this.tokenizers.get(tokenizerId);
  }

  resolve(options: {
    tokenizerId?: string;
    model?: string;
    estimationMode?: EstimationMode;
  } = {}): Tokenizer {
    const mode = options.estimationMode ?? 'auto';

    if (options.tokenizerId) {
      const explicit = this.tokenizers.get(options.tokenizerId);
      if (!explicit) {
        throw new Error(
          `Unknown tokenizer '${options.tokenizerId}'. Registered tokenizers: ${[...this.tokenizers.keys()].join(', ')}`
        );
      }
      if (mode === 'exact' && !explicit.exact) {
        throw new Error(
          `Estimation mode 'exact' requires an exact tokenizer, but '${explicit.id}' is heuristic.`
        );
      }
      return explicit;
    }

    if (options.model) {
      const modelLower = options.model.toLowerCase();
      for (const [pattern, tid] of this.modelMappings.entries()) {
        if (modelLower.includes(pattern)) {
          const mapped = this.tokenizers.get(tid);
          if (mapped && (mode !== 'exact' || mapped.exact)) {
            return mapped;
          }
        }
      }
    }

    if (mode === 'exact') {
      throw new Error(
        `Estimation mode 'exact' was requested, but no exact tokenizer is registered for model '${options.model ?? 'unspecified'}'.`
      );
    }

    return this.fallback;
  }
}

export const defaultTokenizerRegistry = new TokenizerRegistry();

/**
 * Counts tokens using runtime provider (if available and not forced to estimated),
 * registered exact tokenizer, or fallback heuristic estimator.
 */
export async function countTokensWithAbstraction(
  input: string | readonly TokenMessage[],
  options: {
    tokenizerId?: string;
    model?: string;
    estimationMode?: EstimationMode;
    registry?: TokenizerRegistry;
    runtimeProvider?: RuntimeContextProvider;
  } = {}
): Promise<TokenCountResult> {
  const mode = options.estimationMode ?? 'auto';
  const registry = options.registry ?? defaultTokenizerRegistry;

  if (mode !== 'estimated' && options.runtimeProvider?.countTokens) {
    const runtimeResult = await options.runtimeProvider.countTokens(input);
    if (runtimeResult && typeof runtimeResult.tokens === 'number' && runtimeResult.tokens >= 0) {
      return runtimeResult;
    }
  }

  const tokenizer = registry.resolve({
    tokenizerId: options.tokenizerId,
    model: options.model,
    estimationMode: mode,
  });

  const tokens =
    typeof input === 'string'
      ? await tokenizer.countTokens(input)
      : tokenizer.countMessages
        ? await tokenizer.countMessages(input)
        : await tokenizer.countTokens(input.map((m) => m.content).join('\n'));

  return {
    tokens,
    measurement: tokenizer.exact ? 'exact_local' : 'estimated',
    tokenizerId: tokenizer.id,
    tokenizerVersion: tokenizer.version,
    method: tokenizer.exact ? 'local-tokenizer' : 'heuristic-word-char-blend',
  };
}

