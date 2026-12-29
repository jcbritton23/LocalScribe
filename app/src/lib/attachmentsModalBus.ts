// Lightweight event bus to open/close the Attachments modal from anywhere
// Session-only UI state (no persistence)
import { licenseStore } from '../stores/licenseStore';

export type AttachmentsModalState = {
  isOpen: boolean;
  contextSectionKey: string | null;
  focusAttachmentId?: string | null;
};

type Listener = (state: AttachmentsModalState) => void;

let state: AttachmentsModalState = {
  isOpen: false,
  contextSectionKey: null,
  focusAttachmentId: null,
};

const listeners = new Set<Listener>();

function notify() {
  for (const fn of listeners) {
    try { fn(state); } catch {}
  }
}

export function subscribe(fn: Listener) {
  listeners.add(fn);
  // push current immediately
  try { fn(state); } catch {}
  return () => listeners.delete(fn);
}

export function openAttachmentsModal(contextSectionKey?: string | null, focusAttachmentId?: string | null) {
  if (!licenseStore.canUseFeature('attachments')) {
    window.dispatchEvent(new CustomEvent('localscribe:studio-feature-blocked', {
      detail: { feature: 'attachments' }
    }));
    return;
  }
  state = {
    isOpen: true,
    contextSectionKey: contextSectionKey ?? null,
    focusAttachmentId: focusAttachmentId ?? null,
  };
  notify();
}

export function closeAttachmentsModal() {
  state = { ...state, isOpen: false, focusAttachmentId: null };
  notify();
}

export function getAttachmentsModalState(): AttachmentsModalState {
  return state;
}
