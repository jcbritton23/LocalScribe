const INTERACTIVE_SELECTORS = [
  '[data-help]',
  'button',
  '[role="tab"]',
  'input',
  'textarea',
  '.select-container',
  '.note-tab',
  '.attachment-row',
  '.output-drawer-header',
  '.output-drawer-version-row',
  '.output-pane',
  '.file-drawer-toggle',
  '.active-model-cue',
  '.modal-resizer',
  '[contenteditable="true"]'
].join(',');

function normalize(value: string | null | undefined): string {
  if (!value) return '';
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function elementText(el: HTMLElement): string {
  const aria = el.getAttribute('aria-label');
  if (aria && aria.trim()) return aria.trim();
  const txt = (el.textContent || '').replace(/\s+/g, ' ').trim();
  return txt;
}

function navLabel(el: HTMLElement): string {
  const labelNode = el.querySelector('.nav-label');
  if (labelNode) return normalize(labelNode.textContent || '');
  return normalize(elementText(el));
}

function fallbackFromTitleOrAria(el: HTMLElement): string | null {
  const title = (el.getAttribute('title') || '').trim();
  if (title) return title;
  const aria = (el.getAttribute('aria-label') || '').trim();
  if (aria) return aria;
  const placeholder = (el as HTMLInputElement).placeholder?.trim();
  if (placeholder) return placeholder;
  return null;
}

function inContext(el: HTMLElement, selector: string): boolean {
  return !!el.closest(selector);
}

export function findHelpAnchor(target: EventTarget | null): HTMLElement | null {
  if (!(target instanceof HTMLElement)) return null;
  return target.closest(INTERACTIVE_SELECTORS) as HTMLElement | null;
}

export function resolveHelpText(anchor: HTMLElement): string | null {
  const explicit = anchor.closest<HTMLElement>('[data-help]');
  if (explicit?.dataset.help) return explicit.dataset.help;

  // Global modal interactions
  if (anchor.closest('.modal-close-btn')) return 'Close this window.';
  if (anchor.closest('.modal-resizer')) return 'Drag to resize this detail window.';

  // Left navigation
  if (inContext(anchor, '.left-nav')) {
    if (anchor.closest('.nav-section-header')) return 'Expand or collapse the Draft Queue. Drafts from all sessions appear here and run one at a time.';
    if (anchor.closest('.active-model-cue')) return 'Open Model Settings to review or change the active draft model.';

    const quickBtn = anchor.closest<HTMLElement>('.dictation-quick-buttons .quick-btn');
    if (quickBtn) {
      const title = normalize(quickBtn.getAttribute('title') || '');
      if (title.includes('start live dictation') || title.includes('stop live dictation')) {
        return 'Start or stop live dictation for immediate transcription.';
      }
      if (title.includes('start session recording')) {
        return 'Start session recording for longer capture workflows.';
      }
      if (title.includes('pause session') || title.includes('resume session')) {
        return 'Pause or resume active session recording.';
      }
      if (title.includes('stop and save session')) {
        return 'Stop session recording and save the transcript attachment.';
      }
    }

    const navBtn = anchor.closest<HTMLElement>('button.nav-button');
    if (navBtn) {
      const label = navLabel(navBtn);
      switch (label) {
        case 'profile':
          return 'Account and license controls are currently hidden.';
        case 'reference libraries':
          return 'Manage terminology and test libraries used to improve drafting context.';
        case 'writing style':
          return 'Set your default writing style and tone preferences for generated drafts.';
        case 'edit templates':
          return 'Create and edit templates used for document generation.';
        case 'dictation':
          return 'Open or hide the dictation mini widget for live speech input.';
        case 'usage dashboard':
          return 'View local usage metrics and activity summaries.';
        case 'settings':
          return 'Open settings for models, privacy, dictation, and app behavior.';
        case 'help':
        case 'help mode':
          return 'Help Mode is on. Click again to turn it off.';
        default:
          break;
      }
    }
  }

  // Main app view / note tabs
  if (inContext(anchor, '.note-tabs')) {
    if (anchor.closest('.note-close')) return 'Close this session. You will be asked to confirm if content exists.';
    if (anchor.closest('.add-note-tab')) return 'Add another session. You can start drafts in multiple sessions and they will queue automatically.';
    if (anchor.closest('.lock-screen-btn')) return 'Lock the app immediately and require unlock to continue.';
    if (anchor.closest('.note-tab')) return 'Switch to this session. Double-click to rename.';
  }

  // Editor workspace
  if (inContext(anchor, '.editor')) {
    if (anchor.closest('.attachments-button')) return 'Attach files/audio to use as drafting context.';
    if (anchor.closest('.file-drawer-attachments .file-drawer-toggle')) return 'Expand or collapse attachment context for this session.';
    if (anchor.closest('.file-drawer-input .file-drawer-toggle')) return 'Expand or collapse your source clinical input.';
    if (anchor.closest('.file-drawer-input .file-drawer-richtext')) {
      return 'Enter, paste, or dictate clinical content. This is the source material used to generate drafts.';
    }
    if (anchor.closest('.attachment-row')) return 'Open attachment detail view.';
    if (anchor.closest('.attachment-include input[type="checkbox"]')) return 'Include or skip this file during generation.';
    if (anchor.closest('.attachment-actions .remove-attachment-btn')) return 'Remove this attachment from the session.';
    if (anchor.closest('.output-drawer-header')) return 'Expand this document type to see saved versions.';
    if (anchor.closest('.output-drawer-version-row')) return 'Switch output editor to this saved version. Double-click to rename.';
    if (anchor.closest('.output-pane')) return 'Review and edit generated output directly.';
    if (anchor.closest('.copy-document-button')) return 'Copy output text and formatting to clipboard.';
    if (anchor.closest('.export-button')) return 'Open PDF export for the current output.';

    const sectionToggle = anchor.closest<HTMLElement>('.compose-section .file-drawer-toggle');
    if (sectionToggle) {
      const title = normalize(sectionToggle.closest('.compose-section')?.querySelector('.compose-section-title')?.textContent || '');
      if (title.includes('create new draft')) return 'Expand or collapse Create New Draft controls.';
      if (title.includes('refine selected draft')) return 'Expand or collapse Refine controls.';
      if (title.includes('follow up document')) return 'Expand or collapse follow-up generation controls.';
    }

    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      const title = normalize(btn.getAttribute('title') || '');

      if (key === 'create new draft') return 'Start a draft for this session. If another draft is already running, this one joins the queue automatically.';
      if (key === 'stop') return 'Stop the current generation.';
      if (key === 'jump ahead') return 'Move this pending job to the front of the queue.';
      if (key === 'refine selected draft') return 'Apply the change request to the currently selected draft version.';
      if (key === 'make shorter') return 'Condense wording while preserving facts and meaning.';
      if (key === 'make longer') return 'Expand wording and structure without adding new facts.';
      if (key === 'simplify') return 'Rewrite in clearer, simpler language while preserving content.';
      if (key === 'they them') return 'Convert client pronouns to they/them with grammar agreement.';
      if (key === 'he him') return 'Convert client pronouns to he/him with grammar agreement.';
      if (key === 'she her') return 'Convert client pronouns to she/her with grammar agreement.';
      if (key === 'de identify' || key === 'de identify on') return 'Remove identifying details using placeholder de-identification mode.';
      if (btn.classList.contains('compose-chip-caret')) return 'Choose de-identification style.';
      if (key === 'use placeholders') return 'Replace identifiers with placeholders like [CLIENT NAME].';
      if (key === 'keep narrative') return 'Remove or generalize identifiers without placeholder tags.';
      if (key === 'generate follow up document') return 'Create a new document from current clinical context and selected draft.';
      if (key === 'copy document') return 'Copy output text and formatting to clipboard.';
      if (key === 'export pdf') return 'Open PDF export for the current output.';
      if (title.includes('set up or load a draft model')) return 'Set up or load a model before generating content.';
      if (title.includes('heading level')) return 'Choose paragraph or heading level for selected text.';
      if (title.includes('undo')) return 'Undo last output edit (Ctrl/Cmd+Z).';
      if (title.includes('redo')) return 'Redo last undone output edit (Ctrl/Cmd+Y or Shift+Ctrl/Cmd+Z).';
      if (title.includes('decrease font size')) return 'Reduce display font size in the output editor.';
      if (title.includes('increase font size')) return 'Increase display font size in the output editor.';
      if (title.includes('toggle line spacing')) return 'Cycle line spacing presets in the output editor.';
      if (title.includes('bold')) return 'Apply bold formatting to selected text.';
      if (title.includes('italic')) return 'Apply italic formatting to selected text.';
      if (title.includes('underline')) return 'Apply underline formatting to selected text.';
      if (title.includes('strikethrough')) return 'Apply strikethrough formatting to selected text.';
      if (title.includes('bulleted list')) return 'Convert selection into a bulleted list.';
      if (title.includes('numbered list')) return 'Convert selection into a numbered list.';
      if (title === 'indent') return 'Increase indentation level.';
      if (title === 'outdent') return 'Decrease indentation level.';
      if (title.includes('align left')) return 'Align paragraph(s) to the left.';
      if (title.includes('align center')) return 'Center-align paragraph(s).';
      if (title.includes('align right')) return 'Align paragraph(s) to the right.';
      if (title.includes('justify')) return 'Justify paragraph text to both margins.';
      if (title.includes('clear formatting')) return 'Remove rich formatting from selected text.';
    }

    if (anchor.closest('#refine-instructions')) return 'Describe exactly what to change in the selected draft.';
  }

  // Account settings modal
  if (inContext(anchor, '.account-settings-modal')) {
    if (anchor.matches('input') && ((anchor as HTMLInputElement).placeholder || '').includes('XXXX-XXXX')) {
      return 'Paste your license key to activate this device.';
    }
    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'activate' || key === 'activate license' || key === 'use this key') return 'License activation controls are currently hidden.';
      if (key === 'deactivate this device') return 'Device deactivation is currently hidden.';
      if (key === 'confirm deactivation') return 'Deactivate now. Local notes and templates stay on this machine.';
      if (key === 'buy pro' || key === 'buy studio') return 'Purchase controls are currently hidden.';
      if (key === 'upgrade to studio' || key === 'upgrade pro to studio') return 'Upgrade controls are currently hidden.';
      if (key === 'auto' || key === 'trial' || key === 'studio') {
        return 'Set a temporary local testing plan override.';
      }
    }
  }

  // Reference libraries modal
  if (inContext(anchor, '.reference-libraries-modal')) {
    const tab = anchor.closest<HTMLElement>('[role="tab"]');
    if (tab) {
      const key = normalize(elementText(tab));
      if (key.includes('terminology')) return 'Manage abbreviations, expanded terms, and definitions.';
      if (key.includes('psychological tests')) return 'Manage psych test references and scoring metadata.';
    }

    const input = anchor.closest<HTMLInputElement | HTMLTextAreaElement>('input, textarea');
    if (input) {
      const ph = normalize(input.placeholder || '');
      if (ph === 'search') return 'Filter entries by text.';
      if (ph.includes('category name')) return 'Create a category name for grouping entries.';
      if (ph.includes('one per line')) return 'Enter one item per line.';
      if (ph.includes('e g wisc v')) return 'Enter the short test key used to identify this test.';
      if (ph.includes('expanded term')) return 'Enter the full expanded clinical term.';
      if (ph.includes('optional')) return 'Add optional explanatory details for this entry.';
    }

    if (anchor.closest('input[type="checkbox"]')) {
      return 'Include or remove this scoring type in test metadata.';
    }

    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'add term') return 'Create a new terminology entry.';
      if (key === 'new category' || key === 'add category') return 'Create a category to organize entries.';
      if (key === 'add test') return 'Create a new psychological test entry.';
      if (key === 'edit') return 'Edit the selected library entry.';
      if (key === 'delete') return 'Delete the selected library entry.';
      if (key === 'save') return 'Save changes to your local reference library.';
      if (key === 'cancel') return 'Discard unsaved library edits.';
    }
  }

  // Writing style modal / style card panel
  if (inContext(anchor, '.style-card-panel')) {
    if (anchor.closest('.preset-dropdown .select-container')) return 'Select a saved writing style preset.';
    if (anchor.closest('.dimension-toggle input[type="checkbox"]')) return 'Enable or disable this style dimension.';
    if (anchor.closest('.segment-button')) return 'Set this dimension to the selected style preference.';

    const textarea = anchor.closest<HTMLTextAreaElement>('textarea');
    if (textarea && normalize(textarea.placeholder).includes('instruction phrase')) {
      return 'Add custom writing guidance to shape output tone and format.';
    }

    const input = anchor.closest<HTMLInputElement>('input');
    if (input && normalize(input.placeholder).includes('enter style name')) {
      return 'Enter a name for this style preset.';
    }

    if (input && normalize(input.placeholder).includes('describe this style configuration')) {
      return 'Add an optional description for this preset.';
    }

    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'reset to preset') return 'Revert current style edits back to the selected preset.';
      if (key === 'save changes') return 'Save edits to the current custom style preset.';
      if (key === 'save as new') return 'Save the current style configuration as a new preset.';
      if (key === 'add') return 'Add this instruction phrase to your style guidance.';
      if (key === 'update') return 'Apply updates to this instruction phrase.';
      if (key === 'edit') return 'Edit this saved instruction phrase.';
      if (key === 'remove') return 'Remove this saved instruction phrase.';
      if (key === 'save as preset' || key === 'save as note override') return 'Save this style configuration.';
    }
  }

  // Template editor modal
  if (inContext(anchor, '.template-editor-modal')) {
    if (anchor.closest('.template-editor-template-select .select-container')) {
      return 'Choose which template to view or edit.';
    }
    if (anchor.closest('.template-category-select .select-container')) {
      return 'Choose the category for this template.';
    }
    if (anchor.closest('.template-editor-section-row')) {
      return 'Select this section to edit details. Drag to reorder when editing.';
    }
    if (anchor.closest('.template-editor-section-delete')) {
      return 'Remove this section from the template.';
    }
    const input = anchor.closest<HTMLInputElement>('input');
    if (input) {
      const ph = normalize(input.placeholder || '');
      if (ph.includes('template name')) return 'Set the template name.';
    }
    const ta = anchor.closest<HTMLTextAreaElement>('textarea');
    if (ta && normalize(ta.placeholder).includes('describe what content should go in this section')) {
      return 'Describe what content the model should write in this section.';
    }

    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'new template') return 'Start creating a new template.';
      if (key === 'edit') return 'Edit the selected template.';
      if (key === 'revert to built in') return 'Restore this seeded template to its built-in version.';
      if (key === 'delete') return 'Delete this custom template.';
      if (key === 'save') return 'Save template metadata and section changes.';
      if (key === 'create') return 'Create this new template with current fields.';
      if (key === 'section') return 'Add a top-level section.';
      if (key === 'add subsection') return 'Add a nested subsection under selected section.';
      if (key === 'cancel') return 'Discard unsaved template changes.';
    }
  }

  // Usage dashboard modal
  if (inContext(anchor, '.usage-dashboard-modal')) {
    if (anchor.closest('.header-filter-select-custom')) return 'Filter queue health metrics by template.';
    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'enable local metrics') return 'Turn on local metrics to view usage charts and trends.';
      if (key.includes('view purchase options')) return 'This control is no longer used.';
      if (key === 'reset speed estimates') return 'Reset throughput estimates and recalculate from future runs.';
      if (key === 'edit estimates') return 'Adjust time-saved assumptions used in impact calculations.';
      if (key === 'clear session memory') return 'Clear transcript and PDF counts stored for this session.';
      if (key === 'preview payload') return 'Preview aggregate telemetry payload before sending.';
      if (key === 'send test now') return 'Send a test aggregate payload now.';
      if (key === 'save') return 'Save updated estimate values.';
      if (key === 'cancel') return 'Discard estimate edits.';
    }
  }

  // Settings modal
  if (inContext(anchor, '.settings-modal')) {
    const tabBtn = anchor.closest<HTMLElement>('.tab-button');
    if (tabBtn) {
      const name = tabBtn.querySelector('span:last-child')?.textContent || tabBtn.textContent || 'settings';
      return `Open ${name.replace(/\s+/g, ' ').trim()} settings.`;
    }

    if (anchor.closest('.select-container')) {
      return 'Choose a value for this setting.';
    }

    if (anchor.closest('input[type="checkbox"]')) {
      return 'Toggle this setting.';
    }

    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'browse') return 'Choose default export destination folder.';
      if (key === 'reset defaults') return 'Reset all settings back to factory defaults.';
      if (key === 'check for updates') return 'Check for available app updates.';
      if (key === 'run full diagnosis') return 'Run guided diagnostics to detect common configuration issues.';
      if (key === 'run action') return 'Run this recommended troubleshooting action.';
      if (key === 'undo changes' || key === 'undo') return 'Undo the most recent troubleshooting action when possible.';
      if (key === 'view hardware details') return 'Open detected hardware and runtime details.';
      if (key.includes('reload model')) return 'Try reloading the selected model without restarting the app.';
    }
  }

  // Attachments modal
  if (inContext(anchor, '.attachments-modal')) {
    if (anchor.closest('.file-input-label')) return 'Choose files to attach, or drag and drop files into this area.';
    if (anchor.closest('.uploader')) return 'Drop files here to attach them as local drafting context.';
    if (anchor.closest('.attachment-include input[type="checkbox"]')) return 'Include or skip this file during generation.';
    if (anchor.closest('.attachment-name')) return 'Open detailed view for this attachment.';
    if (anchor.closest('.remove-attachment-btn')) return 'Remove this attachment from the session.';
  }

  // Attachment detail modal
  if (inContext(anchor, '.r-modal-detail')) {
    if (anchor.closest('.thumb-btn')) return 'Switch to this page for preview and editing.';
    if (anchor.closest('.exclude-btn')) return 'Exclude or include this page in attachment context.';
    if (anchor.closest('.detail-tabs .tab-btn')) return 'Switch attachment detail view.';
    if (anchor.closest('.facts-editor-wrapper [contenteditable="true"]')) return 'Edit extracted notes text for this attachment/page.';
    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      const title = normalize(btn.getAttribute('title') || '');
      if (key === 'edit') return 'Edit extracted notes text for this attachment/page.';
      if (key === 'save') return 'Save attachment edits.';
      if (key === 'cancel') return 'Discard unsaved attachment edits.';
      if (key === 'resume' || title.includes('resume session recording')) return 'Resume active session recording linked to this attachment.';
      if (key === 'pause' || title.includes('pause session recording')) return 'Pause active session recording linked to this attachment.';
      if (key === 'stop' || title.includes('stop session recording')) return 'Stop and finalize session recording.';
      if (key === 're scan' || key === 'scanning') return 'Re-run OCR table extraction for this page.';
      if (key === 'revert to original') return 'Restore original extracted attachment content.';
      if (key === 'save and close') return 'Save attachment edits and close detail view.';
    }
  }

  // Export modal
  if (inContext(anchor, '.export-modal') || inContext(anchor, '.password-modal')) {
    if (anchor.closest('.logo-file-input')) return 'Upload a logo to include in exported PDF formatting.';
    const input = anchor.closest<HTMLInputElement>('input');
    if (input) {
      const id = input.id || '';
      if (id === 'encryption-password') return 'Set PDF open password (minimum 4 characters).';
      if (id === 'confirm-password') return 'Re-enter password to confirm.';
      if (input.type === 'checkbox') {
        const optionText = input.closest('label')?.querySelector('.option-text')?.textContent?.trim();
        if (optionText) return `Include or exclude ${optionText.toLowerCase()} in export.`;
      }
    }

    const btn = anchor.closest<HTMLElement>('button');
    if (btn) {
      const key = normalize(elementText(btn));
      if (key === 'remove') return 'Remove the currently selected export logo.';
      if (key === 'edit') return 'Open rich editor for header/footer content.';
      if (key === 'retry') return 'Retry generating export preview.';
      if (key.includes('prev')) return 'Show previous preview page.';
      if (key.includes('next')) return 'Show next preview page.';
      if (key === 'cancel') return 'Close export modal without exporting.';
      if (key === 'export encrypted pdf') return 'Start encrypted PDF export.';
      if (key === 'encrypt and export') return 'Create password-protected PDF export now.';
      if (key === 'save') return 'Save header/footer formatting changes.';
      if (key === 'upload') return 'Upload a logo to include in exported PDF formatting.';
    }
  }

  return fallbackFromTitleOrAria(anchor);
}
