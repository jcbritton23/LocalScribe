import { describe, expect, it } from 'vitest';
import { resolveAttachmentPageCount } from '../lib/attachments/pageCountResolver';

describe('resolveAttachmentPageCount', () => {
  it('prefers max(remote,text) for non-pdf when both exist', () => {
    const result = resolveAttachmentPageCount({
      hasAttachment: true,
      detectedKind: 'docx',
      remotePageCount: 1,
      textByPageCount: 4,
    });
    expect(result.count).toBe(4);
    expect(result.source).toBe('max(remote,text)');
    expect(result.unit).toBe('pseudo_page');
  });

  it('keeps pdf count tied to remote probe', () => {
    const result = resolveAttachmentPageCount({
      hasAttachment: true,
      detectedKind: 'pdf',
      remotePageCount: null,
      textByPageCount: 9,
    });
    expect(result.count).toBe(0);
    expect(result.source).toBe('fallback');
    expect(result.unit).toBe('page');
  });

  it('uses text count when remote count is unavailable', () => {
    const result = resolveAttachmentPageCount({
      hasAttachment: true,
      detectedKind: 'txt',
      remotePageCount: null,
      textByPageCount: 3,
    });
    expect(result.count).toBe(3);
    expect(result.source).toBe('text');
    expect(result.unit).toBe('pseudo_page');
  });

  it('defaults to one for non-pdf attachment with no counts yet', () => {
    const result = resolveAttachmentPageCount({
      hasAttachment: true,
      detectedKind: 'docx',
      remotePageCount: null,
      textByPageCount: 0,
    });
    expect(result.count).toBe(1);
    expect(result.source).toBe('fallback');
    expect(result.unit).toBe('pseudo_page');
  });
});
