export type AttachmentDetailState = {
  isOpen: boolean;
  attachmentId: string | null;
};

type Listener = (s: AttachmentDetailState) => void;

let state: AttachmentDetailState = { isOpen: false, attachmentId: null };
const listeners = new Set<Listener>();

export function subscribeAttachmentDetail(fn: Listener) {
  listeners.add(fn);
  fn(state);
  return () => { listeners.delete(fn); };
}

function emit() { for (const l of listeners) l(state); }

export function openAttachmentDetail(attachmentId: string) {
  state = { isOpen: true, attachmentId };
  emit();
}

export function closeAttachmentDetail() {
  state = { isOpen: false, attachmentId: null };
  emit();
}

export function getAttachmentDetailState(): AttachmentDetailState { return state; }

