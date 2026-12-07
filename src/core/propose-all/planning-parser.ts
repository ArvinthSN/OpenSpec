/**
 * Planning Document Parser & Requirement Traceability
 *
 * Extracts source requirements and specification metadata from planning documents
 * (`openspec/planning.md`, `OpenSpec_Requirement_Analysis_and_Planning.md`, etc.)
 * and computes accurate requirement-to-specification coverage metrics.
 */

import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type {
  ComplexityLevel,
  RequirementCoverageReport,
  SourceRequirement,
  SpecificationMetadata,
} from './types.js';

export interface ParsedPlanningDocument {
  filePath: string;
  sourceRequirements: SourceRequirement[];
  specifications: SpecificationMetadata[];
}

const DEFAULT_PLANNING_CANDIDATES = [
  'openspec/planning.md',
  'OpenSpec_Requirement_Analysis_and_Planning.md',
  'planning.md',
];

/**
 * Resolves the planning document path from an explicit path or default candidates.
 */
export async function resolvePlanningDocumentPath(
  projectRoot: string,
  explicitPath?: string
): Promise<string> {
  const root = path.resolve(projectRoot);
  if (explicitPath) {
    const resolved = path.isAbsolute(explicitPath)
      ? path.resolve(explicitPath)
      : path.resolve(root, explicitPath);
    const stat = await fs.stat(resolved).catch(() => null);
    if (!stat?.isFile()) {
      throw new Error(`Planning document not found: ${resolved}`);
    }
    return resolved;
  }

  for (const rel of DEFAULT_PLANNING_CANDIDATES) {
    const candidate = path.join(root, rel);
    const stat = await fs.stat(candidate).catch(() => null);
    if (stat?.isFile()) {
      return candidate;
    }
  }

  throw new Error(
    `Could not find planning document (${DEFAULT_PLANNING_CANDIDATES.join(', ')}).`
  );
}

function splitCsvField(raw: string): string[] {
  const trimmed = raw.trim();
  if (!trimmed || /^(?:none|n\/a|-)$/i.test(trimmed)) {
    return [];
  }
  return trimmed
    .split(/[,;]/)
    .map((item) => item.replace(/[`*]/g, '').trim())
    .filter((item) => item.length > 0 && !/^(?:none|n\/a)$/i.test(item));
}

function normalizeComplexity(raw?: string): ComplexityLevel | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower.includes('high')) return 'high';
  if (lower.includes('medium')) return 'medium';
  if (lower.includes('low')) return 'low';
  return undefined;
}

function normalizePriority(raw?: string): 'high' | 'medium' | 'low' | undefined {
  if (!raw) return undefined;
  const lower = raw.toLowerCase();
  if (lower.includes('high')) return 'high';
  if (lower.includes('medium')) return 'medium';
  if (lower.includes('low')) return 'low';
  return undefined;
}

/**
 * Parses source requirements and specification blocks from Markdown content.
 */
export function parsePlanningMarkdown(
  content: string,
  filePath = 'openspec/planning.md'
): ParsedPlanningDocument {
  const lines = content.split(/\r?\n/);
  const sourceRequirements: SourceRequirement[] = [];
  const seenReqIds = new Set<string>();

  // Extract requirement lines (e.g. "- FR-001: ...", "| FR-1 | ... |")
  lines.forEach((line, idx) => {
    const explicitMatch = line.match(
      /^\s*(?:[-*]|\d+\.)\s+\**((?:FR|NFR|BR|INT|REQ)-?\d+)\**\s*[:\-|]\s*(.+)$/i
    );
    if (explicitMatch) {
      const id = explicitMatch[1].toUpperCase();
      if (!seenReqIds.has(id)) {
        seenReqIds.add(id);
        sourceRequirements.push({
          id,
          text: explicitMatch[2].trim(),
          category: id.split('-')[0],
          sourceLocation: `${path.basename(filePath)}#L${idx + 1}`,
          inferredId: false,
        });
      }
      return;
    }

    const tableMatch = line.match(
      /^\s*\|\s*\**((?:FR|NFR|BR|INT|REQ)-?\d+)\**\s*\|\s*([^|]+)\|/i
    );
    if (tableMatch) {
      const id = tableMatch[1].toUpperCase();
      if (!seenReqIds.has(id)) {
        seenReqIds.add(id);
        sourceRequirements.push({
          id,
          text: tableMatch[2].trim(),
          category: id.split('-')[0],
          sourceLocation: `${path.basename(filePath)}#L${idx + 1}`,
          inferredId: false,
        });
      }
    }
  });

  // Extract specification sections:
  // Supports "### 1. Specification: <id>" or "### SPEC-001: <id>" or "### Specification: <id>"
  const specHeaderRegex =
    /^###\s+(?:\d+\.\s+)?(?:Specification|Spec)(?:\s+[A-Z0-9-]+)?\s*:\s*([a-z0-9][a-z0-9-]*)\s*(?:\(([^)]+)\))?/i;

  const specifications: SpecificationMetadata[] = [];
  let currentBlockLines: string[] = [];
  let currentId: string | null = null;
  let currentTitle: string | undefined;

  const flushSpec = () => {
    if (!currentId) return;
    const block = currentBlockLines.join('\n');

    const field = (label: string): string | undefined => {
      const m = block.match(new RegExp(`-\\s*\\**${label}\\**\\s*:\\s*([^\\n]+)`, 'i'));
      return m?.[1]?.trim();
    };

    const purpose = field('Purpose') ?? field('Description');
    const domain = field('Domain') ?? field('Functional Domain');
    const reqsRaw = field('Requirements Covered') ?? field('Requirements') ?? '';
    const depsRaw = field('Dependencies') ?? field('Hard Dependencies') ?? '';
    const softDepsRaw = field('Soft Dependencies') ?? field('Soft Relationships') ?? '';
    const uncertainRaw = field('Uncertain Dependencies') ?? '';
    const relatedRaw = field('Related Specifications') ?? field('Related') ?? '';
    const entitiesRaw = field('Shared Entities') ?? field('Entities') ?? '';
    const complexityRaw = field('Complexity');
    const priorityRaw = field('Priority');
    const scenariosRaw = field('Scenarios');
    const criteriaRaw = field('Acceptance Criteria');
    const rulesRaw = field('Business Rules');

    const promptMatch = block.match(/-\s*\**Proposal Prompt\**\s*:\s*(?:\n\s*>\s*([^\n]+(?:\n\s*>\s*[^\n]+)*)|([^\n]+))/i);
    const proposalPrompt = promptMatch
      ? (promptMatch[1] ?? promptMatch[2] ?? '').replace(/^\s*>\s*/gm, '').trim()
      : undefined;

    specifications.push({
      id: currentId,
      name: currentTitle ?? currentId,
      ...(domain ? { domain } : {}),
      ...(purpose ? { description: purpose } : {}),
      dependencies: splitCsvField(depsRaw),
      ...(softDepsRaw ? { softDependencies: splitCsvField(softDepsRaw) } : {}),
      ...(uncertainRaw ? { uncertainDependencies: splitCsvField(uncertainRaw) } : {}),
      ...(relatedRaw ? { relatedSpecifications: splitCsvField(relatedRaw) } : {}),
      ...(entitiesRaw ? { sharedEntities: splitCsvField(entitiesRaw) } : {}),
      requirements: splitCsvField(reqsRaw).map((r) => r.toUpperCase()),
      ...(scenariosRaw && !Number.isNaN(Number(scenariosRaw))
        ? { scenariosCount: Number(scenariosRaw) }
        : {}),
      ...(criteriaRaw && !Number.isNaN(Number(criteriaRaw))
        ? { acceptanceCriteriaCount: Number(criteriaRaw) }
        : {}),
      ...(rulesRaw && !Number.isNaN(Number(rulesRaw))
        ? { businessRulesCount: Number(rulesRaw) }
        : {}),
      ...(priorityRaw ? { priority: normalizePriority(priorityRaw) } : {}),
      ...(complexityRaw ? { complexity: normalizeComplexity(complexityRaw) } : {}),
      ...(proposalPrompt ? { proposalPrompt } : {}),
    });
  };

  for (const line of lines) {
    const match = line.match(specHeaderRegex);
    if (match) {
      flushSpec();
      currentId = match[1].trim().toLowerCase();
      currentTitle = match[2]?.trim();
      currentBlockLines = [];
    } else if (currentId) {
      if (/^##\s+/.test(line)) {
        flushSpec();
        currentId = null;
        currentTitle = undefined;
        currentBlockLines = [];
      } else {
        currentBlockLines.push(line);
      }
    }
  }
  flushSpec();

  return {
    filePath,
    sourceRequirements,
    specifications,
  };
}

export async function loadAndParsePlanningDocument(
  projectRoot: string,
  explicitPath?: string
): Promise<ParsedPlanningDocument> {
  const docPath = await resolvePlanningDocumentPath(projectRoot, explicitPath);
  const content = await fs.readFile(docPath, 'utf8');
  return parsePlanningMarkdown(content, docPath);
}

/**
 * Computes requirement-to-specification coverage, unmapped requirements,
 * unsupported specifications, and duplicate requirement mappings.
 */
export function computeRequirementCoverage(
  sourceRequirements: readonly SourceRequirement[],
  specifications: readonly SpecificationMetadata[]
): RequirementCoverageReport {
  const reqToSpecs = new Map<string, string[]>();
  const sourceIds = new Set(sourceRequirements.map((r) => r.id.toUpperCase()));

  for (const spec of specifications) {
    for (const rawReq of spec.requirements) {
      const reqId = rawReq.toUpperCase();
      const list = reqToSpecs.get(reqId) ?? [];
      if (!list.includes(spec.id)) {
        list.push(spec.id);
      }
      reqToSpecs.set(reqId, list);
    }
  }

  const unmappedIds: string[] = [];
  for (const req of sourceRequirements) {
    if (!reqToSpecs.has(req.id.toUpperCase())) {
      unmappedIds.push(req.id);
    }
  }

  const unsupportedSpecs: string[] = [];
  for (const spec of specifications) {
    if (spec.requirements.length === 0) {
      unsupportedSpecs.push(spec.id);
    } else if (
      sourceIds.size > 0 &&
      !spec.requirements.some((r) => sourceIds.has(r.toUpperCase()))
    ) {
      unsupportedSpecs.push(spec.id);
    }
  }

  const duplicateCoverage: Array<{ requirementId: string; specifications: string[] }> = [];
  for (const [requirementId, specList] of reqToSpecs.entries()) {
    if (specList.length > 1) {
      duplicateCoverage.push({ requirementId, specifications: specList });
    }
  }

  const totalSourceRequirements = sourceRequirements.length;
  const mappedRequirements = totalSourceRequirements - unmappedIds.length;
  const coveragePercent =
    totalSourceRequirements === 0
      ? 100
      : Math.round((mappedRequirements / totalSourceRequirements) * 1000) / 10;

  return {
    totalSourceRequirements,
    mappedRequirements,
    unmappedRequirements: unmappedIds.length,
    unmappedIds,
    unsupportedSpecs,
    duplicateCoverage,
    coveragePercent,
  };
}

