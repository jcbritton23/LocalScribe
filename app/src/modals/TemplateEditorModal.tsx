import { templateUsesThinking } from '../templates/types';
import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { invoke } from '@tauri-apps/api/core';

import { Icon } from '../components/Icon';
import { Select, type DropdownItem } from '../components/Select';
import { ConfirmModal } from './ConfirmModal';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import { useTemplateStore, type TemplateSection } from '../stores/templateStore';

import './TemplateEditorModal.css';

interface TemplateEditorModalProps {
  isOpen: boolean;
  onClose: () => void;
  initialTemplateKey?: string;
  onOpenTransfer?: () => void;
}

function newSectionKey(): string {
  return `section-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function headingPrefix(level?: 1 | 2 | 3): string {
  if (level === 2) return 'Subsection';
  if (level === 3) return 'Sub-subsection';
  return 'Section';
}

const CATEGORY_ITEMS: DropdownItem[] = [
  { id: 'Notes', label: 'Notes', value: 'Notes' },
  { id: 'Reports', label: 'Reports', value: 'Reports' },
  { id: 'Letters', label: 'Letters', value: 'Letters' },
  { id: 'Client-Facing', label: 'Client-Facing', value: 'Client-Facing' },
  { id: 'Utility', label: 'Utility', value: 'Utility' },
  { id: 'Misc', label: 'Misc', value: 'Misc' },
];

export const TemplateEditorModal: React.FC<TemplateEditorModalProps> = observer(
  ({ isOpen, onClose, initialTemplateKey, onOpenTransfer }) => {
    const templateStore = useTemplateStore();
    useBodyScrollLock(isOpen);

    const isDev = useMemo(() => !!(import.meta as any)?.env?.DEV, []);
    const overlayMouseDownRef = useRef(false);

    const [currentTemplateKey, setCurrentTemplateKey] = useState<string>(initialTemplateKey || '');
    const [selectedSectionKey, setSelectedSectionKey] = useState<string>('');

    const [isEditing, setIsEditing] = useState(false);
    const [draftTemplateName, setDraftTemplateName] = useState('');
    const [confirmingDelete, setConfirmingDelete] = useState(false);
    const [draftThinkingEnabled, setDraftThinkingEnabled] = useState(false);
    const [newThinkingEnabled, setNewThinkingEnabled] = useState<boolean | undefined>(undefined);
    const [draftTemplateCategory, setDraftTemplateCategory] = useState<string>('Misc');
    const [draftSections, setDraftSections] = useState<TemplateSection[]>([]);

    const [isCreatingNew, setIsCreatingNew] = useState(false);
    const [newTemplateName, setNewTemplateName] = useState('');
    const [newTemplateCategory, setNewTemplateCategory] = useState<string>('Misc');
    const [newTemplateSections, setNewTemplateSections] = useState<TemplateSection[]>([]);

    const currentTemplate = currentTemplateKey ? templateStore.getTemplateByKey(currentTemplateKey) : undefined;
    const displaySections = isCreatingNew
      ? newTemplateSections
      : isEditing
        ? draftSections
        : (currentTemplate?.sections || []);
    const selectedSection = selectedSectionKey
      ? displaySections.find(s => s.key === selectedSectionKey)
      : undefined;

    const isSeeded = !!(currentTemplate && templateStore.isSeededTemplate(currentTemplate.key));

    const exitEditMode = () => {
      setIsEditing(false);
      setDraftTemplateName('');
      setDraftTemplateCategory('Misc');
      setDraftSections([]);
    };

    useEffect(() => {
      if (!isOpen) return;
      if (currentTemplateKey) return;
      const first = templateStore.templates.find(t => !t.meta?.deprecated);
      if (first) setCurrentTemplateKey(first.key);
    }, [isOpen, currentTemplateKey, templateStore.templates]);

    useEffect(() => {
      if (!isOpen) return;
      if (!currentTemplateKey) return;
      if (currentTemplate) return;
      const first = templateStore.templates.find(t => !t.meta?.deprecated);
      setCurrentTemplateKey(first?.key || '');
      setSelectedSectionKey(first?.sections?.[0]?.key || '');
      setIsCreatingNew(false);
      exitEditMode();
    }, [isOpen, currentTemplateKey, currentTemplate, templateStore.templates]);

    useEffect(() => {
      if (!isOpen) return;
      // Reset editing state when opening.
      exitEditMode();
      setIsCreatingNew(false);
    }, [isOpen]);

    useEffect(() => {
      if (!isOpen) return;
      if (selectedSectionKey) return;
      const first = (displaySections || [])[0]?.key || '';
      if (first) setSelectedSectionKey(first);
    }, [isOpen, selectedSectionKey, displaySections]);


    const templateItems: DropdownItem[] = templateStore.templates
      .filter(t => !t.meta?.deprecated)
      .map(t => ({
        id: t.id,
        label: t.isCustom ? `${t.name} (Custom)` : t.name,
        value: t.key,
        group: t.category || 'Misc',
        badge: t.isCustom ? 'Custom' : undefined,
      }));

    const filteredSections = useMemo(() => displaySections, [displaySections]);

    const orderedSections = useMemo(() => {
      const sections = filteredSections || [];
      const childrenByParent = new Map<string, TemplateSection[]>();

      for (const s of sections) {
        const level = ((s as any).level || 1) as 1 | 2 | 3;
        if (level <= 1) continue;
        const parentKey = String((s as any).parentKey || '');
        if (!parentKey) continue;
        if (!childrenByParent.has(parentKey)) childrenByParent.set(parentKey, []);
        childrenByParent.get(parentKey)!.push(s);
      }

      const result: TemplateSection[] = [];
      const visited = new Set<string>();

      const pushWithChildren = (s: TemplateSection) => {
        if (!s?.key || visited.has(s.key)) return;
        visited.add(s.key);
        result.push(s);
        const children = childrenByParent.get(s.key) || [];
        for (const child of children) pushWithChildren(child);
      };

      // Preserve the original ordering among level-1 sections, then attach descendants.
      for (const s of sections) {
        const level = ((s as any).level || 1) as 1 | 2 | 3;
        if (level === 1) pushWithChildren(s);
      }

      // Include any stragglers (orphans/misconfigured) in original order.
      for (const s of sections) {
        if (!visited.has(s.key)) result.push(s), visited.add(s.key);
      }

      return result;
    }, [filteredSections]);

    const level1Parents = useMemo(() => {
      return (displaySections || []).filter(s => Number((s as any).level ?? 1) === 1);
    }, [displaySections]);

    const level2Parents = useMemo(() => {
      return (displaySections || []).filter(s => Number((s as any).level ?? 1) === 2);
    }, [displaySections]);

    const parentItemsForSelected = useMemo<DropdownItem[]>(() => {
      if (!selectedSection) return [];
      const level = ((selectedSection as any).level || 1) as 1 | 2 | 3;
      if (level === 2) {
        return level1Parents
          .filter(p => p.key !== selectedSection.key)
          .map(p => ({ id: p.key, label: p.title, value: p.key }));
      }
      if (level === 3) {
        return level2Parents
          .filter(p => p.key !== selectedSection.key)
          .map(p => ({ id: p.key, label: p.title, value: p.key }));
      }
      return [];
    }, [selectedSection, level1Parents, level2Parents]);

    const setSections = (updater: (prev: TemplateSection[]) => TemplateSection[]) => {
      if (isCreatingNew) {
        setNewTemplateSections(prev => updater(prev));
      } else if (isEditing) {
        setDraftSections(prev => updater([...(prev || [])]));
      }
    };

    const updateSelectedSectionLocal = (patch: Partial<TemplateSection> & any) => {
      if (!selectedSection) return;

      if (isCreatingNew) {
        setNewTemplateSections(prev =>
          prev.map(s => (s.key === selectedSection.key ? { ...s, ...patch } : s))
        );
        return;
      }

      if (!isEditing) return;
      setDraftSections(prev =>
        prev.map(s => (s.key === selectedSection.key ? { ...s, ...patch } : s))
      );
    };

    const handleAddPrimary = () => {
      if (!isCreatingNew && !isEditing) return;
      const section: TemplateSection = {
        key: newSectionKey(),
        title: 'New Section',
        level: 1,
        parentKey: undefined,
        instruction: '',
        placeholder: 'Generate content based on provided facts...',
      };

      if (isCreatingNew) {
        setNewTemplateSections(prev => [...prev, section]);
        setSelectedSectionKey(section.key);
        return;
      }
      setDraftSections(prev => [...prev, section]);
      setSelectedSectionKey(section.key);
    };

    const handleAddSubsection = () => {
      if (!isCreatingNew && !isEditing) return;
      const parent = displaySections.find(s => s.key === selectedSectionKey);
      const parentLevel = ((parent as any)?.level || 1) as 1 | 2 | 3;
      if (!parent) return;
      if (parentLevel === 3) return;

      const level: 2 | 3 = parentLevel === 1 ? 2 : 3;
      const title = level === 2 ? 'New Subsection' : 'New Sub-subsection';
      const section: TemplateSection = {
        key: newSectionKey(),
        title,
        level,
        parentKey: parent.key,
        instruction: '',
        placeholder: 'Generate content based on provided facts...',
      };

      if (isCreatingNew) {
        setNewTemplateSections(prev => [...prev, section]);
        setSelectedSectionKey(section.key);
        return;
      }
      setDraftSections(prev => [...prev, section]);
      setSelectedSectionKey(section.key);
    };

    const handleRemoveSection = (sectionKey: string) => {
      if (!sectionKey) return;
      if (isCreatingNew) {
        setNewTemplateSections(prev => {
          const next = prev.filter(s => s.key !== sectionKey);
          if (selectedSectionKey === sectionKey) setSelectedSectionKey(next[0]?.key || '');
          return next;
        });
        return;
      }
      if (!isEditing) return;
      setDraftSections(prev => {
        const next = prev.filter(s => s.key !== sectionKey);
        if (selectedSectionKey === sectionKey) setSelectedSectionKey(next[0]?.key || '');
        return next;
      });
    };

    const handleStartNewTemplate = () => {
      setIsCreatingNew(true);
      setNewThinkingEnabled(undefined);
      setNewTemplateName('New Template');
      setNewTemplateCategory('Misc');
      const first: TemplateSection = {
        key: newSectionKey(),
        title: 'New Section',
        level: 1,
        parentKey: undefined,
        instruction: '',
        placeholder: 'Generate content based on provided facts...',
      };
      setNewTemplateSections([first]);
      setSelectedSectionKey(first.key);
    };

    const handleCreateTemplate = () => {
      const name = newTemplateName.trim();
      if (!name) return;
      const created = templateStore.createNewTemplate(name, newTemplateSections, newTemplateCategory as any);
      templateStore.setTemplateThinking(created.key, newThinkingEnabled ?? newTemplateCategory === 'Reports');
      setIsCreatingNew(false);
      setNewTemplateName('');
      setNewTemplateSections([]);
      setCurrentTemplateKey(created.key);
      setSelectedSectionKey(created.sections?.[0]?.key || '');
    };

    const handleCancelCreate = () => {
      setIsCreatingNew(false);
      setNewTemplateName('');
      setNewTemplateSections([]);
      const first = templateStore.templates.find(t => !t.meta?.deprecated);
      if (first) setCurrentTemplateKey(first.key);
    };

    const handleStartEdit = () => {
      if (!currentTemplate) return;
      if (isCreatingNew) return;
      setIsEditing(true);
      setDraftTemplateName(currentTemplate.name);
      setDraftTemplateCategory(currentTemplate.category || 'Misc');
      setDraftThinkingEnabled(templateUsesThinking(currentTemplate));
      setDraftSections(
        [...(currentTemplate.sections || [])].map((s: any) => ({
          ...s,
          // Normalize so the editable field always reads/writes `instruction`.
          // Seed templates may have `instruction`, while overrides may appear as `customInstructions`.
          instruction: String(s.customInstructions || s.instruction || '')
        }))
      );
    };

    const handleCancelEdit = () => {
      exitEditMode();
    };

    const handleSaveEdit = () => {
      if (!currentTemplate) return;
      if (!isEditing) return;

      const nextName = draftTemplateName.trim();
      if (nextName && nextName !== currentTemplate.name) {
        templateStore.updateTemplateName(currentTemplate.key, nextName);
      }

      const nextCategory = (draftTemplateCategory || 'Misc') as any;
      if ((currentTemplate.category || 'Misc') !== nextCategory) {
        templateStore.updateTemplateCategory(currentTemplate.key, nextCategory);
      }

      templateStore.setTemplateThinking(currentTemplate.key, draftThinkingEnabled);
      const currentSections = currentTemplate.sections || [];
      const currentByKey = new Map(currentSections.map(s => [s.key, s]));
      const nextByKey = new Map(draftSections.map(s => [s.key, s]));

      // Removals
      for (const s of currentSections) {
        if (!nextByKey.has(s.key)) {
          templateStore.removeSection(currentTemplate.key, s.key);
        }
      }

      // Additions + updates
      for (const s of draftSections) {
        const prev = currentByKey.get(s.key);
        if (!prev) {
          templateStore.addSection(currentTemplate.key, s);
          continue;
        }

        const metaPatch: any = {};
        if (s.title !== prev.title) metaPatch.title = s.title;
        if (((s as any).level || 1) !== ((prev as any).level || 1)) metaPatch.level = (s as any).level || 1;
        if (String((s as any).parentKey || '') !== String((prev as any).parentKey || '')) metaPatch.parentKey = (s as any).parentKey;
        if (Object.keys(metaPatch).length > 0) {
          templateStore.updateSectionMeta(currentTemplate.key, s.key, metaPatch);
        }

        const nextInstruction = String((s as any).instruction ?? '');
        const prevInstruction = String((prev as any).customInstructions || (prev as any).instruction || '');
        if (nextInstruction !== prevInstruction) {
          templateStore.updateSectionInstruction(currentTemplate.key, s.key, nextInstruction);
        }
      }

      // Reorder
      templateStore.reorderSections(currentTemplate.key, draftSections.map(s => s.key));

      exitEditMode();
    };

    const handleRevertToSeed = () => {
      if (!currentTemplate) return;
      if (!templateStore.isSeededTemplate(currentTemplate.key)) return;
      templateStore.revertTemplateToSeed(currentTemplate.key);
    };

    const handleDeleteTemplate = () => {
      if (!currentTemplate) return;
      templateStore.removeTemplatesByIdentity(currentTemplate.name, currentTemplate.category);
      const first = templateStore.templates.find(t => !t.meta?.deprecated);
      setCurrentTemplateKey(first?.key || '');
      setSelectedSectionKey(first?.sections?.[0]?.key || '');
      exitEditMode();
    };

    const handleCopyAsSeed = async () => {
      if (!currentTemplate) return;

      const spec = {
        key: currentTemplate.name,
        name: currentTemplate.name,
        category: currentTemplate.category || 'Misc',
        thinkingEnabled: currentTemplate.thinkingEnabled,
        sections: (currentTemplate.sections || []).map(s => ({
          key: s.key,
          title: s.title,
          level: (s as any).level || 1,
          parentKey: (s as any).parentKey,
          instruction: (s as any).customInstructions || (s as any).instruction || '',
        })),
        version: currentTemplate.version || 1,
      };

      const text = `{\n${JSON.stringify(spec, null, 2)
        .split('\n')
        .map((l, i) => (i === 0 ? `  ${l}` : `  ${l}`))
        .join('\n')},\n},`;

      try {
        await invoke('write_to_clipboard', { text });
      } catch {
      }
    };

    const onDragStart = (e: React.DragEvent, section: TemplateSection) => {
      if (!isCreatingNew && !isEditing) return;
      e.dataTransfer.effectAllowed = 'move';
      e.dataTransfer.setData('text/plain', section.key);
    };
    const onDrop = (e: React.DragEvent, targetKey: string) => {
      e.preventDefault();
      if (!isCreatingNew && !isEditing) return;
      const draggedKey = e.dataTransfer.getData('text/plain');
      if (!draggedKey || draggedKey === targetKey) return;

      // Reorder relative to the *displayed* hierarchy so drag/drop feels natural
      // when subsections are connected under their parent.
      const from = orderedSections.findIndex(s => s.key === draggedKey);
      const to = orderedSections.findIndex(s => s.key === targetKey);
      if (from < 0 || to < 0) return;

      const nextKeys = [...orderedSections.map(s => s.key)];
      const [movedKey] = nextKeys.splice(from, 1);
      nextKeys.splice(to, 0, movedKey);

      setSections(prev => {
        const byKey = new Map(prev.map(s => [s.key, s]));
        const reordered: TemplateSection[] = [];
        const used = new Set<string>();
        for (const k of nextKeys) {
          const sec = byKey.get(k);
          if (!sec) continue;
          reordered.push(sec);
          used.add(k);
        }
        // Preserve anything not in the displayed list (shouldn't happen, but safe)
        for (const s of prev) {
          if (!used.has(s.key)) reordered.push(s);
        }
        return reordered;
      });
    };

    const canAddSub = (() => {
      const s = displaySections.find(x => x.key === selectedSectionKey);
      return !!s && (((s as any).level || 1) !== 3);
    })();

    const levelItems: DropdownItem[] = [
      { id: '1', label: 'Section', value: '1' },
      { id: '2', label: 'Subsection', value: '2' },
      { id: '3', label: 'Sub-subsection', value: '3' },
    ];

    // Important: do not render anything when closed.
    if (!isOpen) return null;

    return (
      <div
        className="r-modal-overlay template-editor-overlay"
        onMouseDown={(e) => {
          overlayMouseDownRef.current = e.target === e.currentTarget;
        }}
        onClick={(e) => {
          if (overlayMouseDownRef.current && e.target === e.currentTarget) {
            animatedCloseFromElement(e.currentTarget as HTMLElement, onClose);
          }
          overlayMouseDownRef.current = false;
        }}
      >
        <div className="r-modal template-editor-modal" onClick={(e) => e.stopPropagation()}>
          <div className="modal-header">
            <h2>Create/Edit Templates</h2>
            {onOpenTransfer ? (
              <button
                className="btn btn-secondary btn-sm"
                onClick={onOpenTransfer}
                style={{ marginLeft: 'auto', marginRight: 'var(--space-sm)' }}
              >
                <Icon name="share-2" size={14} aria-hidden /> Import / Export
              </button>
            ) : null}
            <button className="modal-close-btn" onClick={(e) => animatedCloseFromElement(e.currentTarget as HTMLElement, onClose)} aria-label="Close">
              <Icon name="x" size={16} aria-hidden />
            </button>
          </div>

          <div className="modal-body">
            <div className="template-editor-top">
              {!isCreatingNew ? (
                <>
                  <div className="template-editor-template-row">
                    <div className="template-editor-template-select">
                      <Select
                        items={templateItems}
                        value={currentTemplateKey}
                        onChange={(v) => {
                          setCurrentTemplateKey(v);
                          setSelectedSectionKey('');
                        }}
                        placeholder="Choose template"
                        width="anchor"
                        className="template-select"
                        disabled={isCreatingNew || isEditing}
                      />
                    </div>

                    <div className="template-editor-template-actions">
                      {!isEditing ? (
                        <button className="btn btn-secondary btn-sm" onClick={handleStartNewTemplate}>
                          <Icon name="plus" size={14} aria-hidden /> New Template
                        </button>
                      ) : null}

                      {!isEditing ? (
                        <button
                          className="btn btn-primary btn-sm template-editor-primary-action template-editor-edit-btn"
                          onClick={handleStartEdit}
                          disabled={!currentTemplate}
                        >
                          Edit
                        </button>
                      ) : (
                        <>
                          <button className="btn btn-secondary btn-sm" onClick={handleRevertToSeed} disabled={!isSeeded}>
                            <Icon name="refresh-cw" size={14} aria-hidden /> Revert to Built-in
                          </button>
                          <button
                            className="btn btn-secondary btn-sm template-editor-delete-outline"
                            onClick={() => setConfirmingDelete(true)}
                            disabled={!currentTemplate}
                            title={currentTemplate ? 'Delete this template from your LocalScribe list' : 'No template selected'}
                          >
                            <Icon name="trash-2" size={14} aria-hidden /> Delete
                          </button>
                          <button
                            className="btn btn-secondary btn-sm template-editor-primary-action"
                            onClick={handleCancelEdit}
                          >
                            Cancel
                          </button>
                          <button
                            className="btn btn-primary btn-sm template-editor-primary-action"
                            onClick={handleSaveEdit}
                            disabled={!currentTemplate}
                          >
                            Save
                          </button>
                        </>
                      )}

                      {isDev ? (
                        <button className="btn btn-secondary btn-sm" onClick={handleCopyAsSeed} disabled={!currentTemplate}>
                          <Icon name="code" size={14} aria-hidden /> Copy Seed Snippet
                        </button>
                      ) : null}
                    </div>
                  </div>
                </>
              ) : (
                <div className="template-editor-template-row template-editor-template-row-new">
                  <div className="template-editor-new-fields">
                    <div className="template-editor-new-field">
                      <label>Template name</label>
                      <input
                        className="template-name-input"
                        value={newTemplateName}
                        onChange={(e) => setNewTemplateName(e.target.value)}
                        placeholder="Template name"
                      />
                    </div>
                    <div className="template-editor-new-field template-category-select">
                      <label>Category</label>
                      <Select
                        items={CATEGORY_ITEMS}
                        value={newTemplateCategory}
                        onChange={setNewTemplateCategory}
                        placeholder="Category"
                        width={128}
                        className="template-select"
                      />
                    </div>
                  </div>
                  <div className="template-editor-template-actions">
                    <button className="btn btn-secondary btn-sm template-editor-primary-action" onClick={handleCancelCreate}>
                      Cancel
                    </button>
                    <button
                      className="btn btn-primary btn-sm template-editor-primary-action"
                      onClick={handleCreateTemplate}
                      disabled={!newTemplateName.trim()}
                    >
                      Create
                    </button>
                  </div>
                </div>
              )}
            </div>

            <div className="template-editor-grid">
              <div className="template-editor-left">
                <div className="template-editor-card">
                  <div className="template-editor-card-header">
                    <h3>Sections</h3>
                    <div className="template-editor-section-actions">
                      <button className="btn btn-secondary btn-sm" onClick={handleAddPrimary} disabled={!isCreatingNew && !isEditing}>
                        <Icon name="plus" size={14} aria-hidden /> Section
                      </button>
                      <button className="btn btn-secondary btn-sm" onClick={handleAddSubsection} disabled={!canAddSub || (!isCreatingNew && !isEditing)}>
                        <Icon name="plus" size={14} aria-hidden /> Add Subsection
                      </button>
                    </div>
                  </div>

                  <div className="template-editor-section-list">
                    {orderedSections.map((section) => {
                      const level = ((section as any).level || 1) as 1 | 2 | 3;
                      const indent = level === 2 ? 16 : level === 3 ? 32 : 0;
                      const selected = section.key === selectedSectionKey;
                      const canEditList = isCreatingNew || isEditing;
                      return (
                        <div
                          key={section.key}
                          className={`template-editor-section-row ${selected ? 'selected' : ''}`}
                          onClick={() => setSelectedSectionKey(section.key)}
                          draggable={canEditList}
                          onDragStart={(e) => onDragStart(e, section)}
                          onDragOver={(e) => {
                            if (!canEditList) return;
                            e.preventDefault();
                          }}
                          onDrop={(e) => onDrop(e, section.key)}
                          style={{ paddingLeft: 10 + indent }}
                          title={canEditList ? 'Drag to reorder' : undefined}
                        >
                          <span className="template-editor-section-prefix">{headingPrefix(level)}</span>
                          <span className="template-editor-section-title">{section.title}</span>
                          <button
                            className="template-editor-section-delete"
                            onClick={(e) => {
                              e.stopPropagation();
                              handleRemoveSection(section.key);
                            }}
                            title="Remove section"
                            disabled={!canEditList}
                          >
                            <Icon name="trash-2" size={14} aria-hidden />
                          </button>
                        </div>
                      );
                    })}

                    {filteredSections.length === 0 ? (
                      <div className="template-editor-empty">No sections</div>
                    ) : null}
                  </div>
                </div>
              </div>

              <div className="template-editor-right">
                <div className="template-editor-card">
                  <div className="template-editor-card-header">
                    <h3>Details</h3>
                  </div>

                  {(isCreatingNew || currentTemplate) && <label style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', fontSize: '12px', fontWeight: 600 }}>
                    <input type="checkbox"
                      checked={isCreatingNew ? (newThinkingEnabled ?? newTemplateCategory === 'Reports') : (isEditing ? draftThinkingEnabled : templateUsesThinking(currentTemplate))}
                      disabled={!isCreatingNew && !isEditing}
                      onChange={(event) => isCreatingNew ? setNewThinkingEnabled(event.target.checked) : setDraftThinkingEnabled(event.target.checked)} />
                    Use thinking for this template
                  </label>}
                  <p className="form-hint">On by default for reports. The model thinks for a limited time before it writes, which can add a few minutes on slower computers.</p>
                  {!isCreatingNew && currentTemplate ? (
                    <div className="template-editor-template-meta">
                      <div className="form-row">
                        <label>Template name</label>
                        <input
                          value={isEditing ? draftTemplateName : currentTemplate.name}
                          onChange={(e) => setDraftTemplateName(e.target.value)}
                          disabled={!isEditing}
                        />
                      </div>
                      <div className="form-row">
                        <label>Category</label>
                        <Select
                          items={CATEGORY_ITEMS}
                          value={isEditing ? (draftTemplateCategory || 'Misc') : (currentTemplate.category || 'Misc')}
                          onChange={(v) => setDraftTemplateCategory(v as any)}
                          width="anchor"
                          className="template-select"
                          disabled={!isEditing}
                        />
                      </div>
                    </div>
                  ) : null}

                  {isCreatingNew ? (
                    <div className="template-editor-template-meta">
                      <div className="form-hint">
                        Sections can be nested up to three levels (section → subsection → sub-subsection).
                      </div>
                    </div>
                  ) : null}

                  {selectedSection ? (
                    <div className="template-editor-section-editor">
                      <div className="form-row">
                        <label>Section title</label>
                        <input
                          value={selectedSection.title}
                          onChange={(e) => updateSelectedSectionLocal({ title: e.target.value })}
                          disabled={!isCreatingNew && !isEditing}
                        />
                      </div>

                      <div className="form-row">
                        <label>Section level</label>
                        <Select
                          items={levelItems}
                          value={String(((selectedSection as any).level || 1) as any)}
                          onChange={(v) => {
                            const nextLevel = (Number(v) as 1 | 2 | 3) || 1;
                            let nextParentKey: string | undefined = (selectedSection as any).parentKey;
                            if (nextLevel === 1) nextParentKey = undefined;
                            if (nextLevel === 2) nextParentKey = level1Parents.find(p => p.key !== selectedSection.key)?.key;
                            if (nextLevel === 3) nextParentKey = level2Parents.find(p => p.key !== selectedSection.key)?.key;
                            updateSelectedSectionLocal({ level: nextLevel, parentKey: nextParentKey });
                          }}
                          width="anchor"
                          className="template-select"
                          disabled={!isCreatingNew && !isEditing}
                        />
                      </div>

                      {(((selectedSection as any).level || 1) as number) > 1 ? (
                        <div className="form-row">
                          <label>Nested under</label>
                          <Select
                            items={parentItemsForSelected}
                            value={String((selectedSection as any).parentKey || '')}
                            onChange={(v) => updateSelectedSectionLocal({ parentKey: v })}
                            placeholder={parentItemsForSelected.length > 0 ? "Choose a section…" : "No sections available"}
                            width="anchor"
                            className="template-select"
                            grouped={false}
                            disabled={parentItemsForSelected.length === 0 || (!isCreatingNew && !isEditing)}
                          />
                        </div>
                      ) : null}

                      <div className="form-row">
                        <label>Instructions to the model</label>
                        <textarea
                          rows={4}
                          value={String((selectedSection as any).instruction || '')}
                          onChange={(e) => updateSelectedSectionLocal({ instruction: e.target.value })}
                          placeholder={
                            (isCreatingNew || isEditing)
                              ? "Describe what content should go in this section (content guidance only).\n\nExample: At least 2 paragraphs of narrative prose describing mental status exam (MSE) findings and clinician-observed presentation."
                              : "Describe what content should go in this section (content guidance only)."
                          }
                          disabled={!isCreatingNew && !isEditing}
                        />
                      </div>
                    </div>
                  ) : (
                    <div className="template-editor-empty-right">
                      Select a section to edit its title, heading level, nesting, and instructions.
                    </div>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
        <ConfirmModal
          isOpen={confirmingDelete}
          onClose={() => setConfirmingDelete(false)}
          onConfirm={handleDeleteTemplate}
          title="Delete this template?"
          message={`"${currentTemplate?.name || 'This template'}" and any changes you made to it will be removed. This cannot be undone.`}
          confirmText="Delete"
          variant="danger"
          icon="trash-2"
          portalToBody
        />
      </div>
    );
  }
);
