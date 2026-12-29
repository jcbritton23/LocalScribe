import { LEGAL_DOCUMENTS } from '../config/legalDocuments';

const LEGAL_ACCEPTANCE_KEY = 'localscribe_legal_acceptance';

type LegalAcceptanceRecord = {
  schemaVersion: 1;
  eulaVersion: string;
  privacyPolicyVersion: string;
  acceptedAtIso: string;
};

function parseRecord(raw: string | null): LegalAcceptanceRecord | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw) as Partial<LegalAcceptanceRecord>;
    if (parsed.schemaVersion !== 1) return null;
    if (!parsed.eulaVersion || !parsed.privacyPolicyVersion) return null;
    return parsed as LegalAcceptanceRecord;
  } catch {
    return null;
  }
}

function getStoredRecord(): LegalAcceptanceRecord | null {
  return parseRecord(localStorage.getItem(LEGAL_ACCEPTANCE_KEY));
}

export function hasAcceptedCurrentLegalDocuments(): boolean {
  const record = getStoredRecord();
  if (!record) return false;
  return (
    record.eulaVersion === LEGAL_DOCUMENTS.eula.version &&
    record.privacyPolicyVersion === LEGAL_DOCUMENTS.privacyPolicy.version
  );
}

export function acceptCurrentLegalDocuments(): void {
  const record: LegalAcceptanceRecord = {
    schemaVersion: 1,
    eulaVersion: LEGAL_DOCUMENTS.eula.version,
    privacyPolicyVersion: LEGAL_DOCUMENTS.privacyPolicy.version,
    acceptedAtIso: new Date().toISOString(),
  };
  localStorage.setItem(LEGAL_ACCEPTANCE_KEY, JSON.stringify(record));
}

