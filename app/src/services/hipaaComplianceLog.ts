import { invoke } from '@tauri-apps/api/core';

export type HipaaEventCode =
  | 'EVT_APP_START'
  | 'EVT_APP_EXIT'
  | 'EVT_USER_LOGIN'
  | 'EVT_USER_LOGOUT'
  | 'EVT_DRAFT_SESSION_START_PASTE'
  | 'EVT_DRAFT_SESSION_START_DICTATION'
  | 'EVT_AI_INFERENCE_COMPLETE'
  | 'EVT_CLIPBOARD_COPY'
  | 'EVT_SECURE_MEMORY_WIPE_NOTE_CLOSE'
  | 'EVT_SECURE_MEMORY_WIPE_APP_CLOSE'
  | 'EVT_EXPORT_PDF_STARTED'
  | 'EVT_EXPORT_PDF_COMPLETED';

export type HipaaComplianceLogEntry = {
  timestamp: string;
  event_code: string;
  user_id: string;
  session_uuid: string;
  software_version: string;
  integrity_hash: string;
};

export type IntegrityCheckResult = {
  valid: boolean;
  message: string;
  bad_index?: number | null;
};

export type ComplianceQuarantineBackup = {
  filename: string;
  path: string;
  size_bytes: number;
  modified_unix_ms?: number | null;
  archived: boolean;
};

export type ComplianceQuarantineExportResult = {
  exported_count: number;
  destination_dir: string;
};

export type ComplianceQuarantineBackupInspection = {
  filename: string;
  readable: boolean;
  entry_count?: number | null;
  first_timestamp?: string | null;
  last_timestamp?: string | null;
  status_message: string;
};

export type ComplianceQuarantineMergeResult = {
  merged_backup_count: number;
  merged_entry_count: number;
  unreadable_filenames: string[];
};

export async function unlockComplianceLog(passphrase: string): Promise<boolean> {
  return invoke<boolean>('compliance_log_unlock', { passphrase });
}

export async function autoUnlockComplianceLog(): Promise<boolean> {
  return invoke<boolean>('compliance_log_autounlock');
}

export async function isComplianceLogUnlocked(): Promise<boolean> {
  return invoke<boolean>('compliance_log_is_unlocked');
}

export async function appendComplianceEvent(
  eventCode: HipaaEventCode,
  opts?: { userId?: string; timestamp?: string }
): Promise<boolean> {
  return invoke<boolean>('compliance_log_append', {
    eventCode,
    userId: opts?.userId,
    timestamp: opts?.timestamp
  });
}

export async function listComplianceLog(args?: {
  limit?: number;
  offset?: number;
  fromIso?: string;
  toIso?: string;
}): Promise<HipaaComplianceLogEntry[]> {
  return invoke<HipaaComplianceLogEntry[]>('compliance_log_list', {
    args: {
      limit: args?.limit,
      offset: args?.offset,
      fromIso: args?.fromIso,
      toIso: args?.toIso
    }
  });
}

export async function integrityCheck(): Promise<IntegrityCheckResult> {
  return invoke<IntegrityCheckResult>('compliance_log_integrity_check');
}

export async function getArchiveLocation(): Promise<string | null> {
  return invoke<string | null>('compliance_log_get_archive_location');
}

export async function setArchiveLocation(path: string | null): Promise<void> {
  await invoke<void>('compliance_log_set_archive_location', { path });
}

export async function clearComplianceLog(): Promise<void> {
  await invoke<void>('compliance_log_clear');
}

export async function listComplianceQuarantineBackups(): Promise<ComplianceQuarantineBackup[]> {
  return invoke<ComplianceQuarantineBackup[]>('compliance_log_list_quarantine_backups');
}

export async function archiveComplianceQuarantineBackups(filenames: string[]): Promise<number> {
  return invoke<number>('compliance_log_archive_quarantine_backups', {
    filenames
  });
}

export async function inspectComplianceQuarantineBackups(
  filenames?: string[]
): Promise<ComplianceQuarantineBackupInspection[]> {
  return invoke<ComplianceQuarantineBackupInspection[]>('compliance_log_inspect_quarantine_backups', {
    filenames: filenames && filenames.length > 0 ? filenames : null
  });
}

export async function mergeComplianceQuarantineBackups(
  filenames: string[]
): Promise<ComplianceQuarantineMergeResult> {
  return invoke<ComplianceQuarantineMergeResult>('compliance_log_merge_quarantine_backups', {
    filenames
  });
}

export async function restoreComplianceQuarantineBackups(filenames: string[]): Promise<number> {
  return invoke<number>('compliance_log_restore_quarantine_backups', {
    filenames
  });
}

export async function openComplianceQuarantineFolder(): Promise<string> {
  return invoke<string>('compliance_log_open_quarantine_folder');
}

export async function revealComplianceQuarantineBackup(filename: string): Promise<string> {
  return invoke<string>('compliance_log_reveal_quarantine_backup', {
    filename
  });
}

export async function exportComplianceQuarantineBackups(
  destinationDir: string,
  filenames?: string[]
): Promise<ComplianceQuarantineExportResult> {
  return invoke<ComplianceQuarantineExportResult>('compliance_log_export_quarantine_backups', {
    destinationDir,
    filenames: filenames && filenames.length > 0 ? filenames : null
  });
}

export async function deleteComplianceQuarantineBackups(filenames: string[]): Promise<number> {
  return invoke<number>('compliance_log_delete_quarantine_backups', {
    filenames
  });
}

export function eventLabel(code: string): string {
  const map: Record<string, string> = {
    EVT_APP_START: 'App started',
    EVT_APP_EXIT: 'App exited',
    EVT_USER_LOGIN: 'User login',
    EVT_USER_LOGOUT: 'User logout',
    EVT_DRAFT_SESSION_START_PASTE: 'Draft session started (paste)',
    EVT_DRAFT_SESSION_START_DICTATION: 'Draft session started (dictation)',
    EVT_AI_INFERENCE_COMPLETE: 'AI draft generation completed',
    EVT_CLIPBOARD_COPY: 'Draft copied to clipboard',
    EVT_SECURE_MEMORY_WIPE_NOTE_CLOSE: 'Secure memory wipe (note close)',
    EVT_SECURE_MEMORY_WIPE_APP_CLOSE: 'Secure memory wipe (app close)',
    EVT_EXPORT_PDF_STARTED: 'Export started (PDF)',
    EVT_EXPORT_PDF_COMPLETED: 'Export completed (PDF)',
    EVT_AUDIT_VAULT_RECOVERED: 'Audit vault recovered (new chain initialized)',
    EVT_AUDIT_VAULTS_MERGED: 'Recovery vaults merged into active audit log'
  };
  return map[code] || code;
}
