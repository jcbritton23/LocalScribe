import type { EffectiveStabilityMode } from '../lib/stability';

export interface CombinedSourceBudgetPlan {
  totalBudgetTokens: number;
  combinedTokens: number;
  clinicalTokens: number;
  attachmentTokens: number;
  reservedClinicalTokens: number;
  reservedAttachmentTokens: number;
  clinicalTargetTokens: number;
  attachmentTargetTokens: number;
  overflowTokens: number;
  nearLimit: boolean;
  overLimit: boolean;
  clinicalOverPlannedShare: boolean;
  attachmentOverPlannedShare: boolean;
}

interface PlannerInput {
  totalBudgetTokens: number;
  clinicalTokens: number;
  attachmentTokens: number;
  mode: EffectiveStabilityMode;
}

const HEADROOM_BY_MODE: Record<EffectiveStabilityMode, {
  clinicalRatio: number;
  clinicalMin: number;
  clinicalMax: number;
  attachmentRatio: number;
  attachmentMin: number;
  attachmentMax: number;
  nearLimitRatio: number;
}> = {
  normal: {
    clinicalRatio: 0.3,
    clinicalMin: 3600,
    clinicalMax: 6000,
    attachmentRatio: 0.22,
    attachmentMin: 2600,
    attachmentMax: 5000,
    nearLimitRatio: 0.9,
  },
  safer: {
    clinicalRatio: 0.32,
    clinicalMin: 3200,
    clinicalMax: 5200,
    attachmentRatio: 0.24,
    attachmentMin: 2200,
    attachmentMax: 4200,
    nearLimitRatio: 0.86,
  },
  safest: {
    clinicalRatio: 0.34,
    clinicalMin: 2600,
    clinicalMax: 4400,
    attachmentRatio: 0.26,
    attachmentMin: 1800,
    attachmentMax: 3200,
    nearLimitRatio: 0.82,
  },
};

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

export function planCombinedSourceBudget(input: PlannerInput): CombinedSourceBudgetPlan {
  const totalBudgetTokens = Math.max(0, Math.floor(input.totalBudgetTokens || 0));
  const clinicalTokens = Math.max(0, Math.floor(input.clinicalTokens || 0));
  const attachmentTokens = Math.max(0, Math.floor(input.attachmentTokens || 0));
  const combinedTokens = clinicalTokens + attachmentTokens;
  const overflowTokens = Math.max(0, combinedTokens - totalBudgetTokens);
  const config = HEADROOM_BY_MODE[input.mode];

  if (clinicalTokens === 0 && attachmentTokens === 0) {
    return {
      totalBudgetTokens,
      combinedTokens,
      clinicalTokens,
      attachmentTokens,
      reservedClinicalTokens: 0,
      reservedAttachmentTokens: 0,
      clinicalTargetTokens: 0,
      attachmentTargetTokens: 0,
      overflowTokens,
      nearLimit: false,
      overLimit: false,
      clinicalOverPlannedShare: false,
      attachmentOverPlannedShare: false,
    };
  }

  if (clinicalTokens === 0) {
    return {
      totalBudgetTokens,
      combinedTokens,
      clinicalTokens,
      attachmentTokens,
      reservedClinicalTokens: 0,
      reservedAttachmentTokens: 0,
      clinicalTargetTokens: 0,
      attachmentTargetTokens: totalBudgetTokens,
      overflowTokens,
      nearLimit: attachmentTokens >= Math.floor(totalBudgetTokens * config.nearLimitRatio),
      overLimit: attachmentTokens > totalBudgetTokens,
      clinicalOverPlannedShare: false,
      attachmentOverPlannedShare: attachmentTokens > totalBudgetTokens,
    };
  }

  if (attachmentTokens === 0) {
    return {
      totalBudgetTokens,
      combinedTokens,
      clinicalTokens,
      attachmentTokens,
      reservedClinicalTokens: 0,
      reservedAttachmentTokens: 0,
      clinicalTargetTokens: totalBudgetTokens,
      attachmentTargetTokens: 0,
      overflowTokens,
      nearLimit: clinicalTokens >= Math.floor(totalBudgetTokens * config.nearLimitRatio),
      overLimit: clinicalTokens > totalBudgetTokens,
      clinicalOverPlannedShare: clinicalTokens > totalBudgetTokens,
      attachmentOverPlannedShare: false,
    };
  }

  const reservedClinicalTokens = clamp(
    Math.floor(totalBudgetTokens * config.clinicalRatio),
    config.clinicalMin,
    Math.min(config.clinicalMax, totalBudgetTokens),
  );
  const reservedAttachmentTokens = clamp(
    Math.floor(totalBudgetTokens * config.attachmentRatio),
    config.attachmentMin,
    Math.min(config.attachmentMax, totalBudgetTokens),
  );

  const guaranteedClinical = Math.min(clinicalTokens, reservedClinicalTokens);
  const guaranteedAttachments = Math.min(attachmentTokens, reservedAttachmentTokens);
  const remainingBudget = Math.max(0, totalBudgetTokens - guaranteedClinical - guaranteedAttachments);

  const extraClinicalNeed = Math.max(0, clinicalTokens - guaranteedClinical);
  const extraAttachmentNeed = Math.max(0, attachmentTokens - guaranteedAttachments);
  const extraTotal = extraClinicalNeed + extraAttachmentNeed;

  const clinicalExtra = extraTotal > 0
    ? Math.min(extraClinicalNeed, Math.floor((remainingBudget * extraClinicalNeed) / extraTotal))
    : 0;
  const attachmentExtra = Math.min(extraAttachmentNeed, Math.max(0, remainingBudget - clinicalExtra));

  const clinicalTargetTokens = guaranteedClinical + clinicalExtra;
  const attachmentTargetTokens = guaranteedAttachments + attachmentExtra;

  return {
    totalBudgetTokens,
    combinedTokens,
    clinicalTokens,
    attachmentTokens,
    reservedClinicalTokens,
    reservedAttachmentTokens,
    clinicalTargetTokens,
    attachmentTargetTokens,
    overflowTokens,
    nearLimit: combinedTokens >= Math.floor(totalBudgetTokens * config.nearLimitRatio),
    overLimit: combinedTokens > totalBudgetTokens,
    clinicalOverPlannedShare: clinicalTokens > clinicalTargetTokens,
    attachmentOverPlannedShare: attachmentTokens > attachmentTargetTokens,
  };
}
