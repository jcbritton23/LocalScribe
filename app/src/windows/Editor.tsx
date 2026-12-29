import { templateUsesThinking } from '../templates/types';
import { DraftThinkingControl } from '../components/DraftThinkingControl';
import { generationThinkingStore } from '../stores/generationThinkingStore';
import { MemoryHeadroomCancelledError } from '../services/memoryHeadroom';
import React, { useState, useEffect, useRef, useCallback, useMemo } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { observer } from 'mobx-react-lite';
import { useNotesStore } from '../stores/notesStore';
import { useSessionStore } from '../stores/sessionStore';
import { useTemplateStore } from '../stores/templateStore';
import { useToast } from '../contexts/ToastContext';
import { useStyleCardsStore, type StyleCard } from '../stores/styleCardsStore';
import { generateSection, cancelGeneration, GenerationStoppedError, normalizeGeneratedContentForDisplay } from '../prompting/sectionOrchestrator';
import { buildPrompt, type DraftContext as PromptDraftContext, type StyleCardCompact } from '../prompting/buildPrompt';
// Legacy chunking removed - now uses Prompt Lab's compiled prompt
import { getSectionSpec } from '../prompting/registry';
import { settingsStore } from '../stores/settingsStore';
import { getModelTier, isQwen35ProModel, modelSettingsStore } from '../stores/modelSettingsStore';
import { generationQueueStore } from '../stores/generationQueueStore';
import { troubleshootingStore } from '../stores/troubleshootingStore';
import { usageStore } from '../stores/usageStore';
import { licenseStore } from '../stores/licenseStore';
import { makeBudgets } from '../prompting/budgets';
import { SYSTEM_TRUTH_FIRST } from '../prompting/system';
import { approxTokens } from '../prompting/tokenizer';
import { estimateOutputTokens, estimateRemainingSeconds } from '../utils/jobProgress';
import htmlToMarkdownLib from '@wcj/html-to-markdown';
import { stripEndNoteSentinel } from '../lib/text/markdownRender';
// Cache imports removed - legacy chunking deleted
// JobChips removed - EditorStatusStrip handles status display
import { OutputQualityRow } from '../components/OutputQualityRow';
import { ValidationReportModal } from '../modals/ValidationReportModal';
import { ValidationResult } from '../types';
import './Editor.css';
import { PhrasebookModal } from '../modals/PhrasebookModal';
import { ExportModal } from '../modals/ExportModal';
import { logger } from '../lib/logger';
import { hipaaComplianceHooks } from '../services/hipaaComplianceHooks';
import { ConfirmModal } from '../modals/ConfirmModal';
// Modal is now hosted by a shared host listening to a bus
import AttachmentsModalHost from '../components/attachments/AttachmentsModalHost';
import { AttachmentDetailModalHost } from '../components/attachments/AttachmentDetailModal';
import { EditorToolbar } from '../components/EditorToolbar';
import { EditorStatusStrip } from '../components/EditorStatusStrip';
import { OutputPane } from '../components/OutputPane';
import { UndoTemplateSwitchToast } from '../components/UndoTemplateSwitchToast';
import { TemplateSwitchingService } from '../services/templateSwitchingService';
import { clipboardGuardService } from '../services/clipboardGuard';
import { ClipboardGuardToast } from '../components/ClipboardGuardToast';
import { QuickActionPromptToast } from '../components/QuickActionPromptToast';
import { useSessionAttachmentsStore } from '../stores/sessionAttachmentsStore';
import { useMeasuresStore } from '../stores/measuresStore';
import { useOutputSessionStore } from '../stores/outputSessionStore';
import { useUnsavedWorkWarning } from '../hooks/useUnsavedWorkWarning';
import { unsavedWorkService } from '../services/unsavedWorkService';
import { buildAttachmentContext, selectAttachmentsForContext } from '../prompting/attachmentsContextBuilder';
import { planCombinedSourceBudget } from '../prompting/sourceBudgetPlanner';
import UnsavedWorkWarningModal from '../modals/UnsavedWorkWarningModal';
import { Select, DropdownItem } from '../components/Select';
import { GroupedSelect } from '../components/GroupedSelect';
import { AttachmentsButton } from '../components/attachments/AttachmentsButton';
// DEPRECATED: Split View functionality removed
import { CollapsibleAttachments } from '../components/attachments/CollapsibleAttachments';
import { subscribeEditorAttachmentFocus } from '../lib/editorAttachmentsFocusBus';
import { renderSection, type RenderMode } from '../rendering/renderer';
import { ModelStatusIndicator } from '../components/ModelStatusIndicator';
import { useModal } from '../components/ModalProvider';
import { SettingsModal } from '../modals/SettingsModal';
import { TabType as ModalTabType } from '../modals/SettingsModal';
import { dictationStore } from '../stores/dictationStore';
import type { SectionEnvelope } from '../prompting/sectionOrchestrator';
// New UI Overhaul Components
import { CollapsibleInput, CollapsibleInputRef } from '../components/CollapsibleInput';
import { OutputDrawer, OutputVersion, OutputTypeGroup } from '../components/OutputDrawer';
// DEPRECATED: Split View functionality removed
// import { SplitViewToggle, useSplitView } from '../components/SplitViewToggle';
import { ChevronDown, ChevronRight, ClipboardList, FilePlus2, Wand2, MoreVertical } from 'lucide-react';

const EDITOR_VERBOSE_LOGS = false;
const PRO_MIN_CLINICAL_INPUT_CHARS = 25;

type GenerationOverridePayload = {
  forceMode?: 'append' | 'overwrite' | 'new_revision';
  generationOptions?: Record<string, any>;
};

type QueuedGenerationSnapshot = {
  requestedTemplateKey: string;
  includedSections: string[];
  instructionOverride?: string;
  styleCardName?: string;
  draftContext: PromptDraftContext;
  additionalClinicalContext?: string;
};

type GenerationRouteState = {
  noteId: string;
  targetVersionId?: string | null;
  originVersionId?: string | null;
};

type QueuedGenerationRequest = {
  overrides: GenerationOverridePayload;
  snapshot?: QueuedGenerationSnapshot;
  route?: GenerationRouteState;
};

function normalizeShortcutToken(token: string): string {
  const t = (token || '').trim().toLowerCase();
  if (t === 'cmd' || t === 'command' || t === 'meta') return 'meta';
  if (t === 'ctrl' || t === 'control') return 'ctrl';
  if (t === 'alt' || t === 'option') return 'alt';
  if (t === 'shift') return 'shift';
  if (t === '→' || t === 'arrowright' || t === 'right') return 'arrowright';
  if (t === '←' || t === 'arrowleft' || t === 'left') return 'arrowleft';
  if (t === '↑' || t === 'arrowup' || t === 'up') return 'arrowup';
  if (t === '↓' || t === 'arrowdown' || t === 'down') return 'arrowdown';
  if (t === 'esc') return 'escape';
  return t;
}

function eventMatchesShortcut(e: KeyboardEvent, shortcut: string | undefined): boolean {
  const raw = (shortcut || '').trim();
  if (!raw) return false;

  const tokens = raw.split('+').map(normalizeShortcutToken).filter(Boolean);
  if (tokens.length === 0) return false;

  const requiresCtrl = tokens.includes('ctrl');
  const requiresMeta = tokens.includes('meta');
  const requiresAlt = tokens.includes('alt');
  const requiresShift = tokens.includes('shift');

  if (e.ctrlKey !== requiresCtrl) return false;
  if (e.metaKey !== requiresMeta) return false;
  if (e.altKey !== requiresAlt) return false;
  if (e.shiftKey !== requiresShift) return false;

  const nonModifierTokens = tokens.filter((t) => !['ctrl', 'meta', 'alt', 'shift'].includes(t));
  if (nonModifierTokens.length === 0) return false;
  const expectedKey = nonModifierTokens[nonModifierTokens.length - 1];
  const actualKey = normalizeShortcutToken(e.key);
  return actualKey === expectedKey;
}

function richInputToPlainText(input: string): string {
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
      .replace(/<[^>]*>/g, ' ')
      .replace(/&nbsp;/gi, ' ')
      .replace(/\r\n/g, '\n')
      .replace(/\r/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }
}

export const Editor: React.FC = observer(() => {
  const navigate = useNavigate();
  const location = useLocation() as any;
  const notesStore = useNotesStore();
  const sessionStore = useSessionStore();
  const templateStore = useTemplateStore();
  const styleCardsStore = useStyleCardsStore();
  const sessionAttachmentsStore = useSessionAttachmentsStore();
  const measuresStore = useMeasuresStore();
  const outputSessionStore = useOutputSessionStore();
  const { isWarningOpen, workInfo, handleContinue, handleCancel } = useUnsavedWorkWarning();
  const { showToast } = useToast();
  const canUseAttachments = licenseStore.canUseFeature('attachments');
  const canUseRefineTools = licenseStore.canUseFeature('refine_tools');
  const canUsePsychTestContext = licenseStore.canUseFeature('psych_test_context');
  const canUseDeidentifyTools = licenseStore.canUseFeature('deidentify_tools');
  const availableTemplates = templateStore.templates.filter(
    (t) => !t.meta?.deprecated && licenseStore.canUseTemplate(t.key)
  );
  const ALLOWED_TEMPLATE_KEYS = availableTemplates.map((t) => t.key);
  const DEFAULT_NEW_NOTE_TEMPLATE =
    ALLOWED_TEMPLATE_KEYS.includes('Simple Note')
      ? 'Simple Note'
      : (ALLOWED_TEMPLATE_KEYS[0] || 'Simple Note');
  const modal = useModal();
  useEffect(() => {
    if (EDITOR_VERBOSE_LOGS) {
      console.log('[Editor] mounted', { t: performance.now().toFixed(1) });
    }
    return () => {
      if (EDITOR_VERBOSE_LOGS) {
        console.log('[Editor] unmounted', { t: performance.now().toFixed(1) });
      }
    };
  }, []);

  // ALL STATE DECLARATIONS - must come before any hooks that use them
  const [isValidationModalOpen, setIsValidationModalOpen] = useState(false);
  const [isPhrasebookModalOpen, setIsPhrasebookModalOpen] = useState(false);
  const [isExportModalOpen, setIsExportModalOpen] = useState(false);
  const [progress, setProgress] = useState(0);
  const [estimatedTime, setEstimatedTime] = useState('Calculating...');
  const [showUndoToast, setShowUndoToast] = useState(false);
  const [undoToastData, setUndoToastData] = useState<{
    oldTemplateName: string;
    newTemplateName: string;
  } | null>(null);
  // UI Overhaul: Hybrid opening flow - remember last template
  // SAFETY: Only store template KEY (not PHI) - template keys are predefined strings like "SOAP Note"
  const LAST_TEMPLATE_KEY = 'localscribe_last_template';
  const resolvePreferredTemplateKey = (): string => {
    const settingsDefault = settingsStore.getLegacySettings().defaultTemplate;
    if (settingsDefault && ALLOWED_TEMPLATE_KEYS.includes(settingsDefault) && licenseStore.canUseTemplate(settingsDefault)) {
      return settingsDefault;
    }

    const stored = localStorage.getItem(LAST_TEMPLATE_KEY);
    if (stored && ALLOWED_TEMPLATE_KEYS.includes(stored) && licenseStore.canUseTemplate(stored)) {
      return stored;
    }

    if (ALLOWED_TEMPLATE_KEYS.includes(DEFAULT_NEW_NOTE_TEMPLATE) && licenseStore.canUseTemplate(DEFAULT_NEW_NOTE_TEMPLATE)) {
      return DEFAULT_NEW_NOTE_TEMPLATE;
    }

    return availableTemplates.find((t) => licenseStore.canUseTemplate(t.key))?.key || DEFAULT_NEW_NOTE_TEMPLATE;
  };

  const [selectedTemplateForNewNote, setSelectedTemplateForNewNote] = useState<string>(() => {
    return resolvePreferredTemplateKey();
  });
  const [showClipboardToast, setShowClipboardToast] = useState(false);
  const [clipboardToastData, setClipboardToastData] = useState<{
    message: string;
    onClearClipboard: () => void;
    onContinue: () => void;
  } | null>(null);
  const [showQuickActionPrompt, setShowQuickActionPrompt] = useState<{
    message: string;
  } | null>(null);
  const [showCopyPhiConfirm, setShowCopyPhiConfirm] = useState(false);
  const [showModelSetupConfirm, setShowModelSetupConfirm] = useState(false);
  const [modelSetupMessage, setModelSetupMessage] = useState('');
  const [modelSetupTargetTab, setModelSetupTargetTab] = useState<ModalTabType>('models');
  const [isModelReloading, setIsModelReloading] = useState(false);
  const lastStabilityNoticeIdRef = useRef<string | null>(null);
  const [isOnboardingActive, setIsOnboardingActive] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false;
    return Boolean((window as any).__LS_ONBOARDING_ACTIVE);
  });
  const [copyStatusExpiresAt, setCopyStatusExpiresAt] = useState<number | null>(null);
  const [renderMode, setRenderMode] = useState<RenderMode>('plain');
  const [debugMode, setDebugMode] = useState(false);
  const [showRouteToast, setShowRouteToast] = useState(false);
  const [routeToastMessage, setRouteToastMessage] = useState('');
  const [outputHtml, setOutputHtml] = useState<string>('');
  const [outputSettleSignal, setOutputSettleSignal] = useState(0);
  const [etaTick, setEtaTick] = useState(0);

  // UI Overhaul: Per-note session-backed output version state
  const [customInstructions, setCustomInstructions] = useState<string>('');
  const [createFromTemplateKey, setCreateFromTemplateKey] = useState<string>('');
  const [createFromAdditionalContext, setCreateFromAdditionalContext] = useState<string>('');
  const [isCreateDraftExpanded, setIsCreateDraftExpanded] = useState(true);
  const [isFollowupExpanded, setIsFollowupExpanded] = useState(false);
  const [hasAutoCollapsedCompose, setHasAutoCollapsedCompose] = useState(false);
  const [isInputCollapsed, setIsInputCollapsed] = useState(false);
  const [isAttachmentsCollapsed, setIsAttachmentsCollapsed] = useState(true); // Start collapsed
  const [focusedDrawerAttachmentId, setFocusedDrawerAttachmentId] = useState<string | null>(null);
  const [isRefineExpanded, setIsRefineExpanded] = useState(false); // Refine section collapsed by default
  const [refineInstructionText, setRefineInstructionText] = useState('');
  const [showRefineInstructionPrompt, setShowRefineInstructionPrompt] = useState(false);
  const [showRefineModelHint, setShowRefineModelHint] = useState(false);
  const [isRefineInstructionShaking, setIsRefineInstructionShaking] = useState(false);
  const [refineIncludeClinicalContent, setRefineIncludeClinicalContent] = useState(false);
  const [refineScopeMode, setRefineScopeMode] = useState<'entire' | 'selected'>('entire');
  const [refineSelectedSectionKeys, setRefineSelectedSectionKeys] = useState<string[]>([]);
  const [isRefineSectionSelectorOpen, setIsRefineSectionSelectorOpen] = useState(false);
  const [showFollowupTemplatePrompt, setShowFollowupTemplatePrompt] = useState(false);
  const [isDeidentifyMenuOpen, setIsDeidentifyMenuOpen] = useState(false);
  const deidentifyMenuRef = useRef<HTMLDivElement>(null);
  const [isActionOverflowOpen, setIsActionOverflowOpen] = useState(false);
  const actionOverflowRef = useRef<HTMLDivElement>(null);
  const refineSectionSelectorRef = useRef<HTMLDivElement>(null);
  const refineInstructionRef = useRef<HTMLTextAreaElement>(null);
  const followupTemplateRowRef = useRef<HTMLDivElement>(null);
  const [hasAutoCollapsed, setHasAutoCollapsed] = useState(false); // Track if we've auto-collapsed on first generation
  const clinicalInputRef = useRef<CollapsibleInputRef>(null);
  const [hallucinationReview, setHallucinationReview] = useState<{
    report: string;
    timestamp: Date;
    hasFindings: boolean;
  } | null>(null);
  const wasLiveDictationRecordingRef = useRef(false);

  useEffect(() => {
    if (!ALLOWED_TEMPLATE_KEYS.includes(selectedTemplateForNewNote)) {
      setSelectedTemplateForNewNote(resolvePreferredTemplateKey());
    }
  }, [ALLOWED_TEMPLATE_KEYS, DEFAULT_NEW_NOTE_TEMPLATE, selectedTemplateForNewNote, settingsStore.isLoaded, licenseStore.entitlementTier]);

  useEffect(() => {
    if (!showRefineInstructionPrompt) return;
    const timeoutId = window.setTimeout(() => setShowRefineInstructionPrompt(false), 3000);
    return () => window.clearTimeout(timeoutId);
  }, [showRefineInstructionPrompt]);

  useEffect(() => {
    if (!isRefineInstructionShaking) return;
    const timeoutId = window.setTimeout(() => setIsRefineInstructionShaking(false), 420);
    return () => window.clearTimeout(timeoutId);
  }, [isRefineInstructionShaking]);

  useEffect(() => {
    if (!showFollowupTemplatePrompt) return;
    const timeoutId = window.setTimeout(() => setShowFollowupTemplatePrompt(false), 3000);
    return () => window.clearTimeout(timeoutId);
  }, [showFollowupTemplatePrompt]);

  useEffect(() => {
    if (createFromTemplateKey && !licenseStore.canUseTemplate(createFromTemplateKey)) {
      setCreateFromTemplateKey('');
    }
  }, [createFromTemplateKey, licenseStore.entitlementTier]);

  useEffect(() => {
    const unsubscribe = subscribeEditorAttachmentFocus(({ attachmentId }) => {
      setIsAttachmentsCollapsed(false);
      setFocusedDrawerAttachmentId(attachmentId);
    });
    return () => {
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    const isLiveDictationRecording = dictationStore.state.isRecording;
    const justStartedLiveDictation = isLiveDictationRecording && !wasLiveDictationRecordingRef.current;

    if (justStartedLiveDictation && isInputCollapsed) {
      clinicalInputRef.current?.focusAtEnd();
    }

    wasLiveDictationRecordingRef.current = isLiveDictationRecording;
  }, [isInputCollapsed, dictationStore.state.isRecording]);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (actionOverflowRef.current && !actionOverflowRef.current.contains(event.target as Node)) {
        setIsActionOverflowOpen(false);
      }
    };
    if (isActionOverflowOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isActionOverflowOpen]);
  // Output display settings (display-only; does not affect exported content)
  const [outputFontSizePx, setOutputFontSizePx] = useState<number>(14);
  const [outputLineHeight, setOutputLineHeight] = useState<number>(1.5);

  // DEPRECATED: Split view state - functionality removed, keeping stub to avoid breaking references
  const splitViewEnabled = false; // Always disabled
  const splitPanel = 'input' as const;
  const toggleSplitView = (_enabled: boolean) => { }; // No-op
  const changeSplitPanel = (_panel: 'input' | 'attachments') => { }; // No-op
  // UI Overhaul: Track generation completion to save versions
  const prevJobPhaseRef = useRef<string | undefined>(undefined);
  // UI Overhaul: Undo/Redo history for output edits
  const [undoStack, setUndoStack] = useState<string[]>([]);
  const [redoStack, setRedoStack] = useState<string[]>([]);
  const undoStackRef = useRef<string[]>([]);
  const redoStackRef = useRef<string[]>([]);
  const isUndoRedoAction = useRef(false);
  const outputUndoTimerRef = useRef<number | null>(null);
  const outputLastCheckpointHtmlRef = useRef<string>('');
  const outputPendingHtmlRef = useRef<string>('');
  const outputUndoByNoteRef = useRef<Record<string, {
    undoStack: string[];
    redoStack: string[];
    lastCheckpointHtml: string;
    pendingHtml: string;
  }>>({});
  const outputUndoNoteIdRef = useRef<string | null>(null);
  useEffect(() => { undoStackRef.current = undoStack; }, [undoStack]);
  useEffect(() => { redoStackRef.current = redoStack; }, [redoStack]);
  // Refs
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement>(null);
  const outputDivRef = useRef<HTMLDivElement>(null);
  const outputPaneRef = useRef<import('../components/OutputPane').OutputPaneRef | null>(null);
  const outputSectionRef = useRef<HTMLDivElement | null>(null);
  const lastGenerateCallRef = useRef<number>(0);
  const currentRunIdRef = useRef<string | null>(null);
  const [currentRunId, setCurrentRunId] = useState<string | null>(null);
  const queuedOverridesRef = useRef<Record<string, QueuedGenerationRequest>>({});
  const [thinkingOverrides, setThinkingOverrides] = useState<Record<string, boolean | undefined>>({});
  const queueStartInFlightJobIdRef = useRef<string | null>(null);
  const skipAutoVersionSaveRef = useRef(false);
  const generationTargetVersionIdRef = useRef<string | null>(null);
  const generationOriginVersionIdRef = useRef<string | null>(null);
  const lastOutputSelectionRef = useRef<Range | null>(null);
  const copyStatusTimerRef = useRef<number | null>(null);
  const scrollToOutputSection = useCallback((extraOffsetPx = 84) => {
    const target = outputSectionRef.current;
    if (!target) return;

    const scrollContainer = target.closest('.content-area') as HTMLElement | null;
    if (scrollContainer) {
      const containerRect = scrollContainer.getBoundingClientRect();
      const targetRect = target.getBoundingClientRect();
      const nextTop = scrollContainer.scrollTop + (targetRect.top - containerRect.top) + extraOffsetPx;
      scrollContainer.scrollTo({ top: Math.max(0, nextTop), behavior: 'smooth' });
      return;
    }

    target.scrollIntoView({ behavior: 'smooth', block: 'start' });
  }, []);
  useEffect(() => {
    const onSelectionChange = () => {
      const el = outputPaneRef.current?.getElement?.() || outputDivRef.current;
      if (!el) return;
      const sel = window.getSelection();
      if (!sel || sel.rangeCount === 0) return;
      const range = sel.getRangeAt(0);
      const anchorNode = sel.anchorNode;
      if (!anchorNode) return;
      if (!el.contains(anchorNode)) return;
      lastOutputSelectionRef.current = range.cloneRange();
    };
    document.addEventListener('selectionchange', onSelectionChange);
    return () => document.removeEventListener('selectionchange', onSelectionChange);
  }, []);
  // Handle session transcript ready event
  useEffect(() => {
    const handleSessionTranscriptReady = (event: CustomEvent) => {
      const { attachmentId, transcriptLength } = event.detail;
      showToast(
        `Session transcript ready — view in Attachments.`,
        'success',
        5000
      );
    };
    window.addEventListener('session-transcript-ready', handleSessionTranscriptReady as EventListener);
    return () => window.removeEventListener('session-transcript-ready', handleSessionTranscriptReady as EventListener);
  }, [showToast]);
  // Handle settings modal opening from status strip
  useEffect(() => {
    const handleOpenSettingsModal = (e: CustomEvent | Event) => {
      const tab = (e as CustomEvent).detail?.tab as ModalTabType | undefined;
      modal.open(({ close }) => <SettingsModal isOpen={true} onClose={close} initialTab={tab} />);
    };
    window.addEventListener('open-settings', handleOpenSettingsModal);
    return () => {
      window.removeEventListener('open-settings', handleOpenSettingsModal);
    };
  }, [modal]);

  useEffect(() => {
    const notice = modelSettingsStore.stabilityNotice;
    if (!notice || notice.id === lastStabilityNoticeIdRef.current) {
      return;
    }

    lastStabilityNoticeIdRef.current = notice.id;
    if (notice.shouldToast === false) {
      return;
    }
    showToast(`${notice.title}: ${notice.message}`, 'warning', notice.level === 'strong-warning' ? 9000 : 7000);
  }, [showToast, modelSettingsStore.stabilityNotice?.id]);

  useEffect(() => {
    const handleOnboardingVisibility = (event: Event) => {
      const detail = (event as CustomEvent<{ active?: boolean; isOpen?: boolean; pending?: boolean }>).detail;
      const nextActive = Boolean(detail?.active ?? detail?.isOpen ?? detail?.pending);
      setIsOnboardingActive(nextActive);
    };

    window.addEventListener('onboarding-visibility-changed', handleOnboardingVisibility as EventListener);
    return () => {
      window.removeEventListener('onboarding-visibility-changed', handleOnboardingVisibility as EventListener);
    };
  }, []);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      if (deidentifyMenuRef.current && !deidentifyMenuRef.current.contains(event.target as Node)) {
        setIsDeidentifyMenuOpen(false);
      }
      if (refineSectionSelectorRef.current && !refineSectionSelectorRef.current.contains(event.target as Node)) {
        setIsRefineSectionSelectorOpen(false);
      }
    };
    if (isDeidentifyMenuOpen || isRefineSectionSelectorOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isDeidentifyMenuOpen, isRefineSectionSelectorOpen]);

  // Active note reference (declare before any hooks use it)
  const activeNoteId = sessionStore.activeNoteId;
  const activeNote = useMemo(() => {
    return notesStore.notes.find(note => note.id === activeNoteId);
  }, [notesStore.notes, activeNoteId]);
  const currentOutputSession = activeNote?.id ? outputSessionStore.getNoteState(activeNote.id) : null;
  const outputVersions = currentOutputSession?.versions || [];
  const activeVersionId = currentOutputSession?.activeVersionId || null;
  const viewedVersionId = currentOutputSession?.viewedVersionId || null;
  const expandedOutputType = currentOutputSession?.expandedType || null;
  const setOutputVersions = useCallback((updater: OutputVersion[] | ((prev: OutputVersion[]) => OutputVersion[])) => {
    if (!activeNote?.id) return;
    outputSessionStore.updateVersions(
      activeNote.id,
      (prev) => (typeof updater === 'function' ? (updater as (prev: OutputVersion[]) => OutputVersion[])(prev) : updater)
    );
  }, [activeNote?.id, outputSessionStore]);
  const setActiveVersionId = useCallback((nextVersionId: string | null) => {
    if (!activeNote?.id) return;
    outputSessionStore.setActiveVersionId(activeNote.id, nextVersionId);
  }, [activeNote?.id, outputSessionStore]);
  const setViewedVersionId = useCallback((nextVersionId: string | null) => {
    if (!activeNote?.id) return;
    outputSessionStore.setViewedVersionId(activeNote.id, nextVersionId);
  }, [activeNote?.id, outputSessionStore]);
  const setExpandedOutputType = useCallback((nextType: string | null) => {
    if (!activeNote?.id) return;
    outputSessionStore.setExpandedType(activeNote.id, nextType);
  }, [activeNote?.id, outputSessionStore]);
  const hasAnyInferenceModelLocal = modelSettingsStore.hasAnyLocalInferenceModel();
  const hasInferenceModelSetupEvidence = modelSettingsStore.hasInferenceModelSetupEvidence();
  const hasActiveInferenceModelDownload = modelSettingsStore.hasActiveInferenceModelDownload();
  const hasCompletedInitialModelDiscovery = modelSettingsStore.hasCompletedInitialModelDiscovery();

  const getPendingAttachmentsForGeneration = useCallback((noteId?: string | null) => {
    if (!noteId) return [];
    // Scope strictly to the requested note/session.
    const noteAttachments = sessionAttachmentsStore.getAttachmentsByNoteId(noteId);
    if (!noteAttachments.length) return [];

    return noteAttachments.filter((att) => {
      const st = (att.status || {}) as {
        textStatus?: string;
        measures_status?: string;
        measuresStatus?: string;
      };
      const textStatus = String(st.textStatus || '').toLowerCase();
      const measuresStatus = String(st.measures_status || st.measuresStatus || '').toLowerCase();
      const localStatus = String(att.processingStatus?.status || '').toLowerCase();
      const hasDerivedContent = Boolean(
        Number(att.text?.charCount || 0) > 0
        || (Array.isArray(att.facts) && att.facts.length > 0)
        || (Array.isArray(att.tables) && att.tables.length > 0)
        || (Array.isArray((att.measures as any)?.rows) && (att.measures as any).rows.length > 0)
      );

      if (att.processingStatus?.isProcessing) return true;
      if (att.audioProgress?.isTranscribing) return true;
      if (['pending', 'processing', 'queued'].includes(textStatus)) return true;
      if (['pending', 'processing', 'queued'].includes(measuresStatus)) return true;
      if (['pending', 'processing'].includes(localStatus)) return true;
      if (!att.processed && !hasDerivedContent && !localStatus && !textStatus && !measuresStatus) return true;
      return false;
    });
  }, [sessionAttachmentsStore]);

  const hasUsableAttachmentContent = useCallback((att: {
    text?: { charCount?: number } | null;
    facts?: Array<unknown> | null;
    tables?: Array<unknown> | null;
    measures?: { rows?: Array<unknown> } | null;
    processingStatus?: { status?: string } | null;
    status?: {
      textStatus?: string;
      measures_status?: string;
      measuresStatus?: string;
    } | null;
  }) => {
    const textChars = Number(att.text?.charCount || 0);
    const factsCount = Array.isArray(att.facts) ? att.facts.length : 0;
    const tablesCount = Array.isArray(att.tables) ? att.tables.length : 0;
    const measuresCount = Array.isArray(att.measures?.rows) ? att.measures.rows.length : 0;
    const localStatus = String(att.processingStatus?.status || '').toLowerCase();
    const textStatus = String(att.status?.textStatus || '').toLowerCase();
    const measuresStatus = String(att.status?.measures_status || att.status?.measuresStatus || '').toLowerCase();

    if (textChars > 0 || factsCount > 0 || tablesCount > 0 || measuresCount > 0) return true;
    if (localStatus === 'completed') return true;
    if (textStatus === 'completed' && (!measuresStatus || measuresStatus === 'completed')) return true;
    return false;
  }, []);

  const getFailedAttachmentsForGeneration = useCallback((noteId?: string | null) => {
    if (!noteId) return [];
    const noteAttachments = sessionAttachmentsStore.getAttachmentsByNoteId(noteId);
    if (!noteAttachments.length) return [];

    return noteAttachments.filter((att) => {
      const st = (att.status || {}) as {
        textStatus?: string;
        measures_status?: string;
        measuresStatus?: string;
        textError?: string;
      };
      const textStatus = String(st.textStatus || '').toLowerCase();
      const measuresStatus = String(st.measures_status || st.measuresStatus || '').toLowerCase();
      const localStatus = String(att.processingStatus?.status || '').toLowerCase();

      if (hasUsableAttachmentContent(att)) return false;

      if (localStatus === 'failed') return true;
      if (textStatus === 'failed') return true;
      if (measuresStatus === 'failed' && textStatus && textStatus !== 'completed') return true;
      return false;
    });
  }, [hasUsableAttachmentContent, sessionAttachmentsStore]);

  const ensureAttachmentsReadyForGeneration = useCallback((noteId: string, showPendingToast: boolean): boolean => {
    const pending = getPendingAttachmentsForGeneration(noteId);
    const failed = getFailedAttachmentsForGeneration(noteId);
    if (pending.length === 0) {
      if (failed.length > 0 && showPendingToast) {
        const preview = failed
          .slice(0, 2)
          .map((a) => a.name)
          .join(', ');
        const more = failed.length > 2 ? ` (+${failed.length - 2} more)` : '';
        showToast(
          `Some attachments failed and will be skipped: ${preview}${more}. You can still generate with the remaining attached files.`,
          'warning',
          5600
        );
      }
      return true;
    }
    if (!showPendingToast) return false;
    const preview = pending
      .slice(0, 2)
      .map((a) => a.name)
      .join(', ');
    const more = pending.length > 2 ? ` (+${pending.length - 2} more)` : '';
    showToast(
      `Attachments are still attaching: ${preview}${more}. Draft is queued and will start automatically when they finish.`,
      'info',
      5200
    );
    return false;
  }, [getFailedAttachmentsForGeneration, getPendingAttachmentsForGeneration, showToast]);
  const getAttachmentGenerationStateSignature = useCallback((noteId?: string | null) => {
    if (!noteId) return '';
    return sessionAttachmentsStore
      .getAttachmentsByNoteId(noteId)
      .map((att) => {
        const st = (att.status || {}) as {
          textStatus?: string;
          measures_status?: string;
          measuresStatus?: string;
        };
        return [
          att.id,
          att.processingStatus?.isProcessing ? '1' : '0',
          att.processingStatus?.status || '',
          att.audioProgress?.isTranscribing ? '1' : '0',
          st.textStatus || '',
          st.measures_status || st.measuresStatus || '',
        ].join(':');
      })
      .join('|');
  }, [sessionAttachmentsStore]);
  const activeNoteAttachmentStateSignature = getAttachmentGenerationStateSignature(activeNote?.id);
  const allAttachmentGenerationStateSignature = sessionAttachmentsStore.attachments
    .map((att) => {
      const st = (att.status || {}) as {
        textStatus?: string;
        measures_status?: string;
        measuresStatus?: string;
      };
      return [
        att.id,
        att.noteId || '',
        att.processingStatus?.isProcessing ? '1' : '0',
        att.processingStatus?.status || '',
        att.audioProgress?.isTranscribing ? '1' : '0',
        st.textStatus || '',
        st.measures_status || st.measuresStatus || '',
      ].join(':');
    })
    .join('|');
  const queuedJobStateSignature = generationQueueStore.jobs
    .map((job) => [job.id, job.noteId, job.status, job.runId].join(':'))
    .join('|');
  const notesJobPhaseSignature = notesStore.notes
    .map((note) => [note.id, note.jobPhase].join(':'))
    .join('|');

  const openModelSetupTab = useCallback((preferred?: ModalTabType) => {
    const tab = preferred || (hasAnyInferenceModelLocal ? 'troubleshoot' : 'models');
    modal.open(({ close }) => <SettingsModal isOpen={true} onClose={close} initialTab={tab} />);
  }, [hasAnyInferenceModelLocal, modal]);

  const reloadModelFromBanner = useCallback(async () => {
    if (isModelReloading) return;
    setIsModelReloading(true);
    try {
      await modelSettingsStore.reloadCurrentModel({ source: 'editor_banner_reload' });
      if (modelSettingsStore.status === 'ready') {
        showToast('Model reloaded. You can generate now.', 'success', 2600);
      } else {
        showToast('Model reload requested. If it remains unavailable, open Troubleshooting.', 'warning', 4000);
      }
    } catch (error: any) {
      const message = error?.message || String(error);
      showToast(`Model reload failed: ${message}`, 'error', 4200);
      openModelSetupTab(hasAnyInferenceModelLocal ? 'troubleshoot' : 'models');
    } finally {
      setIsModelReloading(false);
    }
  }, [hasAnyInferenceModelLocal, isModelReloading, openModelSetupTab, showToast]);

  // Keep the streaming runId in sync with the active note's queued/active job.
  useEffect(() => {
    if (!activeNote?.id) {
      currentRunIdRef.current = null;
      setCurrentRunId(null);
      return;
    }
    const runId = generationQueueStore.getRunIdForNote(activeNote.id);
    currentRunIdRef.current = runId;
    setCurrentRunId(runId);
  }, [activeNote?.id, generationQueueStore.activeJobId, generationQueueStore.jobs.length]);
  const activeOutputVersion = useMemo(() => {
    if (!activeVersionId) return null;
    return outputVersions.find(v => v.id === activeVersionId) || null;
  }, [activeVersionId, outputVersions]);
  const displayedVersionId = viewedVersionId || activeVersionId;
  const displayedOutputVersion = useMemo(() => {
    if (!displayedVersionId) return null;
    return outputVersions.find(v => v.id === displayedVersionId) || null;
  }, [displayedVersionId, outputVersions]);
  const isViewingHistoricalVersion = Boolean(viewedVersionId && viewedVersionId !== activeVersionId);
  const isViewingCurrentVersion = !isViewingHistoricalVersion;

  const selectedOutputContent = displayedOutputVersion?.content ?? '';
  const fallbackDraftContent = activeNote?.draft ?? '';
  const hasDisplayedVersion = Boolean(
    displayedVersionId && outputVersions.some((version) => version.id === displayedVersionId)
  );
  const shouldFallbackToDraftForCurrent = Boolean(
    hasDisplayedVersion &&
    displayedVersionId === activeVersionId &&
    selectedOutputContent.trim().length === 0 &&
    fallbackDraftContent.trim().length > 0
  );
  const displayOutputContent = (!hasDisplayedVersion || shouldFallbackToDraftForCurrent)
    ? fallbackDraftContent
    : selectedOutputContent;
  const syncVersionContentForNote = useCallback((noteId: string, versionId: string | null, nextContent: string) => {
    outputSessionStore.updateVersions(noteId, (prev) => {
      if (versionId) {
        let matched = false;
        const updated = prev.map((version) => {
          if (version.id !== versionId) return version;
          matched = true;
          return { ...version, content: nextContent };
        });
        if (matched) return updated;
      }

      const fallbackVersionId = outputSessionStore.getNoteState(noteId)?.activeVersionId || null;
      if (!fallbackVersionId) return prev;

      return prev.map((version) =>
        version.id === fallbackVersionId ? { ...version, content: nextContent } : version
      );
    });
  }, [outputSessionStore]);

  useEffect(() => {
    if (!activeNote?.id || !activeVersionId) return;
    const activeVersion = outputVersions.find((version) => version.id === activeVersionId);
    if (!activeVersion) return;
    const draftText = (activeNote.draft || '').trim();
    if (!draftText) return;
    if (String(activeVersion.content || '').trim().length > 0) return;
    if (!['done', 'idle'].includes(activeNote.jobPhase)) return;
    setOutputVersions((prev) =>
      prev.map((version) =>
        version.id === activeVersionId ? { ...version, content: activeNote.draft } : version
      )
    );
  }, [activeNote?.id, activeNote?.draft, activeNote?.jobPhase, activeVersionId, outputVersions, setOutputVersions]);

  useEffect(() => {
    if (!activeNote?.id) return;
    if (outputVersions.length === 0) {
      if (activeVersionId !== null) {
        outputSessionStore.setActiveVersionId(activeNote.id, null);
      }
      if (viewedVersionId !== null) {
        outputSessionStore.setViewedVersionId(activeNote.id, null);
      }
      return;
    }
    if (!activeVersionId || !outputVersions.some((version) => version.id === activeVersionId)) {
      outputSessionStore.setActiveVersionId(activeNote.id, outputVersions[0].id);
    }
    if (viewedVersionId && !outputVersions.some((version) => version.id === viewedVersionId)) {
      outputSessionStore.setViewedVersionId(activeNote.id, null);
    }
  }, [activeNote?.id, activeVersionId, outputVersions, outputSessionStore, viewedVersionId]);
  useEffect(() => {
    outputSessionStore.pruneToNoteIds(notesStore.notes.map((note) => note.id));
  }, [notesStore.notes, outputSessionStore]);
  useEffect(() => {
    if (!activeNote?.id) {
      setCustomInstructions('');
      return;
    }
    setCustomInstructions(notesStore.getSectionInstruction(activeNote.id, 'content') || '');
  }, [activeNote?.id, notesStore]);
  const deidentifyPlaceholderInstruction = "De-identify PHI and PII by replacing identifiers with clear bracketed placeholders. Preserve the narrative and clinical meaning while ensuring the document cannot be linked to any individual. Replace every occurrence of names, dates, locations, institutions, contact details, IDs, and unique identifiers. Use placeholders like [CLIENT NAME], [PROVIDER NAME], [DATE], [LOCATION], [INSTITUTION], [RELATIVE], [PHONE], [EMAIL], and [ID]. Keep the writing fluent and sentence-based; place placeholders into normal prose instead of outputting awkward token swaps. Short replacement examples and full sentence examples should both guide your rewrite. Do not add any new facts. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.";
  const deidentifyKeepNarrativeInstruction = "De-identify PHI and PII by removing or generalizing identifiers without adding placeholders. Preserve the narrative and clinical meaning while ensuring the document cannot be linked to any individual. Remove or generalize every occurrence of names, dates, locations, institutions, contact details, IDs, and unique identifiers. Rewrite naturally in normal prose rather than mechanically swapping in short generic fragments. For locations, prefer a concrete broader level like the state, region, or country when that is sufficient, rather than vague wording. Use both short replacement logic and full sentence rewrites to keep the output readable while fully de-identifying repeated identifiers. Do not add any new facts. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.";
  const hallucinationReviewInstruction = "Compare the original clinical input to the generated draft and identify any content that appears to be hallucinated. Look for two types of issues: 1) Inferences or stretching - content that goes beyond what was provided in the input, 2) Factual errors - wrong numbers, dates, medications, facts, or completely made-up information. Create a brief report listing any suspected hallucinations with explanations. Label each finding as either 'Inference/Stretching' or 'Factual Error'. Do not change the draft itself - only provide the review report. Do not add a preamble. Output only the hallucination review report. Do not wrap the output in ``` code fences.";
  const hallucinationFixInstruction = "Review the hallucination report and rewrite the draft to correct ONLY the identified hallucinations. Keep all other content exactly the same as the original draft. Do not add any new information beyond what was in the original clinical input. Preserve the original format, structure, and clinical wording. Make minimal changes necessary to fix the specific issues listed in the report. Do not add a preamble. Output only the corrected draft. Do not wrap the output in ``` code fences.";
  const htmlToMarkdown = async (input: string): Promise<string> => {
    const trimmed = (input || '').trim();
    if (!trimmed || !trimmed.includes('<')) return trimmed;

    try {
      // Use @wcj/html-to-markdown library for proper conversion
      const markdown = await htmlToMarkdownLib({ html: trimmed });

      // Post-process: clean up encoding artifacts and decorative elements
      let cleaned = markdown
        // Fix HTML entities that weren't decoded
        .replace(/&#xA0;/g, ' ')
        .replace(/&nbsp;/g, ' ')
        .replace(/&amp;/g, '&')
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&#39;/g, "'")
        // Fix UTF-8 encoding artifacts (common when copy-pasting from Word)
        .replace(/Ã‚ /g, ' ')  // Non-breaking space artifact
        .replace(/Ã¢â‚¬Å“/g, '"')  // Left double quote
        .replace(/Ã¢â‚¬â„¢/g, "'")  // Right single quote / apostrophe
        .replace(/Ã¢â‚¬Ëœ/g, "'")  // Left single quote
        .replace(/Ã¢â‚¬"/g, '—')  // Em dash
        .replace(/Ã¢â‚¬"/g, '–')  // En dash
        .replace(/Ã¢â‚¬Â¦/g, '...')  // Ellipsis
        .replace(/Ã¢â‚¬/g, '"')  // Right double quote
        ;

      // Remove decorative separator lines (Word sometimes adds these)
      cleaned = cleaned
        .split('\n')
        .filter(line => {
          const trimmedLine = line.trim();
          // Remove lines that are just decorative characters (asterisks, dashes, etc)
          if (/^[*\s\-_=]+$/.test(trimmedLine)) return false;
          // Remove markdown headings that are just decorative
          if (/^#{1,6}\s+[*\s\-_=]+$/.test(trimmedLine)) return false;
          return true;
        })
        .join('\n');

      return cleaned.replace(/\n{3,}/g, '\n\n').trim();
    } catch (error) {
      console.error('[Editor] htmlToMarkdown conversion error:', error);
      // Fallback: return as-is if conversion fails
      return trimmed;
    }
  };
  // Template reference (declare early so handlers can use it)
  const template = activeNote
    ? templateStore.getTemplateByKey(activeNote.templateKey)
    : null;
  const isDeidentifyTemplate = Boolean(template?.key?.startsWith('De-identify Document'));
  const styleCardToCompact = useCallback((styleCard: StyleCard): StyleCardCompact => ({
    name: styleCard.name,
    dimensions: { ...styleCard.dimensions },
    enabled: styleCard.enabled ? { ...styleCard.enabled } : undefined,
    customText: styleCard.customText || '',
    description: styleCard.description
  }), []);
  const getResolvedStyleForGeneration = useCallback((
    note: { styleCardId?: string; templateKey?: string } | null | undefined,
    templateKey: string
  ): { card: StyleCard | null; compact?: StyleCardCompact; source: 'draft' | 'template' | 'global'; pairedStyleMissing: boolean } => {
    const draftStyle = note?.styleCardId ? styleCardsStore.getStyleCardById(note.styleCardId) : null;
    if (draftStyle) {
      return { card: draftStyle, compact: styleCardToCompact(draftStyle), source: 'draft', pairedStyleMissing: false };
    }

    const templateForStyle = templateStore.getTemplateByKey(templateKey || note?.templateKey || '');
    const pairedStyleId = templateForStyle?.pairedWritingStyleId;
    const defaultStyleCardId = styleCardsStore.presetStyleCards[0]?.id || '';
    const effectivePairedStyleId = pairedStyleId === defaultStyleCardId ? undefined : pairedStyleId;
    const pairedStyle = effectivePairedStyleId ? styleCardsStore.getStyleCardById(effectivePairedStyleId) : null;
    if (pairedStyle) {
      return { card: pairedStyle, compact: styleCardToCompact(pairedStyle), source: 'template', pairedStyleMissing: false };
    }

    const globalStyle = styleCardsStore.currentStyleCard || null;
    return {
      card: globalStyle,
      compact: globalStyle ? styleCardsStore.toCompact() as StyleCardCompact : undefined,
      source: 'global',
      pairedStyleMissing: Boolean(effectivePairedStyleId)
    };
  }, [styleCardsStore, styleCardToCompact, templateStore]);
  const activeResolvedStyle = activeNote
    ? getResolvedStyleForGeneration(activeNote, activeNote.templateKey)
    : getResolvedStyleForGeneration(null, selectedTemplateForNewNote);
  // Unified attachments uploader
  const handleAddAttachmentsClick = () => fileInputRef.current?.click();
  const handleFilesChosen = async (files: FileList | null) => {
    if (!canUseAttachments) {
      showToast('Attachments are unavailable in the current test plan override.', 'warning');
      return;
    }
    if (!files || files.length === 0) return;
    const tplKey = activeNote?.templateKey;
    for (const file of Array.from(files)) {
      const att = await sessionAttachmentsStore.addAttachment(
        file,
        'note',
        'Evidence/RAG',
        'Facts',
        'All Templates',
        undefined,
        'filepicker',
        activeNote?.id
      );
      if (tplKey) {
        sessionAttachmentsStore.updateAttachmentTemplateKey(att.id, tplKey);
      }
    }
  };
  // Get template inputs for current note from the store
  const templateInputs = activeNote?.id ? notesStore.getTemplateInputs(activeNote.id) : {};
  // Helper: build DraftContext for a given section from current note + attachments
  // Simplified context builder - actual prompt comes from Prompt Lab
  // This is only used as fallback if Prompt Lab doesn't have a compiled prompt
  const buildSectionDraftContext = useCallback(async (noteId: string, templateKey: string, sectionKey: string): Promise<PromptDraftContext> => {
    const note = notesStore.notes.find((candidate) => candidate.id === noteId);
    if (!note) {
      return {
        templateKey,
        sectionKey,
        styleCard: getResolvedStyleForGeneration(null, templateKey).compact,
        measuresMarkdown: '',
        measuresIds: [],
        attachmentContext: undefined as any,
        includedSections: new Set<string>(),
        disablePhrasebook: false
      } as PromptDraftContext;
    }

    const noteTemplate = templateStore.getTemplateByKey(note.templateKey);
    const noteTemplateInputs = notesStore.getTemplateInputs(noteId);
    // Build authorNotes from unified template input
    let authorNotes: string | undefined;

    // Use unified input if available, otherwise fall back to any existing template inputs
    const unifiedInput = noteTemplateInputs['_unified'];
    if (unifiedInput?.trim()) {
      authorNotes = await htmlToMarkdown(unifiedInput.trim());
    } else if (Object.keys(noteTemplateInputs).length > 0 && noteTemplate?.sections) {
      // Fallback: combine any existing section-specific inputs (for backward compatibility)
      const sectionInputs: string[] = [];
      noteTemplate.sections.forEach(section => {
        const key = section.key || section.name || 'Content';
        const input = noteTemplateInputs[key];
        if (input?.trim()) {
          sectionInputs.push(`${section.title || section.name}: ${input}`);
        }
      });
      authorNotes = sectionInputs.join('\n\n') || undefined;
    }
    // Tables follow the same choices as text: checked attachments only, without excluded pages.
    const selectedAttachments = canUseAttachments
      ? selectAttachmentsForContext(sessionAttachmentsStore.getAttachmentsByNoteId(noteId) as any[], { templateKey, sectionKey })
      : [];
    const activeAttachmentIds = selectedAttachments.map(att => att.id);
    const excludedPagesById = Object.fromEntries(selectedAttachments.map(att => [att.id, [...(att.excludedPages || [])]]));

    // Get measures from store (strictly scoped to currently attached IDs)
    const measuresMarkdown = canUsePsychTestContext
      ? measuresStore.generateMeasuresMarkdownForNote(noteId, activeAttachmentIds, excludedPagesById)
      : '';
    const measuresIds = canUsePsychTestContext
      ? measuresStore.getMeasureAttachmentIdsForNote(noteId, activeAttachmentIds)
      : [];
    // Use the new buildAttachmentContext with CPU/GPU-aware caps
    const gpuEnabled = modelSettingsStore.gpuLayers !== 0; // -1 (auto) or >0 = GPU enabled, 0 = CPU only

    const attachmentContextResult = canUseAttachments
      ? buildAttachmentContext(
        sessionAttachmentsStore.getAttachmentsByNoteId(noteId) as any,
        { templateKey, sectionKey, gpuEnabled }
      )
      : undefined;
    return {
      templateKey,
      sectionKey,
      authorNotes,
      styleCard: getResolvedStyleForGeneration(note, templateKey).compact,
      measuresMarkdown,
      measuresIds,
      // New: full attachment context with metadata
      attachmentContext: attachmentContextResult as any,
      includedSections: notesStore.getIncludedSections(noteId),
      disablePhrasebook: notesStore.getPhrasebookEnabled(noteId) === false
    } as PromptDraftContext;
  }, [notesStore, getResolvedStyleForGeneration, measuresStore, sessionAttachmentsStore.attachments, canUseAttachments, canUsePsychTestContext, templateStore, modelSettingsStore.gpuLayers]);

  const buildQueuedRequest = useCallback(async (
    overrides?: GenerationOverridePayload,
    route?: GenerationRouteState
  ): Promise<QueuedGenerationRequest> => {
    const safeOverrides = overrides || {};
    if (!activeNote) return { overrides: safeOverrides, route };

    const resolvedRoute: GenerationRouteState = {
      noteId: route?.noteId || activeNote.id,
      targetVersionId: route?.targetVersionId ?? generationTargetVersionIdRef.current,
      originVersionId: route?.originVersionId ?? generationOriginVersionIdRef.current,
    };

    const generationOptions = (safeOverrides.generationOptions || {}) as Record<string, any>;
    const isRefineLike =
      generationOptions.operation === 'refine' ||
      generationOptions.operation === 'transform' ||
      !!String(generationOptions.existingDraft || '').trim() ||
      !!String(generationOptions.refineInstruction || '').trim();

    if (isRefineLike || getPendingAttachmentsForGeneration(activeNote.id).length > 0) {
      return { overrides: safeOverrides, route: resolvedRoute };
    }

    const requestedTemplateKey = String(generationOptions.templateKey || activeNote.templateKey);
    const resolvedStyle = getResolvedStyleForGeneration(activeNote, requestedTemplateKey);
    const draftContext = await buildSectionDraftContext(resolvedRoute.noteId, requestedTemplateKey, 'content');
    return {
      overrides: safeOverrides,
      route: resolvedRoute,
      snapshot: {
        requestedTemplateKey,
        includedSections: Array.from(notesStore.getIncludedSections(activeNote.id)),
        instructionOverride: notesStore.getSectionInstruction(activeNote.id, 'content'),
        styleCardName: resolvedStyle.card?.name,
        draftContext,
        additionalClinicalContext: (createFromAdditionalContext || '').trim(),
      }
    };
  }, [activeNote, buildSectionDraftContext, createFromAdditionalContext, getPendingAttachmentsForGeneration, getResolvedStyleForGeneration, notesStore]);
  // Handle template switching - preserve unified input
  useEffect(() => {
    if (activeNote && template && Object.keys(templateInputs).length > 0) {
      // When template changes, preserve unified input if it exists
      const unifiedInput = templateInputs['_unified'];
      if (unifiedInput?.trim()) {
        // Unified input already exists, keep it
        return;
      }

      // Otherwise, migrate any existing section-specific inputs to unified input
      const existingInputs = Object.entries(templateInputs)
        .filter(([key]) => key !== '_unified')
        .map(([, value]) => value)
        .filter((input: string) => input?.trim());

      if (existingInputs.length > 0) {
        const combinedInputs = existingInputs.join('\n\n');
        notesStore.clearTemplateInputs(activeNote.id);
        notesStore.setTemplateInput(activeNote.id, '_unified', combinedInputs);
      }
    }
  }, [activeNote?.templateKey, template?.sections, activeNote?.id, templateInputs, notesStore]);
  // Get rendered content based on current mode
  const getRenderedContent = useCallback(() => {
    if (!activeNote) return '';
    // Only show content in generated output if it has been generated
    // If the active version exists but its content is still empty (e.g., just created),
    // fall back to the note draft so the output pane doesn't go blank.
    const selectedContent = displayOutputContent;
    if (!selectedContent.trim().length && !activeNote.hasGeneratedContent) return '';
    // Create a mock envelope with the draft content
    const mockEnvelope: SectionEnvelope = {
      content: selectedContent,
      schema_id: 'generated',
    };
    const result = renderSection(mockEnvelope, renderMode);
    return result.html; // Use HTML for proper markdown rendering
  }, [activeNote, displayOutputContent, renderMode]);
  // Persist undo/redo per note while the app is open.
  // Only clear when a note is actually closed/removed.
  useEffect(() => {
    const currentNoteId = activeNote?.id ?? null;
    const prevNoteId = outputUndoNoteIdRef.current;
    if (prevNoteId && prevNoteId !== currentNoteId) {
      if (outputUndoTimerRef.current !== null) {
        clearTimeout(outputUndoTimerRef.current);
        outputUndoTimerRef.current = null;
        outputLastCheckpointHtmlRef.current = outputPendingHtmlRef.current;
      }
      outputUndoByNoteRef.current[prevNoteId] = {
        undoStack: undoStackRef.current,
        redoStack: redoStackRef.current,
        lastCheckpointHtml: outputLastCheckpointHtmlRef.current,
        pendingHtml: outputPendingHtmlRef.current
      };
    }
    outputUndoNoteIdRef.current = currentNoteId;
  }, [activeNote?.id]);
  // Restore output/undo state when switching notes or toggling render mode.
  useEffect(() => {
    const currentNoteId = activeNote?.id ?? null;
    if (!(renderMode === 'plain' && activeNote?.hasGeneratedContent && currentNoteId)) {
      setOutputHtml('');
      outputLastCheckpointHtmlRef.current = '';
      outputPendingHtmlRef.current = '';
      setUndoStack([]);
      setRedoStack([]);
      return;
    }
    const html = getRenderedContent();
    setOutputHtml(html);
    const existing = outputUndoByNoteRef.current[currentNoteId];
    if (existing) {
      setUndoStack(existing.undoStack || []);
      setRedoStack(existing.redoStack || []);
      outputLastCheckpointHtmlRef.current = existing.lastCheckpointHtml ?? html;
      outputPendingHtmlRef.current = existing.pendingHtml ?? html;
      return;
    }
    outputLastCheckpointHtmlRef.current = html;
    outputPendingHtmlRef.current = html;
    setUndoStack([]);
    setRedoStack([]);
  }, [activeNote?.id, activeNote?.hasGeneratedContent, activeVersionId, getRenderedContent, renderMode]);
  // Prune undo/redo state when notes are closed.
  useEffect(() => {
    const existingIds = new Set(notesStore.notes.map(n => n.id));
    for (const id of Object.keys(outputUndoByNoteRef.current)) {
      if (!existingIds.has(id)) {
        delete outputUndoByNoteRef.current[id];
      }
    }
  }, [notesStore.notes]);
  const flushOutputUndoCheckpoint = useCallback((opts?: { preserveRedo?: boolean; force?: boolean }) => {
    if (outputUndoTimerRef.current !== null) {
      clearTimeout(outputUndoTimerRef.current);
      outputUndoTimerRef.current = null;
    }
    if (isUndoRedoAction.current && !opts?.force) return;
    const nextHtml = outputPendingHtmlRef.current;
    const previousHtml = outputLastCheckpointHtmlRef.current;
    if (!nextHtml || nextHtml === previousHtml) return;
    const nextUndo = [...undoStackRef.current, previousHtml].slice(-50);
    setUndoStack(nextUndo);
    undoStackRef.current = nextUndo;
    if (!opts?.preserveRedo) {
      setRedoStack([]);
      redoStackRef.current = [];
    }
    outputLastCheckpointHtmlRef.current = nextHtml;
  }, []);
  const scheduleOutputUndoCheckpoint = useCallback((nextHtml: string) => {
    if (isUndoRedoAction.current) return;
    outputPendingHtmlRef.current = nextHtml;
    if (outputUndoTimerRef.current !== null) {
      clearTimeout(outputUndoTimerRef.current);
    }
    const stripTrailingTags = (html: string) => {
      let out = (html || '').trimEnd();
      // Remove trailing closing tags and <br> so we can inspect the last meaningful character.
      // This is a lightweight heuristic for determining word boundaries.
      out = out.replace(/(?:<br\s*\/?\s*>\s*)+$/gi, '');
      out = out.replace(/(?:<\/[^>]+>\s*)+$/gi, '');
      return out;
    };
    const tail = stripTrailingTags(nextHtml);
    const endsAtBoundary = /([\s\n\r\t]|[\.!\?,;:])$/.test(tail);
    // Group rapid keystrokes into a single undo step.
    // Use a longer delay while typing inside a word to avoid mid-word checkpoints.
    // Flush faster when we detect a natural boundary (space/punctuation/newline).
    outputUndoTimerRef.current = window.setTimeout(() => {
      flushOutputUndoCheckpoint();
    }, endsAtBoundary ? 150 : 900);
  }, [flushOutputUndoCheckpoint]);
  // Auto-resize function for textareas
  const autoResizeTextarea = useCallback((textarea: HTMLTextAreaElement) => {
    if (textarea) {
      // Reset height to auto to get the correct scrollHeight
      textarea.style.height = 'auto';
      // Set height to scrollHeight to fit content
      const newHeight = textarea.scrollHeight;
      // Add a small buffer to prevent scrollbars from appearing
      textarea.style.height = `${newHeight + 2}px`;
    }
  }, []);
  // Auto-resize all textareas when content changes
  useEffect(() => {
    const textareas = document.querySelectorAll('.section-input-textarea');
    textareas.forEach((textarea) => {
      autoResizeTextarea(textarea as HTMLTextAreaElement);
    });
  }, [activeNote?.draft, templateInputs['_unified'], autoResizeTextarea]);
  // Auto-resize textareas when template changes or sections are added/removed
  useEffect(() => {
    // Small delay to ensure DOM has updated after template change
    const timeoutId = setTimeout(() => {
      const textareas = document.querySelectorAll('.section-input-textarea');
      textareas.forEach((textarea) => {
        autoResizeTextarea(textarea as HTMLTextAreaElement);
      });
    }, 100);
    return () => clearTimeout(timeoutId);
  }, [template?.sections, autoResizeTextarea]);
  // Auto-resize textareas on window resize
  useEffect(() => {
    const handleResize = () => {
      const textareas = document.querySelectorAll('.section-input-textarea');
      textareas.forEach((textarea) => {
        autoResizeTextarea(textarea as HTMLTextAreaElement);
      });
    };
    window.addEventListener('resize', handleResize);
    return () => window.removeEventListener('resize', handleResize);
  }, [autoResizeTextarea]);
  // Pick up toast passed via navigation state (e.g., Prompt Lab guard)
  useEffect(() => {
    if (location?.state?.toast) {
      setRouteToastMessage(String(location.state.toast));
      setShowRouteToast(true);
      // Clear state to avoid re-showing on subsequent renders
      navigate('.', { replace: true, state: {} });
      // Auto-hide
      const t = setTimeout(() => setShowRouteToast(false), 3000);
      return () => clearTimeout(t);
    }
  }, [location?.state, navigate]);
  // Debug mode keyboard shortcut (Ctrl+Shift+D)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.ctrlKey && e.shiftKey && e.key === 'D') {
        e.preventDefault();
        setDebugMode(prev => !prev);
        console.log(`[LocalScribe] Debug mode ${!debugMode ? 'enabled' : 'disabled'}`);
      }
    };
    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [debugMode]);
  // RS-4: helpers for pinned sources per section
  const getPinnedIdsForSection = useCallback((sectionKey: string): string[] => {
    const s = activeNote?.sections?.find(s => s.key === sectionKey);
    return s?.pinnedSourceIds || [];
  }, [activeNote?.sections]);
  const unpinSourceFromSection = (sectionKey: string, sourceId: string) => {
    if (!activeNote) return;
    if (!activeNote.sections) activeNote.sections = [];
    const entry = activeNote.sections.find(s => s.key === sectionKey) || { key: sectionKey, include: true, pinnedSourceIds: [] };
    entry.pinnedSourceIds = (entry.pinnedSourceIds || []).filter(id => id !== sourceId);
    // write back
    const others = activeNote.sections.filter(s => s.key !== sectionKey);
    activeNote.sections = [...others, entry];
  };
  // Get current prompt envelope for debugging (uses buildPrompt)
  const getCurrentPromptEnvelope = useCallback(async () => {
    // Do not early-return here; keep hooks order consistent across renders.
    // Use the first included section as representative
    if (!activeNote) return null;
    const templateKey = activeNote.templateKey;
    const template = templateStore.getTemplateByKey(templateKey);
    const firstSectionKey = template?.sections?.find(s => notesStore.getIncludedSections(activeNote.id).has(s.key))?.key || 'content';
    try {
      const ctx = await buildSectionDraftContext(activeNote.id, templateKey, firstSectionKey);
      return buildPrompt(ctx);
    } catch (e) {
      console.error('Failed to build debug PromptEnvelope', e);
      return null;
    }
  }, [activeNote, templateStore, notesStore, buildSectionDraftContext]);
  // Setup clipboard guard (no popup UI; inline status handles feedback)
  useEffect(() => {
    clipboardGuardService.setToastHandlers(
      () => { },
      () => { }
    );
  }, []);
  useEffect(() => {
    if (copyStatusTimerRef.current !== null) {
      clearInterval(copyStatusTimerRef.current);
      copyStatusTimerRef.current = null;
    }
    if (!copyStatusExpiresAt) return;
    copyStatusTimerRef.current = window.setInterval(() => {
      if (!copyStatusExpiresAt) return;
      if (Date.now() >= copyStatusExpiresAt) {
        setCopyStatusExpiresAt(null);
      }
    }, 1000);
    return () => {
      if (copyStatusTimerRef.current !== null) {
        clearInterval(copyStatusTimerRef.current);
        copyStatusTimerRef.current = null;
      }
    };
  }, [copyStatusExpiresAt]);
  // Initialize included sections for notes
  useEffect(() => {
    if (activeNote && activeNote.templateKey) {
      const currentTemplate = templateStore.getTemplateByKey(activeNote.templateKey);
      if (currentTemplate && currentTemplate.sections && currentTemplate.sections.length > 0) {
        // Always ensure all sections are included by default
        const includedSections = notesStore.getIncludedSections(activeNote.id);
        // If any sections are missing from includedSections, add them
        currentTemplate.sections.forEach(section => {
          const sectionKey = section.key || section.name || 'content';
          if (!includedSections.has(sectionKey)) {
            notesStore.setSectionInclusion(activeNote.id, sectionKey, true);
          }
        });
      }
    }
  }, [activeNote?.id, templateStore, notesStore]);
  // Handle keyboard shortcuts (Quick Actions: mouse-only — shortcuts removed)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (!activeNote) return;
      const key = (e.key || '').toLowerCase();
      const target = e.target as HTMLElement;
      const inReferenceLibrariesModal = !!target?.closest?.('.reference-libraries-modal');
      if (inReferenceLibrariesModal && !e.ctrlKey && !e.metaKey) {
        return;
      }
      const isOutputSelectionActive = () => {
        const el = outputPaneRef.current?.getElement?.() || outputDivRef.current;
        if (!el) return false;
        const active = document.activeElement as HTMLElement | null;
        if (active && el.contains(active)) return true;
        const sel = window.getSelection();
        const anchorNode = sel?.anchorNode;
        if (anchorNode && el.contains(anchorNode)) return true;
        return false;
      };
      // Don't interfere with typing in inputs for non-modifier keys.
      const isTextArea = target.tagName === 'TEXTAREA';
      const isInput = target.tagName === 'INPUT';
      const isContentEditable = (target as HTMLElement).isContentEditable === true;
      if ((isTextArea || isInput || isContentEditable) && !e.ctrlKey && !e.metaKey) {
        return; // Let form fields handle their own key events
      }
      const shortcuts = settingsStore.getLegacySettings().shortcuts;

      // Generate/Regenerate (customizable in Settings > Shortcuts)
      if (eventMatchesShortcut(e, shortcuts.generate)) {
        e.preventDefault();
        handleGenerate();
      }
      // Export (customizable in Settings > Shortcuts)
      if (eventMatchesShortcut(e, shortcuts.export)) {
        e.preventDefault();
        handleExportClick();
      }
      // Next section (customizable in Settings > Shortcuts)
      if (eventMatchesShortcut(e, shortcuts.nextSection)) {
        e.preventDefault();
        // TODO: Implement next section navigation
        console.log('Next section');
      }
      // Previous section (customizable in Settings > Shortcuts)
      if (eventMatchesShortcut(e, shortcuts.prevSection)) {
        e.preventDefault();
        // TODO: Implement previous section navigation
        console.log('Previous section');
      }
      // Quick Actions shortcuts intentionally removed
      // Undo: Ctrl/Cmd+Z
      if ((e.ctrlKey || e.metaKey) && key === 'z' && !e.shiftKey) {
        // If output is active, use our custom output undo stack.
        if (isOutputSelectionActive()) {
          e.preventDefault();
          handleFormat('undo');
          return;
        }
        // For other contentEditable elements (like Clinical Input), let them handle their own undo.
        // Don't interfere - their handlers will use document.execCommand('undo').
        if (isContentEditable) {
          return; // Let the component's onKeyDown handler process this
        }
        // Otherwise, let the browser handle undo for textarea/input fields.
        return;
      }
      // Redo: Ctrl/Cmd+Y or Ctrl/Cmd+Shift+Z
      if ((e.ctrlKey || e.metaKey) && (key === 'y' || (key === 'z' && e.shiftKey))) {
        if (isOutputSelectionActive()) {
          e.preventDefault();
          handleRedo();
          return;
        }
        // For other contentEditable elements (like Clinical Input), let them handle their own redo.
        if (isContentEditable) {
          return; // Let the component's onKeyDown handler process this
        }
        return;
      }
      // Bold: Ctrl/Cmd+B
      if ((e.ctrlKey || e.metaKey) && key === 'b') {
        if (!isOutputSelectionActive()) return;
        e.preventDefault();
        handleFormat('bold');
      }
      // Italic: Ctrl/Cmd+I
      if ((e.ctrlKey || e.metaKey) && key === 'i') {
        if (!isOutputSelectionActive()) return;
        e.preventDefault();
        handleFormat('italic');
      }
      // Underline: Ctrl/Cmd+U
      if ((e.ctrlKey || e.metaKey) && key === 'u') {
        if (!isOutputSelectionActive()) return;
        e.preventDefault();
        handleFormat('underline');
      }
      // Indent: Tab
      if (e.key === 'Tab' && !e.shiftKey) {
        if (!isOutputSelectionActive()) return;
        e.preventDefault();
        handleFormat('indent');
      }
      // Outdent: Shift+Tab
      if (e.key === 'Tab' && e.shiftKey) {
        if (!isOutputSelectionActive()) return;
        e.preventDefault();
        handleFormat('outdent');
      }
    };
    // Capture phase so contentEditable handlers can't stop propagation before we see it.
    document.addEventListener('keydown', handleKeyDown, true);
    return () => document.removeEventListener('keydown', handleKeyDown, true);
  }, [activeNote, notesStore]);
  const handleGenerate = async () => {
    if (!activeNote) return;
    await handleGenerateWithMode();
  };
  // UI Overhaul: Undo/Redo handlers
  const saveToUndoStack = useCallback(() => {
    if (isUndoRedoAction.current) return;
    const el = outputPaneRef.current?.getElement?.() || outputDivRef.current;
    const currentHtml = el?.innerHTML || '';
    setUndoStack(prev => {
      // Avoid duplicate consecutive entries
      if (prev[prev.length - 1] === currentHtml) return prev;
      // Limit stack size to 50 entries
      const newStack = [...prev, currentHtml].slice(-50);
      return newStack;
    });
    setRedoStack([]); // Clear redo stack on new edit
  }, []);
  const handleUndo = useCallback(() => {
    const el = outputPaneRef.current?.getElement?.() || outputDivRef.current;
    const currentUndo = undoStackRef.current;
    if (currentUndo.length === 0 || !el) return;
    isUndoRedoAction.current = true;
    // Cancel any pending debounced checkpoint so it can't run after undo and wipe redo.
    if (outputUndoTimerRef.current !== null) {
      clearTimeout(outputUndoTimerRef.current);
      outputUndoTimerRef.current = null;
    }

    // Save current state to redo stack
    const nextRedo = [...redoStackRef.current, el?.innerHTML || ''].slice(-50);
    setRedoStack(nextRedo);
    redoStackRef.current = nextRedo;

    // Pop from undo stack and apply
    const newUndoStack = [...currentUndo];
    const previousState = newUndoStack.pop();
    setUndoStack(newUndoStack);
    undoStackRef.current = newUndoStack;

    if (previousState !== undefined) {
      el.innerHTML = previousState;
      setOutputHtml(previousState);
      outputLastCheckpointHtmlRef.current = previousState;
      outputPendingHtmlRef.current = previousState;
    }

    // Keep the guard on briefly to ignore any onInput events caused by DOM updates.
    window.setTimeout(() => { isUndoRedoAction.current = false; }, 200);
  }, []);
  const handleRedo = useCallback(() => {
    const el = outputPaneRef.current?.getElement?.() || outputDivRef.current;
    const currentRedo = redoStackRef.current;
    if (currentRedo.length === 0 || !el) return;
    isUndoRedoAction.current = true;
    // Cancel any pending debounced checkpoint so it can't run after redo and corrupt stacks.
    if (outputUndoTimerRef.current !== null) {
      clearTimeout(outputUndoTimerRef.current);
      outputUndoTimerRef.current = null;
    }

    // Save current state to undo stack
    const nextUndo = [...undoStackRef.current, el?.innerHTML || ''].slice(-50);
    setUndoStack(nextUndo);
    undoStackRef.current = nextUndo;

    // Pop from redo stack and apply
    const newRedoStack = [...currentRedo];
    const nextState = newRedoStack.pop();
    setRedoStack(newRedoStack);
    redoStackRef.current = newRedoStack;

    if (nextState !== undefined) {
      el.innerHTML = nextState;
      setOutputHtml(nextState);
      outputLastCheckpointHtmlRef.current = nextState;
      outputPendingHtmlRef.current = nextState;
    }

    // Keep the guard on briefly to ignore any onInput events caused by DOM updates.
    window.setTimeout(() => { isUndoRedoAction.current = false; }, 200);
  }, []);
  const handleFormat = (format: string) => {
    // Handle undo/redo specially
    if (format === 'undo') {
      // Flush pending edits into the undo stack, but don't clear redo history.
      // Otherwise a new undo action would wipe redo and make redo appear to only advance one step.
      flushOutputUndoCheckpoint({ preserveRedo: true });
      handleUndo();
      return;
    }
    if (format === 'redo') {
      handleRedo();
      return;
    }
    // Prefer rich-text formatting on the output editor when available
    const el = outputPaneRef.current?.getElement?.() || outputDivRef.current;
    if (renderMode === 'plain' && el) {
      // Save state before formatting for undo
      saveToUndoStack();

      el.focus();
      // Native <select> interactions can steal focus and clear selection.
      // Restore the last known selection in the output editor when needed.
      const sel = window.getSelection();
      const hasRangeInEl = (() => {
        if (!sel || sel.rangeCount === 0) return false;
        const anchorNode = sel.anchorNode;
        return !!anchorNode && el.contains(anchorNode);
      })();
      if (!hasRangeInEl && lastOutputSelectionRef.current) {
        try {
          sel?.removeAllRanges();
          sel?.addRange(lastOutputSelectionRef.current);
        } catch { }
      }
      const map: Record<string, () => void> = {
        bold: () => document.execCommand('bold'),
        italic: () => document.execCommand('italic'),
        underline: () => document.execCommand('underline'),
        strikethrough: () => document.execCommand('strikeThrough'),
        bullets: () => document.execCommand('insertUnorderedList'),
        numbered: () => document.execCommand('insertOrderedList'),
        indent: () => document.execCommand('indent'),
        outdent: () => document.execCommand('outdent'),
        paragraph: () => document.execCommand('formatBlock', false, 'P'),
        h1: () => document.execCommand('formatBlock', false, 'H1'),
        h2: () => document.execCommand('formatBlock', false, 'H2'),
        h3: () => document.execCommand('formatBlock', false, 'H3'),
        link: () => {
          const url = window.prompt('Enter URL', 'https://');
          if (url) document.execCommand('createLink', false, url);
        },
        clear: () => document.execCommand('removeFormat'),
        // New: Text alignment
        'align-left': () => document.execCommand('justifyLeft'),
        'align-center': () => document.execCommand('justifyCenter'),
        'align-right': () => document.execCommand('justifyRight'),
        'align-justify': () => document.execCommand('justifyFull'),
      };
      if (map[format]) {
        map[format]();
        // Capture updated HTML after command
        setOutputHtml(el.innerHTML);
        scheduleOutputUndoCheckpoint(el.innerHTML);
      }
      return;
    }
    // Fallback to markdown insertion for plain text inputs if needed
    if (!activeNote || !textareaRef.current) return;
    const textarea = textareaRef.current;
    const start = textarea.selectionStart;
    const end = textarea.selectionEnd;
    const selectedText = activeNote.draft.substring(start, end);
    let newText = '';
    switch (format) {
      case 'bold': newText = `**${selectedText}**`; break;
      case 'italic': newText = `*${selectedText}*`; break;
      case 'underline': newText = `__${selectedText}__`; break;
      case 'strikethrough': newText = `~~${selectedText}~~`; break;
      // removed: inline code and blockquote formatting
      case 'link': newText = selectedText ? `[${selectedText}](https://)` : `[link text](https://)`; break;
      case 'bullets': newText = selectedText.split('\n').map(line => `• ${line}`).join('\n'); break;
      case 'numbered': newText = selectedText.split('\n').map((line, i) => `${i + 1}. ${line}`).join('\n'); break;
      case 'indent': newText = selectedText.split('\n').map(line => `  ${line}`).join('\n'); break;
      case 'outdent': newText = selectedText.split('\n').map(line => line.replace(/^  /, '')).join('\n'); break;
      case 'paragraph': newText = selectedText.split('\n').map(l => l.trim()).filter(Boolean).join('\n\n'); break;
      case 'h1': newText = selectedText.split('\n').map(line => `# ${line}`).join('\n'); break;
      case 'h2': newText = selectedText.split('\n').map(line => `## ${line}`).join('\n'); break;
      case 'h3': newText = selectedText.split('\n').map(line => `### ${line}`).join('\n'); break;
      case 'clear':
        newText = selectedText
          .replace(/^([>#*\-\d\.\s]+)/gm, '')
          .replace(/\*\*([^*]+)\*\*/g, '$1')
          .replace(/\*([^*]+)\*/g, '$1')
          .replace(/__([^_]+)__/g, '$1')
          .replace(/_([^_]+)_/g, '$1')
          .replace(/~~([^~]+)~~/g, '$1')
          .replace(/`([^`]+)`/g, '$1')
          .replace(/\[(.*?)\]\((.*?)\)/g, '$1');
        break;
      default: return;
    }
    const newDraft = activeNote.draft.substring(0, start) + newText + activeNote.draft.substring(end);
    notesStore.setDraft(activeNote.id, newDraft);
    setTimeout(() => { textarea.setSelectionRange(start + newText.length, start + newText.length); textarea.focus(); }, 0);
  };
  const getStyleCardItems = (): DropdownItem[] => (
    styleCardsStore.styleCards.map(card => ({
      id: card.id,
      label: card.isCustom ? `${card.name} (Custom)` : card.name,
      value: card.id,
      description: card.description,
      badge: card.isCustom ? 'Custom' : undefined,
      disabled: false
    }))
  );
  const getStyleCardValue = (): string => {
    return activeNote?.styleCardId || activeResolvedStyle.card?.id || '';
  };
  const handleDraftStyleChange = (styleCardId: string) => {
    if (!activeNote) return;
    const styleCard = styleCardsStore.getStyleCardById(styleCardId);
    if (!styleCard) return;
    notesStore.setStyleCardOverride(activeNote.id, styleCard.id, styleCard.name);
  };
  const handleResetDraftStyle = () => {
    if (!activeNote) return;
    notesStore.setStyleCardOverride(activeNote.id, null);
  };
  const handleAppendModeChange = (checked: boolean) => {
    if (!activeNote) return;
    notesStore.setAppendMode(activeNote.id, checked);
  };
  const handleSectionInclusionChange = (sectionKey: string, include: boolean) => {
    if (!activeNote) return;
    notesStore.setSectionInclusion(activeNote.id, sectionKey, include);
    // If a section is excluded, remove its header and content from the draft
    if (!include) {
      const currentTemplate = templateStore.getTemplateByKey(activeNote.templateKey);
      if (!currentTemplate?.sections) return;
      // Build a new draft excluding the removed section
      const sectionContents: { [key: string]: string } = {};
      currentTemplate.sections.forEach(section => {
        const key = section.key || section.name || 'Content';
        if (key === sectionKey) {
          sectionContents[key] = '';
        } else {
          sectionContents[key] = extractSectionContent(activeNote.draft || '', section, currentTemplate.sections);
        }
      });
      const draftSections: string[] = [];
      currentTemplate.sections.forEach(section => {
        const key = section.key || section.name || 'Content';
        const content = sectionContents[key];
        if (content && content.length > 0) {
          const level = (section as any).level || 1;
          const prefix = level === 2 ? '###' : level === 3 ? '####' : '##';
          draftSections.push(`${prefix} ${section.title || section.name || 'Content'}`);
          draftSections.push(content);
          // separator will be added below between entries
        }
      });
      // Insert a single blank line between section blocks
      const compact = draftSections.reduce<string[]>((acc, item, idx) => {
        acc.push(item);
        const isLast = idx >= draftSections.length - 1;
        const nextIsHeader = !isLast && (idx % 2 === 1); // after each content block
        if (nextIsHeader) acc.push('');
        return acc;
      }, []);
      const newDraft = compact.join('\n');
      notesStore.setDraft(activeNote.id, newDraft);
    }
  };
  // Extract content for a specific section from the draft
  const extractSectionContent = (draft: string, section: any, allSections?: any[]): string => {
    if (!draft || !section) return '';
    const sectionTitle = section.title || section.name || 'Content';
    const allTitles = new Set(
      (allSections || []).map(s => (s.title || s.name || 'Content'))
    );
    const lines = draft.split('\n');
    let inSection = false;
    let sectionContent: string[] = [];
    for (const line of lines) {
      const trimmedLine = line.trim();
      // Start of target section
      if (!inSection && (
        trimmedLine === sectionTitle ||
        trimmedLine === `# ${sectionTitle}` ||
        trimmedLine === `## ${sectionTitle}` ||
        trimmedLine === `### ${sectionTitle}` ||
        trimmedLine === `#### ${sectionTitle}` ||
        trimmedLine === `${sectionTitle}:` ||
        trimmedLine === `${sectionTitle} -` ||
        trimmedLine === `${sectionTitle} –` ||
        trimmedLine === `${sectionTitle} —`
      )) {
        inSection = true;
        continue; // Skip the header line
      }
      if (inSection) {
        // Stop when we hit the start of any other known section title
        if (allTitles.has(trimmedLine) ||
          trimmedLine.startsWith('# ') ||
          trimmedLine.startsWith('## ') ||
          trimmedLine.startsWith('### ') ||
          trimmedLine.startsWith('#### ') ||
          /:\s*$/.test(trimmedLine)) {
          break;
        }
        sectionContent.push(line);
      }
    }
    // Preserve exact content (no trim) to keep trailing spaces/newlines
    return sectionContent.join('\n');
  };
  const handleRegenerateModeChange = (mode: 'append' | 'overwrite' | 'new-revision') => {
    if (!activeNote) return;
    notesStore.setRegenerateMode(activeNote.id, mode);
  };
  const stripEchoedRefineDraft = (rawText: string, existingDraft: string): string => {
    const text = (rawText || '').trim();
    const draft = (existingDraft || '').trim();
    if (!text) return text;
    const stripBoilerplate = (input: string): string => {
      let cleaned = (input || '').trim();
      // Drop common preambles
      cleaned = cleaned.replace(/^\s*(Refined|Revised|Updated)\s+draft\s*:\s*/i, '');
      cleaned = cleaned.replace(/^\s*(Here(?:'|’)s)?\s*(the\s+)?(refined|revised|updated)\s+(draft|version)\s*:\s*/i, '');
      // If the model wrapped the entire output in a single code fence, unwrap it.
      cleaned = cleaned.replace(/^\s*```(?:markdown|md|text)?\s*\n([\s\S]*?)\n```\s*$/i, '$1');
      // Also strip stray leading/trailing fences if present.
      cleaned = cleaned.replace(/^\s*```(?:markdown|md|text)?\s*/i, '');
      cleaned = cleaned.replace(/```\s*$/i, '');
      return cleaned.trim();
    };
    // If we don't have a draft (non-refine path), still normalize boilerplate.
    if (!draft) return stripBoilerplate(text);
    // If the model echoed the draft verbatim inside its output, strip that echoed region.
    // Common failure mode: output includes the prompt block "Draft to edit:" followed by the full original draft.
    const draftIdx = text.indexOf(draft);
    if (draftIdx === -1) return stripBoilerplate(text);
    // Try to remove from the nearest "Draft to edit:" label preceding the echoed draft.
    const label = 'Draft to edit:';
    const labelIdx = text.lastIndexOf(label, draftIdx);
    const removeStart = labelIdx !== -1 ? labelIdx : draftIdx;
    const removeEnd = draftIdx + draft.length;
    const withoutEcho = (text.slice(0, removeStart) + text.slice(removeEnd)).trim();
    const cleaned = stripBoilerplate(withoutEcho);
    return cleaned || draft;
  };
  const syncVersionContentRef = useRef<(versionId: string | null, nextContent: string) => void>(() => { });
  const syncVersionContent = useCallback((versionId: string | null, nextContent: string) => {
    syncVersionContentRef.current(versionId, nextContent);
  }, []);
  const stopGenerationForNote = useCallback(async (noteId: string) => {
    const runNote = notesStore.notes.find((note) => note.id === noteId) || null;
    const activeRunId = (activeNote?.id === noteId ? currentRunIdRef.current : generationQueueStore.getRunIdForNote(noteId)) || null;
    const t = templateStore.getTemplateByKey(runNote?.templateKey || '');
    const sectionKeys: string[] = t?.sections?.map((s: any) => s.key) || ['content'];
    const streamedPartialRaw = stripEndNoteSentinel(generationQueueStore.getStreamText(activeRunId)).trim();
    const streamedPartial = streamedPartialRaw && runNote
      ? normalizeGeneratedContentForDisplay(streamedPartialRaw, t).trim()
      : streamedPartialRaw;

    await Promise.allSettled(
      sectionKeys.map((sk) => cancelGeneration(noteId, sk, activeRunId))
    );

    generationQueueStore.cancelActive(noteId);
    generationQueueStore.cancelPending(noteId);

    if (modelSettingsStore.hasPendingRuntimeReload) {
      try {
        await modelSettingsStore.flushPendingRuntimeReloadIfNeeded();
      } catch (error) {
        console.warn('[Editor] Failed to flush pending runtime reload after stop:', error);
      }
    } else if (modelSettingsStore.status !== 'ready' && modelSettingsStore.currentModel?.path) {
      try {
        await modelSettingsStore.reloadCurrentModel({ source: 'stop_generation_recover' });
      } catch (error) {
        console.warn('[Editor] Failed to recover model after stop:', error);
      }
    }

    generationQueueStore.jobs
      .filter(job => job.noteId === noteId)
      .forEach(job => {
        delete queuedOverridesRef.current[job.id];
      });
    const stopTargetVersionId = activeNote?.id === noteId ? generationTargetVersionIdRef.current : null;
    if (activeNote?.id === noteId) {
      currentRunIdRef.current = null;
      setCurrentRunId(null);
      generationTargetVersionIdRef.current = null;
      generationOriginVersionIdRef.current = null;
    }
    if (streamedPartial.length > 0 && runNote) {
      // A draft cut off mid-sentence can read as complete ("denied suicidal or homicidal").
      const unfinished = `${streamedPartial}\n\n[This draft was stopped before it was finished.]`;
      notesStore.setDraft(runNote.id, unfinished, true);
      syncVersionContentForNote(runNote.id, stopTargetVersionId, unfinished);
    }
    notesStore.updateJobPhase(noteId, 'idle');
  }, [activeNote?.id, generationQueueStore, modelSettingsStore, notesStore, outputSessionStore, syncVersionContentForNote, templateStore]);

  useEffect(() => {
    const handler = (event: Event) => {
      const custom = event as CustomEvent<{ runId?: string; signals?: string[] }>;
      const eventRunId = custom?.detail?.runId || null;
      if (!eventRunId || eventRunId !== currentRunIdRef.current) return;
      if (!activeNote?.id) return;

      const signals = custom?.detail?.signals || [];
      troubleshootingStore.addEvent(
        'GPU_OUTPUT_CORRUPT',
        'gpu',
        'Streaming output looked corrupted; generation auto-stopped to prevent gibberish.',
        'error',
        {
          runId: eventRunId,
          model: modelSettingsStore.currentModel?.name || null,
          gpuLayers: modelSettingsStore.gpuLayers,
          processingEngine: settingsStore.getSetting<'auto' | 'gpu' | 'cpu'>('processingEngine', 'auto'),
          corruptionSignals: signals
        }
      );

      void modelSettingsStore.recordBadRun('streaming_output_corrupt', 'severe');
      if (modelSettingsStore.lastStabilityDecision) {
        modelSettingsStore.showStabilityNotice(
          'stall',
          modelSettingsStore.lastStabilityDecision,
          activeNote.id,
          'LocalScribe stopped this draft because the output stream looked corrupted under load. Auto will choose a safer mode next time on this device.'
        );
      }
      notesStore.setError(activeNote.id, 'Generation auto-stopped because output appeared corrupted. Lower GPU layers and retry.');
      void stopGenerationForNote(activeNote.id);
    };

    window.addEventListener('llm-corruption-detected', handler as EventListener);
    return () => window.removeEventListener('llm-corruption-detected', handler as EventListener);
  }, [activeNote?.id, notesStore, stopGenerationForNote]);

  useEffect(() => {
    const handler = (e: Event) => {
      const detail = (e as CustomEvent).detail as {
        timedOutIds?: string[];
        timedOutNames?: string[];
        skippedOverBudgetIds?: string[];
        skippedOverBudgetNames?: string[];
      } | undefined;
      const timedOut = detail?.timedOutIds?.length || 0;
      const parts: string[] = [];
      if (timedOut > 0) {
        const timedOutLabel = (detail?.timedOutNames || []).slice(0, 2).join(', ');
        parts.push(
          timedOutLabel
            ? `${timedOutLabel}${timedOut > 2 ? ` and ${timedOut - 2} more` : ''} took too long to index and ${timedOut > 1 ? 'were' : 'was'} skipped`
            : `${timedOut} attachment${timedOut > 1 ? 's' : ''} took too long to index and ${timedOut > 1 ? 'were' : 'was'} skipped`
        );
      }
      if (parts.length > 0) {
        showToast(`${parts.join('; ')}.`, 'warning', 7000);
      }
    };
    window.addEventListener('rag-attachments-skipped', handler);
    return () => window.removeEventListener('rag-attachments-skipped', handler);
  }, [showToast]);

  const generateWithOverrides = async (
    overrides?: GenerationOverridePayload,
    opts?: { fromQueueActive?: boolean; queuedRequest?: QueuedGenerationRequest }
  ) => {
    if (!activeNote) return;
    const queuedRequest = opts?.queuedRequest;
    const suppliedOverrides: GenerationOverridePayload = queuedRequest?.overrides || overrides || {};
    // Freeze the editor choice when a run is submitted, including queued runs.
    const editorThinkingOverride = thinkingOverrides[activeNote.id];
    const effectiveOverrides: GenerationOverridePayload = opts?.fromQueueActive || editorThinkingOverride === undefined
      ? suppliedOverrides
      : { ...suppliedOverrides, generationOptions: { ...suppliedOverrides.generationOptions, thinkingEnabled: editorThinkingOverride } };
    const snapshot = queuedRequest?.snapshot;
    const route: GenerationRouteState = queuedRequest?.route || {
      noteId: activeNote.id,
      targetVersionId: generationTargetVersionIdRef.current,
      originVersionId: generationOriginVersionIdRef.current,
    };
    const runNoteId = route.noteId || activeNote.id;
    const runNote = notesStore.notes.find((candidate) => candidate.id === runNoteId);
    if (!runNote) return;
    const isRunNoteActive = activeNote.id === runNoteId;
    const runOutputSession = outputSessionStore.getNoteState(runNoteId);
    const runActiveOutputVersion = route.targetVersionId
      ? (runOutputSession?.versions.find((version) => version.id === route.targetVersionId) || null)
      : (runOutputSession?.activeVersionId
        ? (runOutputSession.versions.find((version) => version.id === runOutputSession.activeVersionId) || null)
        : null);
    const setVisibleRunId = (nextRunId: string | null) => {
      if (!isRunNoteActive) return;
      currentRunIdRef.current = nextRunId;
      setCurrentRunId(nextRunId);
    };
    const syncVersionForRun = (versionId: string | null, nextContent: string) => {
      outputSessionStore.updateVersions(runNoteId, (prev) => {
        if (versionId) {
          let matched = false;
          const updated = prev.map((version) => {
            if (version.id !== versionId) return version;
            matched = true;
            return { ...version, content: nextContent };
          });
          if (matched) return updated;
        }
        const fallbackVersionId = route.targetVersionId || outputSessionStore.getNoteState(runNoteId)?.activeVersionId || null;
        if (!fallbackVersionId) return prev;
        return prev.map((version) =>
          version.id === fallbackVersionId ? { ...version, content: nextContent } : version
        );
      });
    };
    const restoreTargetSelection = (targetVersionId: string | null) => {
      if (!targetVersionId || !route.originVersionId || targetVersionId === route.originVersionId) return;
      outputSessionStore.setActiveVersionId(runNoteId, targetVersionId);
      outputSessionStore.setViewedVersionId(runNoteId, null);
    };
    const pruneFailedEmptyTargetVersion = (failedTargetId: string | null, originVersionId: string | null) => {
      if (!failedTargetId) return;
      let removedEmptyVersion = false;
      outputSessionStore.updateVersions(runNoteId, (prev) => {
        const failedVersion = prev.find((version) => version.id === failedTargetId);
        if (!failedVersion || String(failedVersion.content || '').trim().length > 0) {
          return prev;
        }
        removedEmptyVersion = true;
        return prev.filter((version) => version.id !== failedTargetId);
      });
      if (removedEmptyVersion) {
        outputSessionStore.setActiveVersionId(runNoteId, originVersionId);
        outputSessionStore.setViewedVersionId(runNoteId, null);
      }
    };
    // Debounce: prevent multiple calls within 1 second
    const now = Date.now();
    if (now - lastGenerateCallRef.current < 1000) {
      if (EDITOR_VERBOSE_LOGS) {
        console.log('[Editor] Generation call debounced, ignoring');
      }
      return;
    }
    lastGenerateCallRef.current = now;
    if (EDITOR_VERBOSE_LOGS) {
        console.log('[Editor] handleGenerateWithMode called:', {
        noteId: runNote.id,
        currentPhase: runNote.jobPhase,
        isGenerating,
        hasGeneratedContent: runNote.hasGeneratedContent
      });
    }
    const requestedOperation = (effectiveOverrides?.generationOptions as any)?.operation;
    const consumesTrialDraftCredit = requestedOperation !== 'refine' && requestedOperation !== 'transform';
    if (!licenseStore.isLicensed && consumesTrialDraftCredit && !usageStore.canStartNewDraft) {
      showToast(
        'Create New Draft is unavailable in the current test plan override. Refine and Create New Document From are still available.',
        'warning',
        4200
      );
      return;
    }
    const requestedTemplateKey: string = snapshot?.requestedTemplateKey || (effectiveOverrides?.generationOptions as any)?.templateKey || runNote.templateKey;
    if (!licenseStore.canUseTemplate(requestedTemplateKey)) {
      showToast('That template is unavailable in the current test plan override.', 'warning');
      return;
    }
    if (!licenseStore.canUseFeature('studio_model')) {
      const currentModelKey = `${modelSettingsStore.currentModel?.name || ''} ${modelSettingsStore.currentModel?.path || ''}`;
      const currentTier = getModelTier(currentModelKey)?.tier;
      if (currentTier === 'studio' && !/iq3_xxs/i.test(currentModelKey)) {
        const proCandidate = modelSettingsStore.availableModels.find((m) => {
          return isQwen35ProModel(`${m.name} ${m.path}`);
        });
        if (!proCandidate?.path) {
          showToast('Pro model is required on this plan. Download the Pro model in Settings.', 'warning', 4200);
          window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'models' } }));
          return;
        }
        try {
          await modelSettingsStore.loadModel(proCandidate.path, { source: 'license_enforce_pro_model' });
        } catch (error) {
          showToast('Could not switch to Pro model. Open Settings > Models.', 'warning', 4200);
          return;
        }
      }
    }
    // Check if model is ready before proceeding
    if (modelSettingsStore.status !== 'ready') {
      try {
        await modelSettingsStore.reloadCurrentModel({ source: 'generate-recover' });
      } catch (e) {
        console.warn('[Editor] Model recover load failed:', e);
      }

      const statusAfterReload = String(modelSettingsStore.status);
      if (statusAfterReload !== 'ready') {
        if (opts?.fromQueueActive) {
          notesStore.updateJobPhase(runNoteId, 'queued');
          return;
        }
        const noInferenceDownloaded = !hasInferenceModelSetupEvidence;
        if (noInferenceDownloaded) {
          setModelSetupTargetTab('models');
          setModelSetupMessage(
            hasActiveInferenceModelDownload
              ? 'A draft model download is still in progress. Open Settings to finish the download before creating drafts.'
              : 'No draft model is installed yet. Download one in Settings to create drafts.'
          );
        } else {
          setModelSetupTargetTab('troubleshoot');
          setModelSetupMessage('A draft model is installed but the AI engine is not ready. Open Troubleshooting to restart and re-check model load state.');
        }
        setShowModelSetupConfirm(true);
        return;
      }
    }

    if (!opts?.fromQueueActive && modelSettingsStore.hasPendingRuntimeReload) {
      try {
        await modelSettingsStore.flushPendingRuntimeReloadIfNeeded();
      } catch (error) {
        console.warn('[Editor] Pending runtime reload flush failed before generation:', error);
      }
    }

    // If mid-generation, confirm cancel + restart
    if (isGenerating && !opts?.fromQueueActive) {
      const proceed = window.confirm('A generation is currently running. Starting a new one will cancel the current run. Continue?');
      if (!proceed) return;
      await stopGenerationForNote(runNoteId);
    }
    let job = generationQueueStore.activeJob;
    if (opts?.fromQueueActive) {
      if (!job || job.noteId !== runNoteId) {
        return;
      }
    } else {
      // Enqueue job across all notes (single active generation globally)
      job = generationQueueStore.enqueue(runNoteId);
      // Always set the runId immediately so streaming listeners can attach
      // even while the job is queued/pending.
      setVisibleRunId(job.runId);
      if (job.status === 'pending') {
        queuedOverridesRef.current[job.id] = await buildQueuedRequest(effectiveOverrides, route);
        notesStore.updateJobPhase(runNoteId, 'queued');
        return;
      }
    }
    if (!ensureAttachmentsReadyForGeneration(runNoteId, !opts?.fromQueueActive)) {
      generationQueueStore.blockOnAttachments(runNoteId);
      queuedOverridesRef.current[job.id] = queuedOverridesRef.current[job.id] || await buildQueuedRequest(effectiveOverrides, route);
      notesStore.updateJobPhase(runNoteId, 'queued');
      return;
    }
    if (opts?.fromQueueActive) {
      delete queuedOverridesRef.current[job.id];
    }
    setVisibleRunId(job.runId);
    const regenerateMode = notesStore.getRegenerateMode(runNoteId);
    const includedSections = snapshot?.includedSections
      ? new Set(snapshot.includedSections)
      : notesStore.getIncludedSections(runNoteId);
    // Convert mode from notesStore format to GenerationOptions format
    const modeMap: Record<string, 'append' | 'overwrite' | 'new_revision'> = {
      'append': 'append',
      'overwrite': 'overwrite',
      'new-revision': 'new_revision'
    };
    const runTargetVersionId = route.targetVersionId ?? null;
    const runOriginVersionId = route.originVersionId ?? null;
    const thinkingVersionId = runTargetVersionId || runOutputSession?.activeVersionId;
    const runThinkingEnabled = effectiveOverrides.generationOptions?.thinkingEnabled ?? templateUsesThinking(templateStore.getTemplateByKey(requestedTemplateKey));
    if (thinkingVersionId) {
      const thinkingEnabled = runThinkingEnabled;
      outputSessionStore.updateVersions(runNoteId, (versions) => versions.map((version) => version.id === thinkingVersionId ? { ...version, thinkingEnabled } : version));
      generationThinkingStore.start(runNoteId, thinkingVersionId, job.runId, thinkingEnabled);
    }
    const getScopedStreamedContent = () =>
      stripEndNoteSentinel(generationQueueStore.getStreamText(job?.runId)).trim();
    const recordUsageSnapshot = (result: any, finalContent: string) => {
      try {
        const stats = generationQueueStore.getStreamStats(job?.runId);
        const msTotal = Math.max(1, Math.round(result?.processingTime ?? (runNote.jobStartedAt ? Date.now() - runNote.jobStartedAt : 0)));
        const msFirstToken = stats?.firstTokenAt
          ? Math.max(0, Math.round(stats.firstTokenAt - stats.startedAt))
          : msTotal;
        const tokensOut = Math.max(0, Math.round(result?.tokensUsed ?? approxTokens(finalContent || '')));
        const operation = (effectiveOverrides?.generationOptions as any)?.operation;
        const isRefine = operation === 'refine' || operation === 'transform';

        usageStore.recordGeneration({
          at: Date.now(),
          gens: 1,
          tokensOut,
          msFirstToken,
          msTotal,
          templateKey: (requestedTemplateKey as any) || 'soap',
          engine: 'performance',
          retries: 0,
          upgraded: false,
          refineCount: isRefine ? 1 : 0,
          trialEligible: !isRefine
        });
      } catch (e) {
        console.warn('[Usage] Failed to record generation metrics', e);
      }
    };
    const logPassStart = (runId: string, startedAtEpochMs: number) => {
      console.info(
        `[Editor][Generation] pass1 started | runId=${runId} | at=${new Date(startedAtEpochMs).toISOString()}`
      );
    };
    const logPassMetrics = (
      startedAtMs: number,
      startedAtEpochMs: number,
      content: string,
      runId: string
    ) => {
      const elapsedMs = Math.max(1, Math.round(performance.now() - startedAtMs));
      const elapsedSec = elapsedMs / 1000;
      const tokenEstimate = Math.max(0, approxTokens(content || ''));
      const tokPerSec = elapsedSec > 0 ? Number((tokenEstimate / elapsedSec).toFixed(2)) : 0;
      const endedAtEpochMs = Date.now();
      const streamStats = generationQueueStore.getStreamStats(runId);
      const firstTokenEpochMs = streamStats?.firstTokenAt || null;
      const ttftMs = firstTokenEpochMs != null ? Math.max(0, firstTokenEpochMs - startedAtEpochMs) : null;
      console.info(
        `[Editor][Generation] pass1 timing: ${elapsedMs}ms | ~${tokenEstimate} tokens | ${tokPerSec} tok/s | runId=${runId}`
      );
      console.info('[Editor][Generation] pass1 timestamps', {
        pass: 'pass1',
        runId,
        startedAt: new Date(startedAtEpochMs).toISOString(),
        firstTokenAt: firstTokenEpochMs != null ? new Date(firstTokenEpochMs).toISOString() : null,
        endedAt: new Date(endedAtEpochMs).toISOString(),
        ttftMs,
        wallMs: Math.max(0, endedAtEpochMs - startedAtEpochMs),
      });
    };
    const failEmptyGeneration = (draftContext: any) => {
      const noteAttachments = sessionAttachmentsStore.getAttachmentsByNoteId(runNoteId);
      const attachmentContextContent = String(draftContext?.attachmentContext?.content || '').trim();
      const hasAttachmentIds = Array.isArray(draftContext?.attachmentContext?.attachmentIds)
        && draftContext.attachmentContext.attachmentIds.length > 0;
      const hasAttachments = noteAttachments.length > 0;
      const message = hasAttachments && (hasAttachmentIds || attachmentContextContent.length === 0)
        ? 'Generation produced no output. One or more attached files may have no usable extracted text yet. Remove failed or empty attachments, or wait for extraction to finish, then try again.'
        : 'Generation produced no output. Please try again.';

      notesStore.setError(runNoteId, message);
      notesStore.updateJobPhase(runNoteId, 'idle');
      generationQueueStore.complete(job.id, 'error');
      pruneFailedEmptyTargetVersion(runTargetVersionId, runOriginVersionId);
      setVisibleRunId(null);
      if (isRunNoteActive) {
        generationTargetVersionIdRef.current = null;
        generationOriginVersionIdRef.current = null;
      }
      showToast(message, 'warning', 7000);
    };
    const resolveBaseDraftContext = async () => {
      if (opts?.fromQueueActive) {
        return await buildSectionDraftContext(runNoteId, requestedTemplateKey, 'content');
      }
      if (snapshot?.draftContext) {
        return { ...snapshot.draftContext };
      }
      return await buildSectionDraftContext(runNoteId, requestedTemplateKey, 'content');
    };
    try {
      // Set initial phase to queued
      notesStore.updateJobPhase(runNoteId, 'queued');
      // Generate content for each included section
      const generatedSections: string[] = [];
      // Get template sections
      const template = templateStore.getTemplateByKey(requestedTemplateKey);
      if (!template?.sections) {
        // Fallback for templates without sections
        const baseCtx = await resolveBaseDraftContext();
        const draftContext = {
          ...baseCtx,
          includedSections,
          instructionOverride: snapshot?.instructionOverride ?? notesStore.getSectionInstruction(runNoteId, 'content'),
          noteId: runNoteId
        } as any;
        const suppressClinicalContext = Boolean((effectiveOverrides?.generationOptions as any)?.suppressClinicalContext);
        if (suppressClinicalContext) {
          draftContext.authorNotes = '';
          draftContext.measuresMarkdown = '';
          if (draftContext.attachmentContext) {
            draftContext.attachmentContext = {
              ...draftContext.attachmentContext,
              content: '',
              tokensUsed: 0,
              attachmentIds: [],
              summary: 'Attachments suppressed'
            };
          }
        } else {
          // Optional: include "Additional clinical content" if the user provided any.
          // This is never required; it just appends extra context in a clearly labeled way.
          const extraClinical = snapshot?.additionalClinicalContext ?? (createFromAdditionalContext || '').trim();
          if (extraClinical) {
            const prefix = (draftContext.authorNotes || '').trim() ? `${String(draftContext.authorNotes).trim()}\n\n` : '';
            draftContext.authorNotes = `${prefix}Additional clinical content:\n${extraClinical}`;
          }
        }
        const generationOptions = {
          templateKey: requestedTemplateKey,
          sectionKey: 'content',
          mode: effectiveOverrides?.forceMode || modeMap[regenerateMode] || 'append',
          includedSections,
          customStyleText: '',
          styleCardName: snapshot?.styleCardName ?? runNote.styleCardName,
          noteId: runNoteId,
          ...(effectiveOverrides?.generationOptions || {}),
          // Force streaming + run scoping even if overrides contained undefined values.
          stream: true,
          runId: job.runId,
          thinkingEnabled: runThinkingEnabled,
        };
        // Phase transition: queued → retrieving
        notesStore.updateJobPhase(runNoteId, 'retrieving');
        await new Promise(resolve => setTimeout(resolve, 100)); // Brief delay for UX
        // Phase transition: retrieving → assembling
        notesStore.updateJobPhase(runNoteId, 'assembling');
        await new Promise(resolve => setTimeout(resolve, 100)); // Brief delay for UX
        // Phase transition: assembling → writing
        notesStore.updateJobPhase(runNoteId, 'writing');
        const pass1StartedAt = performance.now();
        const pass1StartedAtEpochMs = Date.now();
        logPassStart(String(job.runId), pass1StartedAtEpochMs);
        const result = await generateSection(draftContext, generationOptions as any);
        // Persist final content.
        // Some streaming paths may emit tokens but return an empty final `result.content`.
        const streamedFallback = getScopedStreamedContent();
        let finalContent = (result?.content ?? '').trim() ? (result!.content) : streamedFallback;
        const refineExistingDraft = (effectiveOverrides?.generationOptions as any)?.existingDraft as string | undefined;
        if (refineExistingDraft && String(finalContent).trim()) {
          finalContent = stripEchoedRefineDraft(String(finalContent), refineExistingDraft);
        }
        if (finalContent != null && String(finalContent).trim().length > 0) {
          // Check if this is a hallucination review completion
          const refineInstruction = (effectiveOverrides?.generationOptions as any)?.refineInstruction as string | undefined;
          const isHallucinationReview = refineInstruction === hallucinationReviewInstruction;

          if (isHallucinationReview) {
            // This is a hallucination review result - add as addendum to current draft
            const currentDraft = (runActiveOutputVersion?.content || runNote.draft || '').trim();

            const addendum = `\n\n## Hallucination Review Report\n${finalContent}`;
            const draftWithAddendum = currentDraft + addendum;

            // Update the draft with the addendum
            notesStore.setDraft(runNoteId, draftWithAddendum, true);
            const targetId = runTargetVersionId || route.targetVersionId || runOutputSession?.activeVersionId || null;
            syncVersionForRun(targetId, draftWithAddendum);

            // Store hallucination review state and enable fix button
            if (isRunNoteActive) {
              setHallucinationReview({
                report: finalContent,
                timestamp: new Date(),
                hasFindings: finalContent.toLowerCase().includes('inference') || finalContent.toLowerCase().includes('error')
              });
            }
          } else {
            // Normal content persistence
            notesStore.setDraft(runNoteId, finalContent, true);
            const targetId = runTargetVersionId || route.targetVersionId || runOutputSession?.activeVersionId || null;
            syncVersionForRun(targetId, finalContent);
            restoreTargetSelection(targetId);
          }

          recordUsageSnapshot(result, String(finalContent));
          logPassMetrics(pass1StartedAt, pass1StartedAtEpochMs, String(finalContent), String(job.runId));
        } else {
          failEmptyGeneration(draftContext);
          return;
        }

        hipaaComplianceHooks.aiInferenceComplete();
        // Phase transition: writing/finalizing → done
        notesStore.updateJobPhase(runNoteId, 'done');
        generationQueueStore.complete(job.id, 'done');
        setVisibleRunId(null);
        if (isRunNoteActive) {
          generationTargetVersionIdRef.current = null;
          generationOriginVersionIdRef.current = null;
        }
        return;
      }
      // Phase transition: queued → retrieving
      notesStore.updateJobPhase(runNoteId, 'retrieving');
      await new Promise(resolve => setTimeout(resolve, 100)); // Brief delay for UX
      // Phase transition: retrieving → assembling
      notesStore.updateJobPhase(runNoteId, 'assembling');
      await new Promise(resolve => setTimeout(resolve, 100)); // Brief delay for UX
      // Phase transition: assembling → writing (before generating sections)
      notesStore.updateJobPhase(runNoteId, 'writing');
      // Generate all content in a single call (batched)
      const baseCtx = await resolveBaseDraftContext();
      const draftContext = {
        ...baseCtx,
        includedSections, // All included sections in one call
        instructionOverride: snapshot?.instructionOverride ?? notesStore.getSectionInstruction(runNoteId, 'content'),
        noteId: runNoteId
      } as any;
      const suppressClinicalContext = Boolean((effectiveOverrides?.generationOptions as any)?.suppressClinicalContext);
      if (suppressClinicalContext) {
        draftContext.authorNotes = '';
        draftContext.measuresMarkdown = '';
        if (draftContext.attachmentContext) {
          draftContext.attachmentContext = {
            ...draftContext.attachmentContext,
            content: '',
            tokensUsed: 0,
            attachmentIds: [],
            summary: 'Attachments suppressed'
          };
        }
      } else {
        // Optional: include "Additional clinical content" if the user provided any.
        // This is never required; it just appends extra context in a clearly labeled way.
        const extraClinical = snapshot?.additionalClinicalContext ?? (createFromAdditionalContext || '').trim();
        if (extraClinical) {
          const prefix = (draftContext.authorNotes || '').trim() ? `${String(draftContext.authorNotes).trim()}\n\n` : '';
          draftContext.authorNotes = `${prefix}Additional clinical content:\n${extraClinical}`;
        }
      }
      const generationOptions = {
        templateKey: requestedTemplateKey,
        sectionKey: 'content', // Single section key for batched generation
        mode: effectiveOverrides?.forceMode || modeMap[regenerateMode] || 'append',
        includedSections, // All included sections
        customStyleText: '',
        styleCardName: snapshot?.styleCardName ?? runNote.styleCardName,
        noteId: runNoteId,
        ...(effectiveOverrides?.generationOptions || {}),
        // Force streaming + run scoping even if overrides contained undefined values.
        stream: true,
        runId: job.runId,
        thinkingEnabled: runThinkingEnabled,
      };
      try {
        const pass1StartedAt = performance.now();
        const pass1StartedAtEpochMs = Date.now();
        logPassStart(String(job.runId), pass1StartedAtEpochMs);
        const result = await generateSection(draftContext, generationOptions as any);
        // Persist final content.
        // Some streaming paths may emit tokens but return an empty final `result.content`.
        const streamedFallback = getScopedStreamedContent();
        let finalContent = (result?.content ?? '').trim() ? (result!.content) : streamedFallback;
        const refineExistingDraft = (effectiveOverrides?.generationOptions as any)?.existingDraft as string | undefined;
        if (refineExistingDraft && String(finalContent).trim()) {
          finalContent = stripEchoedRefineDraft(String(finalContent), refineExistingDraft);
        }
        if (finalContent != null && String(finalContent).trim().length > 0) {
          // Check if this is a hallucination review completion
          const refineInstruction = (effectiveOverrides?.generationOptions as any)?.refineInstruction as string | undefined;
          const isHallucinationReview = refineInstruction === hallucinationReviewInstruction;

          if (isHallucinationReview) {
            // This is a hallucination review result - add as addendum to current draft
            const currentDraft = (runActiveOutputVersion?.content || runNote.draft || '').trim();

            const addendum = `\n\n## Hallucination Review Report\n${finalContent}`;
            const draftWithAddendum = currentDraft + addendum;

            // Update the draft with the addendum
            notesStore.setDraft(runNoteId, draftWithAddendum, true);
            const targetId = runTargetVersionId || route.targetVersionId || runOutputSession?.activeVersionId || null;
            syncVersionForRun(targetId, draftWithAddendum);

            // Store hallucination review state and enable fix button
            if (isRunNoteActive) {
              setHallucinationReview({
                report: finalContent,
                timestamp: new Date(),
                hasFindings: finalContent.toLowerCase().includes('inference') || finalContent.toLowerCase().includes('error')
              });
            }
          } else {
            // Normal content persistence
            notesStore.setDraft(runNoteId, finalContent, true);
            const targetId = runTargetVersionId || route.targetVersionId || runOutputSession?.activeVersionId || null;
            syncVersionForRun(targetId, finalContent);
            restoreTargetSelection(targetId);
          }

          recordUsageSnapshot(result, String(finalContent));
          logPassMetrics(pass1StartedAt, pass1StartedAtEpochMs, String(finalContent), String(job.runId));
        } else {
          failEmptyGeneration(draftContext);
          return;
        }

        hipaaComplianceHooks.aiInferenceComplete();
        generatedSections.push('content'); // Single batched generation
      } catch (error) {
        console.error('Failed to generate content:', error);
        throw error;
      }
      if (generatedSections.length === 0) {
        console.warn('No sections were generated - check includedSections configuration');
        notesStore.updateJobPhase(runNoteId, 'idle');
      } else {
        if (EDITOR_VERBOSE_LOGS) {
          console.log('[Editor] Generation completed successfully, setting phase to done');
        }
        notesStore.updateJobPhase(runNoteId, 'done');
      }
      generationQueueStore.complete(job.id, 'done');
      setVisibleRunId(null);
      if (isRunNoteActive) {
        generationTargetVersionIdRef.current = null;
        generationOriginVersionIdRef.current = null;
      }
    } catch (error) {
      const stoppedByUser = error instanceof GenerationStoppedError;
      const cancelledByMemory = error instanceof MemoryHeadroomCancelledError || stoppedByUser;
      if (!cancelledByMemory) console.error('Generation failed:', error);
      // Preserve any run-scoped text already streamed into the editor when a
      // finalization or post-processing step fails after generation begins.
      const recoverableStream = getScopedStreamedContent();
      const recoveredStream = recoverableStream.length > 0;
      const failedTargetId = runTargetVersionId
        || route.targetVersionId
        || runOutputSession?.activeVersionId
        || null;
      if (recoveredStream && !stoppedByUser) { // Stop keeps the text itself
        notesStore.setDraft(runNoteId, recoverableStream, true);
        syncVersionForRun(failedTargetId, recoverableStream);
        restoreTargetSelection(failedTargetId);
      }

      // Set error state with friendly message.
      const errorMessage = error instanceof Error ? error.message : 'Generation failed. Please try again.';
      if (cancelledByMemory) notesStore.updateJobPhase(runNoteId, 'idle');
      else notesStore.setError(runNoteId, errorMessage);
      generationQueueStore.complete(job.id, cancelledByMemory ? 'cancelled' : 'error');
      if (!recoveredStream) {
        pruneFailedEmptyTargetVersion(runTargetVersionId, runOriginVersionId);
      } else if (!stoppedByUser) {
        showToast(
          'Generation stopped during final checks, but the text already written was preserved in the draft.',
          'warning',
          7000
        );
      }
      setVisibleRunId(null);
      if (isRunNoteActive) {
        generationTargetVersionIdRef.current = null;
        generationOriginVersionIdRef.current = null;
        skipAutoVersionSaveRef.current = false;
      }
    }
  };

  const isGenerationDebounced = (): boolean => {
    const now = Date.now();
    return (now - lastGenerateCallRef.current) < 1000;
  };

  useEffect(() => {
    const activeJob = generationQueueStore.activeJob;
    if (!activeJob) return;
    if (!Object.prototype.hasOwnProperty.call(queuedOverridesRef.current, activeJob.id)) return;
    if (queueStartInFlightJobIdRef.current === activeJob.id) return;
    if (modelSettingsStore.hasPendingRuntimeReload) return;
    if (modelSettingsStore.status !== 'ready') return;
    const queued = queuedOverridesRef.current[activeJob.id];
    const queuedNoteId = queued?.route?.noteId || activeJob.noteId;
    const queuedNote = notesStore.notes.find((candidate) => candidate.id === queuedNoteId);
    if (!queuedNote || queuedNote.jobPhase !== 'queued') return;
    if (getPendingAttachmentsForGeneration(queuedNoteId).length > 0) return;
    queueStartInFlightJobIdRef.current = activeJob.id;
    lastGenerateCallRef.current = 0;
    void generateWithOverrides(queued?.overrides, { fromQueueActive: true, queuedRequest: queued })
      .finally(() => {
        if (queueStartInFlightJobIdRef.current === activeJob.id) {
          queueStartInFlightJobIdRef.current = null;
        }
      });
  }, [
    generationQueueStore.activeJobId,
    queuedJobStateSignature,
    notesJobPhaseSignature,
    allAttachmentGenerationStateSignature,
    modelSettingsStore.hasPendingRuntimeReload,
    modelSettingsStore.status,
    getPendingAttachmentsForGeneration
  ]);

  useEffect(() => {
    const queuedJobIds = Object.keys(queuedOverridesRef.current);
    if (queuedJobIds.length === 0) return;

    queuedJobIds.forEach((jobId) => {
      const job = generationQueueStore.jobs.find(candidate => candidate.id === jobId);
      if (!job) {
        delete queuedOverridesRef.current[jobId];
        return;
      }
      const noteId = job.noteId;
      const note = notesStore.notes.find((candidate) => candidate.id === noteId);
      if (!note || note.jobPhase !== 'queued') return;
      if (getPendingAttachmentsForGeneration(noteId).length > 0) return;
      generationQueueStore.unblockFromAttachments(noteId);
    });
  }, [
    queuedJobStateSignature,
    notesJobPhaseSignature,
    allAttachmentGenerationStateSignature,
    getPendingAttachmentsForGeneration
  ]);
  const handleGenerateWithMode = async () => {
    if (!activeNote || !template) return;
    if (isGenerationDebounced()) return;
    if (!licenseStore.isLicensed && !usageStore.canStartNewDraft) {
      showToast(
        'Create New Draft is unavailable in the current test plan override. Refine and Create New Document From are still available.',
        'warning',
        4200
      );
      return;
    }
    if (currentModelTier === 'pro' && currentClinicalPlainText.trim().length < PRO_MIN_CLINICAL_INPUT_CHARS) {
      showToast(`Add at least ${PRO_MIN_CLINICAL_INPUT_CHARS} characters of clinical detail before generating with Pro.`, 'warning');
      return;
    }
    const shouldAutoScrollToGeneratedOutput =
      settingsStore.getLegacySettings().autoScrollToGeneratedOutput !== false;
    if (shouldAutoScrollToGeneratedOutput) {
      // Move viewport down so the output pane is fully in view when generation starts.
      window.setTimeout(() => scrollToOutputSection(84), 90);
      window.setTimeout(() => scrollToOutputSection(110), 430);
    }
    // Create a new output version up-front so streaming + final content land in the correct version.
    const existingOfType = outputVersions.filter(v => v.type === template.name);
    const newVersion: OutputVersion = {
      id: `${template.key}-v${existingOfType.length + 1}-${Date.now()}`,
      type: template.name,
      version: existingOfType.length + 1,
      content: '',
      createdAt: new Date(),
      sourceAction: 'create'
    };
    skipAutoVersionSaveRef.current = true;
    generationOriginVersionIdRef.current = activeVersionId;
    generationTargetVersionIdRef.current = newVersion.id;
    setOutputVersions(prev => [...prev, newVersion]);
    setActiveVersionId(newVersion.id);
    setViewedVersionId(null);
    // Overwrite is the safest default for "Create New Draft" since this is a new version.
    return generateWithOverrides({
      forceMode: 'overwrite',
      generationOptions: {}
    });
  };
  const handleValidationDetails = () => {
    setIsValidationModalOpen(true);
  };
  // Attachments modal is controlled via an event bus; no local state
  const handleAddAttachment = async (file: File) => {
    if (!activeNote) return;
    if (!canUseAttachments) {
      showToast('Attachments are unavailable in the current test plan override.', 'warning');
      return;
    }

    try {
      // Add attachment to session store
      await sessionAttachmentsStore.addAttachment(
        file,
        'note', // Default to note scope
        'Evidence/RAG', // Default purpose
        'Facts', // Default useAs
        'All Templates', // Default useWith
        undefined,
        'filepicker',
        activeNote.id
      );

      console.log('Attachment added to session:', file.name);
    } catch (error) {
      console.error('Failed to add attachment:', error);
      alert('Failed to add attachment. Please try again.');
    }
  };
  const handleRemoveAttachment = (attachmentId: string) => {
    if (!activeNote) return;

    try {
      // Remove attachment from session store
      sessionAttachmentsStore.removeAttachment(attachmentId);
      console.log('Attachment removed from session:', attachmentId);
    } catch (error) {
      console.error('Failed to remove attachment:', error);
      alert('Failed to remove attachment. Please try again.');
    }
  };

  const handleUndoTemplateSwitch = () => {
    if (activeNote) {
      // Use the TemplateSwitchingService to undo the template switch
      const success = TemplateSwitchingService.undoTemplateSwitch(activeNote);

      if (success) {
        setShowUndoToast(false);
        setUndoToastData(null);
      }
    }
  };
  const handleExportClick = () => {
    if (!activeNote) return;
    console.log('[Editor] Export clicked - activeNote.draft length:', activeNote?.draft?.length || 0);
    setIsExportModalOpen(true);
  };
  const handleOpenAiReportHelp = useCallback(() => {
    window.dispatchEvent(new CustomEvent('open-help-modal', { detail: 'report-ai-content' }));
  }, []);
  const selectedOutputText = selectedOutputContent.trim();
  const fallbackDraftText = fallbackDraftContent.trim();
  const hasOutputText = displayOutputContent.trim().length > 0;
  const clipboardAutoClearSeconds = clipboardGuardService.getSettings().autoClearSeconds || 120;
  const copyStatusRemaining = copyStatusExpiresAt
    ? Math.max(0, Math.ceil((copyStatusExpiresAt - Date.now()) / 1000))
    : 0;
  const getCurrentOutputText = useCallback(() => {
    if (!activeNote) return '';
    const fromPane = outputPaneRef.current?.getText?.() || '';
    if (fromPane) return fromPane;
    return displayOutputContent.trim();
  }, [activeNote, displayOutputContent]);
  const getCurrentOutputSourceMarkdown = useCallback(() => {
    if (!activeNote) return '';
    const versionContent = (displayedOutputVersion?.content || '').trim();
    if (versionContent) return versionContent;
    const draftContent = (displayOutputContent || '').trim();
    if (draftContent) return draftContent;
    return outputPaneRef.current?.getText?.().trim() || '';
  }, [activeNote, displayedOutputVersion?.content, displayOutputContent]);
  const handleCopyDocument = useCallback(async () => {
    const text = getCurrentOutputText();
    if (!text || !activeNote) return;
    setShowCopyPhiConfirm(true);
  }, [activeNote, getCurrentOutputText]);
  const confirmCopyDocument = useCallback(async () => {
    const text = getCurrentOutputText();
    if (!text || !activeNote) return;
    const html = outputPaneRef.current?.getHtml?.() || '';
    const ok = await clipboardGuardService.copyFullWithHtml(text, html, {
      source: 'copy-button',
      templateKey: activeNote.templateKey
    });
    if (ok) {
      setCopyStatusExpiresAt(Date.now() + clipboardAutoClearSeconds * 1000);
    }
  }, [activeNote, getCurrentOutputText]);
  const handlePlainOutputCopy = useCallback((e: React.ClipboardEvent<HTMLTextAreaElement>) => {
    if (!activeNote) return;
    const el = e.currentTarget;
    const { selectionStart, selectionEnd, value: currentValue } = el;
    if (selectionStart === selectionEnd) return;
    const textToCopy = currentValue.slice(selectionStart, selectionEnd);
    if (!textToCopy) return;
    void clipboardGuardService.handleCopyEvent(e.nativeEvent as ClipboardEvent, textToCopy, {
      source: 'clinical-output',
      templateKey: activeNote.templateKey
    }).then((ok) => {
      if (ok) {
        setCopyStatusExpiresAt(Date.now() + clipboardAutoClearSeconds * 1000);
      }
    });
    e.preventDefault();
  }, [activeNote]);
  // UI Overhaul: Handle refine action (including transform)
  const handleRefine = async (
    instruction: string,
    options?: { templateKey?: string; isTransform?: boolean; bypassStyleCard?: boolean; category?: string; presetId?: string }
  ) => {
    if (isGenerationDebounced()) return;
    if (!canUseRefineTools) {
      showToast('Refine is unavailable in the current test plan override.', 'warning');
      return;
    }
    if (!activeNote) return;
    const sourceVersionId = displayedVersionId || activeVersionId;
    const activeDraftText = getCurrentOutputSourceMarkdown().trim();
    const noteInputs = notesStore.getTemplateInputs(activeNote.id);
    const noteAttachments = canUseAttachments ? sessionAttachmentsStore.getAttachmentsByNoteId(activeNote.id) : [];
    const clinicalInputText = ((noteInputs['_unified'] || Object.values(noteInputs).find((value) => value?.trim()) || '')).trim();
    if (currentModelTier === 'pro' && clinicalInputText.length < PRO_MIN_CLINICAL_INPUT_CHARS) {
      showToast(`Add at least ${PRO_MIN_CLINICAL_INPUT_CHARS} characters of clinical detail before refining with Pro.`, 'warning');
      return;
    }
    const hasSelectedOutput = activeDraftText.length > 0;
    const hasClinicalSource = clinicalInputText.length > 0;
    const hasAttachmentSource = noteAttachments.length > 0;
    const hasSupplementalSource = hasClinicalSource || hasAttachmentSource;
    if (!hasSelectedOutput && !hasSupplementalSource) {
      showToast('Add clinical content or attachments, or select a draft before refining.', 'warning');
      return;
    }
    // Bypass style prompts for refine actions; allow transforms to keep styles by default.
    const bypassStyleCard = options?.bypassStyleCard ?? !options?.isTransform;
    const selectedSectionKeys =
      refineScopeMode === 'selected'
        ? refineSelectedSectionKeys.filter(Boolean)
        : [];
    const effectiveIncludedSections =
      selectedSectionKeys.length > 0
        ? new Set(selectedSectionKeys)
        : notesStore.getIncludedSections(activeNote.id);

    // If this is a transform action, handle it like "create from this"
    if (options?.isTransform && options?.templateKey) {
      const newTemplate = templateStore.getTemplateByKey(options.templateKey);
      if (newTemplate) {
        // Create a new output version with the new template type
        const existingOfType = outputVersions.filter(v => v.type === newTemplate.name);
        const newVersion: OutputVersion = {
          id: `${options.templateKey}-${Date.now()}`,
          type: newTemplate.name,
          version: existingOfType.length + 1,
          content: activeDraftText,
          createdAt: new Date(),
          sourceAction: 'transform'
        };

        skipAutoVersionSaveRef.current = true;
        generationOriginVersionIdRef.current = sourceVersionId;
        generationTargetVersionIdRef.current = newVersion.id;
        setOutputVersions(prev => [...prev, newVersion]);
        setActiveVersionId(newVersion.id);
        setViewedVersionId(null);
        if (activeDraftText) {
          notesStore.setDraft(activeNote.id, activeDraftText);
        }

        // Update note to use new template but keep the input
        notesStore.updateNote(activeNote.id, {
          templateKey: options.templateKey,
          title: newTemplate.name
        });

        // Trigger generation with the transform instruction (one-shot; do not persist on the note)
        const transformInstruction = `${instruction}\n\nUse the existing draft as reference material.`;
        await generateWithOverrides({
          forceMode: 'overwrite',
          generationOptions: {
            existingDraft: activeDraftText,
            refineInstruction: transformInstruction,
            operation: 'transform',
            includedSections: effectiveIncludedSections,
            ...(bypassStyleCard ? { styleCardName: '' } : {})
          }
        });
      }
      return;
    }

    // Regular refine: Add the refine instruction and regenerate
    const refinedInstruction = customInstructions
      ? `${customInstructions}\n\nAdditional refinement: ${instruction}`
      : instruction;
    const isSectionOnlyRefine = selectedSectionKeys.length > 0;
    const selectedSectionTitles = activeTemplateSections
      .filter((section) => selectedSectionKeys.includes(section.key || section.name || 'content'))
      .map((section) => section.title || section.name || section.key || 'Section');
    const sectionOnlyLabel = isSectionOnlyRefine
      ? `Sections only: ${selectedSectionTitles.join(', ')}`
      : undefined;

    // Create a new version for this refinement
    const currentType = template?.name || 'Draft';
    const existingOfType = outputVersions.filter(v => v.type === currentType);
    const newVersion: OutputVersion = {
      id: `refine-${Date.now()}`,
      type: currentType,
      version: existingOfType.length + 1,
      content: activeDraftText,
      createdAt: new Date(),
      label: sectionOnlyLabel,
      sourceAction: 'refine'
    };

    skipAutoVersionSaveRef.current = true;
    generationOriginVersionIdRef.current = sourceVersionId;
    generationTargetVersionIdRef.current = newVersion.id;
    setOutputVersions(prev => [...prev, newVersion]);
    setActiveVersionId(newVersion.id);
    setViewedVersionId(null);
    if (activeDraftText) {
      notesStore.setDraft(activeNote.id, activeDraftText);
      syncVersionContent(sourceVersionId, activeDraftText);
    }

    // Trigger regeneration (one-shot; do not persist refine instructions on the note)
    // Only suppress clinical context for formatting changes or simple fixes (like pronouns) where context isn't needed.
    // Major rewrites (longer, shorter, de-identify, custom) should keep the context.
    const suppressClinicalContext = hasSelectedOutput
      ? !refineIncludeClinicalContent
      : false;
    await generateWithOverrides({
      forceMode: 'overwrite',
      generationOptions: {
        existingDraft: hasSelectedOutput ? activeDraftText : undefined,
        refineInstruction: refinedInstruction,
        operation: 'refine',
        includedSections: effectiveIncludedSections,
        ...(suppressClinicalContext ? { suppressClinicalContext: true } : {}),
        ...(bypassStyleCard ? { styleCardName: '' } : {})
      }
    });
  };
  // Hallucination review handlers
  const handleHallucinationReview = async () => {
    if (!activeNote || !activeOutputVersion) return;

    // Store current draft content before review
    const currentDraft = (activeOutputVersion?.content || activeNote.draft || '').trim();

    // Use existing refine infrastructure with hallucination-specific instruction
    await handleRefine(hallucinationReviewInstruction, {
      bypassStyleCard: true
    });

    // The review result will be processed in the generation completion handler
    // We'll detect hallucination review completion and add it as an addendum
  };

  const handleHallucinationImplement = async () => {
    if (!activeNote || !hallucinationReview) return;

    // Use existing refine infrastructure with fix instruction
    await handleRefine(hallucinationFixInstruction, {
      bypassStyleCard: true
    });

    // Clear review state after implementation
    setHallucinationReview(null);
  };

  // UI Overhaul: Handle adding new output version
  const handleAddNewVersion = () => {
    if (!activeNote || !template) return;

    // Count existing versions of this type
    const existingVersions = outputVersions.filter(v => v.type === template.name);
    const newVersionNum = existingVersions.length + 1;

    const newVersion: OutputVersion = {
      id: `${template.key}-v${newVersionNum}-${Date.now()}`,
      type: template.name,
      version: newVersionNum,
      content: '',
      createdAt: new Date()
    };

    setOutputVersions(prev => [...prev, newVersion]);
    setActiveVersionId(newVersion.id);
    setViewedVersionId(null);
  };
  // UI Overhaul: Handle version selection
  const handleVersionSelect = (versionId: string) => {
    setViewedVersionId(versionId === activeVersionId ? null : versionId);
  };
  const syncActiveVersionContent = useCallback((nextContent: string) => {
    if (!activeVersionId) return;
    setOutputVersions(prev => prev.map(v => (v.id === activeVersionId ? { ...v, content: nextContent } : v)));
  }, [activeVersionId, setOutputVersions]);
  const syncDisplayedVersionContent = useCallback((nextContent: string) => {
    const targetVersionId = displayedVersionId || activeVersionId;
    if (!targetVersionId) return;
    setOutputVersions(prev => prev.map(v => (v.id === targetVersionId ? { ...v, content: nextContent } : v)));
  }, [displayedVersionId, activeVersionId, setOutputVersions]);
  const syncVersionContentImpl = useCallback((versionId: string | null, nextContent: string) => {
    if (!activeNote?.id) return;
    syncVersionContentForNote(activeNote.id, versionId || activeVersionId, nextContent);
  }, [activeNote?.id, activeVersionId, syncVersionContentForNote]);
  useEffect(() => {
    syncVersionContentRef.current = syncVersionContentImpl;
  }, [syncVersionContentImpl]);
  // UI Overhaul: Handle version rename
  const handleVersionRename = (versionId: string, newLabel: string) => {
    setOutputVersions(prev => prev.map(v =>
      v.id === versionId ? { ...v, label: newLabel } : v
    ));
  };
  // UI Overhaul: Group versions by type for OutputDrawer
  const outputGroups: OutputTypeGroup[] = useMemo(() => {
    const typeMap = new Map<string, OutputVersion[]>();

    outputVersions.forEach(version => {
      const existing = typeMap.get(version.type) || [];
      typeMap.set(version.type, [...existing, version]);
    });

    return Array.from(typeMap.entries()).map(([type, versions]) => ({
      type,
      versions,
      color: versions[0]?.sourceAction === 'transform' ? 'purple' :
        versions[0]?.sourceAction === 'refine' ? 'blue' : 'green'
    }));
  }, [outputVersions]);
  const handleCreateNewNote = (templateKey?: string) => {
    const requestedTemplateKey = templateKey || selectedTemplateForNewNote;
    const useTemplateKey = licenseStore.canUseTemplate(requestedTemplateKey)
      ? requestedTemplateKey
      : DEFAULT_NEW_NOTE_TEMPLATE;
    const template = templateStore.getTemplateByKey(useTemplateKey);
    if (!template) return;
    // Generate "Session 1", "Session 2", etc. based on existing notes
    const noteNumber = notesStore.notes.length + 1;
    const newNote = {
      title: `Session ${noteNumber}`,
      content: '',
      template: template.key
    };
    const createdNote = notesStore.addNote(newNote);
    sessionStore.setActiveNoteId(createdNote.id);

    // UI Overhaul: Save last-used template and mark as returning user
    // SAFETY: Only save if template key is in whitelist (prevents any PHI from being stored)
    if (ALLOWED_TEMPLATE_KEYS.includes(template.key)) {
      localStorage.setItem(LAST_TEMPLATE_KEY, template.key);
    }
  };
  // Simulate progress during writing phase
  useEffect(() => {
    if (activeNote?.jobPhase === 'writing') {
      const interval = setInterval(() => {
        setProgress(prev => {
          if (prev >= 100) {
            clearInterval(interval);
            return 100;
          }
          return prev + Math.random() * 15;
        });

        // Update estimated time
        setEstimatedTime(prev => {
          const remaining = Math.max(0, 100 - progress);
          const seconds = Math.round(remaining / 15);
          return `${seconds}s remaining`;
        });
      }, 800);

      return () => clearInterval(interval);
    } else {
      setProgress(0);
      setEstimatedTime('Calculating...');
    }
  }, [activeNote?.jobPhase, progress]);
  // Compute derived values before early return (needed for hooks)
  const streamStatsForPhase = generationQueueStore.getStreamStats(currentRunId);
  const hasStreamedTokens = !!(streamStatsForPhase && streamStatsForPhase.tokens > 0);
  const isThinkingBeforeDraft = !hasStreamedTokens && (streamStatsForPhase?.reasoningTokens || 0) > 0;
  const hasGenerated = Boolean(
    activeNote &&
    (
      activeNote.hasGeneratedContent ||
      hasStreamedTokens ||
      displayOutputContent.trim().length > 0
    )
  );
  const isGenerating = activeNote ? ['queued', 'retrieving', 'assembling', 'writing', 'validating'].includes(activeNote.jobPhase) : false;
  const phaseDisplay = useMemo(() => {
    if (!isGenerating) {
      return {
        title: 'Preparing...',
        subtitle: '',
      };
    }

    const isPreDraftingPhase =
      activeNote?.jobPhase === 'queued' ||
      activeNote?.jobPhase === 'retrieving' ||
      activeNote?.jobPhase === 'assembling' ||
      activeNote?.jobPhase === 'writing';
    const isPreToken = isPreDraftingPhase && !hasStreamedTokens;

    if (isPreToken) {
      if (isThinkingBeforeDraft) {
        return { title: 'Thinking...', subtitle: 'The model is reasoning before writing your draft.' };
      }
      if (modelSettingsStore.status === 'loading') {
        return {
          title: 'Prepping model...',
          subtitle: 'Loading selected model into memory.',
        };
      }
      return {
        title: 'Prepping model/context',
        subtitle: 'Building context before drafting starts.',
      };
    }

    if (activeNote?.jobPhase === 'validating') {
      return {
        title: 'Finalizing draft...',
        subtitle: '',
      };
    }

    if (activeNote?.jobPhase === 'writing') {
      return {
        title: 'Drafting',
        subtitle: 'Building your document from source materials.',
      };
    }

    return {
      title: 'Preparing...',
      subtitle: '',
    };
  }, [activeNote?.jobPhase, hasStreamedTokens, isThinkingBeforeDraft, isGenerating, modelSettingsStore.status]);
  const rollingAvgTokensPerSec = useMemo(() => {
    const doneNotes = notesStore.notes
      .filter(note => note.jobPhase === 'done' && note.jobCompletedAt)
      .sort((a, b) => (a.jobCompletedAt || 0) - (b.jobCompletedAt || 0))
      .slice(-6);
    if (doneNotes.length == 0) return 0;
    const rates = doneNotes.map(note => {
      const durationMs = Math.max(1000, (note.jobCompletedAt || 0) - (note.jobStartedAt || note.jobCompletedAt || 0));
      const tokens = approxTokens(note.draft || '');
      return tokens > 0 ? tokens / (durationMs / 1000) : 0;
    }).filter(v => v > 0);
    if (rates.length == 0) return 0;
    return rates.reduce((a, b) => a + b, 0) / rates.length;
  }, [notesStore.notes]);
  useEffect(() => {
    if (!isGenerating) return;
    const id = window.setInterval(() => setEtaTick(prev => prev + 1), 1000);
    return () => window.clearInterval(id);
  }, [isGenerating]);
  const currentRunStats = generationQueueStore.getStreamStats(currentRunId);
  const currentStreamText = generationQueueStore.getStreamText(currentRunId);
  const legacySettings = settingsStore.getLegacySettings();
  const effectiveRuntimeLimits = modelSettingsStore.effectiveRuntimeLimits;
  const currentTemplate = activeNote ? templateStore.getTemplateByKey(activeNote.templateKey) : undefined;
  const currentInputs = activeNote ? notesStore.getTemplateInputs(activeNote.id) : {};
  const currentNoteAttachments = activeNote && canUseAttachments
    ? sessionAttachmentsStore.getAttachmentsByNoteId(activeNote.id)
    : [];
  const currentInputText = currentInputs['_unified'] || Object.values(currentInputs).find((value) => value?.trim()) || '';
  const activeTemplateSections = currentTemplate?.sections || [];
  const currentClinicalPlainText = useMemo(() => richInputToPlainText(currentInputText), [currentInputText]);
  const currentAttachmentContextPreview = useMemo(() => {
    if (!canUseAttachments || currentNoteAttachments.length === 0 || !activeNote?.templateKey) {
      return null;
    }
    return buildAttachmentContext(currentNoteAttachments as any, {
      templateKey: activeNote.templateKey,
      sectionKey: activeTemplateSections[0]?.key || activeTemplateSections[0]?.name || 'overview',
      gpuEnabled: modelSettingsStore.gpuLayers !== 0,
    });
  }, [activeNote?.templateKey, activeTemplateSections, canUseAttachments, currentNoteAttachments, modelSettingsStore.gpuLayers]);
  const hasClinicalContent = currentInputText.trim().length > 0;
  const hasAttachmentContext = currentNoteAttachments.some((att) => hasUsableAttachmentContent(att));
  const composeBudgetNotice = useMemo(() => {
    const inSafest = effectiveRuntimeLimits.mode === 'safest';
    const hasLargeContextOption = effectiveRuntimeLimits.deviceClass === 'mac-light';
    const canSuggestLargeContext = hasLargeContextOption && !legacySettings.allowLargeContextOnLightMac;
    const effectiveMode = effectiveRuntimeLimits.mode === 'auto' ? 'normal' : effectiveRuntimeLimits.mode;
    const attachmentDemandTokens = currentAttachmentContextPreview
      ? (
        currentAttachmentContextPreview.strategy === 'rag' || currentAttachmentContextPreview.strategy === 'truncated'
          ? currentAttachmentContextPreview.tokenCap
          : currentAttachmentContextPreview.totalEstimatedTokens
      )
      : 0;
    const clinicalTokens = currentClinicalPlainText.trim() ? approxTokens(currentClinicalPlainText) : 0;
    const combinedPlan = planCombinedSourceBudget({
      totalBudgetTokens: effectiveRuntimeLimits.sourceBudgetTokens,
      clinicalTokens,
      attachmentTokens: attachmentDemandTokens,
      mode: effectiveMode,
    });
    const attachmentOverflow =
      currentAttachmentContextPreview?.strategy === 'rag' ||
      currentAttachmentContextPreview?.strategy === 'truncated';
    const attachmentNearLimit = attachmentDemandTokens > 0 && combinedPlan.attachmentOverPlannedShare && !attachmentOverflow;

    if (attachmentOverflow) {
      return {
        tone: 'strong' as const,
        showHardwareLink: canSuggestLargeContext,
        message: inSafest
          ? 'This note is carrying more attachment material than the current device mode can comfortably fit. For the best result, remove less-important attachments before generating. LocalScribe will only shorten source context if it still cannot fit.'
          : 'This note is carrying a lot of attachment material. For the best result, keep only the most important attachments before generating a large report.',
      };
    }

    if (attachmentNearLimit && inSafest) {
      return {
        tone: 'warning' as const,
        showHardwareLink: canSuggestLargeContext,
        message: 'This note is close to the attachment limit for the current device mode. If the report is important, remove less-important attachments before generating so more of the main record can stay in context.',
      };
    }

    if (!currentClinicalPlainText.trim()) {
      return null;
    }

    const overClinicalLimit = combinedPlan.clinicalOverPlannedShare && combinedPlan.overLimit;
    const nearClinicalLimit = combinedPlan.clinicalOverPlannedShare || (combinedPlan.nearLimit && (hasAttachmentContext || inSafest));

    if (overClinicalLimit) {
      return {
        tone: hasAttachmentContext || inSafest ? 'strong' as const : 'warning' as const,
        showHardwareLink: canSuggestLargeContext,
        message: canSuggestLargeContext
          ? 'This clinical input is larger than the current device mode can fully include, so some of it may be shortened before generation. Trim it down, split it into smaller passes, or turn on Larger Report Context in Hardware Settings.'
          : 'This clinical input is larger than the current device mode can fully include, so some of it may be shortened before generation. Trim it down or split it into smaller passes before generating again.',
      };
    }

    if (nearClinicalLimit && (hasAttachmentContext || inSafest)) {
      return {
        tone: 'warning' as const,
        showHardwareLink: canSuggestLargeContext,
        message: canSuggestLargeContext
          ? 'This note is getting close to what the current device mode can fully include after leaving room for both notes and attachments. If you add more source material, LocalScribe may need to shorten less-important context. For bigger reports on this Mac, you can also turn on Larger Report Context in Hardware Settings.'
          : 'This note is getting close to what the current device mode can fully include after leaving room for both notes and attachments. If you add more source material, LocalScribe may need to shorten less-important context.',
      };
    }

    return null;
  }, [
    currentAttachmentContextPreview,
    currentClinicalPlainText,
    effectiveRuntimeLimits.deviceClass,
    effectiveRuntimeLimits.mode,
    effectiveRuntimeLimits.sourceBudgetTokens,
    hasAttachmentContext,
    legacySettings.allowLargeContextOnLightMac,
  ]);
  const hasGenerateSource = hasClinicalContent || hasAttachmentContext;
  const hasSupplementalRefineSource = hasClinicalContent || hasAttachmentContext;
  const hasRefineBaseDraft = hasOutputText;
  const hasRefineSource = hasRefineBaseDraft || hasSupplementalRefineSource;
  const isModelReadyForRefine = modelSettingsStore.status === 'ready';
  const currentModelKey = `${modelSettingsStore.currentModel?.name || ''} ${modelSettingsStore.currentModel?.path || ''}`;
  const currentModelTier = getModelTier(currentModelKey)?.tier;
  const hasEnoughClinicalInputForPro = currentClinicalPlainText.trim().length >= PRO_MIN_CLINICAL_INPUT_CHARS;
  const isBlockedByProClinicalMinimum = currentModelTier === 'pro' && !hasEnoughClinicalInputForPro;
  const canRefine = canUseRefineTools && isModelReadyForRefine && hasRefineSource && !isGenerating;
  const isRefineButtonDisabled =
    !canUseRefineTools ||
    !isModelReadyForRefine ||
    !hasRefineSource ||
    isGenerating ||
    !activeNote ||
    isBlockedByProClinicalMinimum;
  const isGenerateButtonDisabled =
    isGenerating ||
    modelSettingsStore.status !== 'ready' ||
    !hasGenerateSource ||
    !activeNote ||
    isBlockedByProClinicalMinimum;
  const activeTemplateSpec = templateStore.getTemplateByKey(activeNote?.templateKey || '');
  const shouldShowComposeModelHint = currentModelTier === 'pro' && activeTemplateSpec?.category === 'Reports';
  const shouldShowRefineModelHint = showRefineModelHint && currentModelTier === 'pro';
  const refineUsesOutput = hasRefineBaseDraft;
  const refineSourceSummary = refineUsesOutput
    ? 'Refine will use: Current output'
    : hasClinicalContent && hasAttachmentContext
      ? 'Refine will use: Clinical content + attachments'
      : hasAttachmentContext
        ? 'Refine will use: Attachments'
        : 'Refine will use: Clinical content';
  const promptForRefineInstruction = useCallback(() => {
    setShowRefineInstructionPrompt(true);
    setIsRefineInstructionShaking(true);
    setIsRefineExpanded(true);
    window.requestAnimationFrame(() => {
      refineInstructionRef.current?.focus();
      const el = refineInstructionRef.current;
      if (el) {
        const length = el.value.length;
        el.setSelectionRange(length, length);
      }
    });
  }, []);
  const promptForFollowupTemplate = useCallback(() => {
    setShowFollowupTemplatePrompt(true);
    setIsFollowupExpanded(true);
    window.requestAnimationFrame(() => {
      followupTemplateRowRef.current?.scrollIntoView({ block: 'nearest' });
    });
  }, []);
  const handleActiveTemplateChange = useCallback((value: string) => {
    if (!activeNote) return;
    const newTemplate = templateStore.getTemplateByKey(value);
    if (!newTemplate) return;
    const isRunActiveForNote = ['queued', 'retrieving', 'assembling', 'writing', 'validating'].includes(activeNote.jobPhase);
    notesStore.updateNote(activeNote.id, {
      templateKey: value,
      title: newTemplate.name,
      withMigration: !isRunActiveForNote
    });
    if (newTemplate.sections && newTemplate.sections.length > 0) {
      newTemplate.sections.forEach(section => {
        const sectionKey = section.key || section.name || `section-${section.key || section.name || 'content'}`;
        notesStore.setSectionInclusion(activeNote.id, sectionKey, true);
      });
    }
    setRefineSelectedSectionKeys([]);
    setRefineScopeMode('entire');
    setIsRefineSectionSelectorOpen(false);
  }, [activeNote, notesStore, showToast, templateStore]);
  const currentEstimatedTokens = activeNote ? estimateOutputTokens(activeNote, currentTemplate, currentInputText) : 0;
  const currentRemainingSec = isGenerating && hasStreamedTokens
    ? estimateRemainingSeconds(currentEstimatedTokens, currentRunStats, rollingAvgTokensPerSec, generationQueueStore.averageDurationMs, Date.now())
    : null;
  const currentJobEtaMs = currentRemainingSec != null ? Math.max(0, currentRemainingSec * 1000) : null;
  const shouldShowGenerate = activeNote ? notesStore.shouldShowGenerate(activeNote.id) : false;
  const queuePosition = activeNote ? generationQueueStore.getQueuePosition(activeNote.id) : null;
  const estStartMs = activeNote ? generationQueueStore.estimateMsUntilStartFor(activeNote.id) : null;
  const estCompleteMs = activeNote ? generationQueueStore.estimateMsToCompletionFor(activeNote.id) : null;
  const formatEta = (ms: number | null | undefined) => {
    if (!ms || ms <= 0) return 'Now';
    const seconds = Math.round(ms / 1000);
    if (seconds < 60) return `${seconds}s`;
    const minutes = Math.round(seconds / 60);
    if (minutes < 60) return `${minutes}m`;
    const hours = Math.round(minutes / 60);
    return `${hours}h`;
  };
  // UI Overhaul: Auto-collapse input areas on first generation
  useEffect(() => {
    if (!activeNote) return;

    const currentPhase = activeNote.jobPhase;

    // Auto-collapse on first generation start (when phase changes to 'writing')
    if (currentPhase === 'writing' && !hasAutoCollapsed) {
      // Use a slight delay for a smoother visual effect
      setTimeout(() => {
        setIsInputCollapsed(true);
        setIsAttachmentsCollapsed(true);
        setHasAutoCollapsed(true);
      }, 300);
    }
  }, [activeNote?.jobPhase, hasAutoCollapsed]);
  // UI Overhaul: Save version when generation completes
  useEffect(() => {
    if (!activeNote || !template) return;

    const prevPhase = prevJobPhaseRef.current;
    const currentPhase = activeNote.jobPhase;

    // Detect transition from generating to idle (generation complete)
    const wasGenerating = prevPhase && ['queued', 'retrieving', 'assembling', 'writing', 'validating'].includes(prevPhase);
    const isNowDone = currentPhase === 'done' || currentPhase === 'idle';

    if (wasGenerating && isNowDone) {
      // If we already created a version for this generation (Create/Refine/Transform),
      // don't create a second one here.
      if (skipAutoVersionSaveRef.current) {
        skipAutoVersionSaveRef.current = false;
        prevJobPhaseRef.current = currentPhase;
        return;
      }
      if (!activeNote.draft) {
        prevJobPhaseRef.current = currentPhase;
        return;
      }
      // Generation just completed - always create a new version
      const sameTypeVersions = outputVersions.filter(v => v.type === template.name);

      // Auto-collapse compose sections after the first successful draft generation (once per note)
      if (sameTypeVersions.length === 0 && !hasAutoCollapsedCompose) {
        setIsCreateDraftExpanded(false);
        setIsRefineExpanded(false);
        setIsFollowupExpanded(false);
        setHasAutoCollapsedCompose(true);
      }

      const newVersion: OutputVersion = {
        id: `${template.key}-v${sameTypeVersions.length + 1}-${Date.now()}`,
        type: template.name,
        version: sameTypeVersions.length + 1,
        content: activeNote.draft,
        createdAt: new Date(),
        sourceAction: 'create'
      };
      setOutputVersions(prev => [...prev, newVersion]);
      setActiveVersionId(newVersion.id);
      setViewedVersionId(null);
    }

    prevJobPhaseRef.current = currentPhase;
  }, [activeNote?.jobPhase, activeNote?.draft, activeNote?.id, template, outputVersions, activeVersionId]);
  // UI Overhaul: Initialize versions from existing draft when note changes
  const prevNoteIdRef = useRef<string | null>(null);
  useEffect(() => {
    // Only run when note ID actually changes
    if (prevNoteIdRef.current === activeNote?.id) return;
    prevNoteIdRef.current = activeNote?.id || null;
    if (!activeNote) return;

    // Reset auto-collapse tracking for new note
    setHasAutoCollapsed(false);
    setHasAutoCollapsedCompose(false);

    const existingSessionState = outputSessionStore.getNoteState(activeNote.id);
    // If a note already has session-backed version state, restore it directly.
    if (existingSessionState) {
      if (existingSessionState.activeVersionId == null && existingSessionState.versions.length > 0) {
        outputSessionStore.setActiveVersionId(activeNote.id, existingSessionState.versions[0].id);
      }
      if (
        existingSessionState.viewedVersionId &&
        !existingSessionState.versions.some((version) => version.id === existingSessionState.viewedVersionId)
      ) {
        outputSessionStore.setViewedVersionId(activeNote.id, null);
      }
      const resolvedActiveVersionId = existingSessionState.activeVersionId ?? existingSessionState.versions[0]?.id ?? null;
      const resolvedActiveVersion = resolvedActiveVersionId
        ? existingSessionState.versions.find((version) => version.id === resolvedActiveVersionId) || null
        : null;
      if (resolvedActiveVersion?.content?.trim().length) {
        notesStore.setDraft(activeNote.id, resolvedActiveVersion.content);
      }
    } else if (activeNote.draft && template) {
      // Only synthesize an initial version from note.draft when the note has no version session state yet.
      const initialVersion: OutputVersion = {
        id: `${template.key}-v1-initial`,
        type: template.name,
        version: 1,
        content: activeNote.draft,
        createdAt: new Date(),
        sourceAction: 'create'
      };
      outputSessionStore.setVersions(activeNote.id, [initialVersion]);
      outputSessionStore.setActiveVersionId(activeNote.id, initialVersion.id);
      outputSessionStore.setViewedVersionId(activeNote.id, null);
      outputSessionStore.setExpandedType(activeNote.id, template.name);
    } else {
      // First-time empty note: initialize an empty per-note session bucket once.
      outputSessionStore.setVersions(activeNote.id, []);
      outputSessionStore.setActiveVersionId(activeNote.id, null);
      outputSessionStore.setViewedVersionId(activeNote.id, null);
      outputSessionStore.setExpandedType(activeNote.id, null);
    }
    // Expand input areas for new note
    setIsInputCollapsed(false);
    setIsAttachmentsCollapsed(true); // Keep attachments collapsed by default
    setIsCreateDraftExpanded(true);
    setIsRefineExpanded(false);
    setIsFollowupExpanded(false);
  }, [activeNote?.id, activeNote?.draft, template, outputSessionStore]);

  // UI Overhaul: Auto-create note when no active note exists
  const hasAutoCreatedRef = useRef(false);

  // Report when tutorial can safely anchor to visible UI.
  const tutorialSurfaceRef = useRef<'none' | 'editor' | 'template'>('none');
  useEffect(() => {
    const nextSurface: 'none' | 'editor' | 'template' = activeNote
      ? 'editor'
      : ((hasAutoCreatedRef.current || notesStore.notes.length > 0) ? 'template' : 'none');

    if (nextSurface === 'none' || nextSurface === tutorialSurfaceRef.current) return;

    tutorialSurfaceRef.current = nextSurface;
    window.dispatchEvent(new CustomEvent('tutorial-surface-ready', {
      detail: { surface: nextSurface },
    }));
  }, [activeNote?.id, notesStore.notes.length]);

  useEffect(() => {
    const handleTutorialSurfaceRequest = () => {
      const surface = tutorialSurfaceRef.current;
      if (surface === 'none') return;
      window.dispatchEvent(new CustomEvent('tutorial-surface-ready', {
        detail: { surface },
      }));
    };

    window.addEventListener('request-tutorial-surface-ready', handleTutorialSurfaceRequest);
    return () => window.removeEventListener('request-tutorial-surface-ready', handleTutorialSurfaceRequest);
  }, []);

  useEffect(() => {
    // Only auto-create once per session when there is no active note
    if (!settingsStore.isLoaded) return;
    if (!activeNote && !hasAutoCreatedRef.current && notesStore.notes.length === 0) {
      hasAutoCreatedRef.current = true;
      handleCreateNewNote(resolvePreferredTemplateKey());
    }
  }, [activeNote, notesStore.notes.length, settingsStore.isLoaded, licenseStore.entitlementTier, ALLOWED_TEMPLATE_KEYS.join('|')]);
  if (!activeNote) {
    if (!hasAutoCreatedRef.current && notesStore.notes.length === 0) {
      return (
        <div className="editor-empty-state">
          <div className="empty-state-content">
            <h2>Opening your note...</h2>
            <p>Starting with your default template.</p>
          </div>
        </div>
      );
    }

    const templateGroups = availableTemplates.reduce((acc, template) => {
      const category = template.category || 'Other';
      if (!acc[category]) acc[category] = [];
      acc[category].push(template);
      return acc;
    }, {} as Record<string, typeof availableTemplates>);
    const templateGroupEntries = Object.entries(templateGroups);
    const leftColumnGroups = templateGroupEntries.filter((_, index) => index % 2 === 0);
    const rightColumnGroups = templateGroupEntries.filter((_, index) => index % 2 === 1);

    return (
      <div className="editor-empty-state">
        <div className="empty-state-content">
          <h2>Create a New Note</h2>
          <p>Choose a template to start a new note.</p>

          <div className="empty-state-actions">
            <div className="template-selection-grid">
              <label className="nav-label">Choose template:</label>
              <div className="template-categories">
                {[leftColumnGroups, rightColumnGroups].map((columnGroups, colIndex) => (
                  <div key={colIndex} className="template-column">
                    {columnGroups.map(([category, templates]) => (
                      <div key={category} className="template-category-block">
                        <div className="template-category-title">{category}</div>
                        <div className="template-chip-row">
                          {templates.map((template) => (
                            <button
                              key={template.key}
                              type="button"
                              className={`template-chip ${selectedTemplateForNewNote === template.key ? 'active' : ''}`}
                              onClick={() => setSelectedTemplateForNewNote(template.key)}
                            >
                              {template.name}
                            </button>
                          ))}
                        </div>
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </div>

            <div className="empty-state-buttons">
              <button
                className="btn btn-primary"
                onClick={() => handleCreateNewNote()}
              >
                Create Note
              </button>
            </div>
          </div>
        </div>
      </div>
    );
  }
  // Handle content changes in individual sections
  const handleSectionContentChange = (sectionKey: string, content: string) => {
    if (!activeNote || !template) return;
    // Store template input in the notes store (PHI) - NOT in draft field
    notesStore.setTemplateInput(activeNote.id, sectionKey, content);
  };
  const handleCreateAnotherDocument = async () => {
    if (!activeNote) return;
    if (isGenerationDebounced()) return;
    if (!createFromTemplateKey) {
      promptForFollowupTemplate();
      return;
    }
    const targetTemplate = templateStore.getTemplateByKey(createFromTemplateKey);
    if (!targetTemplate) {
      setRouteToastMessage('Template not found.');
      setShowRouteToast(true);
      return;
    }
    const activeDraftText = getCurrentOutputSourceMarkdown().trim();
    if (!activeDraftText) {
      setRouteToastMessage('No draft selected to use as reference.');
      setShowRouteToast(true);
      return;
    }
    // Create a new output version up-front so streaming + final content land in the correct version.
    const existingOfType = outputVersions.filter(v => v.type === targetTemplate.name);
    const newVersion: OutputVersion = {
      id: `followup-${createFromTemplateKey}-${Date.now()}`,
      type: targetTemplate.name,
      version: existingOfType.length + 1,
      content: '',
      createdAt: new Date(),
      sourceAction: 'transform'
    };
    skipAutoVersionSaveRef.current = true;
    generationTargetVersionIdRef.current = newVersion.id;
    setOutputVersions(prev => [...prev, newVersion]);
    setActiveVersionId(newVersion.id);
    setViewedVersionId(null);
    // Use the selected draft as the most up-to-date context, but keep clinical shorthand/attachments as ground truth.
    await generateWithOverrides({
      forceMode: 'overwrite',
      generationOptions: {
        templateKey: createFromTemplateKey,
        existingDraft: activeDraftText,
        refineInstruction:
          `Rewrite the draft into a ${targetTemplate.name}.\n` +
          `Use the existing draft as reference material, but use the clinical shorthand and attachments as the source of truth.\n` +
          `Do not add new facts.`,
        operation: 'transform'
      }
    });
  };
  return (
    <>
      <div className="editor">
        <div className="editor-layout">
          <div className="editor-main">
            {/* Editor Header (top priority) */}
            <div className="editor-header">
              <div className="editor-title-section">
                <h1>{activeNote.title}</h1>
                <div className="editor-meta">
                  {activeNote.styleCardName && (
                    <span className="style-card-badge">{activeNote.styleCardName}</span>
                  )}
                </div>
              </div>
            </div>
            {/* Attachments Drawer */}
            {canUseAttachments && (
              <CollapsibleAttachments
                isCollapsed={isAttachmentsCollapsed}
                onCollapseChange={setIsAttachmentsCollapsed}
                focusAttachmentId={focusedDrawerAttachmentId}
              />
            )}
            {/* Clinical Input Drawer */}
            <CollapsibleInput
              ref={clinicalInputRef}
              value={templateInputs['_unified'] || ''}
              onChange={(value) => handleSectionContentChange('_unified', value)}
              placeholder="Paste notes, type session shorthand, or use the dictation widget to record clinical content. The AI will organize this into your draft below..."
              disabled={false}
              label="Clinical Content"
              richText={true}
              templateKey={activeNote.templateKey}
              isCollapsed={isInputCollapsed}
              onCollapseChange={setIsInputCollapsed}
            />
            {!isInputCollapsed && composeBudgetNotice && (
              <div style={{
                padding: '0.85rem 1rem',
                background: composeBudgetNotice.tone === 'strong' ? 'var(--color-warning-bg)' : 'var(--color-card-hover)',
                border: composeBudgetNotice.tone === 'strong' ? '1px solid var(--color-warning-border)' : '1px solid var(--color-card-border)',
                borderRadius: 'var(--radius-md)',
                color: 'var(--color-text)',
                display: 'flex',
                alignItems: 'center',
                justifyContent: 'space-between',
                gap: '0.75rem',
                flexWrap: 'wrap',
                margin: '0.75rem 0 0',
              }}>
                <div style={{ flex: '1 1 320px', minWidth: 0, fontSize: '0.86rem', lineHeight: '1.55' }}>
                  {composeBudgetNotice.message}
                </div>
                {composeBudgetNotice.showHardwareLink && (
                  <button
                    type="button"
                    className="model-settings-link"
                    onClick={() => window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'hardware' } }))}
                  >
                    Open Hardware Settings
                  </button>
                )}
              </div>
            )}
            {!isInputCollapsed && <div style={{ height: '1px', background: 'var(--color-border)', margin: '0' }} />}
            {/* Create Draft Section */}
            <div className={`compose-section ${isCreateDraftExpanded ? 'expanded' : 'collapsed'}`}>
              <div className="compose-section-header">
                <div
                  className="compose-section-header-left clickable"
                  onClick={() => setIsCreateDraftExpanded(!isCreateDraftExpanded)}
                >
                  <button
                    type="button"
                    className="file-drawer-toggle"
                    aria-expanded={isCreateDraftExpanded}
                    aria-label={isCreateDraftExpanded ? 'Collapse section' : 'Expand section'}
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsCreateDraftExpanded(!isCreateDraftExpanded);
                    }}
                  >
                    {isCreateDraftExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <FilePlus2 size={16} className="file-drawer-icon" />
                  <span className="compose-section-title">Create New Draft</span>
                </div>
                <div className="compose-section-header-center">
                  <div className="compose-create-draft-header-center">
                    {/* Model status indicator */}
                    {modelSettingsStore.status !== 'ready' && !isGenerating && (
                      <div className="model-status-banner model-status-banner--header">
                        {modelSettingsStore.status === 'loading' ? (
                          <>
                            <span className="loading-spinner"></span>
                            <span>Loading AI model...</span>
                          </>
                        ) : (
                          <>
                            <span className="status-icon">⚠️</span>
                            <span>No model loaded</span>
                            {hasAnyInferenceModelLocal && (
                              <button
                                className="btn btn-sm btn-link"
                                onClick={() => void reloadModelFromBanner()}
                                disabled={isModelReloading}
                              >
                                {isModelReloading ? 'Reloading...' : 'Reload Model'}
                              </button>
                            )}
                            <button
                              className="btn btn-sm btn-link"
                              onClick={() => openModelSetupTab()}
                            >
                              {hasAnyInferenceModelLocal ? 'Open Troubleshooting' : 'Open Model Settings'}
                            </button>
                          </>
                        )}
                      </div>
                    )}
                    <button
                      className="btn btn-primary compose-btn"
                      onClick={handleGenerateWithMode}
                      disabled={isGenerateButtonDisabled}
                      data-onboarding-target="create-draft-button"
                      title={
                        modelSettingsStore.status === 'loading'
                          ? 'Please wait for the selected model to finish loading.'
                          : modelSettingsStore.status !== 'ready'
                            ? 'Set up or load a draft model to generate content.'
                            : isBlockedByProClinicalMinimum
                              ? `Pro requires at least ${PRO_MIN_CLINICAL_INPUT_CHARS} characters of typed clinical input before generating.`
                            : !hasGenerateSource
                              ? 'Add clinical content or attachments before generating a draft.'
                              : 'Create a new draft from your clinical content'
                      }
                      data-help="Start a draft for this session. If another draft is already running, this one joins the queue automatically."
                    >
                      {isGenerating ? (
                        <>
                          <span className="loading-spinner"></span>
                          Generating...
                        </>
                      ) : (
                        'Create New Draft'
                      )}
                    </button>
                    {shouldShowComposeModelHint && (
                      <div className="compose-helper-text" aria-live="polite">
                        Report templates usually work better with 4B.
                      </div>
                    )}
                  </div>
                </div>
                <div className="compose-section-header-right">
                  {isGenerating && (
                    <button
                      className="btn btn-secondary stop-btn"
                      onClick={() => { void stopGenerationForNote(activeNote.id); }}
                      title="Stop current generation"
                      data-help="Stop the current generation."
                    >
                      Stop
                    </button>
                  )}
                </div>
              </div>
              <div className="compose-section-content-wrapper" aria-hidden={!isCreateDraftExpanded}>
                {isCreateDraftExpanded && (
                  <>
                  {/* Template selector - left justified */}
                  <div className="compose-template-row">
                    <span className="compose-row-label">Template:</span>
                    <div className="template-selector-compact">
                      <GroupedSelect
                        value={activeNote.templateKey}
                        onChange={handleActiveTemplateChange}
                        placeholder="Choose template"
                        className="template-dropdown-compact"
                      />
                    </div>
                  </div>
                  <div className="compose-template-row">
                    <span className="compose-row-label">Writing style:</span>
                    <div className="template-selector-compact writing-style-selector-compact">
                      <Select
                        items={getStyleCardItems()}
                        value={getStyleCardValue()}
                        onChange={handleDraftStyleChange}
                        placeholder="Choose style"
                        className="template-dropdown-compact"
                        width="anchor"
                        grouped={false}
                      />
                    </div>
                    {activeNote.styleCardId && (
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm draft-style-reset-btn"
                        onClick={handleResetDraftStyle}
                        title="Reset this draft to the template writing style"
                      >
                        Reset
                      </button>
                    )}
                  </div>
                  <DraftThinkingControl
                    value={thinkingOverrides[activeNote.id]}
                    templateDefault={templateUsesThinking(templateStore.getTemplateByKey(activeNote.templateKey))}
                    onChange={(value) => setThinkingOverrides((previous) => ({ ...previous, [activeNote.id]: value }))}
                  />
                  {(queuePosition != null && queuePosition > 0) && (
                    <div className="compose-queue-info text-muted" style={{ marginTop: '6px' }}>
                      <button
                        type="button"
                        className="btn btn-secondary"
                        style={{ marginLeft: 0, padding: '2px 8px', fontSize: 12 }}
                        onClick={() => generationQueueStore.bumpPending(activeNote.id)}
                        title="Move this note to the front of the pending queue"
                        data-help="Move this pending job to the front of the queue."
                      >
                        Jump Ahead
                      </button>
                    </div>
                  )}
                  {/* Model status indicator */}
                  {false && (
                    <div className="model-status-banner">
                      {modelSettingsStore.status === 'loading' ? (
                        <>
                          <span className="loading-spinner"></span>
                          <span>Loading AI model...</span>
                        </>
                      ) : (
                        <>
                          <span className="status-icon">⚠️</span>
                          <span>No model loaded</span>
                          <button
                            className="btn btn-sm btn-link"
                            onClick={() => {/* Open settings */ }}
                          >
                            Open Settings
                          </button>
                        </>
                      )}
                    </div>
                  )}
                  {/* Custom instructions */}
                  <div className="compose-instructions-row">
                    <span className="compose-row-label">Custom instructions:</span>
                    <textarea
                      className="compose-instructions-input auto-expand"
                      placeholder="Optional - e.g., 'Focus on anxiety symptoms'"
                      value={customInstructions}
                      data-help="Add optional instructions that guide this generation only."
                      onChange={(e) => {
                        const next = e.target.value;
                        setCustomInstructions(next);
                        if (activeNote?.id) {
                          notesStore.setSectionInstruction(activeNote.id, 'content', next);
                        }
                        // Auto-expand textarea
                        e.target.style.height = 'auto';
                        e.target.style.height = e.target.scrollHeight + 'px';
                      }}
                      disabled={false}
                      rows={1}
                    />
                  </div>
                  </>
                )}
              </div>
            </div>
            {/* Refine Section */}
            {canUseRefineTools && (
              <div className={`compose-section refine-section ${isRefineExpanded ? 'expanded' : 'collapsed'}`}>
                <div className="compose-section-header">
                  <div
                    className="compose-section-header-left clickable"
                    onClick={() => setIsRefineExpanded(!isRefineExpanded)}
                  >
                    <button
                      type="button"
                      className="file-drawer-toggle"
                      aria-expanded={isRefineExpanded}
                      aria-label={isRefineExpanded ? 'Collapse section' : 'Expand section'}
                      onClick={(e) => {
                        e.stopPropagation();
                        setIsRefineExpanded(!isRefineExpanded);
                      }}
                    >
                      {isRefineExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                    </button>
                    <Wand2 size={16} className="file-drawer-icon" />
                    <span className="compose-section-title">Refine Selected Draft</span>
                  </div>
                  <div className="compose-section-header-center">
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                      <button
                        className="btn btn-primary compose-btn"
                        onClick={(e) => {
                          e.stopPropagation();
                          if (!refineInstructionText.trim()) {
                            promptForRefineInstruction();
                            return;
                          }
                          const text = refineInstructionText.trim();
                          handleRefine(text);
                          setRefineInstructionText('');
                        }}
                        disabled={isRefineButtonDisabled}
                        title={
                          !canUseRefineTools
                            ? 'Refine is unavailable in the current test plan override.'
                            : !isModelReadyForRefine
                              ? 'Please wait for the selected model to finish loading.'
                              : isBlockedByProClinicalMinimum
                                ? `Pro requires at least ${PRO_MIN_CLINICAL_INPUT_CHARS} characters of typed clinical input before refining.`
                                : !hasRefineSource
                                  ? 'Add clinical content or attachments, or select a draft before refining.'
                                  : 'Apply the change request to the selected draft or clinical content.'
                        }
                        data-help="Apply the change request to the selected draft, or use clinical content directly if no draft exists yet."
                      >
                        {refineUsesOutput ? 'Refine Selected Draft' : 'Refine from Clinical Content'}
                      </button>

                    </div>
                  </div>
                  <div className="compose-section-header-right" />
                </div>

                {/* Collapsible content */}
                <div className="compose-section-content-wrapper" aria-hidden={!isRefineExpanded}>
                  {isRefineExpanded && (
                    <>
                  <div className="compose-template-row refine-template-row">
                    <span className="compose-row-label">Template:</span>
                    <div className="template-selector-compact refine-template-selector-compact">
                      <GroupedSelect
                        value={activeNote.templateKey}
                        onChange={handleActiveTemplateChange}
                        placeholder="Choose template"
                        className="template-dropdown-compact refine-template-dropdown-compact"
                      />
                    </div>
                  </div>

                    {(showRefineInstructionPrompt || shouldShowRefineModelHint) && (
                      <div className="compose-instructions-row refine-helper-row refine-helper-row-top">
                        <span className="compose-row-label">Hint:</span>
                        <div className={`refine-helper-text${showRefineInstructionPrompt || shouldShowRefineModelHint ? ' refine-helper-text-active' : ''}`}>
                          {showRefineInstructionPrompt
                            ? 'Add a change request or pick a quick fix.'
                            : 'For best refine results, use the Studio model. The Pro model can be unreliable with rewrite instructions.'}
                        </div>
                      </div>
                    )}

                    {/* Custom instructions for refine */}
                    <div className="compose-instructions-row">
                      <span className="compose-row-label">Change request:</span>
                      <textarea
                        id="refine-instructions"
                        ref={refineInstructionRef}
                        className={`compose-instructions-input auto-expand${isRefineInstructionShaking ? ' refine-instruction-shake' : ''}`}
                        placeholder="Describe what to change - e.g., 'Add more detail about medications'"
                        value={refineInstructionText}
                        data-help="Describe exactly what to change in the selected draft."
                        onKeyDown={(e) => {
                          if (e.key === 'Enter' && !e.shiftKey && refineInstructionText.trim() && canRefine) {
                            e.preventDefault();
                            const text = refineInstructionText.trim();
                            handleRefine(text);
                            setRefineInstructionText('');
                          }
                        }}
                        onChange={(e) => {
                          setRefineInstructionText(e.target.value);
                          if (e.target.value.trim()) {
                            setShowRefineInstructionPrompt(false);
                            if (currentModelTier === 'pro') {
                              setShowRefineModelHint(true);
                            }
                          } else {
                            setShowRefineModelHint(false);
                          }
                          // Auto-expand textarea
                          e.target.style.height = 'auto';
                          e.target.style.height = e.target.scrollHeight + 'px';
                        }}
                        disabled={false}
                        rows={1}
                      />
                    </div>

                    <div className="compose-instructions-row refine-context-row">
                      <span className="compose-row-label">Context:</span>
                      <div className="refine-context-controls">
                        <div className="refine-context-summary">{refineSourceSummary}</div>
                        {refineUsesOutput && hasSupplementalRefineSource && (
                          <label className="refine-context-toggle">
                            <span className="refine-context-toggle-switch">
                              <input
                                type="checkbox"
                                checked={refineIncludeClinicalContent}
                                onChange={(e) => setRefineIncludeClinicalContent(e.target.checked)}
                                aria-label="Also include clinical input and attachments"
                              />
                              <span className="refine-context-toggle-slider" aria-hidden="true" />
                            </span>
                            <span className="refine-context-toggle-label">Also include clinical input / attachments</span>
                          </label>
                        )}
                      </div>
                    </div>

                    {activeTemplateSections.length > 0 && (
                      <div className="compose-instructions-row refine-scope-row">
                        <span className="compose-row-label">Scope:</span>
                        <div className="refine-scope-controls">
                          <label className="refine-scope-option">
                            <input
                              type="radio"
                              name="refine-scope-mode"
                              checked={refineScopeMode === 'entire'}
                              onChange={() => setRefineScopeMode('entire')}
                            />
                            <span>Entire draft</span>
                          </label>
                          <label className="refine-scope-option">
                            <input
                              type="radio"
                              name="refine-scope-mode"
                              checked={refineScopeMode === 'selected'}
                              onChange={() => setRefineScopeMode('selected')}
                            />
                            <span>Selected sections</span>
                          </label>
                          {refineScopeMode === 'selected' && (
                            <div className="refine-section-selector" ref={refineSectionSelectorRef}>
                              <button
                                type="button"
                                className="refine-section-selector-btn"
                                onClick={() => setIsRefineSectionSelectorOpen((prev) => !prev)}
                              >
                                <span className="refine-section-selector-value">
                                  {refineSelectedSectionKeys.length > 0
                                    ? `Sections: ${refineSelectedSectionKeys.length} selected`
                                    : 'Sections: Select sections'}
                                </span>
                                <span className={`refine-section-selector-caret${isRefineSectionSelectorOpen ? ' open' : ''}`} aria-hidden="true">▾</span>
                              </button>
                              {isRefineSectionSelectorOpen && (
                                <div className="refine-section-selector-popover">
                                  <div className="refine-section-selector-actions">
                                    <button
                                      type="button"
                                      className="refine-section-link"
                                      onClick={() => setRefineSelectedSectionKeys(activeTemplateSections.map((section) => section.key || section.name || 'content'))}
                                    >
                                      Select all
                                    </button>
                                    <button
                                      type="button"
                                      className="refine-section-link"
                                      onClick={() => setRefineSelectedSectionKeys([])}
                                    >
                                      Clear
                                    </button>
                                  </div>
                                  <div className="refine-section-selector-list">
                                    {activeTemplateSections.map((section) => {
                                      const sectionKey = section.key || section.name || 'content';
                                      const checked = refineSelectedSectionKeys.includes(sectionKey);
                                      return (
                                        <label key={sectionKey} className="refine-section-option">
                                          <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={(e) => {
                                              setRefineSelectedSectionKeys((prev) =>
                                                e.target.checked
                                                  ? [...prev, sectionKey]
                                                  : prev.filter((key) => key !== sectionKey)
                                              );
                                            }}
                                          />
                                          <span>{section.title || section.name || section.key || 'Section'}</span>
                                        </label>
                                      );
                                    })}
                                  </div>
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      </div>
                    )}

                    {/* Quick fixes */}
                    <div className="compose-options-row">
                      <span className="compose-row-label">Quick fixes:</span>
                      <div className="compose-chips">
                        <button className="compose-chip" data-help="Condense wording while preserving facts and meaning." onClick={() => handleRefine("Make this content shorter while preserving critical clinical information and not adding any new facts. Keep section headings and core meaning unchanged. Prioritize key details (presenting concerns, major symptoms/findings, risk status, diagnoses/impressions, scores, interventions, and actionable plan items). It is okay to remove nonessential detail, repetition, and filler wording. Combine overlapping sentences and keep one clear sentence per idea. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.", { bypassStyleCard: true })} disabled={!canRefine}>Make shorter</button>
                        <button className="compose-chip" data-help="Expand wording and structure without adding new facts." onClick={() => handleRefine("Expand this content while preserving every existing fact and not adding any new facts. Do not remove or shorten any existing items. Make it longer using safe elaboration grounded in what is already written: turn fragments into complete sentences, expand abbreviations, add clarifying context that is already implied, add brief interpretation only when explicitly supported by the text, add transitions, and optionally reorganize into clearer structure (short paragraphs, headers, or sub-bullets) without changing meaning. If a detail is not present, do not guess; either omit it or use neutral phrasing (e.g., 'was discussed') without adding specifics. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.", { bypassStyleCard: true })} disabled={!canRefine}>Make longer</button>
                        <button className="compose-chip" data-help="Rewrite at a slightly easier reading level while preserving all facts." onClick={() => handleRefine("Rewrite for a slightly easier reading level while preserving every existing fact and not adding any new facts. Keep approximately the same length and level of detail unless a small reduction is necessary for clarity. Prefer common words, shorter sentences, and direct phrasing. Avoid jargon when a plain-language term is accurate; keep clinical terms only when necessary for precision. Keep the same structure unless simplification requires small re-ordering. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.")} disabled={!canRefine}>Plain language</button>
                        <button className="compose-chip" data-help="Convert client pronouns to they/them with grammar agreement." onClick={() => handleRefine("Rewrite the note so client pronouns are they/them and all related wording is grammatically correct in each sentence. Keep meaning the same and change only what is needed for correct grammar and agreement. It is okay to keep role nouns like 'client' or 'patient' unchanged. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.", { category: 'fix' })} disabled={!canRefine}>they/them</button>
                        <button className="compose-chip" data-help="Convert client pronouns to he/him with grammar agreement." onClick={() => handleRefine("Rewrite the note so client pronouns are he/him and all related wording is grammatically correct in each sentence. Keep meaning the same and change only what is needed for correct grammar and agreement. It is okay to keep role nouns like 'client' or 'patient' unchanged. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.", { category: 'fix' })} disabled={!canRefine}>he/him</button>
                        <button className="compose-chip" data-help="Convert client pronouns to she/her with grammar agreement." onClick={() => handleRefine("Rewrite the note so client pronouns are she/her and all related wording is grammatically correct in each sentence. Keep meaning the same and change only what is needed for correct grammar and agreement. It is okay to keep role nouns like 'client' or 'patient' unchanged. Do not add a preamble. Output only the revised draft. Do not wrap the output in ``` code fences.", { category: 'fix' })} disabled={!canRefine}>she/her</button>
                        {canUseDeidentifyTools && (
                          <div className="compose-chip-split" ref={deidentifyMenuRef}>
                            <button
                              className="compose-chip compose-chip-main"
                              data-help="Remove identifying details using placeholder de-identification mode."
                              onClick={() => {
                                handleRefine(deidentifyPlaceholderInstruction);
                                setIsDeidentifyMenuOpen(false);
                              }}
                              disabled={!canRefine}
                            >
                              De-identify
                            </button>
                            <button
                              className="compose-chip compose-chip-caret"
                              data-help="Choose de-identification style."
                              onClick={() => setIsDeidentifyMenuOpen(!isDeidentifyMenuOpen)}
                              aria-haspopup="menu"
                              aria-expanded={isDeidentifyMenuOpen}
                              disabled={!canRefine}
                            >
                              <ChevronDown size={14} />
                            </button>
                            {isDeidentifyMenuOpen && (
                              <div className="compose-chip-menu" role="menu">
                                <button
                                  className="compose-chip-menu-item"
                                  data-help="Replace identifiers with placeholders like [CLIENT NAME]."
                                  onClick={() => {
                                    handleRefine(deidentifyPlaceholderInstruction);
                                    setIsDeidentifyMenuOpen(false);
                                  }}
                                  role="menuitem"
                                >
                                  Use placeholders
                                </button>
                                <button
                                  className="compose-chip-menu-item"
                                  data-help="Remove or generalize identifiers without placeholder tags."
                                  onClick={() => {
                                    handleRefine(deidentifyKeepNarrativeInstruction);
                                    setIsDeidentifyMenuOpen(false);
                                  }}
                                  role="menuitem"
                                >
                                  Keep narrative
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                    </>
                  )}
                </div>
              </div>
            )}
            {/* Follow-up Document Section (uses clinical input + selected output) */}
            <div className={`compose-section ${isFollowupExpanded ? 'expanded' : 'collapsed'}`}>
              <div className="compose-section-header">
                <div
                  className="compose-section-header-left clickable"
                  onClick={() => setIsFollowupExpanded(!isFollowupExpanded)}
                >
                  <button
                    type="button"
                    className="file-drawer-toggle"
                    aria-expanded={isFollowupExpanded}
                    aria-label={isFollowupExpanded ? 'Collapse section' : 'Expand section'}
                    onClick={(e) => {
                      e.stopPropagation();
                      setIsFollowupExpanded(!isFollowupExpanded);
                    }}
                  >
                    {isFollowupExpanded ? <ChevronDown size={16} /> : <ChevronRight size={16} />}
                  </button>
                  <ClipboardList size={16} className="file-drawer-icon" />
                  <span className="compose-section-title">Follow-up document</span>
                </div>
                <div className="compose-section-header-center">
                  <div className="compose-section-header-center-stack">
                    <button
                      className="btn btn-primary compose-btn"
                      onClick={handleCreateAnotherDocument}
                      disabled={isGenerating || !hasGenerated}
                      title={!createFromTemplateKey ? 'Choose a template first' : 'Generate a follow-up document using your clinical content + the selected draft'}
                      data-help="Create a new document from current clinical context and selected draft."
                    >
                      Generate Follow-up Document
                    </button>
                  </div>
                </div>
                <div className="compose-section-header-right" />
              </div>
              <div className="compose-section-content-wrapper" aria-hidden={!isFollowupExpanded}>
                {isFollowupExpanded && (
                  <>
                  {showFollowupTemplatePrompt && (
                    <div className="compose-instructions-row refine-helper-row refine-helper-row-top">
                      <span className="compose-row-label">Hint:</span>
                      <div className="refine-helper-text refine-helper-text-active">
                        Choose a follow-up document type.
                      </div>
                    </div>
                  )}
                  <div className="compose-instructions-row" ref={followupTemplateRowRef}>
                    <span className="compose-row-label">Template:</span>
                    <div className="template-selector-compact">
                      <GroupedSelect
                        value={createFromTemplateKey}
                        onChange={(value: string) => {
                          setCreateFromTemplateKey(value);
                          setShowFollowupTemplatePrompt(false);
                        }}
                        placeholder="Choose template"
                        className="template-dropdown-compact"
                      />
                    </div>
                  </div>
                  <div className="compose-instructions-row">
                    <span className="compose-row-label">Additional clinical context:</span>
                    <textarea
                      className="compose-instructions-input auto-expand"
                      placeholder="Optional - add more clinical narrative to include"
                      value={createFromAdditionalContext}
                      data-help="Add optional extra context for follow-up generation."
                      onChange={(e) => {
                        setCreateFromAdditionalContext(e.target.value);
                        e.target.style.height = 'auto';
                        e.target.style.height = e.target.scrollHeight + 'px';
                      }}
                      disabled={false}
                      rows={1}
                    />
                  </div>
                  </> 
                )}
              </div>
            </div>
            {/* Output Section with Attached Tools */}
            <div className="output-section" ref={outputSectionRef}>
              <div className="output-drawer-container">
                <div className="output-drawer-container-header">Draft Versions</div>
                <div className="output-drawer-container-body">
                  <OutputDrawer
                    noteId={activeNote?.id}
                    groups={outputGroups}
                    activeVersionId={activeVersionId}
                    viewedVersionId={viewedVersionId}
                    onVersionSelect={handleVersionSelect}
                    onVersionRename={handleVersionRename}
                    expandedType={expandedOutputType}
                    onExpandedTypeChange={setExpandedOutputType}
                    disabled={isGenerating}
                  />
                </div>
              </div>

              {/* Output Toolbar moved to header */}
              {/* Output Label moved to header */}
              {/* Regular output area - Framed Style */}
              <div
                className="file-drawer-input expanded"
                data-onboarding-target="output-panel"
                style={{ margin: 0, marginTop: 'var(--space-lg)', minHeight: '60vh' }}
              >
                <div className="file-drawer-header" style={{ cursor: 'default', display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '0 var(--space-md)', minHeight: '44px' }}>

                  {/* Left Group: Label */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <span className="file-drawer-label" style={{ fontWeight: 600 }}>Output</span>
                  </div>

                  {/* Center Group: Toolbar */}
                  <div style={{ display: 'flex', alignItems: 'center', height: '100%', overflow: 'visible', gap: '8px' }} onMouseDown={(e) => e.stopPropagation()}>
                    <EditorToolbar
                      className="header-toolbar"
                      onFormat={handleFormat}
                      canUndo={undoStack.length > 0}
                      canRedo={redoStack.length > 0}
                      onDecreaseFontSize={() => setOutputFontSizePx((prev) => Math.max(12, prev - 1))}
                      onIncreaseFontSize={() => setOutputFontSizePx((prev) => Math.min(22, prev + 1))}
                      onToggleLineSpacing={() => {
                        setOutputLineHeight((prev) => {
                          const presets = [1.3, 1.5, 1.7, 2.0];
                          const idx = presets.findIndex((v) => Math.abs(v - prev) < 0.01);
                          return presets[(idx + 1) % presets.length] ?? 1.5;
                        });
                      }}
                    />
                  </div>

                  {/* Right Group: Copy + Export - Responsive Text/Icon */}
                  <div style={{ display: 'flex', alignItems: 'center', gap: '8px' }}>
                    <button
                      className="toolbar-btn header-tool-btn copy-document-button"
                      onClick={handleCopyDocument}
                      disabled={!hasOutputText}
                      title="Copy Document"
                      data-onboarding-target="copy-document"
                      data-help="Copy output text and formatting to clipboard."
                    >
                      <ClipboardList size={16} className="btn-icon" />
                      <span className="btn-text">Copy Document</span>
                    </button>
                    <button
                      className="toolbar-btn header-tool-btn export-button"
                      onClick={handleExportClick}
                      disabled={!hasOutputText}
                      title="Export PDF"
                      data-onboarding-target="export-document"
                      data-help="Open PDF export for the current output."
                    >
                      <FilePlus2 size={16} className="btn-icon" />
                      <span className="btn-text">Export PDF</span>
                    </button>
                    {copyStatusExpiresAt && (
                      <span className="output-copy-status" style={{ fontSize: '11px', color: 'var(--color-accent)', fontWeight: 600, marginLeft: '4px' }}>
                        ✓ Copied
                      </span>
                    )}
                  </div>
                </div>

                <div className="output-ai-safety-banner">
                  <span className="output-ai-safety-banner__text">
                    AI-generated content may be inaccurate, harmful, or inappropriate. Review before use.
                  </span>
                  <button
                    type="button"
                    className="output-ai-safety-banner__link"
                    onClick={handleOpenAiReportHelp}
                  >
                    Report harmful or inappropriate AI content
                  </button>
                </div>

                <div className="file-drawer-content-wrapper">
                  {isGenerating && isViewingHistoricalVersion && displayedOutputVersion && (
                    <div className="output-version-view-banner">
                      <span>
                        Viewing an older draft while the newest draft is still generating. Streaming stays on{' '}
                        <strong>{activeOutputVersion?.label || (activeOutputVersion ? `Version ${activeOutputVersion.version}` : 'the newest draft')}</strong>. Edits here only change the version you are viewing.
                      </span>
                      <button
                        type="button"
                        className="btn btn-secondary btn-sm"
                        onClick={() => setViewedVersionId(null)}
                      >
                        Return to newest draft
                      </button>
                    </div>
                  )}
                  {renderMode === 'plain' ? (
                    <OutputPane
                      ref={outputPaneRef}
                      key={`output-${activeNote.id}-${displayedVersionId || 'draft'}`}
                      isStreaming={isGenerating && isViewingCurrentVersion}
                      runId={currentRunId}
                      streamVisibility="visible"
                      streamStyle={activeNote.jobPhase === 'writing' ? 'typing' : 'locked'}
                      lockedStatusText={isGenerating ? phaseDisplay.title : undefined}
                      lockedStatusSubtitle={isGenerating ? (phaseDisplay.subtitle || undefined) : undefined}
                      settleSignal={outputSettleSignal}
                      draftContent={displayOutputContent}
                      hasGenerated={hasGenerated || Boolean(displayOutputContent.trim().length > 0)}
                      fontSizePx={outputFontSizePx}
                      lineHeight={outputLineHeight}
                      templateKey={activeNote.templateKey}
                      initialStreamText={currentStreamText}
                      onUndoShortcut={() => handleFormat('undo')}
                      onRedoShortcut={() => handleFormat('redo')}
                      onContentChange={(html) => {
                        setOutputHtml(html);
                        scheduleOutputUndoCheckpoint(html);
                      }}
                      onContentBlur={(text) => {
                        flushOutputUndoCheckpoint();
                        if (isViewingCurrentVersion) {
                          const targetVersionId = generationTargetVersionIdRef.current || displayedVersionId || activeVersionId;
                          notesStore.setDraft(activeNote.id, text);
                          syncVersionContent(targetVersionId, text);
                          if (targetVersionId && targetVersionId !== activeVersionId) {
                            setActiveVersionId(targetVersionId);
                            setViewedVersionId(null);
                          }
                          return;
                        }
                        syncDisplayedVersionContent(text);
                      }}
                      className="file-drawer-richtext"
                    />
                  ) : (
                    <textarea
                      ref={textareaRef}
                      className="file-drawer-textarea"
                      value={getRenderedContent()}
                      readOnly
                      onCopy={handlePlainOutputCopy}
                      onCut={handlePlainOutputCopy}
                    />
                  )}
                </div>
              </div>
            </div>
            {/* Debug Panel (dev-only, hidden by default) */}
            {debugMode && (
              <div className="debug-panel">
                <div className="debug-panel-header">
                  <h4>Debug Panel</h4>
                  <span className="debug-panel-subtitle">
                    Press Ctrl+Shift+D to toggle. Shows compiled prompt envelope
                  </span>
                </div>
                <div className="debug-panel-content">
                  <pre className="debug-json">
                    {JSON.stringify(getCurrentPromptEnvelope(), null, 2)}
                  </pre>
                </div>
              </div>
            )}
            {/* Editor Footer */}
            <div className="editor-footer">
              {/* Route Toast */}
              {showRouteToast && (
                <div className="route-toast" role="status">
                  {routeToastMessage}
                </div>
              )}
              {/* Validation Status */}
              {activeNote.validation && (
                <OutputQualityRow
                  status={activeNote.validation.status}
                  onDetailsClick={handleValidationDetails}
                />
              )}
              {/* Append Mode Indicator */}
              {activeNote.appendMode && (
                <div className="append-mode-indicator">
                  <span>Append Mode</span>
                </div>
              )}
              {/* Debug Mode Indicator */}
              {debugMode && (
                <div className="debug-mode-indicator">
                  <span>Debug Mode</span>
                </div>
              )}
            </div>
          </div>
        </div >
      </div >
      {/* Modals */}
      {
        activeNote.validation && (
          <ValidationReportModal
            isOpen={isValidationModalOpen}
            onClose={() => setIsValidationModalOpen(false)}
            validation={activeNote.validation}
          />
        )
      }
      <AttachmentsModalHost />
      <AttachmentDetailModalHost />
      {/* DictationModal removed from Editor; opened via Left Nav */}
      <PhrasebookModal
        isOpen={isPhrasebookModalOpen}
        onClose={() => setIsPhrasebookModalOpen(false)}
      />
      <ExportModal
        isOpen={isExportModalOpen}
        onClose={() => setIsExportModalOpen(false)}
        validationStatus={activeNote.validation?.status}
        validationSummary={activeNote.validation ?
          `${activeNote.validation.qualityChecks.filter(check => !check.pass).length} quality checks failed` :
          undefined
        }
        draftContent={displayOutputContent}
        templateKey={activeNote.templateKey}
      />
      {/* Undo Template Switch Toast */}
      <UndoTemplateSwitchToast
        isVisible={showUndoToast}
        onUndo={handleUndoTemplateSwitch}
        onDismiss={() => setShowUndoToast(false)}
        oldTemplateName={undoToastData?.oldTemplateName || ''}
        newTemplateName={undoToastData?.newTemplateName || ''}
      />
      {/* Clipboard Guard Toast */}
      {
        showClipboardToast && clipboardToastData && (
          <ClipboardGuardToast
            message={clipboardToastData.message}
            onClearClipboard={clipboardToastData.onClearClipboard}
            onContinue={clipboardToastData.onContinue}
            onClose={() => setShowClipboardToast(false)}
          />
        )
      }
      {
        showQuickActionPrompt && (
          <div className="_qa-floating">
            <QuickActionPromptToast
              message={showQuickActionPrompt.message}
              onCancel={() => setShowQuickActionPrompt(null)}
              onConfirm={async () => {
                setShowQuickActionPrompt(null);
                await handleGenerateWithMode();
              }}
            />
          </div>
        )
      }
      <ConfirmModal
        isOpen={showCopyPhiConfirm}
        onClose={() => setShowCopyPhiConfirm(false)}
        onConfirm={confirmCopyDocument}
        title="Copy full document?"
        message="This will copy your full document (including any PHI) to the clipboard. You are responsible for where it goes outside this app."
        confirmText="Copy"
        cancelText="Cancel"
        variant="info"
        icon={null}
      />
      <ConfirmModal
        isOpen={showModelSetupConfirm}
        onClose={() => setShowModelSetupConfirm(false)}
        onConfirm={() => {
          setShowModelSetupConfirm(false);
          modal.open(({ close }) => <SettingsModal isOpen={true} onClose={close} initialTab={modelSetupTargetTab} />);
        }}
        title="Model setup required"
        message={modelSetupMessage}
        confirmText={modelSetupTargetTab === 'models' ? 'Open Model Settings' : 'Open Troubleshooting'}
        cancelText="Not now"
        variant="info"
        icon="cpu"
      />
      {/* Unsaved Work Warning Modal */}
      <UnsavedWorkWarningModal
        isOpen={isWarningOpen}
        onContinue={handleContinue}
        onCancel={handleCancel}
        workType={workInfo?.workType || 'general'}
        workCount={workInfo?.workCount || 0}
        context={workInfo?.context || 'app'}
      />
    </>
  );
});
