import type { Page } from '@playwright/test';
import { LEGAL_DOCUMENTS } from '../../src/config/legalDocuments';

const LEGAL_ACCEPTANCE_KEY = 'localscribe_legal_acceptance';
const SECURITY_SETTINGS_KEY = 'localscribe_security_settings';
const LEGACY_SETTINGS_KEY = 'settings';

export async function seedAcceptedLegalDocs(page: Page): Promise<void> {
  const acceptanceRecord = {
    schemaVersion: 1 as const,
    eulaVersion: LEGAL_DOCUMENTS.eula.version,
    privacyPolicyVersion: LEGAL_DOCUMENTS.privacyPolicy.version,
    acceptedAtIso: new Date().toISOString(),
  };

  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: LEGAL_ACCEPTANCE_KEY,
      value: JSON.stringify(acceptanceRecord),
    }
  );
}

export async function seedConfiguredSecurity(page: Page): Promise<void> {
  const securityRecord = {
    privacyBlurEnabled: true,
    lockOnFocusLoss: false,
    inactivityTimeoutMinutes: 10,
    devModeBypass: true,
    isConfigured: true,
    username: 'E2E User',
  };

  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: SECURITY_SETTINGS_KEY,
      value: JSON.stringify(securityRecord),
    }
  );
}

export async function seedLegacySettings(page: Page): Promise<void> {
  const legacySettings = {
    firstRunDismissed: true,
    showTutorialOnStartup: false,
  };

  await page.addInitScript(
    ({ key, value }) => {
      window.localStorage.setItem(key, value);
    },
    {
      key: LEGACY_SETTINGS_KEY,
      value: JSON.stringify(legacySettings),
    }
  );
}

export async function seedStableAppState(page: Page): Promise<void> {
  await seedAcceptedLegalDocs(page);
  await seedConfiguredSecurity(page);
  await seedLegacySettings(page);
}
