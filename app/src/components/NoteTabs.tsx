import React, { useState, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { useNotesStore } from '../stores/notesStore';
import { useSessionStore } from '../stores/sessionStore';
import { useTemplateStore } from '../stores/templateStore';
import { useSessionAttachmentsStore } from '../stores/sessionAttachmentsStore';
import { dictationStore } from '../stores/dictationStore';
import { settingsStore } from '../stores/settingsStore';
import { licenseStore } from '../stores/licenseStore';
import { ConfirmCloseModal } from './ConfirmCloseModal';
import { Icon } from './Icon';
import { unsavedWorkService } from '../services/unsavedWorkService';
import { clipboardGuardService } from '../services/clipboardGuard';
import { hipaaComplianceHooks } from '../services/hipaaComplianceHooks';

import { securityStore } from '../stores/SecurityStore';

export const NoteTabs: React.FC = observer(() => {
  const notesStore = useNotesStore();
  const sessionStore = useSessionStore();
  const templateStore = useTemplateStore();
  const sessionAttachmentsStore = useSessionAttachmentsStore();
  const [editingNoteId, setEditingNoteId] = useState<string | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [contextMenu, setContextMenu] = useState<{ noteId: string; x: number; y: number } | null>(null);
  const [confirmClose, setConfirmClose] = useState<{ noteId: string; noteTitle: string } | null>(null);
  const [newNoteId, setNewNoteId] = useState<string | null>(null);

  const handleAddNote = () => {
    // Create a new note with default template (Simple Note)
    const settings = settingsStore.getLegacySettings();
    const allowedTemplates = templateStore.templates.filter(
      (t) => !t.meta?.deprecated && licenseStore.canUseTemplate(t.key)
    );
    const defaultTemplate = (settings.defaultTemplate ? templateStore.getTemplateByKey(settings.defaultTemplate) : null);
    const resolvedDefault = (defaultTemplate && licenseStore.canUseTemplate(defaultTemplate.key))
      ? defaultTemplate
      : (allowedTemplates.find((t) => t.key === 'Simple Note') || allowedTemplates[0] || templateStore.templates[0]);

    // Generate "Session 1", "Session 2", etc. based on existing notes
    const sessionNumber = notesStore.notes.length + 1;
    const newNote = {
      title: `Session ${sessionNumber}`,
      content: '',
      template: resolvedDefault.key
    };

    const createdNote = notesStore.addNote(newNote);
    sessionStore.setActiveNoteId(createdNote.id);
    setNewNoteId(createdNote.id);
    setTimeout(() => setNewNoteId(null), 250);
  };

  const handleNoteSelect = (noteId: string) => {
    sessionStore.setActiveNoteId(noteId);
  };

  const handleNoteClose = async (noteId: string, event: React.MouseEvent) => {
    event.stopPropagation();

    const note = notesStore.notes.find(n => n.id === noteId);
    if (!note) return;

    // Check if note has any content (draft, input, or attachments)
    const hasDraft = note.draft && note.draft.trim().length > 0;
    const hasInput = note.templateInputs && Object.values(note.templateInputs).some(
      (content: any) => content && String(content).trim().length > 0
    );
    const hasAttachments = sessionAttachmentsStore.getAttachmentsByNoteId(noteId).length > 0;
    const hasUnsavedWork = unsavedWorkService.checkUnsavedWorkForNote(noteId).hasUnsavedWork;
    const hasAnyContent = (dictationStore.liveBusy && dictationStore.liveNoteId === noteId) || hasDraft || hasInput || hasAttachments || hasUnsavedWork;

    if (hasAnyContent) {
      // Show confirmation modal
      setConfirmClose({ noteId, noteTitle: note.title });
    } else {
      // No content, close immediately
      void closeNote(noteId);
    }
  };

  const closeNote = async (noteId: string) => {
    if (dictationStore.liveNoteId === noteId) dictationStore.clearAllDictationData();
    // Clear only this note/session's attachments and facts
    console.log('[DEBUG] Note closed, clearing attachments/data for this session tab');
    // Also delete attachment payloads cached in the attachments sidecar (localhost) so extracted text does not linger.
    try {
      await sessionAttachmentsStore.purgeSidecarForNote(noteId);
    } catch (error) {
      console.warn('[NoteTabs] Sidecar purge failed during note close:', error);
    }
    sessionAttachmentsStore.removeAttachmentsForNote(noteId);
    sessionAttachmentsStore.clearFactsForNote(noteId);
    unsavedWorkService.cleanupNoteData(noteId);

    void clipboardGuardService.clearClipboard('note-close');

    notesStore.removeNote(noteId);
    hipaaComplianceHooks.secureMemoryWipeNoteClose();

    // If we're closing the active note, switch to another one
    if (sessionStore.activeNoteId === noteId) {
      const remainingNotes = notesStore.notes.filter(note => note.id !== noteId);
      if (remainingNotes.length > 0) {
        sessionStore.setActiveNoteId(remainingNotes[0].id);
      } else {
        sessionStore.setActiveNoteId(null);
      }
    }
  };

  const handleConfirmClose = () => {
    if (confirmClose) {
      void closeNote(confirmClose.noteId);
      setConfirmClose(null);
    }
  };

  const handleCancelClose = () => {
    setConfirmClose(null);
  };

  const handleNoteRename = (noteId: string) => {
    const note = notesStore.notes.find(n => n.id === noteId);
    if (note) {
      setEditingNoteId(noteId);
      setEditTitle(note.title);
    }
  };

  const handleRenameSubmit = (noteId: string) => {
    if (editTitle.trim()) {
      notesStore.updateNote(noteId, { title: editTitle.trim() });
    }
    setEditingNoteId(null);
    setEditTitle('');
  };

  const handleRenameCancel = () => {
    setEditingNoteId(null);
    setEditTitle('');
  };

  const handleNoteDoubleClick = (noteId: string) => {
    handleNoteRename(noteId);
  };

  const handleNoteRightClick = (noteId: string, event: React.MouseEvent) => {
    event.preventDefault();
    setContextMenu({ noteId, x: event.clientX, y: event.clientY });
  };

  const handleContextMenuAction = (action: string, noteId: string) => {
    if (action === 'rename') {
      handleNoteRename(noteId);
    }
    setContextMenu(null);
  };

  const handleCloseContextMenu = () => {
    setContextMenu(null);
  };

  // Close context menu when clicking outside
  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (contextMenu) {
        setContextMenu(null);
      }
    };

    if (contextMenu) {
      document.addEventListener('click', handleClickOutside);
      return () => document.removeEventListener('click', handleClickOutside);
    }
  }, [contextMenu]);

  const activeNoteId = sessionStore.activeNoteId;

  return (
    <div className="note-tabs">
      <div className="note-tabs-scroll-area">
        <div className="note-tabs-container">
          {/* Note Tabs */}
          {notesStore.notes.map((note) => (
            <div
              key={note.id}
              className={`note-tab ${activeNoteId === note.id ? 'active' : ''} ${newNoteId === note.id ? 'note-tab-enter' : ''}`}
              onClick={() => handleNoteSelect(note.id)}
              onDoubleClick={() => handleNoteDoubleClick(note.id)}
              onContextMenu={(e) => handleNoteRightClick(note.id, e)}
              data-help="Switch to this session. Double-click to rename or right-click for tab actions."
            >
              {dictationStore.liveBusy && dictationStore.liveNoteId === note.id && (
                <span title="Live dictation goes to this session">Dictation</span>
              )}
              <span className="note-title-wrap">
                <span className="note-title" style={{ visibility: editingNoteId === note.id ? 'hidden' : 'visible' }}>
                  {note.title}
                </span>
                {editingNoteId === note.id && (
                  <input
                    type="text"
                    value={editTitle}
                    onChange={(e) => setEditTitle(e.target.value)}
                    onBlur={() => handleRenameSubmit(note.id)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        handleRenameSubmit(note.id);
                      } else if (e.key === 'Escape') {
                        handleRenameCancel();
                      }
                    }}
                    className="note-title-edit"
                    autoFocus
                    onClick={(e) => e.stopPropagation()}
                  />
                )}
              </span>
              <button
                className="note-close"
                onClick={(e) => handleNoteClose(note.id, e)}
                title="Close note"
                data-help="Close this session. You will be asked to confirm if content exists."
              >
                ×
              </button>
            </div>
          ))}

          {/* Add Session Button */}
          <button className="add-note-tab" onClick={handleAddNote} title="Keep multiple sessions open" data-help="Keep multiple sessions open and queue drafts.">
            <span className="add-icon">+</span>
            <span className="add-text">Add Session</span>
          </button>
        </div>
      </div>

      <div className="note-tabs-actions">
        {securityStore.secureLockEnabled && (
          <button
            className="lock-screen-btn"
            onClick={() => securityStore.lock("Manual Lock")}
            title="Lock Screen"
            data-help="Lock the app immediately and require unlock to continue."
          >
            <Icon name="lock" size={14} />
            <span className="lock-text">Lock</span>
          </button>
        )}
      </div>

      {/* Context Menu */}
      {contextMenu && (
        <div
          className="note-context-menu"
          style={{
            position: 'fixed',
            left: contextMenu.x,
            top: contextMenu.y,
            zIndex: 1000
          }}
          onClick={handleCloseContextMenu}
        >
          <div className="context-menu-content" onClick={(e) => e.stopPropagation()}>
            <button
              className="context-menu-item"
              onClick={() => handleContextMenuAction('rename', contextMenu.noteId)}
            >
              Rename
            </button>
          </div>
        </div>
      )}

      {/* Confirm Close Modal */}
      <ConfirmCloseModal
        isOpen={!!confirmClose}
        onConfirm={handleConfirmClose}
        onCancel={handleCancelClose}
        noteTitle={confirmClose?.noteTitle || ''}
      />
    </div>
  );
});

