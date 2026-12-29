import { appendComplianceEvent, type HipaaEventCode } from './hipaaComplianceLog';

let draftSessionStarted = false;
let auditDeviceUserId: string | undefined;
let resolveAuditIdentityPromise: Promise<void> | null = null;

function hasTauriBridge(): boolean {
  if (typeof window === 'undefined') return false;
  return Boolean((window as any).__TAURI_INTERNALS__ || (window as any).__TAURI__);
}

async function resolveAuditIdentity(): Promise<void> {
  if (auditDeviceUserId) return;
  if (resolveAuditIdentityPromise) {
    await resolveAuditIdentityPromise;
    return;
  }

  resolveAuditIdentityPromise = (async () => {
    if (!hasTauriBridge()) return;
    try {
      const { invoke } = await import('@tauri-apps/api/core');
      const fingerprint = await invoke<string>('get_device_fingerprint');
      if (typeof fingerprint !== 'string') return;
      const trimmed = fingerprint.trim();
      if (trimmed.length < 16) return;
      auditDeviceUserId = `device:${trimmed}`;
    } catch {
      // Keep fallback behavior (backend default user id) when unavailable.
    }
  })().finally(() => {
    resolveAuditIdentityPromise = null;
  });

  await resolveAuditIdentityPromise;
}

const fireAndForget = (eventCode: HipaaEventCode, userId?: string) => {
  const resolvedUserId = userId || auditDeviceUserId;
  // Never await in UI flows; compliance logging should never block UX.
  void appendComplianceEvent(eventCode, { userId: resolvedUserId }).catch(() => { });
};

export const hipaaComplianceHooks = {
  async initializeAuditIdentity() {
    await resolveAuditIdentity();
  },
  appStart() {
    fireAndForget('EVT_APP_START');
  },
  appExit() {
    fireAndForget('EVT_APP_EXIT');
  },
  // Hook stubs (login/logout will be wired later when auth exists)
  userLogin(userId?: string) {
    fireAndForget('EVT_USER_LOGIN', userId);
  },
  userLogout(userId?: string) {
    fireAndForget('EVT_USER_LOGOUT', userId);
  },
  draftSessionStartPaste() {
    if (draftSessionStarted) return;
    draftSessionStarted = true;
    fireAndForget('EVT_DRAFT_SESSION_START_PASTE');
  },
  draftSessionStartDictation() {
    if (draftSessionStarted) return;
    draftSessionStarted = true;
    fireAndForget('EVT_DRAFT_SESSION_START_DICTATION');
  },
  aiInferenceComplete() {
    fireAndForget('EVT_AI_INFERENCE_COMPLETE');
  },
  clipboardCopy() {
    fireAndForget('EVT_CLIPBOARD_COPY');
  },
  secureMemoryWipeNoteClose() {
    fireAndForget('EVT_SECURE_MEMORY_WIPE_NOTE_CLOSE');
  },
  secureMemoryWipeAppClose() {
    fireAndForget('EVT_SECURE_MEMORY_WIPE_APP_CLOSE');
  },
  exportPdfStarted() {
    fireAndForget('EVT_EXPORT_PDF_STARTED');
  },
  exportPdfCompleted() {
    fireAndForget('EVT_EXPORT_PDF_COMPLETED');
  }
};
