import {
  isTemplateAllowedForTier,
  type EntitlementFeature,
  type EntitlementTier,
} from '../licensing/entitlements';

// Compatibility surface for existing callers. No account, network, keychain
// or trial ledger is needed. Leave previously saved customer data untouched.
export const licenseStore = Object.freeze({
  isLicensed: true,
  entitlementTier: 'studio' as EntitlementTier,
  planLabel: 'Free',
  canUseFeature(_feature: EntitlementFeature): boolean {
    return true;
  },
  canUseTemplate(key: string): boolean {
    return isTemplateAllowedForTier(key, 'studio');
  },
});
