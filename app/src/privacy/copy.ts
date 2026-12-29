export const COPY = {
  localOnlyBadge: "Local-only. Drafting, dictation, and attachments run on this device. We don't transmit PHI; session files live in memory and are purged on exit; logs contain no PHI.",
  minimumNecessary: "Use LocalScribe only for treatment/operations and access the minimum necessary PHI for your task.",
  accessDeviceSecurity: "Use your own account, don't share logins, enable screen auto-lock/MFA, and keep devices encrypted (BitLocker/FileVault). (HIPAA authentication + physical safeguards best practice.)",
  exportShareWarning: "",
  auditBanner: "Audited by your org: system activity should be reviewed periodically. LocalScribe logs actions but never PHI. (HIPAA audit-review expectation.)",
  breachIncidentTip: "If a device is lost or access seems unauthorized, contact your Privacy/Security Officer. HIPAA notice may be required unless data is properly encrypted ('secured PHI').",
  ramOnlySafeguard: "We avoid writing PHI to disk; be aware OS swap/crash dumps might. We minimize this and purge memory after use.",
  dictationPrivacy: "Speech is transcribed locally; transcripts are session-only and purged on close.",
  stateOverlayHint: "Your state may add stricter rules (e.g., CA CMIA, TX HB 300 training/breach rules). Follow local policy.",
  baaScopeClarity: "LocalScribe runs entirely in your environment; we do not create, receive, maintain, or transmit PHI for the vendor. If you ever ask us to view PHI (e.g., support, backups), a BAA would then be required.",

  // Optional placeholders (used by clinics that want practice-branded text)
  practiceNamePlaceholder: "{{PRACTICE_NAME}}"
} as const;

export function renderPlaceholders(text: string, settings: { practiceName?: string }){
  return text.replaceAll("{{PRACTICE_NAME}}", settings.practiceName ?? "our practice");
}
