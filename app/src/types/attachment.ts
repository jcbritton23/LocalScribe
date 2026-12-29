export type AttachmentScope = 'note' | 'section';

export type AttachmentPurpose = 'Evidence/RAG' | 'Style Example' | 'Measures Data' | 'Background';

/** @deprecated No longer used for filtering. Kept for backward compatibility with stored objects. */
export type AttachmentUseAs = 'Facts' | 'Summarize' | 'Style' | 'Remove';

export interface Attachment {
  id: string;
  name: string;
  type: string;
  scope: AttachmentScope;
  purpose: AttachmentPurpose;
  /** @deprecated No longer used for filtering. Kept for backward compatibility. */
  useAs?: AttachmentUseAs;
  useWith: 'All Templates' | string[]; // 'All Templates' or array of specific template keys
  useWithTemplateKey?: string; // Specific template key for style attachments
  useWithSectionKey?: string; // Specific section key for style attachments
  sectionName?: string; // For section-scoped attachments (legacy)
  size: number;
  uploadedAt: Date;
  reassigned?: boolean; // Flag for attachments that were re-scoped during template switching
}

export interface AttachmentAction {
  id: string;
  label: string;
  description: string;
  icon: string;
}

export const ATTACHMENT_ACTIONS: AttachmentAction[] = [
  {
    id: 'remove',
    label: 'Remove',
    description: 'Delete this attachment',
    icon: '🗑️'
  }
];

export const ATTACHMENT_PURPOSES: AttachmentPurpose[] = [
  'Evidence/RAG',
  'Style Example',
  'Measures Data',
  'Background'
];

/** @deprecated No longer used. Attachments are included/excluded via includeInContext checkbox. */
export const ATTACHMENT_USE_AS_OPTIONS: AttachmentUseAs[] = [
  'Facts',
  'Summarize',
  'Style',
  'Remove'
];
