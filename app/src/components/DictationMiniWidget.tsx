import React, { useState, useEffect, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { dictationStore } from '../stores/dictationStore';
import { settingsStore } from '../stores/settingsStore';
import { useSessionStore } from '../stores/sessionStore';
import { useNotesStore } from '../stores/notesStore';
import { useModal } from './ModalProvider';
import { DictationModal } from '../modals/DictationModal';
import { useToast } from '../contexts/ToastContext';
import { Icon } from './Icon';
import { licenseStore } from '../stores/licenseStore';
import { ConfirmModal } from '../modals/ConfirmModal';
import './DictationMiniWidget.css';

interface DictationMiniWidgetProps {
  isMinimized?: boolean;
  onExpand: () => void;
  onClose: () => void;
  onMinimize: () => void;
}

export const DictationMiniWidget = observer(({ isMinimized = false, onExpand, onClose, onMinimize }: DictationMiniWidgetProps) => {
  const AUTO_MINIMIZE_MS = 300;
  const CLOSE_ANIMATION_MS = 220;
  const [isDragging, setIsDragging] = useState(false);
  const [position, setPosition] = useState({ x: 20, y: 20 });
  const [dragStart, setDragStart] = useState({ x: 0, y: 0 });
  const [isInSection, setIsInSection] = useState(false);
  const [sectionName, setSectionName] = useState('');
  const [isPushToTalkActive, setIsPushToTalkActive] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');
  const [showModelSetupConfirm, setShowModelSetupConfirm] = useState(false);
  const [showSessionModelSetupConfirm, setShowSessionModelSetupConfirm] = useState(false);
  const [showSessionConsentConfirm, setShowSessionConsentConfirm] = useState(false);
  const [previousSectionName, setPreviousSectionName] = useState('');
  const [isObscuredByModal, setIsObscuredByModal] = useState(false);
  const [showSessionRecord, setShowSessionRecord] = useState(true);
  const [isAutoMinimizing, setIsAutoMinimizing] = useState(false);
  const [isClosing, setIsClosing] = useState(false);
  const [isEntering, setIsEntering] = useState(true);
  const widgetRef = useRef<HTMLDivElement | null>(null);
  const controlsRef = useRef<HTMLDivElement | null>(null);
  const micBtnRef = useRef<HTMLButtonElement | null>(null);
  const lastFocusedEditableRef = useRef<HTMLElement | null>(null);
  const lastInsertedPartialRef = useRef<string>(''); // Track last inserted partial to prevent duplicates
  const lastHandledFinalRef = useRef<string>('');
  const wasRecordingRef = useRef<boolean>(false);

  const modal = useModal();
  const { showToast } = useToast();
  const settings = settingsStore.getUnifiedSettings();
  // Live dictation must be explicitly user-initiated via mic button clicks.
  // Disable keyboard push-to-talk auto-start to prevent accidental activation while typing.
  const shortcutEnabled = false;
  const shortcutKey = settings.dictationPttKey || 'Space';
  const canUseSessionRecording = licenseStore.canUseFeature('session_recording');
  const showSessionRecordSetting =
    (canUseSessionRecording || dictationStore.state.isSessionRecording) &&
    settings.dictationShowSessionRecord !== false;
  const sessionStore = useSessionStore();
  const notesStore = useNotesStore();
  const activeNoteId = sessionStore.activeNoteId;
  const MICROPHONE_SETTINGS_MESSAGE = 'Microphone not available - check your settings.';

  const storedUnifiedValueToPlainText = (input: string): string => {
    const raw = String(input || '');
    if (!raw) return '';
    if (!raw.includes('<')) return raw.replace(/\u00a0/g, ' ');

    try {
      const parser = new DOMParser();
      const doc = parser.parseFromString(raw, 'text/html');
      const text = (doc.body.textContent || '')
        .replace(/\u00a0/g, ' ')
        .replace(/\r\n/g, '\n')
        .replace(/\r/g, '\n')
        .replace(/\n{3,}/g, '\n\n')
        .trim();
      return text;
    } catch {
      return raw
        .replace(/<br\s*\/?>/gi, '\n')
        .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
        .replace(/<li[^>]*>/gi, '\n')
        .replace(/<[^>]*>/g, '')
        .replace(/&nbsp;/gi, ' ')
        .trim();
    }
  };

  const appendToClinicalInput = (incomingText: string): boolean => {
    const target = dictationStore.liveNoteId;
    if (!target || !notesStore.notes.some(note => note.id === target)) return false;
    const addition = (incomingText || '').trim();
    if (!addition) return false;

    const current = storedUnifiedValueToPlainText(notesStore.getTemplateInput(target, '_unified') || '');
    const prevEnd = current.length ? current[current.length - 1] : '';
    const nextStart = addition[0] || '';
    const needSpace =
      current.length > 0 &&
      !/\s/.test(prevEnd) &&
      !/[,.;:!?)]/.test(nextStart) &&
      !/[(/]/.test(prevEnd);

    const merged = `${current}${needSpace ? ' ' : ''}${addition}`;
    notesStore.setTemplateInput(target, '_unified', merged);
    return true;
  };

  // Get a human-friendly section name for where the caret currently is
  const getActiveSectionName = (): string => {
    // Prefer selection anchor (caret) context, then activeElement
    const sel = window.getSelection();
    const anchorNode = sel && sel.anchorNode ? sel.anchorNode : null;
    const fromSelectionEl = anchorNode ? (anchorNode.nodeType === Node.ELEMENT_NODE ? (anchorNode as Element) : (anchorNode.parentElement as Element | null)) : null;
    const activeEl = fromSelectionEl || (document.activeElement as Element | null);
    if (!activeEl) return 'Text Section';

    // Find the nearest section container
    const section = activeEl.closest('[data-section-name], [data-editor-section], .editor-section, .note-section, .section, [class*="section"]');

    // If the caret is in a title input/contenteditable, use its value/text
    const titleInput = section?.querySelector?.('input[placeholder], input[name], textarea[placeholder]') as HTMLInputElement | HTMLTextAreaElement | null;
    const titleEditable = section?.querySelector?.('[data-section-title], .section-title, header [contenteditable="true"], .title[contenteditable="true"]') as HTMLElement | null;

    const candidates: Array<string | undefined | null> = [
      // Explicit attributes
      section?.getAttribute?.('data-section-name'),
      section?.getAttribute?.('data-editor-section'),
      // Title elements inside the section
      titleEditable?.textContent?.trim(),
      // Label-like elements
      (section as HTMLElement | null)?.querySelector?.('[data-section-title]')?.textContent?.trim(),
      (section as HTMLElement | null)?.querySelector?.('.section-title')?.textContent?.trim(),
      (section as HTMLElement | null)?.querySelector?.('h1, h2, h3, h4, h5, h6')?.textContent?.trim(),
      // Inputs' value or placeholder if the name is typed into an input
      (titleInput && 'value' in titleInput ? (titleInput as HTMLInputElement).value?.trim() : undefined),
      titleInput?.getAttribute('placeholder')?.trim(),
    ];

    const name = (candidates.find(v => v && v.length) || 'Text Section') as string;
    // Avoid generic tag names
    if (name.toLowerCase() === 'input' || name.toLowerCase() === 'textarea') return 'Text Section';
    return name;
  };


  // Clear entering state after open animation completes
  useEffect(() => {
    const t = window.setTimeout(() => setIsEntering(false), 280);
    return () => window.clearTimeout(t);
  }, []);

  // Check model status on mount
  useEffect(() => {
    dictationStore.checkModelStatus();
  }, []);

  // Check if cursor is in a text input section
  useEffect(() => {
    let focusCheckTimeout: number;

    const checkFocus = () => {
      // Clear any pending timeout
      if (focusCheckTimeout) {
        clearTimeout(focusCheckTimeout);
      }

      // Debounce focus checking to prevent rapid state changes
      focusCheckTimeout = setTimeout(() => {
        const activeElement = document.activeElement;

        // Skip focus check if clicking on dictation-related elements
        if (activeElement && (
          activeElement.closest('.dictation-mini-widget') ||
          activeElement.closest('.dictation-nav-button') ||
          activeElement.closest('[class*="dictation"]')
        )) {
          // Skip focus check for dictation UI elements
          return;
        }

        // Enhanced detection for editor text areas and sections
        const isTextInput = activeElement && (
          activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          (activeElement as HTMLElement).contentEditable === 'true' ||
          activeElement.getAttribute('role') === 'textbox' ||
          // Editor-specific selectors
          activeElement.closest('.editor-content') ||
          activeElement.closest('[data-editor-section]') ||
          activeElement.closest('.note-section') ||
          activeElement.closest('.text-editor') ||
          // Check if element is inside a contenteditable container
          activeElement.closest('[contenteditable="true"]')
        );

        // Section detection working properly

        const wasInSection = isInSection;
        const newIsInSection = !!isTextInput;

        setIsInSection(newIsInSection);

        if (newIsInSection) {
          // Resolve from caret/selection context, fall back to section container
          const newSectionName = getActiveSectionName();

          // Section detection debug removed

          // Check if section changed during dictation.
          // Do not auto-stop when app/window focus is lost.
          const appHasFocus = document.hasFocus() && document.visibilityState === 'visible';
          if (
            appHasFocus &&
            wasInSection &&
            dictationStore.state.isRecording &&
            previousSectionName &&
            previousSectionName !== newSectionName
          ) {
            console.info('[LiveSTT] Auto-stop: section changed while focused', {
              previousSectionName,
              newSectionName,
            });
            dictationStore.stopRecording();
            setIsPushToTalkActive(false);
            setErrorMessage('Section changed - click mic again to continue.');
            setTimeout(() => setErrorMessage(''), 3000);
          }

          setPreviousSectionName(newSectionName);
          setSectionName(newSectionName);
        } else {
          setSectionName('');
          setPreviousSectionName('');
        }
      }, 50); // 50ms debounce
    };

    // Check on mount and when focus changes
    checkFocus();
    document.addEventListener('focusin', checkFocus);
    document.addEventListener('focusout', checkFocus);

    // Also listen for click events to catch programmatic focus changes
    document.addEventListener('click', checkFocus);

    // Listen for editor-specific events
    document.addEventListener('selectionchange', checkFocus);

    // Use MutationObserver to detect dynamic content changes
    const observer = new MutationObserver(() => {
      // Debounce the check to avoid excessive calls
      setTimeout(checkFocus, 100);
    });

    observer.observe(document.body, {
      childList: true,
      subtree: true,
      attributes: true,
      attributeFilter: ['contenteditable', 'data-section-name', 'data-editor-section']
    });

    return () => {
      document.removeEventListener('focusin', checkFocus);
      document.removeEventListener('focusout', checkFocus);
      document.removeEventListener('click', checkFocus);
      document.removeEventListener('selectionchange', checkFocus);
      observer.disconnect();
      if (focusCheckTimeout) {
        clearTimeout(focusCheckTimeout);
      }
    };
  }, []);

  // Layout computation hook (quiet)
  useEffect(() => {
    const logComputed = () => {
      const widget = widgetRef.current;
      const controls = controlsRef.current;
      const mic = micBtnRef.current;
      if (!widget || !controls || !mic) return;

      const cw = getComputedStyle(widget);
      const cc = getComputedStyle(controls);
      const cm = getComputedStyle(mic);
      const wr = widget.getBoundingClientRect();
      const cr = controls.getBoundingClientRect();
      const mr = mic.getBoundingClientRect();
      // Suppressed noisy layout debug
    };
    // log on mount and after next layout
    logComputed();
    const id = requestAnimationFrame(logComputed);
    return () => cancelAnimationFrame(id);
  }, []);

  // Detect other modals and obscure this widget behind them
  useEffect(() => {
    const checkModalPresence = () => {
      // Look for any app modal overlay element
      const hasModal = !!document.querySelector('.modal-overlay');
      setIsObscuredByModal(hasModal);
    };

    checkModalPresence();
    const observer = new MutationObserver(() => {
      // Debounce slightly
      setTimeout(checkModalPresence, 0);
    });
    observer.observe(document.body, { childList: true, subtree: true });
    window.addEventListener('focus', checkModalPresence, true);
    window.addEventListener('blur', checkModalPresence, true);
    return () => {
      observer.disconnect();
      window.removeEventListener('focus', checkModalPresence, true);
      window.removeEventListener('blur', checkModalPresence, true);
    };
  }, []);

  // Timer now managed by dictationStore - no local timer needed

  const formatTime = (seconds: number) => {
    const mins = Math.floor(seconds / 60);
    const secs = seconds % 60;
    return `${mins.toString().padStart(2, '0')}:${secs.toString().padStart(2, '0')}`;
  };

  const handleMouseDown = (e: React.MouseEvent) => {
    // Only start dragging if clicking on the header area or empty space
    const target = e.target as HTMLElement;
    if (target.classList.contains('widget-header') || target.classList.contains('dictation-mini-widget')) {
      e.preventDefault();
      setIsDragging(true);
      setDragStart({
        x: e.clientX - position.x,
        y: e.clientY - position.y
      });
    }
  };

  const handleMouseMove = (e: MouseEvent) => {
    if (isDragging) {
      setPosition({
        x: e.clientX - dragStart.x,
        y: e.clientY - dragStart.y
      });
    }
  };

  const handleMouseUp = () => {
    setIsDragging(false);
    // Smart positioning - snap to edges
    const snapThreshold = 50;
    const windowWidth = window.innerWidth;
    const windowHeight = window.innerHeight;
    const widgetWidth = widgetRef.current?.offsetWidth ?? 388;
    const widgetHeight = widgetRef.current?.offsetHeight ?? 220;

    let newX = position.x;
    let newY = position.y;

    // Snap to left edge
    if (position.x < snapThreshold) {
      newX = 20;
    }
    // Snap to right edge
    else if (position.x > windowWidth - widgetWidth - snapThreshold) {
      newX = windowWidth - widgetWidth - 20;
    }

    // Snap to top edge
    if (position.y < snapThreshold) {
      newY = 20;
    }
    // Snap to bottom edge
    else if (position.y > windowHeight - widgetHeight - snapThreshold) {
      newY = windowHeight - widgetHeight - 20;
    }

    // Update position if it changed
    if (newX !== position.x || newY !== position.y) {
      setPosition({ x: newX, y: newY });
    }
  };

  useEffect(() => {
    if (isDragging) {
      document.addEventListener('mousemove', handleMouseMove);
      document.addEventListener('mouseup', handleMouseUp);
      return () => {
        document.removeEventListener('mousemove', handleMouseMove);
        document.removeEventListener('mouseup', handleMouseUp);
      };
    }
  }, [isDragging, dragStart]);

  const isEditableTarget = (el: HTMLElement | null): boolean => {
    if (!el) return false;
    return (
      el.tagName === 'INPUT' ||
      el.tagName === 'TEXTAREA' ||
      el.contentEditable === 'true' ||
      el.getAttribute('role') === 'textbox'
    );
  };

  const moveCaretToEnd = (el: HTMLElement) => {
    if (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA') {
      const input = el as HTMLInputElement | HTMLTextAreaElement;
      const end = input.value.length;
      input.focus();
      input.setSelectionRange(end, end);
      return;
    }

    if (el.contentEditable === 'true') {
      el.focus();
      const selection = window.getSelection();
      if (!selection) return;
      const range = document.createRange();
      range.selectNodeContents(el);
      range.collapse(false);
      selection.removeAllRanges();
      selection.addRange(range);
    }
  };

  const findClinicalInputTarget = (): HTMLElement | null => {
    const selectors = [
      '.file-drawer-input .file-drawer-richtext[contenteditable="true"]',
      '.file-drawer-input textarea.file-drawer-textarea:not([disabled])',
      '.file-drawer-input [contenteditable="true"]',
      '.file-drawer-input textarea:not([disabled])'
    ];
    for (const selector of selectors) {
      const node = document.querySelector(selector) as HTMLElement | null;
      if (node) return node;
    }
    return null;
  };

  const ensureDictationTarget = async (): Promise<HTMLElement | null> => {
    const active = document.activeElement as HTMLElement | null;
    if (isEditableTarget(active)) {
      lastFocusedEditableRef.current = active;
      return active;
    }

    let target = findClinicalInputTarget();
    if (!target) {
      const header = document.querySelector('.file-drawer-input .file-drawer-header') as HTMLElement | null;
      if (header) {
        header.click();
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
        await new Promise<void>((resolve) => requestAnimationFrame(() => resolve()));
      }
      target = findClinicalInputTarget();
    }

    if (target) {
      moveCaretToEnd(target);
      lastFocusedEditableRef.current = target;
      setIsInSection(true);
      setSectionName('Clinical Content');
      setPreviousSectionName('Clinical Content');
      return target;
    }

    return null;
  };

  const handleMicToggle = async () => {
    // Clear any existing error messages
    setErrorMessage('');

    if (dictationStore.state.isRecording) {
      await dictationStore.stopRecording();
      setIsPushToTalkActive(false);
      return;
    }

    const liveModelReady = !!dictationStore.state.modelStatus.live_stt;
    if (!liveModelReady) {
      setShowModelSetupConfirm(true);
      return;
    }

    try {
      const target = await ensureDictationTarget();
      if (!target) {
        setErrorMessage('Open Clinical Content to start dictation.');
        setTimeout(() => setErrorMessage(''), 3000);
        return;
      }
      await dictationStore.startRecording();
      console.log('[LiveSTT] Recording started from widget', {
        liveMode: (dictationStore.settings as any)?.liveMode,
        backendOnline: dictationStore.state.backendOnline,
        liveModelReady: !!dictationStore.state.modelStatus.live_stt,
      });
      setIsAutoMinimizing(true);
      window.setTimeout(() => {
        onMinimize();
        setIsAutoMinimizing(false);
      }, AUTO_MINIMIZE_MS);
      if (lastFocusedEditableRef.current && document.activeElement !== lastFocusedEditableRef.current) {
        try { moveCaretToEnd(lastFocusedEditableRef.current); } catch { }
      }
    } catch (error) {
      console.error('DictationMiniWidget: Failed to start recording', error);
      const detail = error instanceof Error ? error.message : String(error || '');
      if (detail.toLowerCase().includes('live dictation model unavailable')) {
        setShowModelSetupConfirm(true);
      } else {
        setErrorMessage(MICROPHONE_SETTINGS_MESSAGE);
      }
      setTimeout(() => setErrorMessage(''), 5000);
    }
  };

  const handleSessionRecordToggle = async () => {
    setErrorMessage('');
    if (dictationStore.state.isSessionStopping) {
      return;
    }
    if (!canUseSessionRecording && !dictationStore.state.isSessionRecording) {
      setErrorMessage('Session recording is unavailable in the current test plan override.');
      setTimeout(() => setErrorMessage(''), 4000);
      return;
    }

    if (dictationStore.state.isSessionRecording) {
      if (dictationStore.state.isSessionPaused) {
        // Resume recording
        try {
          await dictationStore.resumeSessionRecording();
        } catch (error) {
          console.error('DictationMiniWidget: Failed to resume session recording', error);
          setErrorMessage('Failed to resume session recording.');
          setTimeout(() => setErrorMessage(''), 5000);
        }
      } else {
        // Pause recording
        try {
          await dictationStore.pauseSessionRecording();
        } catch (error) {
          console.error('DictationMiniWidget: Failed to pause session recording', error);
          setErrorMessage('Failed to pause session recording.');
          setTimeout(() => setErrorMessage(''), 5000);
        }
      }
    } else {
      // Start recording
      const hasSessionModel = !!(
        dictationStore.state.modelStatus?.session_stt ||
        dictationStore.state.modelStatus?.faster_whisper
      );
      if (!hasSessionModel) {
        setShowSessionModelSetupConfirm(true);
        return;
      }
      setShowSessionConsentConfirm(true);
    }
  };

  const beginSessionRecording = async (withConsentAcknowledged = false) => {
    try {
      await dictationStore.startSessionRecording();
      dictationStore.setSessionConsentAcknowledged(withConsentAcknowledged);
      setIsAutoMinimizing(true);
      window.setTimeout(() => {
        onMinimize();
        setIsAutoMinimizing(false);
      }, AUTO_MINIMIZE_MS);
    } catch (error) {
      console.error('DictationMiniWidget: Failed to start session recording', error);
      dictationStore.setSessionConsentAcknowledged(false);
      setErrorMessage('Failed to start session recording.');
      setTimeout(() => setErrorMessage(''), 5000);
    }
  };

  const handleSessionStop = async () => {
    setErrorMessage('');
    if (dictationStore.state.isSessionStopping) {
      return;
    }
    if (!canUseSessionRecording && !dictationStore.state.isSessionRecording) {
      setErrorMessage('Session recording is unavailable in the current test plan override.');
      setTimeout(() => setErrorMessage(''), 4000);
      return;
    }

    try {
      await dictationStore.stopSessionRecording();
      dictationStore.setSessionConsentAcknowledged(false);
      showToast('Session transcript ready — view in Attachments', 'success');
    } catch (error) {
      console.error('DictationMiniWidget: Failed to stop session recording', error);
      setErrorMessage('Failed to stop session recording.');
      setTimeout(() => setErrorMessage(''), 5000);
    }
  };

  useEffect(() => {
    const isRecording = dictationStore.state.isRecording;
    if (isRecording && !wasRecordingRef.current) {
      // New recording session: reset insertion guards.
      lastInsertedPartialRef.current = '';
      lastHandledFinalRef.current = '';
    }
    if (!isRecording && wasRecordingRef.current) {
      // Session ended: clear partial guard so next session starts cleanly.
      lastInsertedPartialRef.current = '';
    }
    wasRecordingRef.current = isRecording;
  }, [dictationStore.state.isRecording]);

  // Handle live text insertion for continuous dictation
  useEffect(() => {
    const handleLiveDictation = () => {
      const liveMode = (dictationStore.settings as any)?.liveMode;
      if (liveMode !== 'delta') {
        return;
      }
      const newPartial = dictationStore.state.partialTranscript;
      const prevPartial = lastInsertedPartialRef.current;

      // Skip if the partial hasn't changed (prevents duplicate insertions)
      if (newPartial === prevPartial) {
        return;
      }

      if (newPartial && activeNoteId && dictationStore.state.isRecording) {
        // Only insert on word boundary or when suffix contains a space (reduces mid-word jitter)
        const endsWithBoundary = /[\s\.,!?;:]$/.test(newPartial);

        // Compute delta suffix: only insert the new portion
        let suffix = newPartial;
        if (newPartial.startsWith(prevPartial)) {
          suffix = newPartial.slice(prevPartial.length);
        } else {
          // Fallback: compute longest common prefix to avoid duplication
          const maxLen = Math.min(newPartial.length, prevPartial.length);
          let i = 0;
          while (i < maxLen && newPartial.charCodeAt(i) === prevPartial.charCodeAt(i)) i++;
          suffix = newPartial.slice(i);
        }

        if (!suffix || !suffix.trim()) {
          // Nothing new to insert
          return;
        }

        const suffixHasSpace = /\s/.test(suffix);
        if (!endsWithBoundary && !suffixHasSpace) {
          // Wait until we have a word boundary to insert (avoids partial mid-word inserts)
          return;
        }

        if (appendToClinicalInput(suffix)) {
          dictationStore.markTextAsInserted(suffix);
        }

        // Update the ref to track this insertion
        lastInsertedPartialRef.current = newPartial;
      }
    };

    // Listen for partial transcript updates (live dictation)
    if (dictationStore.state.partialTranscript) {
      handleLiveDictation();
    }
  }, [dictationStore.state.partialTranscript, activeNoteId, isInSection]);

  // Handle current transcript insertion (for final text)
  useEffect(() => {
    const handleCurrentTranscript = () => {
      const currentFinal = dictationStore.state.currentTranscript || '';
      if (!currentFinal.trim()) return;
      if (currentFinal === lastHandledFinalRef.current) {
        return;
      }

      // In delta mode, if we've been live inserting deltas already, skip re-inserting the entire final
      // to avoid duplicating what is already present. The text is already in the editor.
      const liveMode = (dictationStore.settings as any)?.liveMode;
      if (liveMode === 'final_only') {
        // Final-only insertion is now committed centrally in dictationStore.
        lastHandledFinalRef.current = currentFinal;
        return;
      }
      if (liveMode === 'delta' && lastInsertedPartialRef.current) {
        lastInsertedPartialRef.current = '';
        lastHandledFinalRef.current = currentFinal;
        return;
      }

      // Reset the ref for next segment
      lastInsertedPartialRef.current = '';

      const toComparable = (value: string): string =>
        value.toLowerCase().replace(/[^a-z0-9]+/g, '');

      const computeFinalDelta = (previous: string, current: string): string => {
        const prev = previous || '';
        const curr = current || '';
        if (!prev) return curr;
        if (curr === prev) return '';
        if (curr.startsWith(prev)) return curr.slice(prev.length).replace(/^\s+/, '');
        const max = Math.min(180, prev.length, curr.length);
        let cut = 0;
        for (let k = max; k >= 6; k--) {
          const left = toComparable(prev.slice(-k));
          const right = toComparable(curr.slice(0, k));
          if (left && right && left === right) {
            cut = k;
            break;
          }
        }
        return cut > 0 ? curr.slice(cut).replace(/^\s+/, '') : curr;
      };

      if (dictationStore.state.currentTranscript && activeNoteId) {
        const textToInsert = computeFinalDelta(lastHandledFinalRef.current, dictationStore.state.currentTranscript);
        if (!textToInsert.trim()) {
          lastHandledFinalRef.current = currentFinal;
          return;
        }

        if (appendToClinicalInput(textToInsert)) {
          dictationStore.markTextAsInserted(textToInsert);
        }
        lastHandledFinalRef.current = currentFinal;
      }
    };

    if (dictationStore.state.currentTranscript) {
      handleCurrentTranscript();
    }
  }, [dictationStore.state.currentTranscript, activeNoteId]);

  // Push-to-Talk keyboard handling
  // Only work if dictation is enabled (mini widget is visible) AND push-to-talk is enabled
  useEffect(() => {
    if (!shortcutEnabled) return;

    const getKeyCombo = (key: string) => {
      // Handle single keys only
      let keyCode = key;
      let keyValue = key;

      if (key === 'Space') {
        keyCode = 'Space';
        keyValue = ' ';
      } else if (key === 'Tab') {
        keyCode = 'Tab';
        keyValue = 'Tab';
      } else if (key === 'Enter') {
        keyCode = 'Enter';
        keyValue = 'Enter';
      } else if (key.startsWith('F') && /^F\d+$/.test(key)) {
        keyCode = key; // F1, F2, etc.
        keyValue = key;
      } else if (key.length === 1 && /^[A-Z]$/.test(key)) {
        keyCode = `Key${key}`; // A -> KeyA, B -> KeyB, etc.
        keyValue = key.toLowerCase();
      } else if (key.length === 1 && /^[0-9]$/.test(key)) {
        keyCode = `Digit${key}`; // 1 -> Digit1, 2 -> Digit2, etc.
        keyValue = key;
      }

      return {
        ctrlKey: false,
        altKey: false,
        shiftKey: false,
        metaKey: false,
        key: keyValue,
        code: keyCode
      };
    };

    const keyCombo = getKeyCombo(shortcutKey);

    const handleKeyDown = async (e: KeyboardEvent) => {
      // Only match if no modifier keys are pressed and the key matches
      const matches =
        !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey &&
        (keyCombo.key === e.key || keyCombo.code === e.code);

      if (matches && !isPushToTalkActive && !dictationStore.state.isRecording) {
        e.preventDefault();

        // Check focus state directly instead of relying on React state
        const activeElement = document.activeElement;
        const isCurrentlyInSection = activeElement && (
          activeElement.tagName === 'INPUT' ||
          activeElement.tagName === 'TEXTAREA' ||
          (activeElement as HTMLElement).contentEditable === 'true' ||
          activeElement.getAttribute('role') === 'textbox' ||
          activeElement.closest('.editor-content') ||
          activeElement.closest('[data-editor-section]') ||
          activeElement.closest('.note-section') ||
          activeElement.closest('.text-editor') ||
          activeElement.closest('[contenteditable="true"]')
        );
        try {
          const liveModelReady = !!dictationStore.state.modelStatus.live_stt;
          if (!liveModelReady) {
            setShowModelSetupConfirm(true);
            return;
          }
          if (!isCurrentlyInSection) {
            const target = await ensureDictationTarget();
            if (!target) {
              setErrorMessage('Open Clinical Content to start dictation.');
              setTimeout(() => setErrorMessage(''), 3000);
              return;
            }
          }
          setIsPushToTalkActive(true);
          await dictationStore.startRecording();
        } catch (error) {
          console.error('DictationMiniWidget: Push-to-talk failed to start', error);
          const detail = error instanceof Error ? error.message : String(error || '');
          if (detail.toLowerCase().includes('live dictation model unavailable')) {
            setShowModelSetupConfirm(true);
          } else {
            setErrorMessage(MICROPHONE_SETTINGS_MESSAGE);
          }
          setTimeout(() => setErrorMessage(''), 5000);
          setIsPushToTalkActive(false);
        }
      }
    };

    const handleKeyUp = async (e: KeyboardEvent) => {
      // Only match if no modifier keys are pressed and the key matches
      const matches =
        !e.ctrlKey && !e.altKey && !e.shiftKey && !e.metaKey &&
        (keyCombo.key === e.key || keyCombo.code === e.code);

      if (matches && isPushToTalkActive && dictationStore.state.isRecording) {
        e.preventDefault();
        setIsPushToTalkActive(false);
        await dictationStore.stopRecording();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    document.addEventListener('keyup', handleKeyUp);

    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.removeEventListener('keyup', handleKeyUp);
    };
  }, [shortcutEnabled, shortcutKey, isPushToTalkActive]);

  const handleExpand = () => {
    // Pause dictation when opening settings
    if (dictationStore.state.isRecording) {
      dictationStore.stopRecording();
    }

    // Reset push-to-talk state
    setIsPushToTalkActive(false);

    // Hand off to parent (opens Settings Modal)
    onExpand();
  };

  const isMicSetupStatus = errorMessage.trim().toLowerCase() === MICROPHONE_SETTINGS_MESSAGE.toLowerCase();

  const handleOpenDictationSettings = () => {
    setErrorMessage('');
    onExpand();
  };

  const handleDisable = async () => {
    // Stop any active recording
    if (dictationStore.state.isRecording) {
      dictationStore.stopRecording();
    }

    // Reset push-to-talk state
    setIsPushToTalkActive(false);

    // Play brief close animation before unmounting
    setIsEntering(false);
    setIsClosing(true);
    window.setTimeout(() => {
      onClose();
      setIsClosing(false);
      void (async () => {
        const { miniWidgetStore } = await import('../stores/miniWidgetStore');
        miniWidgetStore.hideMiniWidget();
      })();
    }, CLOSE_ANIMATION_MS);
  };

  const getStatusText = () => {
    if (errorMessage) {
      return errorMessage;
    }

    const warming = dictationStore.state.sttWarming || (dictationStore.state as any).modelStatusLoading;
    const ms = dictationStore.state.modelStatus;
    const anyModelAvailable = !!(ms && (ms.live_stt || ms.session_stt || ms.faster_whisper));
    const error = dictationStore.state.sttError;
    const backendOnline = dictationStore.state.backendOnline;
    const liveAvailable = !!(ms && ms.live_stt);
    const sessionAvailable = !!(ms && (ms.session_stt || ms.faster_whisper));
    const fullyUnavailable = !liveAvailable && !sessionAvailable;

    if (!backendOnline) {
      return 'Backend offline - check connection';
    }
    if (warming) {
      return 'Checking dictation status...';
    }
    if (error && dictationStore.state.isRecording) {
      return error;
    }
    if (error && fullyUnavailable) {
      return `Dictation error: ${error}`;
    }
    if (!anyModelAvailable) {
      return 'No dictation STT models detected. Draft model loading is separate from dictation.';
    }
    if (!liveAvailable && sessionAvailable) {
      return 'Session recording is available; live dictation model is not detected.';
    }

    if (!isInSection) {
      return 'Ready. Click mic to dictate into Clinical Content, or use Session Recording for full-visit transcript capture.';
    }
    if (dictationStore.state.isRecording) {
      return `Listening - ${sectionName}`;
    }
    return `Ready to dictate into ${sectionName}.`;
  };

  const getShortcutHint = () => {
    if (!shortcutEnabled) return null;
    return `Hold ${shortcutKey} to talk`;
  };

  // Add/remove mic badge in active section
  useEffect(() => {
    const addMicBadge = () => {
      if (isInSection && sectionName) {
        const activeElement = document.activeElement;
        if (activeElement) {
          const section = activeElement.closest('[data-section-name]') ||
            activeElement.closest('[data-editor-section]') ||
            activeElement.closest('.section') ||
            activeElement.closest('.note-section') ||
            activeElement.closest('[class*="section"]') ||
            activeElement.closest('.editor-section');

          if (section && !section.querySelector('.dictation-mic-badge')) {
            const badge = document.createElement('div');
            badge.className = 'dictation-mic-badge';
            badge.innerHTML = `
              <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z"/>
                <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z"/>
              </svg>
            `;
            (section as HTMLElement).style.position = 'relative';
            section.appendChild(badge);
          }
        }
      }
    };

    const removeMicBadge = () => {
      const existingBadges = document.querySelectorAll('.dictation-mic-badge');
      existingBadges.forEach(badge => badge.remove());
    };

    if (isInSection && sectionName) {
      addMicBadge();
    } else {
      removeMicBadge();
    }

    return () => {
      removeMicBadge();
    };
  }, [isInSection, sectionName]);

  const getTooltipText = () => {
    if (dictationStore.state.isRecording) return 'Click to stop dictation';
    if (dictationStore.liveBusy) return 'Waiting for dictation to finish';
    return isInSection ? 'Click to start dictation' : 'Click to start dictation in Clinical Content';
  };

  // Allow stopping even if focus leaves the section during recording
  const ms = dictationStore.state.modelStatus;
  const hasLiveModel = !!(ms && ms.live_stt);
  const isLiveWarming = dictationStore.state.sttWarming || (dictationStore.state as any).modelStatusLoading;
  const liveStartBlocked =
    dictationStore.liveBusy ||
    dictationStore.state.isSessionRecording ||
    !dictationStore.state.backendOnline ||
    isLiveWarming ||
    !hasLiveModel;
  // Allow stopping an active recording even if model/backend status changes mid-session.
  const isMicDisabled = !dictationStore.state.isRecording && liveStartBlocked;
  const micDisabledReason = dictationStore.state.isRecording
    ? getTooltipText()
    : dictationStore.state.isSessionRecording
      ? 'Cannot use live dictation during session recording'
      : !dictationStore.state.backendOnline
        ? 'Dictation backend is offline'
        : isLiveWarming
          ? 'Preparing live dictation...'
          : !hasLiveModel
            ? 'No live model installed - click mic for setup'
            : getTooltipText();

  return (
    <>
    <div
      className={`dictation-mini-widget ${isDragging ? 'dragging' : ''} ${isObscuredByModal ? 'obscured' : ''} ${(isMinimized || isClosing) ? 'minimized-hidden' : ''} ${isEntering ? 'widget-entering' : ''}`}

      data-auto-minimizing={isAutoMinimizing ? 'true' : 'false'}
      style={{
        position: 'fixed',
        left: position.x,
        top: position.y,
        zIndex: isObscuredByModal ? 10 : 9999
      }}
      ref={widgetRef}
    >
      {/* Header with drag handle and controls */}
      <div className="widget-header" onMouseDown={handleMouseDown}>
        <div className="widget-title">
          Dictation
          {(() => {
            try {
              const isOnline = dictationStore.state.backendOnline;
              const ms = dictationStore.state.modelStatus;
              const hasModel = !!(ms && (ms.live_stt || ms.session_stt || ms.faster_whisper));
              const warming = dictationStore.state.sttWarming || (dictationStore.state as any).modelStatusLoading;
              const error = dictationStore.state.sttError;

              // Always show status indicator if backend is online
              if (!isOnline) return null;

              // Determine status color and label
              let stateClass = 'ready';
              let label = '';

              if (warming) {
                stateClass = 'loading';
                label = 'Loading';
              } else if (error && !hasModel) {
                stateClass = 'error';
                label = 'Error';
              } else if (!hasModel) {
                stateClass = 'error';
                label = 'No Model';
              } else {
                // Show simple "Ready" status when models are available
                const hasLiveDictation = ms?.live_stt;
                const hasSessionRecording = ms?.session_stt || ms?.faster_whisper;

                if (hasLiveDictation && hasSessionRecording) {
                  stateClass = 'ready';
                  label = 'Ready';
                } else if (hasLiveDictation || hasSessionRecording) {
                  stateClass = 'ready';
                  label = 'Partial';
                } else {
                  stateClass = 'error';
                  label = 'No Model';
                }
              }

              return (
                <span className="model-chip" title={`Status: ${label}`} aria-label={`Status: ${label}`}>
                  <span className={`model-dot ${stateClass}`} />
                  <span className="model-label">{label}</span>
                </span>
              );
            } catch {
              return null;
            }
          })()}
        </div>
        <div className="widget-controls">
          <button
            className="minimize-btn"
            onClick={() => {
              setIsEntering(false);
              onMinimize();
            }}
            title="Minimize to navigation"
          >
            <Icon name="chevron-down" size={14} />
          </button>
          <button
            className="expand-btn"
            onClick={onExpand}
            title="Open full settings"
          >
            <Icon name="settings" size={14} />
          </button>
          <button
            className="disable-btn"
            onClick={handleDisable}
            title="Disable dictation"
          >
            <Icon name="x" size={12} />
          </button>
        </div>
      </div>

      <div className="mini-widget-content">
        {/* Status Text */}
        <div className={`status-text ${errorMessage && !isMicSetupStatus ? 'error' : ''}`}>
          {isMicSetupStatus ? (
            <>
              <span className="status-text-message">Microphone not available - </span>
              <span
                className="status-text-message status-text-action status-text-link-accent"
                role="button"
                tabIndex={0}
                onClick={handleOpenDictationSettings}
                onKeyDown={(e) => {
                  if (e.key === 'Enter' || e.key === ' ') {
                    e.preventDefault();
                    handleOpenDictationSettings();
                  }
                }}
                title="Open Dictation settings to set up your microphone"
              >
                check your settings
              </span>
            </>
          ) : (
            <span className="status-text-message">{getStatusText()}</span>
          )}
        </div>



        {/* Main Content - Headers Row */}
        <div className="headers-row">
          <div className="section-header">
            <h3 className="section-title">Live Dictation</h3>
            <div className="section-subtitle">Writes directly into Clinical Content</div>
          </div>
          {showSessionRecordSetting && (
            <div className="section-header">
              <h3 className="section-title">Session Recording</h3>
              <div className="section-subtitle">Captures full visit as transcript attachment</div>
            </div>
          )}
        </div>

        {/* Main Content - Buttons Row */}
        <div className="buttons-row" ref={controlsRef}>
          {/* Left Section - Live Dictation Button */}
          <div className="button-section">
            <button
              className={`mic-toggle-btn ${dictationStore.state.isRecording ? 'active' : 'idle'} ${dictationStore.state.isSessionRecording ? 'disabled-by-session' : ''}`}
              onClick={handleMicToggle}
              disabled={isMicDisabled}
              title={micDisabledReason}
              onMouseDown={(e) => { e.preventDefault(); }}
              ref={micBtnRef}
            >
              <div className="mic-icon">
                {dictationStore.state.isRecording ? (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                  </svg>
                ) : (
                  <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                    <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                    <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
                  </svg>
                )}
              </div>
            </button>
          </div>

          {/* Right Section - Session Recording Button */}
          {showSessionRecordSetting && (() => {
            const ms = dictationStore.state.modelStatus;
            const hasSessionModel = !!(ms && (ms.session_stt || ms.faster_whisper));
            const warming = dictationStore.state.sttWarming || (dictationStore.state as any).modelStatusLoading;

            const isSessionDisabled = dictationStore.liveBusy || !activeNoteId || warming;

            return (
              <div className="button-section">
                {!dictationStore.state.isSessionRecording ? (
                  <button
                    className="session-record-btn idle"
                    onClick={handleSessionRecordToggle}
                    disabled={isSessionDisabled}
                    title={
                      !activeNoteId
                        ? "No active note to record session"
                        : !hasSessionModel
                          ? "Session recording models unavailable - check settings"
                          : warming
                            ? "Checking session recording status..."
                                : dictationStore.state.isRecording
                                  ? "Cannot use session recording during live dictation"
                                  : "Record Session (Transcript Only)"
                    }
                    onMouseDown={(e) => { e.preventDefault(); }}
                  >
                    <div className="session-record-icon">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                        <path d="M12 14c1.66 0 3-1.34 3-3V5c0-1.66-1.34-3-3-3S9 3.34 9 5v6c0 1.66 1.34 3 3 3z" />
                        <path d="M17 11c0 2.76-2.24 5-5 5s-5-2.24-5-5H5c0 3.53 2.61 6.43 6 6.92V21h2v-3.08c3.39-.49 6-3.39 6-6.92h-2z" />
                      </svg>
                    </div>
                  </button>
                ) : (
                  <div className="session-controls-group">
                    <button
                      className={`session-record-btn ${dictationStore.state.isSessionPaused ? 'paused' : 'active'}`}
                      onClick={handleSessionRecordToggle}
                      disabled={dictationStore.state.isSessionStopping}
                      title={dictationStore.state.isSessionPaused ? 'Resume session recording' : 'Pause session recording'}
                      onMouseDown={(e) => { e.preventDefault(); }}
                    >
                      <div className="session-record-icon">
                        {dictationStore.state.isSessionPaused ? (
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M8 5v14l11-7z" />
                          </svg>
                        ) : (
                          <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                            <path d="M6 19h4V5H6v14zm8-14v14h4V5h-4z" />
                          </svg>
                        )}
                      </div>
                    </button>
                    <button
                      className="session-stop-btn"
                      onClick={handleSessionStop}
                      disabled={dictationStore.state.isSessionStopping}
                      title={dictationStore.state.isSessionStopping ? 'Stopping session recording...' : 'Stop session recording'}
                      onMouseDown={(e) => { e.preventDefault(); }}
                    >
                      <div className="session-record-icon">
                        <svg width="24" height="24" viewBox="0 0 24 24" fill="currentColor">
                          <rect x="6" y="6" width="12" height="12" rx="2" />
                        </svg>
                      </div>
                    </button>
                  </div>
                )}
              </div>
            );
          })()}
        </div>

        {/* Session Recording Timer */}
        {dictationStore.state.isSessionRecording && (
          <div className="session-timer-row">
            <div className="session-timer">
              {formatTime(dictationStore.state.sessionRecordingTime)}
            </div>
          </div>
        )}

        {dictationStore.state.isSessionRecording && dictationStore.state.sessionConsentAcknowledged && (
          <div className="session-consent-note" role="status" aria-live="polite">
            <Icon name="check" size={14} aria-hidden />
            <span>Consent given during the duration of this recording.</span>
          </div>
        )}

        {/* Hold to Talk Indicator - Below buttons */}
        {shortcutEnabled && (
          <div className="hold-to-talk-indicator-row">
            <div
              className="hold-to-talk-indicator-left"
              title={`Click mic to ${dictationStore.state.isRecording ? 'stop' : 'start'}, or hold ${shortcutKey} to talk`}
            >
              <div className="keyboard-icon">
                <svg width="12" height="12" viewBox="0 0 24 24" fill="currentColor">
                  <path d="M20 5H4c-1.1 0-1.99.9-1.99 2L2 17c0 1.1.9 2 2 2h16c1.1 0 2-.9 2-2V7c0-1.1-.9-2-2-2zm-9 3h2v2h-2V8zm0 3h2v2h-2v-2zM8 8h2v2H8V8zm0 3h2v2H8v-2zm-1 2H5v-2h2v2zm0-3H5V8h2v2zm9 7H8v-2h8v2zm0-4h-2v-2h2v2zm0-3h-2V8h2v2zm3 3h-2v-2h2v2zm0-3h-2V8h2v2z" />
                </svg>
              </div>
              <span className="hold-to-talk-text">
                Click mic to {dictationStore.state.isRecording ? 'stop' : 'start'}, or hold {shortcutKey} to talk
              </span>
            </div>
          </div>
        )}
      </div>
    </div>

      <ConfirmModal
        isOpen={showModelSetupConfirm}
        onClose={() => setShowModelSetupConfirm(false)}
        onConfirm={() => {
        setShowModelSetupConfirm(false);
        // Reuse existing expand behavior: opens Settings modal on Dictation tab.
        onExpand();
      }}
      title="Dictation model required"
      message="No live dictation model is installed. Open Settings > Dictation to download models (Hugging Face source)."
      confirmText="Open Dictation Settings"
      cancelText="Not now"
      variant="info"
      icon="mic"
    />
    <ConfirmModal
      isOpen={showSessionModelSetupConfirm}
      onClose={() => setShowSessionModelSetupConfirm(false)}
      onConfirm={() => {
        setShowSessionModelSetupConfirm(false);
        onExpand();
      }}
      title="Session recording model required"
      message="No session transcription model is installed. Open Settings > Dictation to download the Session Recording model."
      confirmText="Open Dictation Settings"
      cancelText="Not now"
      variant="info"
      icon="mic"
    />
    <ConfirmModal
      isOpen={showSessionConsentConfirm}
      onClose={() => setShowSessionConsentConfirm(false)}
      onConfirm={() => {
        setShowSessionConsentConfirm(false);
        void beginSessionRecording(true);
      }}
      title="Start session recording?"
      message="Before recording begins, did you obtain client/patient consent?"
      confirmText="Yes"
      cancelText="No"
      variant="warning"
      icon="mic"
    />
    </>
  );
});
