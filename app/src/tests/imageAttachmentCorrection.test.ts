import { describe, expect, it } from 'vitest';
import { sessionAttachmentsStore } from '../stores/sessionAttachmentsStore';
import { buildAttachmentContext } from '../prompting/attachmentsContextBuilder';
import { buildCompletePrompt } from '../prompting/buildCompletePrompt';

function addImageAttachment(id: string, ocrText: string) {
  (sessionAttachmentsStore as any).attachments.push({
    id,
    name: 'scan.jpg',
    type: 'image/jpeg',
    mime: 'image/jpeg',
    noteId: 'note-1',
    includeInContext: true,
    useWith: 'All Templates',
    scope: 'note',
    text: { byPage: { 1: ocrText }, charCount: ocrText.length },
  });
}

function promptFor(attachments: any[]) {
  const ctx = buildAttachmentContext(attachments, { templateKey: 'SOAP Note' });
  const prompt = buildCompletePrompt({
    sectionInstruction: 'Write the note.',
    templateInfo: { name: 'SOAP Note', sections: [{ key: 'content', title: 'Note' }] },
    attachmentsContent: ctx.content,
  } as any);
  return { ctx, prompt };
}

describe('image attachment correction reaches the prompt', () => {
  it('uses the clinician-corrected value, not the original OCR value', () => {
    addImageAttachment('img-1', 'Total Score: 82\nPercentile: 95');
    // Same call the detail modal makes when the clinician saves an edit.
    sessionAttachmentsStore.updateAttachmentPageText('img-1', 1, 'Total Score: 28\nPercentile: 95');
    const att = (sessionAttachmentsStore as any).attachments.filter((a: any) => a.id === 'img-1');
    const { prompt } = promptFor(att);
    expect(prompt).toContain('Total Score: 28');
    expect(prompt).not.toContain('Total Score: 82');
  });

  it('does not count or send a failed image row', () => {
    (sessionAttachmentsStore as any).attachments.push({
      id: 'img-failed', name: 'blank.png', type: 'image/png', mime: 'image/png', noteId: 'note-1',
      includeInContext: true, useWith: 'All Templates', scope: 'note',
      processingStatus: { isProcessing: false, status: 'failed', error: 'No readable text was found in this image.' },
      status: { textStatus: 'failed' },
    });
    const att = (sessionAttachmentsStore as any).attachments.filter((a: any) => a.id === 'img-failed');
    const { ctx, prompt } = promptFor(att);
    expect(ctx.attachmentIds).not.toContain('img-failed');
    expect(prompt).not.toContain('blank.png');
  });
});
