import { describe, expect, it } from 'vitest';

import { planCombinedSourceBudget } from '../prompting/sourceBudgetPlanner';

describe('planCombinedSourceBudget', () => {
  it('gives clinical input the full source budget when there are no attachments', () => {
    const plan = planCombinedSourceBudget({
      totalBudgetTokens: 20000,
      clinicalTokens: 18000,
      attachmentTokens: 0,
      mode: 'normal',
    });

    expect(plan.clinicalTargetTokens).toBe(20000);
    expect(plan.attachmentTargetTokens).toBe(0);
    expect(plan.clinicalOverPlannedShare).toBe(false);
  });

  it('reserves headroom for both clinical input and attachments when both are present', () => {
    const plan = planCombinedSourceBudget({
      totalBudgetTokens: 20000,
      clinicalTokens: 17000,
      attachmentTokens: 11000,
      mode: 'normal',
    });

    expect(plan.overLimit).toBe(true);
    expect(plan.clinicalTargetTokens).toBeGreaterThan(0);
    expect(plan.attachmentTargetTokens).toBeGreaterThan(0);
    expect(plan.clinicalTargetTokens + plan.attachmentTargetTokens).toBeLessThanOrEqual(20000);
    expect(plan.clinicalOverPlannedShare).toBe(true);
    expect(plan.attachmentOverPlannedShare).toBe(true);
  });

  it('keeps a guaranteed attachment lane even in Safest mode when both sources exist', () => {
    const plan = planCombinedSourceBudget({
      totalBudgetTokens: 10000,
      clinicalTokens: 9000,
      attachmentTokens: 5000,
      mode: 'safest',
    });

    expect(plan.attachmentTargetTokens).toBeGreaterThanOrEqual(1400);
    expect(plan.clinicalTargetTokens).toBeGreaterThanOrEqual(2600);
  });
});
