export type LicenseTier = 'pre' | 'pro' | 'studio';
export type LicenseStatus = 'inactive' | 'active';

export interface TierDefinition {
  tier: Exclude<LicenseTier, 'pre'>;
  name: string;
  priceLabel: string;
  seatsAllowed: number;
  bestFor: string;
  checkoutUrl: string;
}

export interface PlanFeatureRow {
  feature: string;
  pro: string;
  studio: string;
}
