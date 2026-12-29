import type { LicenseTier } from './types';
import { FREE_PRODUCT_MODE } from './productMode';

export type EntitlementTier = 'trial' | 'pro' | 'studio';
export type LicenseDevOverride = 'auto' | EntitlementTier;

export type EntitlementFeature =
  | 'studio_model'
  | 'refine_tools'
  | 'attachments'
  | 'rag_context'
  | 'session_recording'
  | 'psych_tests_library'
  | 'psych_test_context'
  | 'deidentify_tools'
  | 'custom_style_instructions';

const STUDIO_ONLY_FEATURES = new Set<EntitlementFeature>([
  'studio_model',
  'refine_tools',
  'attachments',
  'rag_context',
  'session_recording',
  'psych_tests_library',
  'psych_test_context',
  'deidentify_tools',
  'custom_style_instructions',
]);

export const STUDIO_ONLY_TEMPLATE_KEYS = new Set<string>([
  'Psychological Evaluation',
  'Neuropsychological Evaluation',
  'School Psychological Report',
  'Summary Sheet',
  'De-identify Document (Placeholders)',
  'De-identify Document (Keep Narrative)',
]);

// Product decision: currently not offered in either paid plan.
const GLOBALLY_HIDDEN_TEMPLATE_KEYS = new Set<string>([
  'Test Interpretation',
]);

export function resolveEntitlementTier(
  licenseTier: LicenseTier,
  isLicensed: boolean,
  devOverride: LicenseDevOverride = 'auto'
): EntitlementTier {
  if (FREE_PRODUCT_MODE) return 'studio';
  if (devOverride !== 'auto') return devOverride;
  if (!isLicensed || licenseTier === 'pre') return 'trial';
  return 'studio';
}

export function hasEntitlementFeature(
  tier: EntitlementTier,
  feature: EntitlementFeature
): boolean {
  if (!STUDIO_ONLY_FEATURES.has(feature)) return true;
  return tier === 'trial' || tier === 'studio';
}

export function isTemplateAllowedForTier(templateKey: string, tier: EntitlementTier): boolean {
  if (GLOBALLY_HIDDEN_TEMPLATE_KEYS.has(templateKey)) return false;
  if (tier === 'trial' || tier === 'studio') return true;
  return !STUDIO_ONLY_TEMPLATE_KEYS.has(templateKey);
}

export function filterTemplatesForTier<T extends { key: string }>(templates: T[], tier: EntitlementTier): T[] {
  return templates.filter((template) => isTemplateAllowedForTier(template.key, tier));
}
