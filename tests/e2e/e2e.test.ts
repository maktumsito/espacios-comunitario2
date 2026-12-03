import { describe, expect, it } from 'vitest';
import { executeSingleScenario, type E2EScenario } from './harness/e2eSuite';
import { createE2ERunContext } from './harness/opaqueBoxHarness';
import { TIER1_SCENARIOS } from './tiers/tier1FeatureCoverage';
import { TIER2_SCENARIOS } from './tiers/tier2BoundaryCorners';
import { TIER3_SCENARIOS } from './tiers/tier3CrossFeature';
import { TIER4_SCENARIOS } from './tiers/tier4RealWorld';

const strictAll = process.env.E2E_STRICT_ALL === 'true';

function registerTierSuite(suiteName: string, scenarios: readonly E2EScenario[]) {
  describe(suiteName, () => {
    for (const scenario of scenarios) {
      it(`${scenario.id}: ${scenario.title}`, async () => {
        const result = await executeSingleScenario(scenario, createE2ERunContext);
        if (result.status === 'FAILED') {
          throw new Error(result.error || result.detail || `${scenario.id} failed`);
        }
        if (strictAll) {
          expect(
            result.status,
            result.detail || `Expected ${scenario.id} to PASS in E2E_STRICT_ALL mode, got ${result.status}`
          ).toBe('PASSED');
        }
      });
    }
  });
}

registerTierSuite('E2E Tier 1 — Feature Coverage', TIER1_SCENARIOS);
registerTierSuite('E2E Tier 2 — Boundary & Negative Corners', TIER2_SCENARIOS);
registerTierSuite('E2E Tier 3 — Cross-Feature Interactions', TIER3_SCENARIOS);
registerTierSuite('E2E Tier 4 — Real-World CCD Workflows', TIER4_SCENARIOS);
