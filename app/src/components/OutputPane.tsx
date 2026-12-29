/**
 * OutputPane - Unified component for streaming and displaying generated content.
 * 
 * Key features:
 * - Single component that handles both streaming and final display (no unmount/remount flash)
 * - Listens for llm_token events during streaming
 * - Renders markdown continuously with markdown-it
 * - Becomes editable when not streaming
 * - Smooth fade-in animation for new content
 */

import { useState, useEffect, useRef, useCallback, forwardRef, useImperativeHandle } from 'react';
import { listen } from '@tauri-apps/api/event';
import htmlToMarkdownLib from '@wcj/html-to-markdown';
import './OutputPane.css';
import { decodeHtmlEntities, repairMalformedEntityFragments } from '../lib/text/htmlEntities';
import { normalizeMarkdown, renderMarkdownToHtml } from '../lib/text/markdownRender';
import { clipboardGuardService } from '../services/clipboardGuard';
import { getSanitizedClipboardPayload, insertHtmlAtSelection, sanitizeRichHtml } from '../lib/richClipboard';

function detectStreamCorruptionSignals(text: string): string[] {
  if (!text || !text.trim()) return [];
  const compact = text.replace(/\s+/g, '');
  if (compact.length < 120) return [];

  const signals: string[] = [];
  const digitCount = (compact.match(/\d/g) || []).length;
  const alphaCount = (compact.match(/[A-Za-z]/g) || []).length;
  const symbolCount = (compact.match(/[^A-Za-z0-9]/g) || []).length;
  const digitRatio = digitCount / compact.length;
  const alphaRatio = alphaCount / compact.length;
  const symbolRatio = symbolCount / compact.length;

  if ((compact.match(/\$\d{2,}/g) || []).length >= 3) {
    signals.push('repeated-dollar-number');
  }
  if (/([^\w\s])\1{7,}/.test(compact) || /(?:\?{6,}|!{6,}|\.{8,}|[_=\-]{8,})/.test(compact)) {
    signals.push('symbol-storm');
  }
  if (/(?:[^\w\s]{1,3}\d{2,}){6,}/.test(compact) && alphaRatio < 0.6) {
    signals.push('symbol-digit-cluster');
  }
  if (compact.length >= 180 && alphaRatio < 0.42 && symbolRatio > 0.22 && (digitRatio + symbolRatio) > 0.62) {
    signals.push('low-alpha-high-noise');
  }

  return signals;
}

async function htmlToMarkdown(html: string): Promise<string> {
  if (!html) return '';
  if (!html.includes('<')) return html.trim();
  
  try {
    // Use @wcj/html-to-markdown library for consistent conversion
    const markdown = await htmlToMarkdownLib({ html });
    return repairMalformedEntityFragments(decodeHtmlEntities(markdown)).trim();
  } catch (error) {
    console.error('[OutputPane] htmlToMarkdown conversion error:', error);
    // Fallback: return as-is if conversion fails
    return html.trim();
  }
}

export interface OutputPaneProps {
  /** Whether generation is currently in progress */
  isStreaming: boolean;
  /** Unique run identifier to isolate streaming events between runs */
  runId?: string | null;
  /**
   * Controls whether streamed tokens are visibly rendered while locked.
   * - 'visible': show token stream (drafting)
   * - 'hidden': keep existing content visible while finalizing
   */
  streamVisibility?: 'visible' | 'hidden';
  /**
   * Visual style while locked (isStreaming=true).
   * - 'typing': show the classic streaming look (muted/italic)
   * - 'locked': keep normal styling while locked
   */
  streamStyle?: 'typing' | 'locked';
  /** Increment to trigger a short "settle" transition (blur/crossfade). */
  settleSignal?: number;
  /** Friendly status text shown while locked (e.g., finalizing draft). */
  lockedStatusText?: string;
  /** Optional subtitle shown under locked status text. */
  lockedStatusSubtitle?: string;
  /** The final/saved draft content (used when not streaming) */
  draftContent: string;
  /** Whether the content has been generated (enables editing) */
  hasGenerated: boolean;
  /** Display-only font size in px (does not affect prompt/export) */
  fontSizePx?: number;
  /** Display-only line height (does not affect prompt/export) */
  lineHeight?: number;
  /** Previously streamed text for the current run (used when reactivating after switching tabs) */
  initialStreamText?: string;
  /** Callback when user edits the content */
  onContentChange?: (content: string) => void;
  /** Callback when user finishes editing (blur) */
  onContentBlur?: (content: string) => void;
  /** Keyboard undo shortcut handler (Ctrl/Cmd+Z) */
  onUndoShortcut?: () => void;
  /** Keyboard redo shortcut handler (Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z) */
  onRedoShortcut?: () => void;
  /** Template key for audit logging (non-PHI) */
  templateKey?: string;
  /** Additional CSS class */
  className?: string;
}

export interface OutputPaneRef {
  /** Get the current HTML content */
  getHtml: () => string;
  /** Get the current plain text content */
  getText: () => string;
  /** Focus the output pane */
  focus: () => void;
  /** Get the underlying contentEditable div */
  getElement: () => HTMLDivElement | null;
}

export const OutputPane = forwardRef<OutputPaneRef, OutputPaneProps>(({
  isStreaming,
  runId,
  streamVisibility = 'visible',
  streamStyle = 'typing',
  settleSignal,
  lockedStatusText,
  lockedStatusSubtitle,
  draftContent,
  hasGenerated,
  fontSizePx,
  lineHeight,
  onContentChange,
  onContentBlur,
  onUndoShortcut,
  onRedoShortcut,
  templateKey,
  className = '',
  initialStreamText = '',
}, ref) => {
  // Buffer for accumulating streamed tokens
  const bufferRef = useRef('');
  // Rendered HTML content
  const [html, setHtml] = useState('');
  // Track if we're in the middle of streaming (for transition)
  const wasStreamingRef = useRef(false);
  // Ref to the content div
  const contentRef = useRef<HTMLDivElement>(null);
  // Debounce timer for rendering
  const renderTimerRef = useRef<number | null>(null);
  const activeRunIdRef = useRef<string | null>(runId || null);
  const isStreamingRef = useRef(isStreaming);
  const streamVisibilityRef = useRef<'visible' | 'hidden'>(streamVisibility);
  // Track content version for fade-in animation
  const [contentVersion, setContentVersion] = useState(0);
  const lastRunIdRef = useRef<string | null>(null);
  const streamCorruptionStoppedRef = useRef(false);
  const [isSettling, setIsSettling] = useState(false);

  // Explicit edit mode: view renders markdown, edit shows raw markdown text.
  const [isEditing, setIsEditing] = useState(false);

  // Expose methods via ref
  useImperativeHandle(ref, () => ({
    getHtml: () => contentRef.current?.innerHTML || html,
    getText: () => {
      // During streaming, prefer the internal token buffer (raw markdown).
      if (isStreaming && bufferRef.current && bufferRef.current.trim().length > 0) {
        return bufferRef.current;
      }
      return contentRef.current?.innerText || '';
    },
    focus: () => contentRef.current?.focus(),
    getElement: () => contentRef.current
  }));

  const stripEndNoteSentinel = useCallback((text: string): string => {
    if (!text) return text;
    let cleaned = text;
    const endNoteMatch = /<{2,3}\s*END_NOTE\s*>{2,3}/i.exec(cleaned);
    if (endNoteMatch && typeof endNoteMatch.index === 'number') {
      cleaned = cleaned.slice(0, endNoteMatch.index);
    }
    cleaned = cleaned.replace(/<<<END_NOTE>>>/gi, '');
    cleaned = cleaned.replace(/\s*<?<?END_NOTE>{2,}\s*$/gi, '');
    return cleaned;
  }, []);

  // Render markdown to HTML
  const renderMarkdown = useCallback((text: string): string => {
    if (!text) return '';
    try {
      return renderMarkdownToHtml(text);
    } catch (err) {
      console.error('[OutputPane] Markdown render error:', err);
      // Fallback to basic HTML escaping with line breaks
      return text
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/\n/g, '<br>');
    }
  }, []);

  // Track if component is mounted to prevent state updates after unmount
  const isMountedRef = useRef(true);
  
  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  // Flush buffer - show plain text during streaming (markdown rendered at end)
  const flushBuffer = useCallback(() => {
    renderTimerRef.current = null;
    if (!isMountedRef.current) return; // Don't update if unmounted
    
    const text = stripEndNoteSentinel(bufferRef.current);
    if (text) {
      try {
        // During streaming, show plain text (styled via CSS as italic/muted)
        // Markdown will be rendered when streaming ends
        setHtml(text.replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\n/g, '<br>'));
        setContentVersion(v => v + 1);
      } catch (err) {
        console.error('[OutputPane] Error in flushBuffer:', err);
      }
    }
  }, [stripEndNoteSentinel]);

  // Schedule a render (with minimal debounce for batching rapid tokens)
  const scheduleRender = useCallback(() => {
    if (renderTimerRef.current !== null) {
      clearTimeout(renderTimerRef.current);
    }
    // Very short debounce (8ms) to batch rapid-fire tokens without noticeable delay
    renderTimerRef.current = window.setTimeout(flushBuffer, 8);
  }, [flushBuffer]);

  useEffect(() => {
    activeRunIdRef.current = runId || null;
    isStreamingRef.current = isStreaming;
    streamVisibilityRef.current = streamVisibility;
  }, [runId, isStreaming, streamVisibility]);

  // Handle streaming start/stop transitions
  useEffect(() => {
    const runChanged = (runId || null) !== lastRunIdRef.current;
    if (isStreaming && (!wasStreamingRef.current || runChanged)) {
      const seededText = stripEndNoteSentinel(initialStreamText || '');
      bufferRef.current = seededText;
      streamCorruptionStoppedRef.current = false;
      if (streamVisibility === 'visible') {
        setHtml('');
      }
      setContentVersion(0);
      if (seededText && streamVisibility === 'visible') {
        flushBuffer();
      }
    } else if (!isStreaming && wasStreamingRef.current) {
      // Streaming just ended - keep the current HTML, it will be replaced by draftContent
      if (renderTimerRef.current !== null) {
        clearTimeout(renderTimerRef.current);
        renderTimerRef.current = null;
      }
    }
    wasStreamingRef.current = isStreaming;
    lastRunIdRef.current = runId || null;
  }, [isStreaming, runId, initialStreamText, flushBuffer, stripEndNoteSentinel]);

  // Keep one stable Tauri subscription; filter by refs to avoid listener churn
  // across queued runs, which can leave stale callback ids briefly in flight.
  useEffect(() => {
    let cancelled = false;

    let unlistenToken: (() => void) | null = null;
    let unlistenDone: (() => void) | null = null;

    // Listen for token events
    listen<{ runId?: string; token?: string }>('llm_token', (event) => {
      if (!isStreamingRef.current) return;
      const currentRunId = activeRunIdRef.current;
      if (!currentRunId) return;
      if (!isMountedRef.current) return; // Safety check
      const payload = event.payload || {};
      if (payload.runId && payload.runId !== currentRunId) return;
      const token = payload.token;
      if (token) {
        if (streamCorruptionStoppedRef.current) return;
        const next = stripEndNoteSentinel(bufferRef.current + token);
        const signals = detectStreamCorruptionSignals(next);
        if (signals.length >= 2) {
          console.warn('[OutputPane] Auto-stopping stream due to corruption signals', {
            runId: currentRunId,
            signals,
            sample: next.slice(0, 180)
          });
          streamCorruptionStoppedRef.current = true;
          bufferRef.current = `${next}\n\n[Generation stopped automatically because output looked corrupted. Try lowering GPU layers in Settings > Troubleshooting.]`;
          window.dispatchEvent(new CustomEvent('llm-corruption-detected', {
            detail: {
              runId: currentRunId,
              signals
            }
          }));
          scheduleRender();
          return;
        }
        bufferRef.current = next;
        if (streamVisibilityRef.current === 'visible') {
          scheduleRender();
        }
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlistenToken = fn;
    }).catch((err) => {
      console.error('[OutputPane] Failed to register token listener:', err);
    });

    // Listen for done event
    listen<{ runId?: string }>('llm_done', (event) => {
      if (!isStreamingRef.current) return;
      const currentRunId = activeRunIdRef.current;
      if (!currentRunId) return;
      if (!isMountedRef.current) return; // Safety check
      const payload = event.payload || {};
      if (payload.runId && payload.runId !== currentRunId) return;
      // Final flush
      if (renderTimerRef.current !== null) {
        clearTimeout(renderTimerRef.current);
      }
      if (streamVisibilityRef.current === 'visible') {
        flushBuffer();
      }
    }).then((fn) => {
      if (cancelled) {
        fn();
        return;
      }
      unlistenDone = fn;
    }).catch((err) => {
      console.error('[OutputPane] Failed to register done listener:', err);
    });

    return () => {
      cancelled = true;
      if (unlistenToken) unlistenToken();
      if (unlistenDone) unlistenDone();
      if (renderTimerRef.current !== null) {
        clearTimeout(renderTimerRef.current);
        renderTimerRef.current = null;
      }
    };
  }, [scheduleRender, flushBuffer, stripEndNoteSentinel]);

  // Trigger a short "settle" transition when requested by the parent.
  useEffect(() => {
    if (settleSignal == null) return;
    setIsSettling(true);
    const id = window.setTimeout(() => setIsSettling(false), 240);
    return () => window.clearTimeout(id);
  }, [settleSignal]);

  // When not streaming, render the draft content
  useEffect(() => {
    if (isStreaming) return;

    // While editing, don't overwrite the DOM from draftContent.
    // This prevents cursor jumps and preserves WYSIWYG edits.
    if (hasGenerated && isEditing) return;

    if (!draftContent) {
      setHtml('');
      return;
    }

    setHtml(renderMarkdown(draftContent));
  }, [isStreaming, draftContent, renderMarkdown, hasGenerated, isEditing]);

  const handleInput = useCallback(() => {
    if (contentRef.current && onContentChange) {
      onContentChange(contentRef.current.innerHTML);
    }
  }, [onContentChange]);

  const handleBlur = async () => {
    setIsEditing(false);
    const htmlCurrent = contentRef.current?.innerHTML || '';
    const current = await htmlToMarkdown(htmlCurrent);
    onContentBlur?.(current);
  };

  const handleKeyDown = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (!isEditable) return;
    const key = (e.key || '').toLowerCase();
    if (!(e.ctrlKey || e.metaKey)) return;

    if (key === 'z' && !e.shiftKey) {
      if (onUndoShortcut) {
        e.preventDefault();
        e.stopPropagation();
        onUndoShortcut();
      }
      return;
    }

    if (key === 'y' || (key === 'z' && e.shiftKey)) {
      if (onRedoShortcut) {
        e.preventDefault();
        e.stopPropagation();
        onRedoShortcut();
      }
    }
  };

  const isEditable = !isStreaming && hasGenerated;

  const handleCopy = useCallback((e: React.ClipboardEvent) => {
    try {
      const selection = window.getSelection();
      let contentToCopy = '';
      let htmlToCopy = '';

      if (selection && selection.rangeCount > 0 && !selection.isCollapsed) {
        contentToCopy = selection.toString();
        const range = selection.getRangeAt(0);
        const wrapper = document.createElement('div');
        wrapper.appendChild(range.cloneContents());
        htmlToCopy = sanitizeRichHtml(wrapper.innerHTML);
      } else if (contentRef.current) {
        contentToCopy = contentRef.current.innerText || contentRef.current.textContent || '';
        htmlToCopy = sanitizeRichHtml(contentRef.current.innerHTML || '');
      }

      if (!contentToCopy) return;

      const nativeEvent = e.nativeEvent as ClipboardEvent;
      void clipboardGuardService.handleCopyEvent(nativeEvent, contentToCopy, {
        source: 'clinical-output',
        templateKey
      }, htmlToCopy);
      e.preventDefault();
    } catch (error) {
      console.error('[OutputPane] Error in handleCopy:', error);
    }
  }, [templateKey]);

  const handlePaste = useCallback(async (e: React.ClipboardEvent<HTMLDivElement>) => {
    if (!isEditable || !contentRef.current) return;
    e.preventDefault();
    void clipboardGuardService.handlePasteEvent({
      source: 'clinical-output',
      templateKey
    });

    try {
      const { html } = await getSanitizedClipboardPayload(e.clipboardData);
      if (!html) return;
      insertHtmlAtSelection(contentRef.current, html);
      if (onContentChange) {
        onContentChange(contentRef.current.innerHTML);
      }
    } catch (error) {
      console.error('[OutputPane] Error handling paste:', error);
    }
  }, [isEditable, onContentChange, templateKey]);
  const safeLockedStatusText = isStreaming
    ? ((typeof lockedStatusText === 'string' && lockedStatusText.trim().length > 0)
      ? lockedStatusText
      : 'Prepping model/context...')
    : undefined;
  const safeLockedStatusSubtitle = isStreaming
    ? ((typeof lockedStatusSubtitle === 'string' && lockedStatusSubtitle.trim().length > 0)
      ? lockedStatusSubtitle
      : undefined)
    : undefined;
  const hasVisibleStreamText = bufferRef.current.trim().length > 0;
  const showInlineStatus = (
    isStreaming &&
    (
      streamStyle === 'locked' ||
      (streamVisibility === 'visible' && !hasVisibleStreamText)
    )
  );
  const inlineStatusVariant = hasVisibleStreamText ? 'floating' : 'empty';

  return (
    <div className="output-pane-shell">
      <div
        ref={contentRef}
        className={`output-pane output-textarea ${className} ${isStreaming ? (streamStyle === 'locked' ? 'locked' : 'streaming') : ''} ${isEditable ? 'editable' : ''} ${isSettling ? 'settling' : ''}`}
        style={{
          fontSize: typeof fontSizePx === 'number' ? `${fontSizePx}px` : undefined,
          lineHeight: typeof lineHeight === 'number' ? String(lineHeight) : undefined
        }}
        contentEditable={isEditable}
        suppressContentEditableWarning
        onInput={handleInput}
        onKeyDown={handleKeyDown}
        onFocus={() => {
          if (isEditable) setIsEditing(true);
        }}
        onBlur={handleBlur}
        onCopy={handleCopy}
        onCut={handleCopy}
        onPaste={handlePaste}
        aria-label={isStreaming ? 'Generating content...' : 'Generated content editor'}
        data-onboarding-target="output-pane"
        data-help="Review and edit generated output directly."
        data-content-version={contentVersion}
        dangerouslySetInnerHTML={{ __html: html }}
      />
      {showInlineStatus && (
        <div
          className={`output-pane__waiting output-pane__waiting--${inlineStatusVariant}`}
          role="status"
          aria-live="polite"
        >
          <div className="output-pane__waiting-badge">
            <span className="output-pane__waiting-spinner" aria-hidden="true" />
            <div className="output-pane__waiting-copy">
              <span className="output-pane__waiting-text">
                {safeLockedStatusText || 'Preparing draft...'}
              </span>
              {safeLockedStatusSubtitle && (
                <span className="output-pane__waiting-subtitle">
                  {safeLockedStatusSubtitle}
                </span>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

OutputPane.displayName = 'OutputPane';

export default OutputPane;
