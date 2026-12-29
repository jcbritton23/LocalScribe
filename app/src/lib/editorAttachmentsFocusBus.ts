type EditorAttachmentFocusEvent = {
  attachmentId: string;
};

type Listener = (event: EditorAttachmentFocusEvent) => void;

const listeners = new Set<Listener>();

export function subscribeEditorAttachmentFocus(fn: Listener) {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function focusEditorAttachment(attachmentId: string) {
  const event: EditorAttachmentFocusEvent = { attachmentId };
  for (const fn of listeners) {
    try {
      fn(event);
    } catch {}
  }
}

