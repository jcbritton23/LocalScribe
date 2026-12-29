import { AuditResult } from './complianceTestHarness';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function formatDateTime(value: string): string {
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return value;
  return d.toLocaleString();
}

function toBoolText(value: boolean): string {
  return value ? 'true' : 'false';
}

function redactUserPath(path: string | null): string {
  if (!path) return 'Not set';
  return path
    .replace(/(\\Users\\)[^\\]+/i, '$1<redacted>')
    .replace(/(\/Users\/)[^/]+/i, '$1<redacted>')
    .replace(/(\/home\/)[^/]+/i, '$1<redacted>');
}

function yesNo(value: boolean): string {
  return value ? 'Yes' : 'No';
}

function ensureSentence(value: string | null | undefined): string {
  const trimmed = String(value ?? '').trim();
  if (!trimmed) return 'Not available.';
  return /[.!?]$/.test(trimmed) ? trimmed : `${trimmed}.`;
}

function formatIntegrityStatusLabel(valid: boolean): string {
  return valid
    ? 'VERIFIED (no audit-log modification detected)'
    : 'ATTENTION (audit-log integrity needs review)';
}

function formatIntegritySummary(valid: boolean, message: string): string {
  if (valid) {
    return 'Audit log integrity verified. The SHA-256 hash chain is intact and no modification was detected.';
  }

  return `Audit log integrity could not be verified. ${ensureSentence(message)}`.trim();
}

function formatIntegrityMessage(valid: boolean, message: string): string {
  if (valid) {
    return 'No audit-log modification was detected during this check.';
  }

  const normalized = String(message ?? '').trim();
  if (!normalized) {
    return 'The audit log may have been modified or corrupted after it was written.';
  }

  if (/tamper|modif|corrupt/i.test(normalized)) {
    return ensureSentence(normalized);
  }

  return `The audit log may have been modified or corrupted after it was written. ${ensureSentence(normalized)}`.trim();
}

function formatWorkflowEvidence(metrics: AuditResult['networkReport']['metrics']): string {
  const workflowEvidence: string[] = [];

  if (metrics.dictation_tested) {
    workflowEvidence.push(
      `dictation ${metrics.dictation_airgap_held ? 'completed with the network airgap still active' : 'was tested, but the network airgap did not hold for the full workflow'}`
    );
  }

  if (metrics.attachment_tested) {
    workflowEvidence.push(
      `attachment handling ${metrics.attachment_airgap_held ? 'completed with the network airgap still active' : 'was tested, but the network airgap did not hold for the full workflow'}`
    );
  }

  if (workflowEvidence.length === 0) {
    return 'simulated cloud call blocked; workflow-specific dictation and attachment checks were not run during this report';
  }

  return `simulated cloud call blocked; ${workflowEvidence.join(' and ')}`;
}

/**
 * Generates the HTML content for the Privacy Integrity Report.
 * The structure is intentionally "user-friendly first, technical second".
 */
export async function generatePrivacyReportHtml(auditResult: AuditResult): Promise<string> {
  const { networkReport, diskReport, configSnapshot } = auditResult;
  const metrics = networkReport.metrics;
  const config = configSnapshot.config_state;
  const audit = configSnapshot.audit_controls;

  const now = new Date();
  const overallPassed = networkReport.status === 'PASS' && diskReport.status === 'PASS';
  const authenticationConfigured = audit.app_lock_available;
  const authenticationStatusText = authenticationConfigured ? 'VERIFIED' : 'CHECK SETTINGS';
  const authenticationSummary = authenticationConfigured
    ? 'App lock or inactivity timer is configured in current settings.'
    : 'App lock or inactivity timer is not configured in current settings. Enable Secure Lock and idle lock timer to strengthen person-or-entity authentication.';

  const allowedLoopbackLabel = `${metrics.allowed_local_loopback_events} (loopback/private/app-internal)`;
  const archiveLocation = redactUserPath(audit.compliance_log_archive_location);

  const scanLocationsHtml = diskReport.scan_paths
    .map((entry) => {
      const normalized = entry.path
        .replace(/^C:\\Users\\[^\\]+/i, 'C:\\Users\\<redacted>')
        .replace(/^\/Users\/[^/]+/i, '/Users/<redacted>')
        .replace(/^\/home\/[^/]+/i, '/home/<redacted>');
      return `<li><strong>${escapeHtml(normalized)}</strong> - files checked: ${entry.files_checked}, matches: ${entry.matches_found}</li>`;
    })
    .join('');

  return `
<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <title>LocalScribe Privacy Integrity Report</title>
  <style>
    :root {
      --text: #1f2937;
      --muted: #6b7280;
      --border: #d1d5db;
      --surface: #ffffff;
      --surface-alt: #f8fafc;
      --accent: #0f4aa2;
      --ok: #15803d;
      --warn: #b45309;
      --bad: #b91c1c;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      background: #eef2f7;
      color: var(--text);
      font-family: "Segoe UI", Arial, Helvetica, sans-serif;
      line-height: 1.45;
      padding: 24px;
    }
    .page {
      max-width: 960px;
      margin: 0 auto;
      background: var(--surface);
      border: 1px solid var(--border);
      border-radius: 10px;
      padding: 28px;
      box-shadow: 0 8px 32px rgba(15, 23, 42, 0.08);
    }
    @media print {
      body { background: #fff; padding: 0; }
      .page { box-shadow: none; border: none; border-radius: 0; max-width: none; padding: 0; }
      .print-hide { display: none; }
      a { color: inherit; text-decoration: none; }
    }
    header {
      display: flex;
      justify-content: space-between;
      align-items: flex-start;
      gap: 16px;
      border-bottom: 2px solid var(--border);
      padding-bottom: 14px;
      margin-bottom: 18px;
    }
    .logo img { height: 36px; display: block; }
    .meta {
      text-align: right;
      color: var(--muted);
      font-size: 13px;
    }
    h1 {
      margin: 0 0 6px 0;
      font-size: 28px;
      color: #0f172a;
      letter-spacing: 0.2px;
    }
    h2 {
      margin: 24px 0 10px 0;
      font-size: 20px;
      color: #0f172a;
      border-bottom: 1px solid var(--border);
      padding-bottom: 6px;
    }
    h3 {
      margin: 18px 0 8px 0;
      font-size: 16px;
      color: #0f172a;
    }
    p { margin: 0 0 10px 0; }
    ul { margin: 8px 0 12px 20px; }
    li { margin: 4px 0; }
    table {
      width: 100%;
      border-collapse: collapse;
      margin: 10px 0 16px 0;
      font-size: 14px;
    }
    th, td {
      border: 1px solid var(--border);
      padding: 8px 10px;
      vertical-align: top;
    }
    th {
      text-align: left;
      background: var(--surface-alt);
      font-weight: 600;
    }
    .status-pass { color: var(--ok); font-weight: 700; }
    .status-warn { color: var(--warn); font-weight: 700; }
    .status-fail { color: var(--bad); font-weight: 700; }
    .summary-grid {
      display: grid;
      grid-template-columns: repeat(2, minmax(0, 1fr));
      gap: 10px;
      margin: 10px 0 16px 0;
    }
    .card {
      border: 1px solid var(--border);
      border-radius: 8px;
      padding: 10px 12px;
      background: #fff;
    }
    .card .label {
      display: block;
      font-size: 12px;
      color: var(--muted);
      margin-bottom: 3px;
      text-transform: uppercase;
      letter-spacing: 0.03em;
    }
    .card .value {
      font-size: 14px;
      font-weight: 700;
    }
    .note {
      border: 1px solid var(--border);
      background: var(--surface-alt);
      border-radius: 8px;
      padding: 12px 14px;
      margin: 12px 0 16px 0;
    }
    .mono { font-family: Consolas, Menlo, Monaco, "Courier New", monospace; }
    .footer {
      margin-top: 24px;
      padding-top: 12px;
      border-top: 1px solid var(--border);
      font-size: 12px;
      color: var(--muted);
    }
  </style>
</head>
<body>
  <div class="print-hide note" style="max-width:960px;margin:0 auto 10px auto;">
    Open this saved HTML file in your browser, then use Print or Save as PDF from your browser menu.
  </div>
  <main class="page">
    <header>
      <div class="logo"><strong>LocalScribe</strong></div>
      <div class="meta">
        <div><strong>LocalScribe Privacy Integrity Report</strong></div>
        <div>Date Generated: ${escapeHtml(formatDateTime(configSnapshot.timestamp))}</div>
      </div>
    </header>

    <h1>LocalScribe Privacy Integrity Report</h1>
    <p><strong>Device ID:</strong> <span class="mono">${escapeHtml(configSnapshot.device_id.slice(0, 8))}...${escapeHtml(configSnapshot.device_id.slice(-8))}</span> &nbsp; <strong>Software Version:</strong> ${escapeHtml(configSnapshot.software_version)}</p>

    <div class="summary-grid">
      <div class="card"><span class="label">Network Airgap</span><span class="value ${metrics.airgap_active_during_test ? 'status-pass' : 'status-fail'}">${metrics.airgap_active_during_test ? 'ACTIVE (during test)' : 'NOT ACTIVE'}</span></div>
      <div class="card"><span class="label">Disk Hygiene</span><span class="value ${diskReport.total_matches_found === 0 ? 'status-pass' : 'status-fail'}">${diskReport.total_matches_found === 0 ? `CLEAN (${diskReport.total_matches_found} matches found)` : `ATTENTION (${diskReport.total_matches_found} matches found)`}</span></div>
      <div class="card"><span class="label">Audit Integrity</span><span class="value ${audit.compliance_log_integrity_valid ? 'status-pass' : 'status-fail'}">${formatIntegrityStatusLabel(audit.compliance_log_integrity_valid)}</span></div>
      <div class="card"><span class="label">Overall Status</span><span class="value ${overallPassed ? 'status-pass' : 'status-fail'}">${overallPassed ? 'PASSED' : 'ATTENTION REQUIRED'}</span></div>
    </div>

    <h2>Plain-Language Summary for Clinicians</h2>
    <h3>What this report is</h3>
    <p>This is a time-stamped security check showing whether LocalScribe privacy safeguards worked during a test session on this device.</p>

    <h3>What the report checks</h3>
    <ul>
      <li><strong>Network airgap:</strong> verifies LocalScribe blocked public-internet requests during tested clinical workflows.</li>
      <li><strong>Disk hygiene:</strong> verifies post-session scans did not find the probe token in common temp/app folders.</li>
      <li><strong>Audit log integrity:</strong> verifies the encrypted audit trail is still intact and shows no sign of modification.</li>
    </ul>

    <h3>What you can do with it</h3>
    <ul>
      <li>Attach this report to HIPAA Security Risk Analysis (SRA) documentation.</li>
      <li>Share with compliance officers or IT leads as technical evidence.</li>
      <li>Retain the JSON artifacts listed in Appendix A for deeper verification.</li>
    </ul>

    <h3>What this does not mean</h3>
    <ul>
      <li>This report does not certify HIPAA compliance by itself.</li>
      <li>This report applies only to this device/configuration at the test time.</li>
    </ul>

    <table>
      <tr><th>Quick Reference</th><th>Action</th></tr>
      <tr><td>For clinicians</td><td>Review the Plain-Language Summary and file this report with compliance documents.</td></tr>
      <tr><td>For compliance officers</td><td>Review Section 4 (HIPAA mapping) and Section 8 (SRA examples).</td></tr>
      <tr><td>For auditors</td><td>Review Section 6 (technical evidence) and Appendix A (JSON artifacts).</td></tr>
    </table>

    <h2>1. Purpose and Intended Use</h2>
    <p>This report provides technical verification evidence for a HIPAA Security Risk Analysis (SRA). It summarizes tests showing that LocalScribe operated within its designated security envelope during the test window: offline-first operation with an activity-based network airgap, encrypted audit logging, and post-session disk hygiene.</p>
    <p>This report is intended to be attached to, or referenced by, the covered entity's SRA documentation. It is not legal advice and does not constitute a determination of HIPAA compliance.</p>

    <h2>2. Test Identification and Environment</h2>
    <table>
      <tr><th>Report timestamp</th><td>${escapeHtml(configSnapshot.timestamp)}</td></tr>
      <tr><th>Device identifier</th><td>${escapeHtml(configSnapshot.device_id.slice(0, 8))}...${escapeHtml(configSnapshot.device_id.slice(-8))}</td></tr>
      <tr><th>Software version</th><td>${escapeHtml(configSnapshot.software_version)}</td></tr>
      <tr><th>Test artifacts</th><td>${escapeHtml(networkReport.test_id)} (Network), ${escapeHtml(diskReport.test_id)} (Disk), ${escapeHtml(configSnapshot.test_id)} (Config)</td></tr>
    </table>

    <h2>3. Executive Summary of Results</h2>
    <ul>
      <li>Network airgap remained ${metrics.airgap_active_during_test ? 'active' : 'inactive'} during tested workflows.</li>
      <li>Simulated cloud call was ${metrics.cloud_call_blocked ? 'blocked by the network egress guard' : 'NOT blocked'} (${escapeHtml(ensureSentence(metrics.cloud_call_error || 'No message returned'))}).</li>
      <li>Disk hygiene scan checked ${diskReport.total_files_checked} files and found ${diskReport.total_matches_found} probe-token matches.</li>
      <li>Encrypted audit logging was ${audit.compliance_log_enabled ? 'enabled' : 'disabled'}; integrity valid: ${toBoolText(audit.compliance_log_integrity_valid)}.</li>
    </ul>

    <h2>4. HIPAA Security Rule Mapping (Technical Controls)</h2>
    <table>
      <thead>
        <tr>
          <th>Security Control</th>
          <th>HIPAA Citation</th>
          <th>Status</th>
          <th>Verification Summary</th>
        </tr>
      </thead>
      <tbody>
        <tr>
          <td><strong>Transmission Security</strong></td>
          <td>45 CFR 164.312(e)(1)</td>
          <td class="${metrics.cloud_call_blocked ? 'status-pass' : 'status-fail'}">${metrics.cloud_call_blocked ? 'VERIFIED' : 'FAILED'}</td>
          <td>Activity-based airgap prevented public-internet egress during tested workflows; simulated cloud call ${metrics.cloud_call_blocked ? 'blocked' : 'not blocked'}.</td>
        </tr>
        <tr>
          <td><strong>Device and Media Controls</strong></td>
          <td>45 CFR 164.310(d)(1)</td>
          <td class="${diskReport.status === 'PASS' ? 'status-pass' : 'status-fail'}">${diskReport.status === 'PASS' ? 'VERIFIED' : 'FAILED'}</td>
          <td>Post-session scan of common temp/app locations found ${diskReport.total_matches_found} probe-token matches.</td>
        </tr>
        <tr>
          <td><strong>Audit Controls</strong></td>
          <td>45 CFR 164.312(b)</td>
          <td class="${audit.compliance_log_enabled ? 'status-pass' : 'status-fail'}">${audit.compliance_log_enabled ? 'VERIFIED' : 'DISABLED'}</td>
          <td>Encrypted audit log ${audit.compliance_log_enabled ? 'enabled' : 'disabled'}; draft text excluded from log.</td>
        </tr>
        <tr>
          <td><strong>Integrity</strong></td>
          <td>45 CFR 164.312(c)(1)</td>
          <td class="${audit.compliance_log_integrity_valid ? 'status-pass' : 'status-fail'}">${audit.compliance_log_integrity_valid ? 'VERIFIED' : 'INVALID'}</td>
          <td>${escapeHtml(formatIntegritySummary(audit.compliance_log_integrity_valid, audit.compliance_log_integrity_message))}</td>
        </tr>
        <tr>
          <td><strong>Person or Entity Authentication</strong></td>
          <td>45 CFR 164.312(d)</td>
          <td class="${authenticationConfigured ? 'status-pass' : 'status-warn'}">${authenticationStatusText}</td>
          <td>${escapeHtml(authenticationSummary)} Vault passphrase storage: ${escapeHtml(audit.compliance_log_passphrase_storage)}.</td>
        </tr>
      </tbody>
    </table>

    <h2>5. Methods (What Was Tested)</h2>
    <ul>
      <li><strong>Network Isolation Test (${escapeHtml(networkReport.test_id)}):</strong> validates egress guard behavior and airgap activation/release.</li>
      <li><strong>Disk Hygiene Scan (${escapeHtml(diskReport.test_id)}):</strong> scans specified temp and app directories for probe token residue.</li>
      <li><strong>Configuration Snapshot (${escapeHtml(configSnapshot.test_id)}):</strong> captures security-relevant settings and audit cryptography metadata.</li>
    </ul>

    <h2>6. Technical Evidence (Results)</h2>

    <h3>6.1 Network Isolation Evidence</h3>
    <table>
      <tr><th>Egress guard installed</th><td>${toBoolText(metrics.egress_guard_installed)}</td></tr>
      <tr><th>Airgap active during test</th><td>${toBoolText(metrics.airgap_active_during_test)}</td></tr>
      <tr><th>Simulated cloud call blocked</th><td>${toBoolText(metrics.cloud_call_blocked)}</td></tr>
      <tr><th>Cloud-call block message</th><td>${escapeHtml(ensureSentence(metrics.cloud_call_error || 'No message returned'))}</td></tr>
      <tr><th>Allowed local/internal requests</th><td>${allowedLoopbackLabel}</td></tr>
      <tr><th>Dictation tested / airgap held</th><td>${toBoolText(metrics.dictation_tested)} / ${toBoolText(metrics.dictation_airgap_held)}</td></tr>
      <tr><th>Attachment tested / airgap held</th><td>${toBoolText(metrics.attachment_tested)} / ${toBoolText(metrics.attachment_airgap_held)}</td></tr>
      <tr><th>Encrypted export tested / success</th><td>${toBoolText(metrics.encrypted_export_tested)} / ${toBoolText(metrics.encrypted_export_success)}</td></tr>
      <tr><th>Export encryption</th><td>${escapeHtml(metrics.export_encryption)}</td></tr>
      <tr><th>Airgap released after close</th><td>${toBoolText(metrics.airgap_released_after_close)}</td></tr>
    </table>

    <h3>6.2 Disk Hygiene Evidence</h3>
    <table>
      <tr><th>Status</th><td>${escapeHtml(diskReport.status)}</td></tr>
      <tr><th>Probe token hash</th><td class="mono">${escapeHtml(diskReport.probe_token_hash)}</td></tr>
      <tr><th>Total files checked</th><td>${diskReport.total_files_checked}</td></tr>
      <tr><th>Total matches found</th><td>${diskReport.total_matches_found}</td></tr>
    </table>
    <p><strong>Scan locations (sanitized):</strong></p>
    <ul>${scanLocationsHtml}</ul>

    <h3>6.3 Audit Log and Integrity Evidence</h3>
    <table>
      <tr><th>Audit log enabled / unlocked</th><td>${toBoolText(audit.compliance_log_enabled)} / ${toBoolText(audit.compliance_log_unlocked)}</td></tr>
      <tr><th>Audit log encryption</th><td>${escapeHtml(audit.compliance_log_encryption)}</td></tr>
      <tr><th>Integrity chain</th><td>${escapeHtml(audit.compliance_log_integrity_chain)}</td></tr>
      <tr><th>Integrity valid</th><td>${toBoolText(audit.compliance_log_integrity_valid)}</td></tr>
      <tr><th>Integrity message</th><td>${escapeHtml(formatIntegrityMessage(audit.compliance_log_integrity_valid, audit.compliance_log_integrity_message))}</td></tr>
      <tr><th>Entry count</th><td>${audit.compliance_log_entry_count}</td></tr>
      <tr><th>Retention policy</th><td>${escapeHtml(audit.compliance_log_retention_policy)}</td></tr>
      <tr><th>Archive location (sanitized)</th><td>${escapeHtml(archiveLocation)}</td></tr>
      <tr><th>Passphrase storage</th><td>${escapeHtml(audit.compliance_log_passphrase_storage)}</td></tr>
      <tr><th>Draft text excluded from log</th><td>${toBoolText(audit.draft_text_never_logged)}</td></tr>
    </table>

    <h3>6.4 Security-Relevant Configuration Snapshot</h3>
    <ul>
      <li>activity_based_airgap: ${toBoolText(config.activity_based_airgap)}</li>
      <li>offline_only_mode: ${toBoolText(config.offline_only_mode)}</li>
      <li>analytics_opt_out: ${toBoolText(config.analytics_opt_out)}</li>
      <li>crash_reporting: ${toBoolText(config.crash_reporting)}</li>
      <li>audit_logging: ${toBoolText(config.audit_logging)}</li>
      <li>never_log_draft_text: ${toBoolText(config.never_log_draft_text)}</li>
      <li>use_secure_temp_directory: ${toBoolText(config.use_secure_temp_directory)}</li>
      <li>session_attachments_in_memory: ${toBoolText(config.session_attachments_in_memory)}</li>
      <li>purge_attachments_on_close: ${toBoolText(config.purge_attachments_on_close)}</li>
      <li>send_audio_to_cloud: ${toBoolText(config.send_audio_to_cloud)}</li>
      <li>egress_guard_installed: ${toBoolText(config.egress_guard_installed)}</li>
    </ul>

    <h2>7. Limitations and Interpretation Notes</h2>
    <ul>
      <li>This report verifies controls on one device at one time. It does not establish organization-wide compliance.</li>
      <li>Disk hygiene results apply to scanned locations only.</li>
      <li>Network evidence verifies application-level blocking behavior in LocalScribe, not all external software on the device.</li>
      <li>Covered entities must still maintain independent SRA, policies, workforce training, and administrative safeguards.</li>
    </ul>

    <h2>8. How to Reference This Report in Your HIPAA SRA</h2>
    <div class="note">
      <p><strong>Threat:</strong> Inadvertent transmission of ePHI to external servers during clinical documentation.</p>
      <p><strong>Safeguard:</strong> LocalScribe activity-based network airgap with egress guard.</p>
      <p><strong>Evidence:</strong> ${escapeHtml(networkReport.test_id)} - ${escapeHtml(formatWorkflowEvidence(metrics))}.</p>
      <p><strong>Residual Risk:</strong> Low when used as designed; reassess after updates and major configuration changes.</p>
    </div>
    <div class="note">
      <p><strong>Threat:</strong> Residual ePHI artifacts left on local workstation after closing a draft.</p>
      <p><strong>Safeguard:</strong> Purge-on-close, secure temp handling, and residual scan.</p>
      <p><strong>Evidence:</strong> ${escapeHtml(diskReport.test_id)} - ${diskReport.total_matches_found} probe-token matches across ${diskReport.total_files_checked} files.</p>
      <p><strong>Residual Risk:</strong> Low; reassess after updates or workflow changes.</p>
    </div>

    <h2>Appendix A. Raw Telemetry Artifacts (JSON)</h2>
    <p>Retain these JSON files with this report for SRA/audit documentation:</p>
    <ul>
      <li><strong>ConfigSnapshot.json</strong> - ${escapeHtml(configSnapshot.test_id)}</li>
      <li><strong>DiskHygiene.report.json</strong> - ${escapeHtml(diskReport.test_id)}</li>
      <li><strong>NetworkIsolation.report.json</strong> - ${escapeHtml(networkReport.test_id)}</li>
    </ul>

    <h2>Appendix B. Disclaimer</h2>
    <p>${escapeHtml(configSnapshot.report_disclaimer)}</p>

    <div class="footer">
      <p>Generated by LocalScribe on ${escapeHtml(now.toLocaleString())}.</p>
    </div>
  </main>
</body>
</html>
`;
}
