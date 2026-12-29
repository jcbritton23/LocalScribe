export type AttachmentPageUnit = 'page' | 'pseudo_page' | 'sheet';
export type AttachmentPageCountSource = 'remote' | 'text' | 'max(remote,text)' | 'fallback' | 'none';

export interface ResolveAttachmentPageCountInput {
  hasAttachment: boolean;
  detectedKind: string;
  remotePageCount: number | null;
  textByPageCount: number;
}

export interface ResolveAttachmentPageCountResult {
  count: number;
  unit: AttachmentPageUnit;
  source: AttachmentPageCountSource;
}

function toKind(kind: string): string {
  return String(kind || '').trim().toLowerCase();
}

function normalizePositiveInt(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) return 0;
  if (value <= 0) return 0;
  return Math.floor(value);
}

export function resolveAttachmentPageCount(
  input: ResolveAttachmentPageCountInput
): ResolveAttachmentPageCountResult {
  const kind = toKind(input.detectedKind);
  const remoteCount = normalizePositiveInt(input.remotePageCount);
  const textCount = normalizePositiveInt(input.textByPageCount);

  if (!input.hasAttachment) {
    return { count: 0, unit: 'page', source: 'none' };
  }

  // PDFs should prefer sidecar count; keep 0 while loading remote probe.
  if (kind === 'pdf') {
    if (remoteCount > 0) return { count: remoteCount, unit: 'page', source: 'remote' };
    return { count: 0, unit: 'page', source: 'fallback' };
  }

  // Spreadsheets map better to sheet count than visual pages.
  const unit: AttachmentPageUnit = kind === 'excel' ? 'sheet' : 'pseudo_page';

  if (remoteCount > 0 && textCount > 0) {
    const count = Math.max(remoteCount, textCount);
    if (count === remoteCount && remoteCount === textCount) {
      return { count, unit, source: 'remote' };
    }
    return { count, unit, source: 'max(remote,text)' };
  }

  if (remoteCount > 0) return { count: remoteCount, unit, source: 'remote' };
  if (textCount > 0) return { count: textCount, unit, source: 'text' };

  return { count: 1, unit, source: 'fallback' };
}
