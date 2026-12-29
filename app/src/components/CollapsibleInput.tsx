import React, { useState, useRef, useEffect, useImperativeHandle, forwardRef, useCallback } from 'react';
import { observer } from 'mobx-react-lite';
import { ChevronDown, ChevronRight, FileText } from 'lucide-react';
import { clipboardGuardService } from '../services/clipboardGuard';
import { dictationStore } from '../stores/dictationStore';
import { getSanitizedClipboardPayload, insertHtmlAtSelection, sanitizeRichHtml, textToRichHtml } from '../lib/richClipboard';

interface CollapsibleInputProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  disabled?: boolean;
  label?: string;
  previewLength?: number;
  forceExpanded?: boolean; // When true, always show expanded (e.g., in split view)
  isCollapsed?: boolean; // Controlled collapse state
  onCollapseChange?: (collapsed: boolean) => void; // Callback when collapse state changes
  richText?: boolean;
  templateKey?: string;
}

// Expose methods to parent for programmatic control
export interface CollapsibleInputRef {
  collapse: () => void;
  expand: () => void;
  focusAtEnd: () => void;
}

export const CollapsibleInput = observer(forwardRef<CollapsibleInputRef, CollapsibleInputProps>(({
  value,
  onChange,
  placeholder = 'Type, paste, or use the dictation widget to record clinical content...',
  disabled = false,
  label = 'Clinical Content',
  previewLength = 100,
  forceExpanded = false,
  isCollapsed: controlledCollapsed,
  onCollapseChange,
  richText = false,
  templateKey
}, ref) => {
  const [internalCollapsed, setInternalCollapsed] = useState(false);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const richTextRef = useRef<HTMLDivElement>(null);

  // Use controlled state if provided, otherwise use internal state
  const isCollapsed = controlledCollapsed !== undefined ? controlledCollapsed : internalCollapsed;
  const setIsCollapsed = (collapsed: boolean) => {
    if (onCollapseChange) {
      onCollapseChange(collapsed);
    } else {
      setInternalCollapsed(collapsed);
    }
  };

  // When forceExpanded, always show expanded
  const effectivelyCollapsed = forceExpanded ? false : isCollapsed;

  const focusEditableAtEnd = useCallback(() => {
    const focusTarget = richText ? richTextRef.current : textareaRef.current;
    if (!focusTarget) return;

    window.requestAnimationFrame(() => {
      const target = richText ? richTextRef.current : textareaRef.current;
      if (!target) return;

      target.focus();

      if (target instanceof HTMLTextAreaElement) {
        const end = target.value.length;
        target.setSelectionRange(end, end);
        return;
      }

      try {
        const selection = window.getSelection();
        if (!selection) return;
        const range = document.createRange();
        range.selectNodeContents(target);
        range.collapse(false);
        selection.removeAllRanges();
        selection.addRange(range);
      } catch {
        // Ignore selection/caret restore failures
      }
    });
  }, [richText]);

  // Expose collapse/expand methods to parent
  useImperativeHandle(ref, () => ({
    collapse: () => setIsCollapsed(true),
    expand: () => setIsCollapsed(false),
    focusAtEnd: () => {
      setIsCollapsed(false);
      focusEditableAtEnd();
    }
  }), [focusEditableAtEnd]);

  const richValueToPlainText = useCallback((input: string) => {
    if (!input) return '';
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(input, 'text/html');
      return (doc.body.textContent || '')
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
    } catch {
      return input
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
        .replace(/<li[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .trim();
    }
  }, []);

  // Custom undo/redo stack for rich text mode (browser undo doesn't track programmatic changes like paste)
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const isUndoRedoAction = useRef(false);

  // Keep refs in sync with state
  useEffect(() => { undoStackRef.current = undoStack; }, [undoStack]);
  useEffect(() => { redoStackRef.current = redoStack; }, [redoStack]);

  // Save current state to undo stack before making changes
  const saveToUndoStack = useCallback(() => {
    if (isUndoRedoAction.current || !richTextRef.current) return;
    const currentHtml = richTextRef.current.innerHTML;
    setUndoStack(prev => {
      if (prev[prev.length - 1] === currentHtml) return prev;
      return [...prev, currentHtml].slice(-50);
    });
    setRedoStack([]); // Clear redo on new edit
  }, []);

  const handleUndo = useCallback(() => {
    if (!richTextRef.current || undoStackRef.current.length === 0) return;
    isUndoRedoAction.current = true;

    // Save current to redo
    const currentHtml = richTextRef.current.innerHTML;
    setRedoStack(prev => [...prev, currentHtml].slice(-50));

    // Pop from undo and apply
    const newStack = [...undoStackRef.current];
    const previousState = newStack.pop();
    setUndoStack(newStack);

    if (previousState !== undefined) {
      richTextRef.current.innerHTML = previousState;
      onChange(previousState);
    }

    setTimeout(() => { isUndoRedoAction.current = false; }, 50);
  }, [onChange]);

  const handleRedo = useCallback(() => {
    if (!richTextRef.current || redoStackRef.current.length === 0) return;
    isUndoRedoAction.current = true;

    // Save current to undo
    const currentHtml = richTextRef.current.innerHTML;
    setUndoStack(prev => [...prev, currentHtml].slice(-50));

    // Pop from redo and apply
    const newStack = [...redoStackRef.current];
    const nextState = newStack.pop();
    setRedoStack(newStack);

    if (nextState !== undefined) {
      richTextRef.current.innerHTML = nextState;
      onChange(nextState);
    }

    setTimeout(() => { isUndoRedoAction.current = false; }, 50);
  }, [onChange]);

  // Auto-resize textarea - no max height, let it grow
  const autoResize = () => {
    const textarea = textareaRef.current;
    if (textarea) {
      textarea.style.height = 'auto';
      textarea.style.height = `${textarea.scrollHeight}px`;
    }
  };

  useEffect(() => {
    if (!effectivelyCollapsed) {
      autoResize();
    }
  }, [value, effectivelyCollapsed]);

  // Set initial is-empty class for placeholder visibility
  useEffect(() => {
    if (!richText || effectivelyCollapsed || !richTextRef.current) return;
    const textContent = (richTextRef.current.textContent || '').replace(/\u00a0/g, ' ');
    const html = richTextRef.current.innerHTML || '';
    const normalizedHtml = html
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, '')
      .toLowerCase();
    const isStructurallyEmpty =
      normalizedHtml === '' ||
      normalizedHtml === '<br>' ||
      normalizedHtml === '<br/>' ||
      normalizedHtml === '<p><br></p>' ||
      normalizedHtml === '<div><br></div>' ||
      normalizedHtml === '<p></p>' ||
      normalizedHtml === '<div></div>';
    const isEmpty = !textContent.trim() && isStructurallyEmpty;
    richTextRef.current.classList.toggle('is-empty', isEmpty);
  }, [richText, effectivelyCollapsed]);

  // Generate preview text when collapsed
  const richTextToPreviewText = (input: string) => {
    if (!input) return '';
    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(input, 'text/html');
      const blockTags = new Set(['P', 'DIV', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'TR', 'UL', 'OL', 'TABLE', 'THEAD', 'TBODY']);
      let out = '';

      const walk = (node: Node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          out += node.textContent || '';
          return;
        }
        if (node.nodeType !== Node.ELEMENT_NODE) return;
        const el = node as HTMLElement;
        const tag = el.tagName.toUpperCase();

        if (tag === 'BR') {
          out += '\n';
          return;
        }

        const isBlock = blockTags.has(tag);
        if (isBlock && out.length > 0 && !out.endsWith('\n')) out += '\n';
        for (const child of Array.from(el.childNodes)) walk(child);
        if (isBlock && out.length > 0 && !out.endsWith('\n')) out += '\n';
      };

      for (const child of Array.from(doc.body.childNodes)) walk(child);
      return out
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/[ \t]+\n/g, '\n')
        .replace(/\n[ \t]+/g, '\n')
        .replace(/\n{3,}/g, '\n\n');
    } catch {
      return input
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
        .replace(/<li[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n');
    }
  };
  const getPreview = () => {
    if (!value) return 'No clinical content yet';
    const normalized = richText ? richTextToPreviewText(value) : value;
    const trimmed = normalized.trim();
    if (!trimmed) return 'No clinical content yet';
    const lines = trimmed.split('\n').map(line => line.trim()).filter(Boolean);
    const preview = (lines.slice(0, 2).join('\n') || lines[0] || '').trim();
    if (preview.length <= previewLength) return preview;
    return preview.substring(0, previewLength) + '...';
  };

  const handleToggle = () => {
    setIsCollapsed(!isCollapsed);
  };

  // Count lines for preview
  const getLineCount = () => {
    if (!value) return 0;
    return value.split('\n').length;
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Allow normal Enter for newlines, prevent bubbling
    if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
      e.stopPropagation();
    }
  };

  const handleRichInput = () => {
    if (!richTextRef.current) return;
    // IMPORTANT: Do not sanitize on each keystroke.
    // Sanitizing changes DOM structure (e.g., DIV->P, list markup), which forces a value sync
    // and resets the caret selection (jump-to-top) while editing lists.
    const html = richTextRef.current.innerHTML;
    onChange(html);

    const textContent = (richTextRef.current.textContent || '').replace(/\u00a0/g, ' ');
    const normalizedHtml = (html || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, '')
      .toLowerCase();
    const isStructurallyEmpty =
      normalizedHtml === '' ||
      normalizedHtml === '<br>' ||
      normalizedHtml === '<br/>' ||
      normalizedHtml === '<p><br></p>' ||
      normalizedHtml === '<div><br></div>' ||
      normalizedHtml === '<p></p>' ||
      normalizedHtml === '<div></div>';
    const isEmpty = !textContent.trim() && isStructurallyEmpty;
    richTextRef.current.classList.toggle('is-empty', isEmpty);
  };

  const handleRichBlur = () => {
    if (!richTextRef.current) return;
    const sanitized = sanitizeRichHtml(richTextRef.current.innerHTML);
    onChange(sanitized);
    const textContent = (richTextRef.current.textContent || '').replace(/\u00a0/g, ' ');
    const normalizedHtml = (richTextRef.current.innerHTML || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, '')
      .toLowerCase();
    const isStructurallyEmpty =
      normalizedHtml === '' ||
      normalizedHtml === '<br>' ||
      normalizedHtml === '<br/>' ||
      normalizedHtml === '<p><br></p>' ||
      normalizedHtml === '<div><br></div>' ||
      normalizedHtml === '<p></p>' ||
      normalizedHtml === '<div></div>';
    const isEmpty = !textContent.trim() && isStructurallyEmpty;
    richTextRef.current.classList.toggle('is-empty', isEmpty);
  };

  const handleRichKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (disabled) return;
    const key = (e.key || '').toLowerCase();

    // Undo/Redo - use custom stack (browser undo doesn't track programmatic paste)
    if ((e.ctrlKey || e.metaKey) && (key === 'z' || key === 'y')) {
      e.preventDefault();
      e.stopPropagation();
      if (key === 'z' && e.shiftKey) {
        handleRedo();
      } else if (key === 'y') {
        handleRedo();
      } else {
        handleUndo();
      }
      return;
    }

    if (e.key !== 'Backspace' && e.key !== 'Delete') return;
    const root = richTextRef.current;
    if (!root) return;

    const sel = window.getSelection();
    if (!sel || sel.rangeCount === 0) return;
    const range = sel.getRangeAt(0);
    if (!range.collapsed) return;

    const containerNode = range.startContainer;
    const containerEl =
      containerNode.nodeType === Node.ELEMENT_NODE
        ? (containerNode as Element)
        : (containerNode.parentElement as Element | null);
    if (!containerEl) return;

    const li = containerEl.closest('li');
    if (!li) return;

    const liText = (li.textContent || '').replace(/\u00a0/g, '');
    const liHasOnlyWhitespace = liText.trim().length === 0;
    const liHasOnlyBr = liHasOnlyWhitespace && li.querySelectorAll('*').length === (li.querySelector('br') ? 1 : 0);
    const isEmptyLi = liHasOnlyWhitespace || liHasOnlyBr;
    if (!isEmptyLi) return;

    e.preventDefault();

    const parentList = li.closest('ul, ol');
    const prev = li.previousElementSibling as HTMLElement | null;
    const next = li.nextElementSibling as HTMLElement | null;
    li.remove();
    if (parentList && parentList.querySelectorAll('li').length === 0) {
      parentList.remove();
    }

    const target = (prev || next || parentList || root) as HTMLElement;
    target.focus();
    try {
      const newRange = document.createRange();
      newRange.selectNodeContents(target);
      newRange.collapse(false);
      sel.removeAllRanges();
      sel.addRange(newRange);
    } catch {
      // Ignore caret set failures
    }

    // Sync state (sanitized) after structural deletion.
    handleRichBlur();
  };

  const handleRichPaste = async (e: React.ClipboardEvent<HTMLDivElement>) => {
    // IMPORTANT: preventDefault must be called synchronously.
    // If we wait until after any `await`, the browser will already perform the native paste,
    // and then our custom insertion will run as well (resulting in a doubled paste).
    e.preventDefault();
    void clipboardGuardService.handlePasteEvent({ source: 'clinical-input', templateKey });
    try {
      const { html } = await getSanitizedClipboardPayload(e.clipboardData);

      if (html) {
        // Save state before paste for undo
        saveToUndoStack();
        insertHtmlAtSelection(richTextRef.current, html);
        // After paste we *do* sanitize, because paste is the main untrusted input surface.
        handleRichBlur();
        // Ensure placeholder hides immediately even while focused.
        richTextRef.current?.classList.remove('is-empty');
      }
    } catch (error) {
      console.error('[CollapsibleInput] Error reading clipboard:', error);
      const html = e.clipboardData.getData('text/html');
      const text = e.clipboardData.getData('text/plain');
      let sanitized = html ? sanitizeRichHtml(html) : '';
      if (!sanitized && text) {
        sanitized = `<p>${textToRichHtml(text)}</p>`;
      }
      if (sanitized) {
        saveToUndoStack();
        insertHtmlAtSelection(richTextRef.current, sanitized);
        handleRichInput();
        richTextRef.current?.classList.remove('is-empty');
      }
    }
  };

  const handleCopy = useCallback((e: React.ClipboardEvent<HTMLDivElement | HTMLTextAreaElement>) => {
    const nativeEvent = e.nativeEvent as ClipboardEvent;
    let textToCopy = '';
    let htmlToCopy = '';

    if (richTextRef.current && e.currentTarget === richTextRef.current) {
      const selection = window.getSelection();
      if (!selection || selection.isCollapsed) return;
      textToCopy = selection.toString();
      if (selection.rangeCount > 0) {
        const container = document.createElement('div');
        for (let i = 0; i < selection.rangeCount; i += 1) {
          const range = selection.getRangeAt(i);
          const fragment = range.cloneContents();
          container.appendChild(fragment);
        }
        const rawHtml = container.innerHTML;
        htmlToCopy = rawHtml ? sanitizeRichHtml(rawHtml) : '';
      }
    } else if (textareaRef.current && e.currentTarget === textareaRef.current) {
      const { selectionStart, selectionEnd, value: currentValue } = textareaRef.current;

      if (selectionStart === selectionEnd) return;
      textToCopy = currentValue.slice(selectionStart, selectionEnd);
    }

    if (!textToCopy) return;
    void clipboardGuardService.handleCopyEvent(nativeEvent, textToCopy, {
      source: 'clinical-input',
      templateKey
    }, htmlToCopy || undefined);
    e.preventDefault();
  }, [templateKey]);

  const handlePlainPaste = useCallback(() => {
    void clipboardGuardService.handlePasteEvent({ source: 'clinical-input', templateKey });
  }, [templateKey]);
  useEffect(() => {
    if (!richText || effectivelyCollapsed || !richTextRef.current) return;
    const incoming = value || '';
    const html = incoming.includes('<') ? incoming : textToRichHtml(incoming);
    const isFocused = document.activeElement === richTextRef.current;
    const selectionInsideEditor = (() => {
      try {
        const selection = window.getSelection();
        if (!selection || selection.rangeCount === 0) return false;
        return richTextRef.current!.contains(selection.getRangeAt(0).startContainer);
      } catch {
        return false;
      }
    })();
    let shouldForceCaretToEndForDictation = false;

    const isLiveDictationRecording = dictationStore.state.isRecording;
    const currentVisiblePlain = (richTextRef.current.textContent || '').replace(/\u00a0/g, ' ').trim();
    const incomingPlain = incoming.includes('<')
      ? richValueToPlainText(incoming)
      : incoming.replace(/\u00a0/g, ' ').trim();
    if (currentVisiblePlain === incomingPlain && richTextRef.current.innerHTML !== html) {
      return;
    }
    if (isFocused) {
      const isCaretAtEnd = (() => {
        try {
          const selection = window.getSelection();
          if (!selection || selection.rangeCount === 0) return false;
          const range = selection.getRangeAt(0);
          if (!range.collapsed) return false;
          if (!richTextRef.current!.contains(range.startContainer)) return false;
          const endRange = document.createRange();
          endRange.selectNodeContents(richTextRef.current!);
          endRange.collapse(false);
          return range.compareBoundaryPoints(Range.START_TO_START, endRange) === 0;
        } catch {
          return false;
        }
      })();

      // Allow focused sync only for append-like external updates (e.g. live dictation).
      // This keeps dictation visible while avoiding destructive mid-document rewrites.
      const currentPlain = (richTextRef.current.textContent || '').replace(/\u00a0/g, ' ');
      let incomingPlain = incoming;
      if (incoming.includes('<')) {
        const temp = document.createElement('div');
        temp.innerHTML = incoming;
        incomingPlain = (temp.textContent || '').replace(/\u00a0/g, ' ');
      } else {
        incomingPlain = incomingPlain.replace(/\u00a0/g, ' ');
      }
      const appendLike = incomingPlain.startsWith(currentPlain);
      // During live dictation, external updates can include normalization/punctuation rewrites
      // that are not strict prefix-appends. Keep syncing so text stays visible in real time.
      if (!appendLike && !isLiveDictationRecording) return;
      if (!isCaretAtEnd) {
        // If dictation is active and text is appending, keep dictation visible even if
        // user accidentally moved caret away from the end. Non-dictation edits keep guard.
        if (isLiveDictationRecording) {
          shouldForceCaretToEndForDictation = true;
        } else {
          return;
        }
      }
    }
    if (richTextRef.current.innerHTML !== html) {
      richTextRef.current.innerHTML = html;
      if (isFocused || selectionInsideEditor || shouldForceCaretToEndForDictation || isLiveDictationRecording) {
        try {
          if (isLiveDictationRecording && document.activeElement !== richTextRef.current) {
            richTextRef.current.focus();
          }
          const selection = window.getSelection();
          if (selection) {
            const range = document.createRange();
            range.selectNodeContents(richTextRef.current);
            range.collapse(false);
            selection.removeAllRanges();
            selection.addRange(range);
          }
        } catch {
          // Ignore selection/caret restore failures
        }
      }
    }
    const textContent = (richTextRef.current.textContent || '').replace(/\u00a0/g, ' ');
    const normalizedHtml = (html || '')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\s+/g, '')
      .toLowerCase();
    const isStructurallyEmpty =
      normalizedHtml === '' ||
      normalizedHtml === '<br>' ||
      normalizedHtml === '<br/>' ||
      normalizedHtml === '<p><br></p>' ||
      normalizedHtml === '<div><br></div>' ||
      normalizedHtml === '<p></p>' ||
      normalizedHtml === '<div></div>';
    const isEmpty = !textContent.trim() && isStructurallyEmpty;
    richTextRef.current.classList.toggle('is-empty', isEmpty);
  }, [value, richText, effectivelyCollapsed, richValueToPlainText]);

  return (
    <div
      className={`file-drawer file-drawer-input ${effectivelyCollapsed ? 'collapsed' : 'expanded'} ${forceExpanded ? 'force-expanded' : ''}`}
      data-onboarding-target="clinical-input-panel"
    >
      {/* Hide header when force expanded (in split view) */}
      {!forceExpanded && (
        <div className="file-drawer-header" onClick={handleToggle}>
          <div className="file-drawer-header-left">
            <button
              type="button"
              className="file-drawer-toggle"
              aria-expanded={!effectivelyCollapsed}
              aria-label={effectivelyCollapsed ? 'Expand input' : 'Collapse input'}
              data-help="Expand or collapse your source clinical input."
            >
              {effectivelyCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
            </button>
            <FileText size={16} className="file-drawer-icon" />
            <span className="file-drawer-label">{label}</span>
            {effectivelyCollapsed && (
              <span className="file-drawer-header-preview">{getPreview()}</span>
            )}
          </div>
          <div className="file-drawer-header-center" />
          <div className="file-drawer-header-right" />
        </div>
      )}

      <div className="file-drawer-content-wrapper" aria-hidden={effectivelyCollapsed}>
        {richText ? (
          <div
            ref={richTextRef}
            className="file-drawer-richtext"
            contentEditable={!disabled}
            data-onboarding-target="clinical-input"
            data-placeholder={placeholder}
            data-help="Enter, paste, or dictate clinical content. This is the source material used to generate drafts."
            onInput={handleRichInput}
            onBlur={handleRichBlur}
            onKeyDown={handleRichKeyDown}
            onPaste={handleRichPaste}
            onCopy={handleCopy}
            onCut={handleCopy}
          />
        ) : (
          <textarea
            ref={textareaRef}
            className="file-drawer-textarea"
            placeholder={placeholder}
            value={value}
            data-onboarding-target="clinical-input"
            data-help="Enter, paste, or dictate clinical content. This is the source material used to generate drafts."
            onChange={(e) => onChange(e.target.value)}
            onInput={autoResize}
            onKeyDown={handleKeyDown}
            onPaste={handlePlainPaste}
            onCopy={handleCopy}
            onCut={handleCopy}
            disabled={disabled}
            rows={6}
          />
        )}
      </div>
    </div>
  );
}));

CollapsibleInput.displayName = 'CollapsibleInput';

export default CollapsibleInput;
