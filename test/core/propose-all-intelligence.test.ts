import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as os from 'node:os';
import {
  analyzeDependencies,
  buildResumePlan,
  buildRetryPlan,
  computeRequirementCoverage,
  createAdaptiveBatches,
  createRunCheckpoint,
  estimateSpecComplexity,
  groupSpecificationsSemantically,
  loadCheckpoint,
  parsePlanningMarkdown,
  prepareAllChanges,
  reviewCrossSpecConsistency,
  updateCheckpointLocked,
  type SpecificationMetadata,
} from '../../src/core/propose-all/index.js';
import {
  proposeAllAnalyzeCommand,
  proposeAllPlanCommand,
  proposeAllReviewCommand,
} from '../../src/commands/propose-all.js';

function makeSpec(
  id: string,
  overrides: Partial<SpecificationMetadata> = {}
): SpecificationMetadata {
  return {
    id,
    name: id,
    dependencies: [],
    requirements: ['FR-001'],
    ...overrides,
  };
}

describe('propose-all Phase 3 intelligence & quality optimization', () => {
  let tempDir: string;

  beforeEach(async () => {
    tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'openspec-propose-all-p3-'));
    await fs.mkdir(path.join(tempDir, 'openspec', 'changes', 'archive'), { recursive: true });
    await fs.mkdir(path.join(tempDir, 'openspec', 'specs'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'openspec', 'config.yaml'),
      'schema: spec-driven\ncontext: "Insurance platform"\n',
      'utf8'
    );
  });

  afterEach(async () => {
    await fs.rm(tempDir, { recursive: true, force: true });
    vi.restoreAllMocks();
  });

  describe('A. Dependency analysis', () => {
    it('distinguishes hard, soft, and uncertain dependencies and computes deterministic topological waves', () => {
      const specs: SpecificationMetadata[] = [
        makeSpec('identity-access', {
          domain: 'Identity',
          sharedEntities: ['Customer', 'Session'],
        }),
        makeSpec('customer-profile', {
          domain: 'Identity',
          dependencies: ['identity-access'],
          sharedEntities: ['Customer'],
        }),
        makeSpec('vehicle-eligibility', {
          domain: 'Underwriting',
          dependencies: ['customer-profile'],
          sharedEntities: ['Customer', 'Vehicle'],
        }),
        makeSpec('quote-pricing', {
          domain: 'Underwriting',
          dependencies: ['customer-profile', 'vehicle-eligibility'],
          softDependencies: ['notifications'],
          uncertainDependencies: ['claims-management'],
          sharedEntities: ['Customer', 'Vehicle', 'InsuranceQuote'],
        }),
        makeSpec('notifications', {
          domain: 'Communication',
          sharedEntities: ['Customer'],
        }),
        makeSpec('claims-management', {
          domain: 'Claims',
          dependencies: ['customer-profile'],
        }),
      ];

      const analysis = analyzeDependencies(specs);
      expect(analysis.valid).toBe(true);
      expect(analysis.cycles).toEqual([]);
      expect(analysis.missingReferences).toEqual([]);

      // Shared entity 'Customer' does not create false hard edges to notifications
      expect(analysis.levels[0]).toEqual(['identity-access', 'notifications']);
      expect(
        analysis.executionOrder.indexOf('identity-access')
      ).toBeLessThan(analysis.executionOrder.indexOf('customer-profile'));
      expect(
        analysis.executionOrder.indexOf('vehicle-eligibility')
      ).toBeLessThan(analysis.executionOrder.indexOf('quote-pricing'));

      expect(analysis.softEdges.some((e) => e.from === 'notifications' && e.to === 'quote-pricing')).toBe(true);
      expect(analysis.uncertainEdges.some((e) => e.from === 'claims-management' && e.to === 'quote-pricing')).toBe(true);

      // Deterministic across repeated invocations
      expect(analyzeDependencies(specs).executionOrder).toEqual(analysis.executionOrder);
    });

    it('detects circular dependencies and missing references', () => {
      const specs: SpecificationMetadata[] = [
        makeSpec('a', { dependencies: ['b'] }),
        makeSpec('b', { dependencies: ['a'] }),
        makeSpec('c', { dependencies: ['non-existent'] }),
      ];

      const analysis = analyzeDependencies(specs);
      expect(analysis.valid).toBe(false);
      expect(analysis.cycles.length).toBeGreaterThan(0);
      expect(analysis.missingReferences).toEqual([
        { specId: 'c', missingDependency: 'non-existent' },
      ]);
    });
  });

  describe('B. Semantic grouping', () => {
    it('groups related specs by domain while preserving topological order and splitting oversized groups', () => {
      const specs: SpecificationMetadata[] = [
        makeSpec('auth', { domain: 'Identity' }),
        makeSpec('profile', { domain: 'Identity', dependencies: ['auth'] }),
        makeSpec('kyc', { domain: 'Identity', dependencies: ['profile'] }),
        makeSpec('billing', { domain: 'Billing' }),
        makeSpec('invoicing', { domain: 'Billing', softDependencies: ['billing'] }),
        makeSpec('alerts', { domain: 'Notifications' }),
      ];

      const analysis = analyzeDependencies(specs);
      const groups = groupSpecificationsSemantically(specs, analysis, { maxGroupSize: 2 });

      expect(groups.length).toBeGreaterThanOrEqual(4);
      expect(groups.every((g) => g.specIds.length <= 2)).toBe(true);
      expect(groups.every((g) => g.rationale.length > 0)).toBe(true);

      // Unrelated 'alerts' is not forced into Billing
      const billingGroup = groups.find((g) => g.specIds.includes('billing'));
      expect(billingGroup?.specIds).not.toContain('alerts');
      expect(groupSpecificationsSemantically(specs, analysis, { maxGroupSize: 2 })).toEqual(groups);
    });
  });

  describe('C. Complexity estimation & adaptive batching', () => {
    it('estimates low/medium/high complexity and adapts batch sizes vs fixed override', () => {
      const specs: SpecificationMetadata[] = [
        makeSpec('high-spec', {
          requirements: ['FR-1', 'FR-2', 'FR-3', 'FR-4', 'FR-5', 'FR-6'],
          businessRulesCount: 5,
          acceptanceCriteriaCount: 6,
          dependencies: [],
        }),
        makeSpec('med-spec-1', {
          requirements: ['FR-7', 'FR-8', 'FR-9'],
          scenariosCount: 4,
        }),
        makeSpec('med-spec-2', {
          requirements: ['FR-10', 'FR-11', 'FR-12'],
          scenariosCount: 4,
        }),
        makeSpec('low-1', { requirements: ['FR-13'], scenariosCount: 1 }),
        makeSpec('low-2', { requirements: ['FR-14'], scenariosCount: 1 }),
        makeSpec('low-3', { requirements: ['FR-15'], scenariosCount: 1 }),
      ];

      expect(estimateSpecComplexity(specs[0]).complexity).toBe('high');
      expect(estimateSpecComplexity(specs[3]).complexity).toBe('low');

      const analysis = analyzeDependencies(specs);
      const groups = groupSpecificationsSemantically(specs, analysis);

      const adaptive = createAdaptiveBatches(specs, analysis, groups, {
        strategy: 'adaptive',
        minBatchSize: 1,
        maxBatchSize: 3,
        maxWorkloadPerBatch: 38,
      });
      // High-complexity spec isolated into batch-1 of size 1
      expect(adaptive.batches[0].changeIds).toEqual(['high-spec']);
      // Low-complexity specs packed together rather than isolated into size-1 batches
      const lowBatch = adaptive.batches.find((b) => b.changeIds.includes('low-1'));
      expect(lowBatch!.changeIds.length).toBeGreaterThanOrEqual(2);

      // Context budget constraint tightens workload cap
      const tightBudget = createAdaptiveBatches(specs, analysis, groups, {
        strategy: 'adaptive',
        contextBudget: 8000,
      });
      expect(tightBudget.config.maxWorkloadPerBatch).toBeLessThanOrEqual(16);

      // Fixed batch-size override takes precedence
      const fixed = createAdaptiveBatches(specs, analysis, groups, {
        strategy: 'adaptive',
        batchSize: 3,
      });
      expect(fixed.strategy).toBe('fixed');
      expect(fixed.batches.map((b) => b.changeIds.length)).toEqual([3, 3]);
    });
  });

  describe('D. Cross-spec consistency review & requirement traceability', () => {
    it('detects terminology mismatches, business-rule conflicts, duplicates, and traceability gaps', async () => {
      const planningMd = `# Insurance Plan

## Functional Requirements
- FR-001: Customer identity management
- FR-002: Policy renewal window
- FR-003: Unmapped audit export

### 1. Specification: policy-renewal
- **Purpose**: Manage renewals
- **Requirements Covered**: FR-002
- **Dependencies**: None

### 2. Specification: policy-purchase
- **Purpose**: Purchase policies
- **Requirements Covered**: FR-001
- **Dependencies**: None
`;
      const parsed = parsePlanningMarkdown(planningMd);
      const traceability = computeRequirementCoverage(
        parsed.sourceRequirements,
        parsed.specifications
      );
      expect(traceability.totalSourceRequirements).toBe(3);
      expect(traceability.mappedRequirements).toBe(2);
      expect(traceability.unmappedIds).toEqual(['FR-003']);
      expect(traceability.coveragePercent).toBe(66.7);

      await prepareAllChanges(['policy-renewal', 'policy-purchase'], { projectRoot: tempDir });

      // Write conflicting renewal windows & inconsistent IDs & duplicate requirement
      const renewalDir = path.join(tempDir, 'openspec', 'changes', 'policy-renewal');
      await fs.writeFile(path.join(renewalDir, 'proposal.md'), '# Renewal\nUses Customer_ID.\n', 'utf8');
      await fs.writeFile(path.join(renewalDir, 'design.md'), '# Design\n', 'utf8');
      await fs.writeFile(path.join(renewalDir, 'tasks.md'), '- [ ] 1.1 Done\n', 'utf8');
      await fs.mkdir(path.join(renewalDir, 'specs', 'policy-renewal'), { recursive: true });
      await fs.writeFile(
        path.join(renewalDir, 'specs', 'policy-renewal', 'spec.md'),
        '## ADDED Requirements\n\n### Requirement: Shared Rule\nA policy SHALL be renewed 30 days before expiry.\n',
        'utf8'
      );

      const purchaseDir = path.join(tempDir, 'openspec', 'changes', 'policy-purchase');
      await fs.writeFile(path.join(purchaseDir, 'proposal.md'), '# Purchase\nUses User_ID.\n', 'utf8');
      await fs.writeFile(path.join(purchaseDir, 'design.md'), '# Design\n', 'utf8');
      await fs.writeFile(path.join(purchaseDir, 'tasks.md'), '- [ ] 1.1 Done\n', 'utf8');
      await fs.mkdir(path.join(purchaseDir, 'specs', 'policy-purchase'), { recursive: true });
      await fs.writeFile(
        path.join(purchaseDir, 'specs', 'policy-purchase', 'spec.md'),
        '## ADDED Requirements\n\n### Requirement: Shared Rule\nPolicy renewal begins only 15 days before expiry.\n',
        'utf8'
      );

      const report = await reviewCrossSpecConsistency({
        projectRoot: tempDir,
        changeIds: ['policy-renewal', 'policy-purchase'],
        traceability,
      });

      expect(report.status).toBe('issues_found');
      expect(report.findings.some((f) => f.category === 'business-rule-conflict' && f.severity === 'critical')).toBe(true);
      expect(report.findings.some((f) => f.category === 'terminology-mismatch' && f.severity === 'warning')).toBe(true);
      expect(report.findings.some((f) => f.category === 'duplicate-requirement')).toBe(true);
      expect(report.findings.some((f) => f.category === 'traceability-gap')).toBe(true);
    });

    it('produces a clean report with zero false positives for consistent specifications', async () => {
      await prepareAllChanges(['clean-a', 'clean-b'], { projectRoot: tempDir });
      for (const id of ['clean-a', 'clean-b']) {
        const dir = path.join(tempDir, 'openspec', 'changes', id);
        await fs.writeFile(path.join(dir, 'proposal.md'), `# ${id}\nUses Customer_ID.\n`, 'utf8');
        await fs.writeFile(path.join(dir, 'design.md'), '# Design\n', 'utf8');
        await fs.writeFile(path.join(dir, 'tasks.md'), '- [ ] 1.1 Implement\n', 'utf8');
        await fs.mkdir(path.join(dir, 'specs', id), { recursive: true });
        await fs.writeFile(
          path.join(dir, 'specs', id, 'spec.md'),
          `## ADDED Requirements\n\n### Requirement: ${id} operation\nThe system SHALL handle ${id}.\n\n#### Scenario: Ok\n- **WHEN** invoked\n- **THEN** succeeds\n`,
          'utf8'
        );
      }

      const report = await reviewCrossSpecConsistency({
        projectRoot: tempDir,
        changeIds: ['clean-a', 'clean-b'],
      });
      expect(report.status).toBe('clean');
      expect(report.findings).toEqual([]);
    });
  });

  describe('E. Checkpoint integration, plan fingerprint, and CLI commands', () => {
    it('persists Phase 3 plan onto checkpoint, detects plan fingerprint changes, and runs analyze/plan/review CLI commands', async () => {
      const planningPath = path.join(tempDir, 'openspec', 'planning.md');
      await fs.writeFile(
        planningPath,
        `# Project Plan

## Functional Requirements
- FR-001: Auth
- FR-002: Profile

### 1. Specification: auth
- **Domain**: Identity
- **Purpose**: Authentication
- **Requirements Covered**: FR-001
- **Dependencies**: None

### 2. Specification: profile
- **Domain**: Identity
- **Purpose**: User profiles
- **Requirements Covered**: FR-002
- **Dependencies**: auth
`,
        'utf8'
      );

      const logs: string[] = [];
      vi.spyOn(console, 'log').mockImplementation((m: unknown) => logs.push(String(m)));

      await proposeAllAnalyzeCommand({ root: tempDir, json: true });
      const analyzeOut = JSON.parse(logs.at(-1)!);
      expect(analyzeOut.dependencyAnalysis.executionOrder).toEqual(['auth', 'profile']);
      expect(analyzeOut.traceability.coveragePercent).toBe(100);

      const prep = await prepareAllChanges(['auth', 'profile'], { projectRoot: tempDir });
      await createRunCheckpoint(prep, { runId: 'run-p3-cli' });

      await proposeAllPlanCommand({
        root: tempDir,
        strategy: 'adaptive',
        runId: 'run-p3-cli',
        json: true,
      });
      const planOut = JSON.parse(logs.at(-1)!);
      expect(planOut.planFingerprint).toBeDefined();

      const loaded = await loadCheckpoint(tempDir, 'run-p3-cli');
      expect(loaded.planFingerprint).toBe(planOut.planFingerprint);
      expect(loaded.semanticGroups?.length).toBeGreaterThan(0);

      // Matching fingerprint resumes cleanly
      const samePlanResume = await buildResumePlan(tempDir, {
        runId: 'run-p3-cli',
        expectedPlanFingerprint: planOut.planFingerprint,
      });
      expect(samePlanResume.runId).toBe('run-p3-cli');

      // Changed plan fingerprint is rejected
      await expect(
        buildResumePlan(tempDir, {
          runId: 'run-p3-cli',
          expectedPlanFingerprint: 'different-fp',
        })
      ).rejects.toThrow(/plan fingerprint/);

      // Complete artifacts for auth & profile, then run review CLI
      for (const id of ['auth', 'profile']) {
        const dir = path.join(tempDir, 'openspec', 'changes', id);
        await fs.writeFile(path.join(dir, 'proposal.md'), `# ${id}\n`, 'utf8');
        await fs.writeFile(path.join(dir, 'design.md'), '# Design\n', 'utf8');
        await fs.writeFile(path.join(dir, 'tasks.md'), '- [ ] 1.1 Do\n', 'utf8');
        await fs.mkdir(path.join(dir, 'specs', id), { recursive: true });
        await fs.writeFile(
          path.join(dir, 'specs', id, 'spec.md'),
          `## ADDED Requirements\n\n### Requirement: ${id}\nThe system SHALL support ${id}.\n\n#### Scenario: Run\n- **WHEN** run\n- **THEN** ok\n`,
          'utf8'
        );
      }

      await proposeAllReviewCommand({
        root: tempDir,
        runId: 'run-p3-cli',
        json: true,
      });
      const reviewOut = JSON.parse(logs.at(-1)!);
      expect(reviewOut.status).toBe('clean');
      expect((await loadCheckpoint(tempDir, 'run-p3-cli')).reviewReport?.status).toBe('clean');

      // Targeted retry preserves unaffected spec when one fails
      await updateCheckpointLocked(tempDir, 'run-p3-cli', (cp) => {
        cp.status = 'failed';
        cp.changes.auth.status = 'completed';
        cp.changes.profile.artifacts.proposal.status = 'failed';
      });
      const retryPlan = await buildRetryPlan(tempDir, { runId: 'run-p3-cli', changeId: 'profile' });
      expect(retryPlan.retryItems).toHaveLength(1);
      expect(retryPlan.checkpoint.changes.auth.status).toBe('completed');
    });
  });
});

