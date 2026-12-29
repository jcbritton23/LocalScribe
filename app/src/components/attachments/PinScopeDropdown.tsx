import React from 'react';
import { useSessionAttachmentsStore } from '../../stores/sessionAttachmentsStore';
import { useNotesStore } from '../../stores/notesStore';
import { useTemplateStore } from '../../stores/templateStore';
import { Select } from '../../components/Select';
import '../../components/Select.css';

type SectionOpt = { key: string; name: string };

export default function PinScopeDropdown({ attId, sections, value }:{ attId:string; sections:SectionOpt[]; value?: string | null }) {
  const store = useSessionAttachmentsStore();
  const notesStore = useNotesStore();
  const templateStore = useTemplateStore();
  const activeNote = notesStore.activeNote;
  const selected = value || '';

  // Prefer sections derived from the active note's current template
  const templateSections: SectionOpt[] = (() => {
    const tplKey = activeNote?.templateKey;
    if (!tplKey) return [];
    // Try by key, then by id (in case the store uses id)
    let tpl = templateStore.getTemplateByKey(tplKey) as any;
    if (!tpl && (templateStore as any).getTemplateById) {
      try { tpl = (templateStore as any).getTemplateById(tplKey); } catch {}
    }
    const base = (tpl?.sections || []) as any[];
    const out = base.map(s => ({
      key: (s as any).key || (s as any).name,
      name: (s as any).name || (s as any).title || (s as any).key
    }));
    if (out.length) return out;
    // Fallback: derive from note.sections if available
    const noteSecs = (activeNote as any)?.sections as any[] | undefined;
    if (Array.isArray(noteSecs) && noteSecs.length) {
      return noteSecs.map((s:any) => ({ key: s.key || s.name, name: s.title || s.name || s.key }));
    }
    return out;
  })();

  // Prefer sections from the active note's template; fallback to provided prop
  // Only use sections from the ACTIVE NOTE (template → note.sections). Do NOT fall back to global templates.
  let displaySections: SectionOpt[] = [];
  if (templateSections && templateSections.length > 0) {
    displaySections = templateSections;
  } else if (sections && sections.length > 0) {
    displaySections = sections.map((s:any) => ({ key: s.key || s.name, name: s.name || s.title || s.key }));
  }

  const items = [
    { id: 'entire-note', label: 'Entire note', value: '' },
    ...displaySections.map(s => ({ id: s.key, label: `Section: ${s.name}`, value: s.key }))
  ];

  // Debugging aid: log when we have no sections to show
  try {
    if ((items?.length || 0) <= 1) {
      console.debug('[PinScopeDropdown] No sections found', {
        activeNoteTemplateKey: activeNote?.templateKey,
        templateSectionsLen: templateSections?.length || 0,
        propSectionsLen: sections?.length || 0,
        activeNoteId: (activeNote as any)?.id,
      });
    }
  } catch {}

  return (
    <div className="pin-scope-dropdown" onClick={(e) => e.stopPropagation()}>
      <Select
        key={(activeNote?.templateKey || 'no-tpl') + ':' + items.length}
        items={items}
        value={selected}
        onChange={(v) => {
          if (!v) {
            store.updateAttachmentScope(attId, 'note' as any);
            store.updateAttachmentSectionName(attId, '');
            store.updateAttachmentSectionKey(attId, undefined);
            store.updateAttachmentTemplateKey(attId, undefined);
          } else {
            store.updateAttachmentScope(attId, 'section' as any);
            store.updateAttachmentSectionName(attId, v);
            store.updateAttachmentSectionKey(attId, v);
            if (activeNote?.templateKey) {
              store.updateAttachmentTemplateKey(attId, activeNote.templateKey);
            }
          }
        }}
        placeholder="Entire note"
        width={'anchor'}
        grouped={false}
        className="compact"
      />
    </div>
  );
}
