import { test, expect } from '@playwright/test';
import { notesStore } from '../src/stores/notesStore';
import { templateStore } from '../src/stores/templateStore';

test.describe('Template switch contract', () => {
  test('switching template preserves style card and session RAG', async () => {
    // Create base note
    const note = notesStore.createNote('SOAP Note', 'Test Note');
    // Seed style and session pool
    notesStore.setStyleCard(note.id, 'Neutral Professional');
    const target = notesStore.notes.find(n => n.id === note.id)!;
    target.sessionRagSources = [{ id: 'att-1', type: 'pdf' } as any];

    // Switch to a different template (ensure exists)
    const other = templateStore.templates.find(t => t.key !== 'SOAP Note') || templateStore.templates[0];
    notesStore.updateNote(note.id, { templateKey: other.key, withMigration: true });

    const after = notesStore.notes.find(n => n.id === note.id)!;
    expect(after.styleCardName).toBe('Neutral Professional');
    expect(after.sessionRagSources?.map(s => s.id)).toContain('att-1');
  });
});

