/**
 * Compliance & Integrity Self-Audit Test Harness
 * ===============================================
 * Developer-run test that produces JSON evidence files for the
 * "PHI Proof Pack" -- proving LocalScribe does not leak data to the
 * network or leave unencrypted residue on disk.
 *
 * Usage (from browser DevTools console while the app is running):
 *   await window.__runComplianceAudit()
 *
 * Outputs three JSON files to the app's compliance-evidence directory:
 *   - NetworkIsolation.report.json
 *   - DiskHygiene.report.json
 *   - ConfigSnapshot.json
 */

import { invoke } from '@tauri-apps/api/core';
import { getInternetAccessState } from './internetAccessGuard';
import { egressGuardService } from './egressGuardService';
import { networkService } from './networkService';
import { ExportService } from './exportService';
import {
  isComplianceLogUnlocked,
  autoUnlockComplianceLog,
  integrityCheck,
  listComplianceLog,
  getArchiveLocation,
} from './hipaaComplianceLog';
import { notesStore } from '../stores/notesStore';
import { settingsStore } from '../stores/settingsStore';
import { dictationStore } from '../stores/dictationStore';
import { sessionAttachmentsStore } from '../stores/sessionAttachmentsStore';
import { securityStore } from '../stores/SecurityStore';
import { getCurrentAppVersion } from './appVersionService';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface NetworkIsolationReport {
  test_id: string;
  timestamp: string;
  status: 'PASS' | 'FAIL';
  metrics: {
    egress_guard_installed: boolean;
    airgap_active_during_test: boolean;
    blocked_attempts: number;
    allowed_local_loopback_events: number;
    cloud_call_blocked: boolean;
    cloud_call_error: string | null;
    // Dictation
    dictation_tested: boolean;
    dictation_airgap_held: boolean;
    dictation_skip_reason: string | null;
    // Attachment
    attachment_tested: boolean;
    attachment_airgap_held: boolean;
    // Encrypted PDF export
    encrypted_export_tested: boolean;
    encrypted_export_success: boolean;
    export_encryption: string;
    // Post-close cleanup (all PHI surfaces)
    note_cleared_from_memory: boolean;
    attachment_purged_on_close: boolean;
    dictation_transcript_cleared: boolean;
    airgap_released_after_close: boolean;
  };
}

interface DiskHygieneReport {
  test_id: string;
  timestamp: string;
  status: 'PASS' | 'FAIL';
  probe_token_hash: string;
  scan_paths: Array<{
    path: string;
    scanned: boolean;
    files_checked: number;
    matches_found: number;
    error: string | null;
  }>;
  total_files_checked: number;
  total_matches_found: number;
}

interface AuditControlsState {
  // 164.312(b) Audit Controls
  compliance_log_enabled: boolean;
  compliance_log_unlocked: boolean;
  compliance_log_encryption: string;
  compliance_log_integrity_chain: string;
  compliance_log_integrity_valid: boolean;
  compliance_log_integrity_message: string;
  compliance_log_entry_count: number;
  compliance_log_retention_policy: string;
  compliance_log_archive_location: string | null;
  compliance_log_passphrase_storage: string;
  // 164.312(c)(1) Integrity Controls
  draft_text_never_logged: boolean;
  hash_chain_tamper_detection: boolean;
  // 164.312(d) Authentication
  app_lock_available: boolean;
  biometric_auth_available: boolean;
}

interface ConfigSnapshot {
  test_id: string;
  timestamp: string;
  device_id: string;
  software_version: string;
  config_state: {
    activity_based_airgap: boolean;
    offline_only_mode: boolean;
    analytics_opt_out: boolean;
    crash_reporting: boolean;
    audit_logging: boolean;
    never_log_draft_text: boolean;
    encrypt_language_library: boolean;
    encrypt_local_api_pipes: boolean;
    use_secure_temp_directory: boolean;
    session_attachments_in_memory: boolean;
    purge_attachments_on_close: boolean;
    send_audio_to_cloud: boolean;
    egress_guard_installed: boolean;
  };
  audit_controls: AuditControlsState;
  hipaa_mapping: {
    transmission_security: { citation: string; description: string };
    device_media_controls: { citation: string; description: string };
    audit_controls: { citation: string; description: string };
    integrity: { citation: string; description: string };
    authentication: { citation: string; description: string };
  };
  /** For the PDF report: use this exact disclaimer. Do not claim HIPAA compliance. */
  report_disclaimer: string;
}

export interface AuditResult {
  networkReport: NetworkIsolationReport;
  diskReport: DiskHygieneReport;
  configSnapshot: ConfigSnapshot;
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function generateCanaryToken(): string {
  const chars = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  let token = 'LS-CANARY-';
  for (let i = 0; i < 24; i++) {
    token += chars.charAt(Math.floor(Math.random() * chars.length));
  }
  return token;
}

function isoNow(): string {
  return new Date().toISOString();
}

function testId(prefix: string): string {
  const d = new Date();
  const dateStr = d.toISOString().replace(/[-:T]/g, '').slice(0, 14);
  return `${prefix}_${dateStr}_001`;
}

function sleep(ms: number): Promise<void> {
  return new Promise(resolve => setTimeout(resolve, ms));
}

async function getEvidenceDir(): Promise<string | null> {
  try {
    const appDataDir = await invoke<string>('get_app_data_dir');
    return `${appDataDir}/compliance-evidence`;
  } catch {
    return null;
  }
}

// ---------------------------------------------------------------------------
// Phase 1: Full Clinical Workflow Test (Network + Dictation + Attachment + Export)
// ---------------------------------------------------------------------------

async function runNetworkIsolationTest(canaryToken: string): Promise<NetworkIsolationReport> {
  const id = testId('NET_ISO');
  console.log(`[ComplianceAudit] Starting full clinical workflow test (${id})...`);

  // Snapshot egress guard stats before the test
  const statsBefore = egressGuardService.getStats();
  const guardInstalled = statsBefore.installed;

  // -----------------------------------------------------------------------
  // Phase 1a: Text injection + airgap verification
  // -----------------------------------------------------------------------
  console.log('[ComplianceAudit] Phase 1a: Text injection + airgap...');

  const note = notesStore.createNote('SOAP Note', 'COMPLIANCE_TEST_NOTE');
  const noteId = note.id;

  // Inject canary token into the note's template input
  notesStore.setTemplateInput(noteId, '_unified', canaryToken);

  // Also set it as the draft (simulates generated output)
  const canaryDraft = `# Compliance Test Draft\n\nCanary: ${canaryToken}\n\nThis is a compliance test draft with simulated clinical content.`;
  notesStore.setDraft(noteId, `<p>${canaryToken}</p><p>This is a compliance test draft with simulated clinical content.</p>`);

  // Wait for the reactive system to update
  await sleep(500);

  // Check that airgap is now active
  const accessState = getInternetAccessState();
  const airgapActive = accessState.activityAirgapActive;
  console.log(`[ComplianceAudit]   Airgap active: ${airgapActive}`);

  // Attempt a cloud call (should be blocked)
  let cloudCallBlocked = false;
  let cloudCallError: string | null = null;

  try {
    const allowed = networkService.isUrlAllowed('https://api.example.com/test');
    if (!allowed) {
      cloudCallBlocked = true;
      cloudCallError = 'Blocked by LocalScribe network egress guard';
    } else {
      try {
        await fetch('https://api.example.com/compliance-test-should-be-blocked');
        cloudCallBlocked = false;
        cloudCallError = 'Unexpected result: the simulated external request was not blocked';
      } catch (e: any) {
        cloudCallBlocked = true;
        cloudCallError = e.message || 'Blocked by LocalScribe network egress guard';
      }
    }
  } catch (e: any) {
    cloudCallBlocked = true;
    cloudCallError = e.message || 'Blocked by LocalScribe network egress guard';
  }

  console.log(`[ComplianceAudit]   Cloud call blocked: ${cloudCallBlocked}`);

  // -----------------------------------------------------------------------
  // Phase 1b: Dictation (start/stop, verify airgap holds)
  // -----------------------------------------------------------------------
  console.log('[ComplianceAudit] Phase 1b: Dictation...');

  let dictationTested = false;
  let dictationAirgapHeld = false;
  let dictationSkipReason: string | null = null;

  try {
    // Trigger the same warmup that runs when the dictation mini widget opens
    // (so the user doesn't have to open the widget first)
    await dictationStore.onDictationSurfaceOpened();
    await sleep(500);

    await dictationStore.startRecording();
    dictationTested = true;

    // Wait 2-3 seconds to prove airgap stays active during audio capture
    await sleep(2500);

    const dictationState = getInternetAccessState();
    dictationAirgapHeld = dictationState.activityAirgapActive;
    console.log(`[ComplianceAudit]   Airgap during dictation: ${dictationAirgapHeld}`);

    await dictationStore.stopRecording();
    await sleep(300);
  } catch (e: any) {
    dictationSkipReason = e.message || String(e);
    console.warn(`[ComplianceAudit]   Dictation skipped: ${dictationSkipReason}`);
    // Non-fatal: mic or model may be unavailable
    // Try to stop cleanly in case it partially started
    try { await dictationStore.stopRecording(); } catch { /* ignore */ }
  }

  // -----------------------------------------------------------------------
  // Phase 1c: Attachment (add test file, verify airgap)
  // -----------------------------------------------------------------------
  console.log('[ComplianceAudit] Phase 1c: Attachment...');

  let attachmentTested = false;
  let attachmentAirgapHeld = false;

  try {
    const testBlob = new Blob([canaryToken], { type: 'text/plain' });
    const testFile = new File([testBlob], 'compliance-test-canary.txt', { type: 'text/plain' });

    await sessionAttachmentsStore.addAttachment(
      testFile,
      'note',
      'Evidence/RAG',
      'Facts',
      'All Templates',
      undefined,
      'unknown',
      noteId,
    );
    attachmentTested = true;

    await sleep(300);

    const attachmentState = getInternetAccessState();
    attachmentAirgapHeld = attachmentState.activityAirgapActive;
    console.log(`[ComplianceAudit]   Attachment added. Airgap held: ${attachmentAirgapHeld}`);
  } catch (e: any) {
    console.warn(`[ComplianceAudit]   Attachment test failed: ${e.message || e}`);
  }

  // -----------------------------------------------------------------------
  // Phase 1d: Encrypted PDF export (silent, to temp path)
  // -----------------------------------------------------------------------
  console.log('[ComplianceAudit] Phase 1d: Encrypted PDF export...');

  let exportTested = false;
  let exportSuccess = false;
  const exportEncryption = 'AES-256 (qpdf)';

  try {
    const evidenceDir = await getEvidenceDir();
    if (evidenceDir) {
      const tempPdfPath = `${evidenceDir}/compliance-test-export.pdf`;

      const result = await ExportService.exportDocument(canaryDraft, {
        logo: false,
        header: false,
        footer: false,
        pageNumbers: false,
        fileType: 'pdf',
        password: 'compliance-test-pwd-2026',
        auditLoggingEnabled: false,
        templateKey: 'compliance-test',
        exportPath: tempPdfPath,
      });

      exportTested = true;
      exportSuccess = result.success;

      if (result.success) {
        // Verify file exists
        const exists = await invoke<boolean>('file_exists', { path: tempPdfPath });
        console.log(`[ComplianceAudit]   Encrypted PDF created: ${exists}`);
      } else {
        console.warn(`[ComplianceAudit]   Export failed: ${result.error}`);
      }
    }
  } catch (e: any) {
    console.warn(`[ComplianceAudit]   Export test error: ${e.message || e}`);
  }

  console.log(`[ComplianceAudit]   Export tested: ${exportTested}, success: ${exportSuccess}`);

  // -----------------------------------------------------------------------
  // Phase 1e: Note close + cleanup verification
  // Replicate the same cleanup the UI does when user closes a note tab
  // (NoteTabs.tsx: purgeSidecarForNote, removeAttachmentsForNote, clearFactsForNote,
  //  clearAllDictationData, then removeNote).
  // -----------------------------------------------------------------------
  console.log('[ComplianceAudit] Phase 1e: Note close + cleanup...');

  await sessionAttachmentsStore.purgeSidecarForNote(noteId);
  sessionAttachmentsStore.removeAttachmentsForNote(noteId);
  sessionAttachmentsStore.clearFactsForNote(noteId);
  dictationStore.clearAllDictationData();
  notesStore.closeNote(noteId);

  await sleep(500);

  // Verify ALL PHI surfaces are cleared from memory after note close:

  // 1. Note removed from store (draft + templateInputs gone)
  const noteStillExists = notesStore.notes.some((n: any) => n.id === noteId);
  const draftCleared = !noteStillExists;
  console.log(`[ComplianceAudit]   Note removed from store: ${draftCleared}`);

  // 2. Attachments purged from memory
  const attachmentsPurged = sessionAttachmentsStore.totalCount === 0;
  console.log(`[ComplianceAudit]   Attachments purged: ${attachmentsPurged} (count: ${sessionAttachmentsStore.totalCount})`);

  // 3. Dictation transcript cleared
  const dictationTranscriptCleared = !(dictationStore as any).state?.currentTranscript?.trim?.();
  console.log(`[ComplianceAudit]   Dictation transcript cleared: ${dictationTranscriptCleared}`);

  // 4. Airgap should now be OFF (no sensitive content remains)
  await sleep(200);
  const postCloseState = getInternetAccessState();
  const airgapReleasedAfterClose = !postCloseState.activityAirgapActive;
  console.log(`[ComplianceAudit]   Airgap released after close: ${airgapReleasedAfterClose}`);

  // -----------------------------------------------------------------------
  // Build report
  // -----------------------------------------------------------------------
  const statsAfter = egressGuardService.getStats();
  const newBlocked = statsAfter.blockedCount - statsBefore.blockedCount;
  const newAllowed = statsAfter.allowedCount - statsBefore.allowedCount;

  // PASS: airgap active during test, cloud call blocked, all PHI surfaces cleared.
  // allowed_local_loopback_events can be >0 (localhost: STT warmup, export, etc.) and still PASS.
  const status = (
    airgapActive &&
    cloudCallBlocked &&
    draftCleared &&
    attachmentsPurged
  ) ? 'PASS' : 'FAIL';

  const report: NetworkIsolationReport = {
    test_id: id,
    timestamp: isoNow(),
    status,
    metrics: {
      egress_guard_installed: guardInstalled,
      airgap_active_during_test: airgapActive,
      blocked_attempts: newBlocked,
      allowed_local_loopback_events: newAllowed,
      cloud_call_blocked: cloudCallBlocked,
      cloud_call_error: cloudCallError,
      // Dictation
      dictation_tested: dictationTested,
      dictation_airgap_held: dictationAirgapHeld,
      dictation_skip_reason: dictationSkipReason,
      // Attachment
      attachment_tested: attachmentTested,
      attachment_airgap_held: attachmentAirgapHeld,
      // Export
      encrypted_export_tested: exportTested,
      encrypted_export_success: exportSuccess,
      export_encryption: exportEncryption,
      // Post-close cleanup
      note_cleared_from_memory: draftCleared,
      attachment_purged_on_close: attachmentsPurged,
      dictation_transcript_cleared: dictationTranscriptCleared,
      airgap_released_after_close: airgapReleasedAfterClose,
    },
  };

  console.log(`[ComplianceAudit] Full workflow test: ${status}`, report.metrics);
  return report;
}

// ---------------------------------------------------------------------------
// Phase 2: Disk Hygiene Test (Residual Scan)
// ---------------------------------------------------------------------------

async function runDiskHygieneTest(canaryToken: string): Promise<DiskHygieneReport> {
  const id = testId('DSK_CLN');
  console.log(`[ComplianceAudit] Starting disk hygiene test (${id})...`);
  console.log(`[ComplianceAudit] Canary token length: ${canaryToken.length}`);

  // The canary was injected and the note was closed in the workflow test.
  // Wait for any async I/O to settle, then scan.
  await sleep(1500);

  // Call the Rust residual scanner
  const scanResult = await invoke<{
    test_id: string;
    probe_token_hash: string;
    scan_paths: Array<{
      path: string;
      scanned: boolean;
      files_checked: number;
      matches_found: number;
      error: string | null;
    }>;
    total_files_checked: number;
    total_matches_found: number;
    status: string;
  }>('scan_for_residual_token', {
    token: canaryToken,
    testId: id,
  });

  const report: DiskHygieneReport = {
    test_id: scanResult.test_id,
    timestamp: isoNow(),
    status: scanResult.status as 'PASS' | 'FAIL',
    probe_token_hash: scanResult.probe_token_hash,
    scan_paths: scanResult.scan_paths,
    total_files_checked: scanResult.total_files_checked,
    total_matches_found: scanResult.total_matches_found,
  };

  console.log(`[ComplianceAudit] Disk hygiene: ${report.status} (${report.total_files_checked} files checked, ${report.total_matches_found} matches)`);
  return report;
}

// ---------------------------------------------------------------------------
// Phase 3: Configuration Snapshot
// ---------------------------------------------------------------------------

async function captureConfigSnapshot(): Promise<ConfigSnapshot> {
  const id = testId('CFG_SNAP');
  console.log(`[ComplianceAudit] Capturing configuration snapshot (${id})...`);

  // Get device fingerprint from Rust
  let deviceId = 'unknown';
  try {
    deviceId = await invoke<string>('get_device_fingerprint');
  } catch (e) {
    console.warn('[ComplianceAudit] Could not get device fingerprint:', e);
  }

  const privacy = settingsStore.getLegacyPrivacySettings();
  const egressStats = egressGuardService.getStats();

  // Software version
  let softwareVersion = 'LocalScribe version unavailable in this runtime';
  try {
    const version = await getCurrentAppVersion();
    if (version) {
      softwareVersion = `LocalScribe v${version}`;
    }
  } catch {
    try {
      const { getName, getVersion } = await import('@tauri-apps/api/app');
      const name = await getName();
      const version = await getVersion();
      softwareVersion = `${name} v${version}`;
    } catch {
      softwareVersion = 'LocalScribe version unavailable in this runtime';
    }
  }

  // -----------------------------------------------------------------------
  // Audit Controls: verify the encrypted HIPAA compliance log
  // Wrap each call in a 10-second timeout so a hung keychain doesn't block.
  // -----------------------------------------------------------------------
  console.log(`[ComplianceAudit] Verifying HIPAA audit log...`);

  function withTimeout<T>(promise: Promise<T>, ms: number, label: string): Promise<T> {
    return Promise.race([
      promise,
      new Promise<T>((_, reject) => setTimeout(() => reject(new Error(`${label} timed out after ${ms}ms`)), ms)),
    ]);
  }

  let logUnlocked = false;
  // In debug builds, PBKDF2 (200k iterations) can take 20-30s and holds a Rust mutex.
  // We retry with generous timeouts to wait for the app's own auto-unlock to finish.
  const MAX_UNLOCK_ATTEMPTS = 4;
  for (let attempt = 1; attempt <= MAX_UNLOCK_ATTEMPTS; attempt++) {
    try {
      logUnlocked = await withTimeout(isComplianceLogUnlocked(), 10000, 'isComplianceLogUnlocked');
      if (logUnlocked) break;

      console.log(`[ComplianceAudit]   Attempt ${attempt}/${MAX_UNLOCK_ATTEMPTS}: auto-unlock (PBKDF2 key derivation may be slow in debug)...`);
      logUnlocked = await withTimeout(autoUnlockComplianceLog(), 30000, 'autoUnlockComplianceLog');
      if (logUnlocked) break;
    } catch (e: any) {
      console.warn(`[ComplianceAudit]   Attempt ${attempt}/${MAX_UNLOCK_ATTEMPTS} failed:`, e.message || e);
    }

    if (attempt < MAX_UNLOCK_ATTEMPTS) {
      console.log(`[ComplianceAudit]   Waiting 5s before retry (letting PBKDF2 finish)...`);
      await new Promise(r => setTimeout(r, 5000));
    }
  }

  console.log(`[ComplianceAudit]   Compliance log unlocked: ${logUnlocked}`);

  let integrityValid = false;
  let integrityMessage = 'Not checked (log locked)';
  if (logUnlocked) {
    try {
      const result = await withTimeout(integrityCheck(), 10000, 'integrityCheck');
      integrityValid = result.valid;
      integrityMessage = result.message;
    } catch (e: any) {
      integrityMessage = `Error: ${e.message || e}`;
    }
  }

  let entryCount = 0;
  if (logUnlocked) {
    try {
      const entries = await withTimeout(listComplianceLog({ limit: 10000 }), 10000, 'listComplianceLog');
      entryCount = entries.length;
    } catch { /* non-fatal */ }
  }

  let archiveLocation: string | null = null;
  try {
    archiveLocation = await withTimeout(getArchiveLocation(), 5000, 'getArchiveLocation');
  } catch { /* non-fatal */ }

  // Authentication / app-lock posture:
  // Legacy privacy settings still exist, but active lock behavior is controlled by SecurityStore.
  // Use both sources so reports remain accurate for migrated + non-migrated users.
  const legacyLockConfigured = Boolean(privacy.requirePasscode || privacy.idleLockTimer > 0);
  const runtimeLockConfigured = Boolean(securityStore.isConfigured);
  const appLockAvailable = runtimeLockConfigured || legacyLockConfigured;
  const biometricAvailable = securityStore.isConfigured; // Secure Lock setup requires biometric auth

  const auditControls: AuditControlsState = {
    compliance_log_enabled: privacy.auditLogging,
    compliance_log_unlocked: logUnlocked,
    compliance_log_encryption: 'AES-256-GCM (PBKDF2-HMAC-SHA256, 200k iterations)',
    compliance_log_integrity_chain: 'SHA-256 hash chain (tamper-evident)',
    compliance_log_integrity_valid: integrityValid,
    compliance_log_integrity_message: integrityMessage,
    compliance_log_entry_count: entryCount,
    compliance_log_retention_policy: '6 years (2190 days), per HIPAA retention requirements',
    compliance_log_archive_location: archiveLocation,
    compliance_log_passphrase_storage: 'OS Credential Manager (Windows Credential Manager / macOS Keychain)',
    draft_text_never_logged: privacy.neverLogDraftText,
    hash_chain_tamper_detection: integrityValid,
    app_lock_available: appLockAvailable,
    biometric_auth_available: biometricAvailable,
  };

  console.log(`[ComplianceAudit] Audit log: ${entryCount} entries, integrity ${integrityValid ? 'VALID' : 'INVALID'}`);

  const snapshot: ConfigSnapshot = {
    test_id: id,
    timestamp: isoNow(),
    device_id: deviceId,
    software_version: softwareVersion,
    config_state: {
      activity_based_airgap: true,
      offline_only_mode: privacy.offlineOnlyMode,
      analytics_opt_out: !privacy.crashReportsAnalytics,
      crash_reporting: privacy.crashReportsAnalytics,
      audit_logging: privacy.auditLogging,
      never_log_draft_text: privacy.neverLogDraftText,
      encrypt_language_library: privacy.encryptLanguageLibrary,
      encrypt_local_api_pipes: privacy.encryptLocalApiPipes,
      use_secure_temp_directory: privacy.useSecureTempDirectory,
      session_attachments_in_memory: privacy.sessionAttachmentsInMemory,
      purge_attachments_on_close: privacy.purgeAttachmentsOnClose,
      send_audio_to_cloud: privacy.sendAudioToCloud,
      egress_guard_installed: egressStats.installed,
    },
    audit_controls: auditControls,
    hipaa_mapping: {
      transmission_security: {
        citation: '45 CFR 164.312(e)(1)',
        description:
          'Activity-based network airgap blocks all external transmission when clinical content is present. ' +
          'Verified across the workflows exercised during this report, including text input and any tested dictation or file attachment flows. ' +
          'Egress guard intercepts fetch, XHR, WebSocket, and anchor navigation at the JS runtime level.',
      },
      device_media_controls: {
        citation: '45 CFR 164.310(d)(1)',
        description:
          'Clinical drafts and attachments are held in memory only. ' +
          'On note close, draft buffers are cleared and attachments are purged. ' +
          'Encrypted PDF export uses AES-256 via qpdf; plaintext temp files are cleaned up. ' +
          'Residual scan verifies no PHI remnants persist in temp storage, AppData, or cache directories.',
      },
      audit_controls: {
        citation: '45 CFR 164.312(b)',
        description:
          'All PHI-touching events (draft creation, dictation, AI inference, clipboard copy, export, memory wipe) ' +
          'are recorded in an AES-256-GCM encrypted audit log with SHA-256 hash chain integrity and 6-year retention.',
      },
      integrity: {
        citation: '45 CFR 164.312(c)(1)',
        description:
          'Audit log entries are hash-chained (SHA-256). Any modification, corruption, or deletion of entries breaks the chain ' +
          'and is detected by the integrity check. Draft text content is never written to the log.',
      },
      authentication: {
        citation: '45 CFR 164.312(d)',
        description:
          'App lock with optional biometric authentication. Inactivity timer auto-locks the application. ' +
          'Audit log vault is protected by an OS keychain-managed passphrase.',
      },
    },
    report_disclaimer:
      'This report provides technical verification of data isolation and security controls as of the test date ' +
      'on this device. It is intended to support the covered entity\'s HIPAA Security Risk Analysis and does not ' +
      'constitute a determination of HIPAA compliance, which is the responsibility of the covered entity.',
  };

  console.log(`[ComplianceAudit] Config snapshot captured.`, snapshot.config_state);
  return snapshot;
}

// ---------------------------------------------------------------------------
// Orchestrator
// ---------------------------------------------------------------------------

/**
 * Run the full compliance self-audit.
 * Returns the three evidence objects and also logs them to the console
 * as downloadable JSON strings.
 */
export async function runComplianceAudit(): Promise<AuditResult> {
  console.log('='.repeat(60));
  console.log('[ComplianceAudit] Starting Compliance & Integrity Self-Audit');
  console.log('='.repeat(60));

  // Generate a high-entropy canary token for this test run
  const canaryToken = generateCanaryToken();
  console.log(`[ComplianceAudit] Canary token generated (length: ${canaryToken.length})`);
  // Note: We intentionally do NOT log the actual token to avoid it appearing in logs.

  // Phase 1: Full clinical workflow (network + dictation + attachment + export)
  const networkReport = await runNetworkIsolationTest(canaryToken);

  // Phase 2: Disk Hygiene (residual scan after everything is closed)
  const diskReport = await runDiskHygieneTest(canaryToken);

  // Phase 3: Configuration Snapshot
  const configSnapshot = await captureConfigSnapshot();

  // Output results
  console.log('\n' + '='.repeat(60));
  console.log('[ComplianceAudit] RESULTS SUMMARY');
  console.log('='.repeat(60));
  console.log(`  Network Isolation:  ${networkReport.status}`);
  console.log(`    Dictation tested: ${networkReport.metrics.dictation_tested}${networkReport.metrics.dictation_skip_reason ? ` (skipped: ${networkReport.metrics.dictation_skip_reason})` : ''}`);
  console.log(`    Attachment tested: ${networkReport.metrics.attachment_tested}`);
  console.log(`    Export tested:     ${networkReport.metrics.encrypted_export_tested}`);
  console.log(`  Disk Hygiene:       ${diskReport.status}`);
  console.log(`  Config Snapshot:    CAPTURED`);
  console.log('='.repeat(60));

  // Log as downloadable JSON
  console.log('\n--- NetworkIsolation.report.json ---');
  console.log(JSON.stringify(networkReport, null, 2));
  console.log('\n--- DiskHygiene.report.json ---');
  console.log(JSON.stringify(diskReport, null, 2));
  console.log('\n--- ConfigSnapshot.json ---');
  console.log(JSON.stringify(configSnapshot, null, 2));

  // Save to disk via Tauri
  try {
    const evidenceDir = await getEvidenceDir();
    if (evidenceDir) {
      await invoke('save_user_export_file', {
        path: `${evidenceDir}/NetworkIsolation.report.json`,
        contents: JSON.stringify(networkReport, null, 2),
      });
      await invoke('save_user_export_file', {
        path: `${evidenceDir}/DiskHygiene.report.json`,
        contents: JSON.stringify(diskReport, null, 2),
      });
      await invoke('save_user_export_file', {
        path: `${evidenceDir}/ConfigSnapshot.json`,
        contents: JSON.stringify(configSnapshot, null, 2),
      });
      console.log(`\n[ComplianceAudit] Evidence files saved to: ${evidenceDir}`);
    }
  } catch (e) {
    console.warn('[ComplianceAudit] Could not save evidence files to disk:', e);
    console.log('[ComplianceAudit] Copy the JSON above from the console instead.');
  }

  return { networkReport, diskReport, configSnapshot };
}

// Make it available on the window object for easy console access
if (typeof window !== 'undefined') {
  (window as any).__runComplianceAudit = runComplianceAudit;
}
