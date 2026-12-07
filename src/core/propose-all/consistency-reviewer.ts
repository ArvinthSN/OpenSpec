/**
 * Cross-Specification Consistency Reviewer
 *
 * Performs deterministic project-level consistency analysis across all
 * generated OpenSpec changes:
 * - Terminology & identifier consistency
 * - Dependency & reference consistency
 * - Business-rule & numeric threshold conflict detection
 * - Duplicate requirement detection
 * - Schema-aware artifact completeness
 * - Requirement traceability integration
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { discoverSpecFiles } from '../../utils/spec-discovery.js';
import { loadChangeContext } from '../artifact-graph/instruction-loader.js';
import { resolveSchema } from '../artifact-graph/resolver.js';
import type {
  ConsistencyFinding,
  ConsistencyReviewReport,
  DependencyGraphAnalysis,
  RequirementCoverageReport,
} from './types.js';

export interface ReviewConsistencyOptions {
  projectRoot: string;
  changesDir?: string;
  changeIds: readonly string[];
  dependencyAnalysis?: DependencyGraphAnalysis;
  traceability?: RequirementCoverageReport;
}

interface ChangeTextBundle {
  changeId: string;
  combinedText: string;
  specContents: Array<{ path: string; content: string }>;
}

async function readIfExists(filePath: string): Promise<string | null> {
  try {
    return await fs.readFile(filePath, 'utf8');
  } catch {
    return null;
  }
}

async function loadChangeTextBundle(
  changesDir: string,
  changeId: string
): Promise<ChangeTextBundle> {
  const changeDir = path.join(changesDir, changeId);
  const parts: string[] = [];
  const specContents: Array<{ path: string; content: string }> = [];

  for (const name of ['proposal.md', 'design.md', 'tasks.md']) {
    const content = await readIfExists(path.join(changeDir, name));
    if (content) parts.push(content);
  }

  try {
    const specs = await discoverSpecFiles(path.join(changeDir, 'specs'));
    for (const s of specs) {
      const content = await readIfExists(s.specFile);
      if (content) {
        parts.push(content);
        specContents.push({ path: s.specFile, content });
      }
    }
  } catch {
    // No specs dir
  }

  return {
    changeId,
    combinedText: parts.join('\n\n'),
    specContents,
  };
}

/**
 * Extracts numeric rule expressions (e.g. "renewed 30 days before expiry")
 * keyed by normalized anchor keyword so cross-spec conflicts can be flagged.
 */
function extractRuleThresholds(
  text: string
): Array<{ anchor: string; value: string; snippet: string }> {
  const results: Array<{ anchor: string; value: string; snippet: string }> = [];
  const anchors = [
    'renew',
    'renewal',
    'expiry',
    'expire',
    'timeout',
    'session',
    'retention',
    'grace',
    'cancel',
    'refund',
    'retry',
    'retries',
    'password',
  ];

  const lines = text.split(/\r?\n/);
  for (const line of lines) {
    const lower = line.toLowerCase();
    const numMatch = lower.match(/\b(\d+)\s*(days?|hours?|minutes?|seconds?|months?|years?|%)\b/);
    if (!numMatch) continue;

    for (const anchor of anchors) {
      if (lower.includes(anchor)) {
        const unit = numMatch[2].replace(/s$/, '');
        results.push({
          anchor,
          value: `${numMatch[1]} ${unit}`,
          snippet: line.trim().slice(0, 140),
        });
        break;
      }
    }
  }

  return results;
}

/**
 * Extracts explicit identifier tokens (e.g. Customer_ID, User_ID, customer_id)
 * to detect inconsistent naming conventions across specifications.
 */
function extractEntityIdentifiers(text: string): Set<string> {
  const ids = new Set<string>();
  const matches = text.matchAll(/\b([A-Za-z]+(?:_ID|_id|Id))\b/g);
  for (const m of matches) {
    ids.add(m[1]);
  }
  return ids;
}

/**
 * Runs deterministic cross-specification consistency review across a set of changes.
 */
export async function reviewCrossSpecConsistency(
  options: ReviewConsistencyOptions
): Promise<ConsistencyReviewReport> {
  const projectRoot = path.resolve(options.projectRoot);
  const changesDir = options.changesDir ?? path.join(projectRoot, 'openspec', 'changes');
  const findings: ConsistencyFinding[] = [];
  let findingSeq = 1;
  const nextId = () => `CSF-${String(findingSeq++).padStart(3, '0')}`;

  // 1. Dependency graph checks
  if (options.dependencyAnalysis) {
    for (const cycle of options.dependencyAnalysis.cycles) {
      findings.push({
        id: nextId(),
        severity: 'critical',
        category: 'dependency-mismatch',
        specifications: [...new Set(cycle)],
        description: `Circular dependency detected: ${cycle.join(' -> ')}.`,
        evidence: [`Cycle path: ${cycle.join(' -> ')}`],
        recommendation: 'Break the circular dependency into a shared foundational spec or soft relationship.',
        status: 'open',
      });
    }
    for (const missing of options.dependencyAnalysis.missingReferences) {
      findings.push({
        id: nextId(),
        severity: 'critical',
        category: 'dependency-mismatch',
        specifications: [missing.specId],
        description: `Specification '${missing.specId}' references missing dependency '${missing.missingDependency}'.`,
        evidence: [`Unresolved dependency '${missing.missingDependency}'`],
        recommendation: `Add '${missing.missingDependency}' to the plan or remove the invalid reference.`,
        status: 'open',
      });
    }
  }

  // Load all change bundles
  const bundles = await Promise.all(
    options.changeIds.map((id) => loadChangeTextBundle(changesDir, id))
  );

  // 2. Schema-aware artifact completeness
  for (const changeId of options.changeIds) {
    const changeDir = path.join(changesDir, changeId);
    try {
      const ctx = loadChangeContext(projectRoot, changeId, undefined, { changeDir });
      const schema = resolveSchema(ctx.schemaName, projectRoot);
      const required = schema.apply?.requires ?? [];
      const missing = required.filter((artId) => !ctx.completed.has(artId));
      if (missing.length > 0) {
        findings.push({
          id: nextId(),
          severity: 'critical',
          category: 'completeness',
          specifications: [changeId],
          description: `Change '${changeId}' is missing required schema artifact(s): ${missing.join(', ')}.`,
          evidence: [`Active schema '${ctx.schemaName}' requires [${required.join(', ')}]`],
          recommendation: `Generate or retry the missing artifact(s) for '${changeId}'.`,
          status: 'open',
        });
      }
    } catch (error) {
      findings.push({
        id: nextId(),
        severity: 'critical',
        category: 'completeness',
        specifications: [changeId],
        description: `Unable to load change context for '${changeId}': ${(error as Error).message}`,
        evidence: [changeDir],
        recommendation: `Verify '${changeId}' was prepared cleanly.`,
        status: 'open',
      });
    }
  }

  // 3. Duplicate requirement detection across different changes
  const requirementOwners = new Map<string, string[]>();
  for (const bundle of bundles) {
    for (const specFile of bundle.specContents) {
      const reqHeaders = specFile.content.matchAll(/^###\s+Requirement:\s*(.+)$/gim);
      for (const match of reqHeaders) {
        const reqName = match[1].trim().toLowerCase();
        const owners = requirementOwners.get(reqName) ?? [];
        if (!owners.includes(bundle.changeId)) {
          owners.push(bundle.changeId);
        }
        requirementOwners.set(reqName, owners);
      }
    }
  }
  for (const [reqName, owners] of requirementOwners.entries()) {
    if (owners.length > 1) {
      findings.push({
        id: nextId(),
        severity: 'warning',
        category: 'duplicate-requirement',
        specifications: owners,
        description: `Requirement '${reqName}' appears in multiple specifications (${owners.join(', ')}).`,
        evidence: owners.map((o) => `Found '### Requirement: ${reqName}' in ${o}`),
        recommendation: 'Keep each requirement authoritative in one specification and reference it elsewhere.',
        status: 'open',
      });
    }
  }

  // 4. Business-rule & numeric threshold conflict detection
  const thresholdsByAnchor = new Map<
    string,
    Array<{ changeId: string; value: string; snippet: string }>
  >();
  for (const bundle of bundles) {
    const items = extractRuleThresholds(bundle.combinedText);
    for (const item of items) {
      const list = thresholdsByAnchor.get(item.anchor) ?? [];
      list.push({ changeId: bundle.changeId, value: item.value, snippet: item.snippet });
      thresholdsByAnchor.set(item.anchor, list);
    }
  }
  for (const [anchor, entries] of thresholdsByAnchor.entries()) {
    const distinctValues = new Set(entries.map((e) => e.value));
    const distinctSpecs = [...new Set(entries.map((e) => e.changeId))];
    if (distinctValues.size > 1 && distinctSpecs.length > 1) {
      findings.push({
        id: nextId(),
        severity: 'critical',
        category: 'business-rule-conflict',
        specifications: distinctSpecs,
        description: `Conflicting '${anchor}' rule values found across specifications: ${[...distinctValues].join(' vs ')}.`,
        evidence: entries.map((e) => `${e.changeId}: "${e.snippet}"`),
        recommendation: `Reconcile the '${anchor}' rule against the authoritative source requirement document.`,
        status: 'open',
      });
    }
  }

  // 5. Terminology / Identifier consistency across specs
  const idVariantsByNorm = new Map<string, Map<string, Set<string>>>();
  const aliasGroups: Array<[string, string[]]> = [
    ['customer-identity', ['customer_id', 'customerid', 'user_id', 'userid', 'client_id', 'clientid']],
    ['policy-identity', ['policy_id', 'policyid', 'policy_number', 'policynumber']],
    ['order-identity', ['order_id', 'orderid', 'order_number', 'ordernumber']],
  ];

  for (const bundle of bundles) {
    const ids = extractEntityIdentifiers(bundle.combinedText);
    for (const rawId of ids) {
      const lower = rawId.toLowerCase();
      for (const [groupKey, aliases] of aliasGroups) {
        if (aliases.includes(lower)) {
          const variantMap = idVariantsByNorm.get(groupKey) ?? new Map<string, Set<string>>();
          const specSet = variantMap.get(rawId) ?? new Set<string>();
          specSet.add(bundle.changeId);
          variantMap.set(rawId, specSet);
          idVariantsByNorm.set(groupKey, variantMap);
        }
      }
    }
  }

  for (const [groupKey, variantMap] of idVariantsByNorm.entries()) {
    if (variantMap.size > 1) {
      const allSpecs = new Set<string>();
      const evidence: string[] = [];
      for (const [variant, specs] of variantMap.entries()) {
        for (const s of specs) allSpecs.add(s);
        evidence.push(`'${variant}' used in: ${[...specs].join(', ')}`);
      }
      if (allSpecs.size > 1) {
        findings.push({
          id: nextId(),
          severity: 'warning',
          category: 'terminology-mismatch',
          specifications: [...allSpecs],
          description: `Inconsistent identifier naming for '${groupKey}': ${[...variantMap.keys()].join(' vs ')}.`,
          evidence,
          recommendation: `Standardize on one identifier convention for '${groupKey}' across all specifications.`,
          status: 'open',
        });
      }
    }
  }

  // 6. Requirement traceability findings
  if (options.traceability) {
    if (options.traceability.unmappedRequirements > 0) {
      findings.push({
        id: nextId(),
        severity: 'warning',
        category: 'traceability-gap',
        specifications: [],
        description: `${options.traceability.unmappedRequirements} source requirement(s) are not mapped to any specification (${options.traceability.unmappedIds.join(', ')}).`,
        evidence: options.traceability.unmappedIds,
        recommendation: 'Map every source requirement to a specification or document why it is out of scope.',
        status: 'open',
      });
    }
    if (options.traceability.unsupportedSpecs.length > 0) {
      findings.push({
        id: nextId(),
        severity: 'info',
        category: 'traceability-gap',
        specifications: options.traceability.unsupportedSpecs,
        description: `Specification(s) without explicit source requirement mappings: ${options.traceability.unsupportedSpecs.join(', ')}.`,
        evidence: options.traceability.unsupportedSpecs,
        recommendation: 'Link each specification to its source requirement IDs for full traceability.',
        status: 'open',
      });
    }
  }

  const summary = {
    critical: findings.filter((f) => f.severity === 'critical').length,
    warning: findings.filter((f) => f.severity === 'warning').length,
    info: findings.filter((f) => f.severity === 'info').length,
  };

  return {
    status: findings.length === 0 ? 'clean' : 'issues_found',
    summary,
    findings,
    reviewedAt: new Date().toISOString(),
  };
}

