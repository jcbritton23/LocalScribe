import React, { useEffect, useMemo, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import './ReferenceLibrariesModal.css';

import { Icon } from '../components/Icon';
import { ConfirmModal } from './ConfirmModal';
import { useBodyScrollLock } from '../utils/bodyScroll';
import { useOverlayClickGuard, animatedCloseFromElement } from '../utils/overlayGuards';
import {
  loadTerminologyLibrary,
  saveTerminologyLibrary,
  revertTerminologyToDefault,
  type TerminologyEntry,
  type TerminologyLibrary
} from '../services/referenceLibrariesService';
import {
  loadActivePsychTestsLibraryRaw,
  revertPsychTestsToDefault,
  saveActivePsychTestsLibrary,
} from '../services/psychTestsLibraryService';
import { buildDefinitionsBlockFromText, formatTerminologyEntryForDefinitions } from '../prompting/definitionsBuilder';
import { terminologyStarterPacks } from '../data/terminologyStarterPacks';
import type { TestLibrary, TestMetadata } from '../prompting/testLookup';
import { licenseStore } from '../stores/licenseStore';

interface ReferenceLibrariesModalProps {
  isOpen: boolean;
  onClose: () => void;
  onOpenTransfer?: () => void;
}

type TabKey = 'terminology' | 'psych_tests';
type PsychEditorMode = 'view' | 'edit' | 'add';
type PsychScoreType = 'standard' | 'tscore' | 'scaled' | 'percentile' | 'raw' | 'custom';
const SCORING_NOTES_KEY = '__notes';

function autoGrowTextarea(el: HTMLTextAreaElement) {
  // Allow shrink/grow with content.
  el.style.height = 'auto';
  el.style.height = `${el.scrollHeight}px`;
}

interface PsychDraft {
  originalCategory?: string;
  originalTestKey?: string;
  category: string;
  testKey: string;
  metadata: TestMetadata;
}

interface PendingConfirmAction {
  title: string;
  message: string;
  confirmText: string;
  variant?: 'danger' | 'warning' | 'info';
  icon?: string | null;
  action: () => void | Promise<void>;
}

function newId(): string {
  return `term-${Date.now()}-${Math.random().toString(16).slice(2)}`;
}

function uniqueSortedCategories(values: string[]): string[] {
  return Array.from(
    new Set(values.map(v => String(v || '').trim()).filter(Boolean))
  ).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
}

function toTitleCaseLabel(value: string): string {
  return String(value || '')
    .replace(/_/g, ' ')
    .split(/\s+/)
    .filter(Boolean)
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1).toLowerCase())
    .join(' ');
}

function trimTerminologyText(value: string | undefined | null): string {
  return String(value || '').trim();
}

function getPrimaryTerminologyAlias(entry: TerminologyEntry | null | undefined): string {
  return (entry?.aliases || []).map((alias) => trimTerminologyText(alias)).find(Boolean) || '';
}

function buildTerminologySelectionTitle(entry: TerminologyEntry | null | undefined): string {
  if (!entry) return 'Select an entry';
  const aliases = (entry.aliases || []).map((alias) => trimTerminologyText(alias)).filter(Boolean);
  const canonical = trimTerminologyText(entry.canonical);
  if (aliases.length > 0 && canonical) return `${aliases.join(', ')} — ${canonical}`;
  return canonical || aliases.join(', ') || 'Select an entry';
}

function buildTerminologyBehaviorText(entry: TerminologyEntry | null | undefined): string {
  if (!entry) return '';
  const definition = trimTerminologyText(entry.definition);
  const alias = getPrimaryTerminologyAlias(entry);
  if (definition) {
    return alias
      ? 'With an explanation, the model can use this entry when either an alias or the preferred term appears.'
      : 'With an explanation, the model can use this entry when the preferred term appears.';
  }
  if (alias) {
    return 'Without an explanation, only aliases and short forms expand to the preferred term.';
  }
  return 'Add an alias or an explanation to make this entry usable.';
}

function buildTerminologyInjectionPreview(entry: TerminologyEntry | null | undefined): string {
  if (!entry) return '';
  const definition = trimTerminologyText(entry.definition);
  const alias = getPrimaryTerminologyAlias(entry);
  const canonical = trimTerminologyText(entry.canonical);
  const matchedText = definition ? (alias || canonical) : alias;
  return formatTerminologyEntryForDefinitions(entry, matchedText);
}

function parseListEntries(input: string): string[] {
  return String(input || '')
    .split(/\r?\n|[,;]+/)
    .map(entry => entry.trim())
    .filter(Boolean);
}

export const ReferenceLibrariesModal: React.FC<ReferenceLibrariesModalProps> = observer(({ isOpen, onClose, onOpenTransfer }) => {
  const canUsePsychTests = licenseStore.canUseFeature('psych_tests_library');
  const [tab, setTab] = useState<TabKey>('terminology');
  const [hoverTab, setHoverTab] = useState<TabKey | null>(null);
  const [loading, setLoading] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const fieldLabelStyle: React.CSSProperties = { fontSize: 13, marginBottom: 4 };

  const [library, setLibrary] = useState<TerminologyLibrary>({ terminology: [] });

  const [termSearch, setTermSearch] = useState('');
  const [selectedTermId, setSelectedTermId] = useState<string>('');
  const [termEditMode, setTermEditMode] = useState<'view' | 'edit' | 'add'>('view');
  const [termDraft, setTermDraft] = useState<TerminologyEntry | null>(null);
  const [termAliasesInput, setTermAliasesInput] = useState('');

  const [termNewCategoryMode, setTermNewCategoryMode] = useState(false);
  const [termNewCategoryName, setTermNewCategoryName] = useState('');
  const [termStarterPackMode, setTermStarterPackMode] = useState(false);
  const [selectedStarterPackId, setSelectedStarterPackId] = useState<string>('');


  const isDev = useMemo(() => !!(import.meta as any)?.env?.DEV, []);
  const [scanInput, setScanInput] = useState('');
  const [scanResult, setScanResult] = useState<string>('');

  const [psychTestsLibrary, setPsychTestsLibrary] = useState<TestLibrary | null>(null);
  const [psychTestsParseError, setPsychTestsParseError] = useState<string | null>(null);

  const [selectedPsychCategory, setSelectedPsychCategory] = useState<string>('');
  const [selectedPsychTestKey, setSelectedPsychTestKey] = useState<string>('');
  const [psychSearch, setPsychSearch] = useState<string>('');
  const [psychMode, setPsychMode] = useState<PsychEditorMode>('view');
  const [psychDraft, setPsychDraft] = useState<PsychDraft | null>(null);
  const [psychAliasesInput, setPsychAliasesInput] = useState('');
  const [psychIndicesInput, setPsychIndicesInput] = useState('');
  const [psychSubtestsInput, setPsychSubtestsInput] = useState('');
  const [psychScoringInput, setPsychScoringInput] = useState('');

  const [psychAddCategoryMode, setPsychAddCategoryMode] = useState(false);
  const [psychNewCategoryName, setPsychNewCategoryName] = useState('');
  const termSearchInputRef = useRef<HTMLInputElement | null>(null);
  const psychSearchInputRef = useRef<HTMLInputElement | null>(null);
  const [pendingConfirmAction, setPendingConfirmAction] = useState<PendingConfirmAction | null>(null);

  const parseTerminologyAliasesInput = (raw: string): string[] => {
    return String(raw || '')
      .split(/\r?\n|,/)
      .map((value) => value.trim())
      .filter(Boolean);
  };

  useBodyScrollLock(isOpen);
  const overlayHandlers = useOverlayClickGuard(onClose);

  useEffect(() => {
    if (!isOpen) return;

    // Resize any auto-grow textareas after render.
    const t = window.setTimeout(() => {
      const els = document.querySelectorAll<HTMLTextAreaElement>('.ref-lib-autogrow');
      els.forEach(autoGrowTextarea);
    }, 0);

    return () => window.clearTimeout(t);
  }, [isOpen, tab, termEditMode, selectedTermId, psychMode, selectedPsychTestKey]);

  useEffect(() => {
    if (!canUsePsychTests && tab === 'psych_tests') {
      setTab('terminology');
    }
  }, [canUsePsychTests, tab]);

  useEffect(() => {
    if (!isOpen) return;
    setLoading(true);
    setError(null);
    (async () => {
      try {
        const lib = await loadTerminologyLibrary();
        setLibrary(lib);
        const firstId = (lib.terminology || [])[0]?.id || '';
        setSelectedTermId(prev => prev || firstId);
        setTermEditMode('view');
        setTermDraft(null);

        if (canUsePsychTests) {
          const raw = await loadActivePsychTestsLibraryRaw();
          try {
            const parsed = JSON.parse(raw);
            setPsychTestsLibrary(parsed as TestLibrary);
            setPsychTestsParseError(null);
          } catch (e: any) {
            setPsychTestsLibrary(null);
            setPsychTestsParseError(e?.message || 'Invalid psych tests JSON');
          }
        } else {
          setPsychTestsLibrary(null);
          setPsychTestsParseError(null);
        }
        setPsychMode('view');
        setPsychDraft(null);
      } catch (e: any) {
        setError(e?.message || 'Failed to load Reference Libraries (app-data persistence error)');
      } finally {
        setLoading(false);
      }
    })();
  }, [isOpen, canUsePsychTests]);

  useEffect(() => {
    if (!psychTestsLibrary) return;
    const categories = Object.keys(psychTestsLibrary).filter(k => k !== 'meta');
    if (categories.length === 0) {
      setSelectedPsychCategory('');
      setSelectedPsychTestKey('');
      return;
    }
    if (!selectedPsychCategory || !categories.includes(selectedPsychCategory)) {
      setSelectedPsychCategory(categories[0]);
      setSelectedPsychTestKey('');
      return;
    }
    const tests = Object.keys((psychTestsLibrary as any)[selectedPsychCategory] || {});
    if (tests.length === 0) {
      setSelectedPsychTestKey('');
      return;
    }
    if (!selectedPsychTestKey || !tests.includes(selectedPsychTestKey)) {
      setSelectedPsychTestKey(tests[0]);
    }
  }, [psychTestsLibrary, selectedPsychCategory, selectedPsychTestKey]);

  const psychCategories = useMemo(() => {
    if (!psychTestsLibrary) return [];
    return Object.keys(psychTestsLibrary)
      .filter(k => k !== 'meta')
      .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }, [psychTestsLibrary]);

  const psychTestKeys = useMemo(() => {
    if (!psychTestsLibrary || !selectedPsychCategory) return [];
    return Object.keys((psychTestsLibrary as any)[selectedPsychCategory] || {});
  }, [psychTestsLibrary, selectedPsychCategory]);

  const selectedPsychTest: TestMetadata | null = useMemo(() => {
    if (!psychTestsLibrary || !selectedPsychCategory || !selectedPsychTestKey) return null;
    return ((psychTestsLibrary as any)[selectedPsychCategory] || {})[selectedPsychTestKey] as TestMetadata;
  }, [psychTestsLibrary, selectedPsychCategory, selectedPsychTestKey]);

  const selectedTerm: TerminologyEntry | null = useMemo(() => {
    return (library.terminology || []).find(e => e.id === selectedTermId) || null;
  }, [library.terminology, selectedTermId]);

  const terminologyPreviewEntry = termEditMode === 'view' ? selectedTerm : termDraft;
  const terminologyBehaviorText = buildTerminologyBehaviorText(terminologyPreviewEntry);
  const terminologyInjectionPreview = buildTerminologyInjectionPreview(terminologyPreviewEntry);

  const terminologyCategories = useMemo(() => {
    const set = new Set<string>();
    for (const c of library.categories || []) {
      const v = String(c || '').trim();
      if (v) set.add(v);
    }
    for (const e of library.terminology || []) {
      const c = String(e.category || '').trim();
      if (c) set.add(c);
    }
    return Array.from(set).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
  }, [library.categories, library.terminology]);

  const filteredTerminology = useMemo(() => {
    const q = termSearch.trim().toLowerCase();
    const list = library.terminology || [];
    if (!q) return list;
    return list.filter(e => {
      const aliases = (e.aliases || []).join(' ').toLowerCase();
      const canon = (e.canonical || '').toLowerCase();
      const def = (e.definition || '').toLowerCase();
      const cat = (e.category || '').toLowerCase();
      return aliases.includes(q) || canon.includes(q) || def.includes(q) || cat.includes(q);
    });
  }, [library.terminology, termSearch]);

  const filteredTerminologySorted = useMemo(() => {
    return [...filteredTerminology].sort((a, b) => {
      const catA = (a.category || 'Other').toLowerCase();
      const catB = (b.category || 'Other').toLowerCase();
      if (catA !== catB) return catA.localeCompare(catB);
      const leftA = ((a.aliases || [])[0] || a.canonical || '').toLowerCase();
      const leftB = ((b.aliases || [])[0] || b.canonical || '').toLowerCase();
      return leftA.localeCompare(leftB);
    });
  }, [filteredTerminology]);

  const terminologyCategoryGroups = useMemo(() => {
    const groups = new Map<string, TerminologyEntry[]>();
    for (const e of filteredTerminologySorted) {
      const category = String(e.category || '').trim() || 'Other';
      const bucket = groups.get(category) || [];
      bucket.push(e);
      groups.set(category, bucket);
    }

    const q = termSearch.trim();
    const ordered: string[] = [];
    if (!q) {
      for (const c of terminologyCategories) {
        if (!ordered.includes(c)) ordered.push(c);
      }
    }

    const dynamicCategories = Array.from(groups.keys()).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
    for (const c of dynamicCategories) {
      if (!ordered.includes(c)) ordered.push(c);
    }

    return ordered.map(category => ({
      category,
      entries: groups.get(category) || []
    }));
  }, [filteredTerminologySorted, termSearch, terminologyCategories]);

  const terminologyStarterPackStatus = useMemo(() => {
    const byId = new Set((library.terminology || []).map((entry) => entry.id));
    const byCanonical = new Set(
      (library.terminology || [])
        .map((entry) => trimTerminologyText(entry.canonical).toLowerCase())
        .filter(Boolean)
    );

    return terminologyStarterPacks.map((pack) => {
      const addedCount = pack.entries.filter((entry) => {
        const canonical = trimTerminologyText(entry.canonical).toLowerCase();
        return byId.has(entry.id) || (!!canonical && byCanonical.has(canonical));
      }).length;
      return {
        ...pack,
        addedCount,
        totalCount: pack.entries.length
      };
    });
  }, [library.terminology]);

  const selectedStarterPack = useMemo(() => {
    if (!termStarterPackMode) return null;
    return terminologyStarterPackStatus.find((pack) => pack.id === selectedStarterPackId) || terminologyStarterPackStatus[0] || null;
  }, [selectedStarterPackId, termStarterPackMode, terminologyStarterPackStatus]);

  const filteredPsychTests = useMemo(() => {
    const q = psychSearch.trim().toLowerCase();
    const out: Array<{ category: string; testKey: string; name: string }> = [];
    if (!psychTestsLibrary) return out;
    for (const [category, tests] of Object.entries(psychTestsLibrary as any)) {
      if (category === 'meta') continue;
      for (const [testKey, meta] of Object.entries(tests || {})) {
        const m = meta as any;
        const name = String(m?.name || testKey);
        const hay = `${category} ${testKey} ${name} ${(m?.aliases || []).join(' ')}`.toLowerCase();
        if (!q || hay.includes(q)) out.push({ category, testKey, name });
      }
    }
    out.sort((a, b) => {
      const catA = (a.category || '').toLowerCase();
      const catB = (b.category || '').toLowerCase();
      if (catA !== catB) return catA.localeCompare(catB);
      const nameA = (a.name || a.testKey).toLowerCase();
      const nameB = (b.name || b.testKey).toLowerCase();
      return nameA.localeCompare(nameB);
    });
    return out;
  }, [psychTestsLibrary, psychSearch]);

  function formatPsychCategoryLabel(category: string): string {
    const raw = (category || '').trim();
    const key = raw.toLowerCase();
    if (key === 'svt_pvt' || key === 'svt/pvt' || key.includes('svt') && key.includes('pvt')) {
      return 'SVT/PVT (Symptom & Performance Validity Tests)';
    }
    // Default: title-ish with spaces
    return raw.replace(/_/g, ' ');
  }

  function scoreTypeToScoringText(type: PsychScoreType): string {
    switch (type) {
      case 'standard':
        return 'Standard scores (M=100, SD=15; 100/15).';
      case 'tscore':
        return 'T-scores (M=50, SD=10; 50/10).';
      case 'scaled':
        return 'Scaled scores (M=10, SD=3; 10/3).';
      case 'percentile':
        return 'Percentile ranks.';
      case 'raw':
        return 'Raw scores.';
      case 'custom':
        return 'Measure-specific scoring (algorithmic/qualitative).';
      default:
        return '';
    }
  }

  function scoringFromSelectedTypes(types: Set<PsychScoreType>): Record<string, string> | undefined {
    if (types.size === 0) return undefined;
    const scoring: Record<string, string> = {};
    for (const t of types) scoring[t] = scoreTypeToScoringText(t);
    return scoring;
  }

  function selectedTypesFromScoring(scoring: Record<string, string> | undefined): Set<PsychScoreType> {
    const out = new Set<PsychScoreType>();
    if (!scoring) return out;
    // Prefer explicit keys when present (prevents losing checkbox state when scoring object
    // includes additional user-entered notes/keys).
    const keys = Object.keys(scoring).map(k => k.toLowerCase());
    if (keys.includes('tscore')) out.add('tscore');
    if (keys.includes('standard')) out.add('standard');
    if (keys.includes('scaled')) out.add('scaled');
    if (keys.includes('percentile')) out.add('percentile');
    if (keys.includes('raw')) out.add('raw');
    if (keys.includes('custom')) out.add('custom');

    const text = Object.entries(scoring)
      .filter(([k]) => k !== SCORING_NOTES_KEY)
      .map(([, v]) => String(v || ''))
      .join(' ')
      .toLowerCase();
    if (text.includes('t-score') || text.includes('t score') || text.includes('50/10') || text.includes('50/ 10')) out.add('tscore');
    if (text.includes('standard score') || text.includes('100/15') || text.includes('100/ 15') || (text.includes('mean') && text.includes('100'))) out.add('standard');
    if (text.includes('scaled score') || text.includes('10/3') || text.includes('10/ 3') || (text.includes('mean') && text.includes('10') && !text.includes('100'))) out.add('scaled');
    if (text.includes('percentile') || text.includes('percentile rank')) out.add('percentile');
    if (text.includes('raw score') || text.trim() === 'raw scores.' || text.includes('raw scores')) out.add('raw');
    if (text.includes('measure-specific') || text.includes('system-specific') || text.includes('qualitative') || text.includes('algorithm')) out.add('custom');
    return out;
  }

  const startAddPsychTest = () => {
    if (!psychTestsLibrary) {
      setError('Psych tests library is not loaded');
      return;
    }
    setPsychAddCategoryMode(false);
    setError(null);
    setPsychMode('add');
    setPsychAliasesInput('');
    setPsychIndicesInput('');
    setPsychSubtestsInput('');
    setPsychScoringInput('');
    setPsychDraft({
      category: selectedPsychCategory || (psychCategories[0] || ''),
      testKey: '',
      metadata: {
        name: '',
        aliases: [],
        description: '',
        indices: {},
        subtests: {},
        scoring: undefined,
        scoreTypes: []
      }
    });
  };

  const startEditPsychTest = () => {
    if (!psychTestsLibrary || !selectedPsychCategory || !selectedPsychTestKey) return;
    const selected = (psychTestsLibrary as any)?.[selectedPsychCategory]?.[selectedPsychTestKey] as TestMetadata | undefined;
    if (!selected) return;
    setPsychAddCategoryMode(false);
    setError(null);
    setPsychMode('edit');
    setPsychAliasesInput((selected.aliases || []).join('\n'));
    setPsychIndicesInput(formatKeyValueLines(selected.indices || {}));
    setPsychSubtestsInput(formatKeyValueLines(selected.subtests || {}));
    setPsychScoringInput(formatScoringLines(selected.scoring || {}));
    setPsychDraft({
      originalCategory: selectedPsychCategory,
      originalTestKey: selectedPsychTestKey,
      category: selectedPsychCategory,
      testKey: selectedPsychTestKey,
      metadata: {
        name: selected.name || '',
        aliases: [...(selected.aliases || [])],
        description: selected.description || '',
        indices: { ...(selected.indices || {}) },
        subtests: { ...(selected.subtests || {}) },
        scoring: selected.scoring ? { ...(selected.scoring || {}) } : undefined,
        scoreTypes: Array.isArray((selected as any).scoreTypes) ? ([...(selected as any).scoreTypes] as any) : []
      }
    });
  };

  const cancelPsychEdit = () => {
    setPsychMode('view');
    setPsychDraft(null);
    setPsychAliasesInput('');
    setPsychIndicesInput('');
    setPsychSubtestsInput('');
    setPsychScoringInput('');
    setError(null);
  };

  const savePsychDraftToLibrary = () => {
    if (!psychTestsLibrary || !psychDraft) return;

    const category = psychDraft.category.trim();
    const testKey = psychDraft.testKey.trim();
    if (!category || !testKey) {
      setError('Category and short name are required.');
      return;
    }

    const name = String(psychDraft.metadata.name || '').trim();
    const selectedTypes = selectedTypesFromScoring(psychDraft.metadata.scoring);
    const metadata: TestMetadata = {
      name: name || testKey,
      aliases: (psychDraft.metadata.aliases || []).map(a => String(a || '').trim()).filter(Boolean),
      description: psychDraft.metadata.description || '',
      indices: psychDraft.metadata.indices || {},
      subtests: psychDraft.metadata.subtests || {},
      scoring: psychDraft.metadata.scoring && Object.keys(psychDraft.metadata.scoring).length > 0 ? psychDraft.metadata.scoring : undefined,
      scoreTypes: Array.from(selectedTypes)
    };

    const originalCategory = psychDraft.originalCategory;
    const originalTestKey = psychDraft.originalTestKey;
    const isEdit = Boolean(originalCategory && originalTestKey);

    const existsAtTarget = Boolean((psychTestsLibrary as any)?.[category]?.[testKey]);
    const isSameKey = isEdit && originalCategory === category && originalTestKey === testKey;
    if (existsAtTarget && !isSameKey) {
      setError(`Test key already exists: ${category} / ${testKey}`);
      return;
    }

    setSaving(true);
    setError(null);

    const nextPsychTestsLibrary: TestLibrary = (() => {
      const next: any = { ...(psychTestsLibrary as any) };

      if (isEdit && originalCategory && originalTestKey) {
        next[originalCategory] = { ...(next[originalCategory] || {}) };
        delete next[originalCategory][originalTestKey];
      }

      next[category] = { ...(next[category] || {}) };
      next[category][testKey] = metadata;
      return next as TestLibrary;
    })();

    setPsychTestsLibrary(nextPsychTestsLibrary);

    setSelectedPsychCategory(category);
    setSelectedPsychTestKey(testKey);
    setPsychMode('view');
    setPsychDraft(null);
    setPsychAliasesInput('');
    setPsychIndicesInput('');
    setPsychSubtestsInput('');
    setPsychScoringInput('');

    saveActivePsychTestsLibrary(nextPsychTestsLibrary)
      .catch((e: any) => {
        setError(e?.message || 'Failed to save psych tests library');
      })
      .finally(() => setSaving(false));
  };

  const deleteSelectedPsychTest = () => {
    if (!psychTestsLibrary || !selectedPsychCategory || !selectedPsychTestKey) return;
    if (psychMode !== 'view') return;

    const category = selectedPsychCategory;
    const testId = selectedPsychTestKey;
    const nextPsychTestsLibrary: TestLibrary = (() => {
      const next: any = { ...(psychTestsLibrary as any) };
      next[category] = { ...(next[category] || {}) };
      delete next[category][testId];
      return next as TestLibrary;
    })();

    setPsychTestsLibrary(nextPsychTestsLibrary);

    const remaining = Object.keys(((psychTestsLibrary as any)[category] || {})).filter(k => k !== testId);
    setSelectedPsychTestKey(remaining[0] || '');
    setError(null);
    setSaving(true);
    saveActivePsychTestsLibrary(nextPsychTestsLibrary)
      .catch((e: any) => {
        setError(e?.message || 'Failed to save psych tests library');
      })
      .finally(() => setSaving(false));
  };

  const deletePsychCategoryAndTests = (category: string) => {
    if (!psychTestsLibrary) return;
    const normalized = String(category || '').trim();
    if (!normalized || psychMode !== 'view') return;

    setPendingConfirmAction({
      title: `Delete ${formatPsychCategoryLabel(normalized)}?`,
      message: `Delete category "${formatPsychCategoryLabel(normalized)}" and all tests in it? This cannot be undone.`,
      confirmText: 'Delete all',
      variant: 'danger',
      icon: 'trash-2',
      action: async () => {
        setPendingConfirmAction(null);
        setSaving(true);
        setError(null);

        try {
          let sourceLibrary: TestLibrary = psychTestsLibrary;
          try {
            const raw = await loadActivePsychTestsLibraryRaw();
            const parsed = JSON.parse(raw);
            if (parsed && typeof parsed === 'object') {
              sourceLibrary = parsed as TestLibrary;
            }
          } catch {
            // Fall back to the current in-memory library if the active file cannot be read.
          }

          const nextPsychTestsLibrary: TestLibrary = (() => {
            const next: any = { ...(sourceLibrary as any) };
            delete next[normalized];
            return next as TestLibrary;
          })();

          await saveActivePsychTestsLibrary(nextPsychTestsLibrary);

          let persistedLibrary = nextPsychTestsLibrary;
          try {
            const verifiedRaw = await loadActivePsychTestsLibraryRaw();
            const verifiedParsed = JSON.parse(verifiedRaw);
            if (verifiedParsed && typeof verifiedParsed === 'object') {
              persistedLibrary = verifiedParsed as TestLibrary;
            }
          } catch {
            // Keep the just-saved library if re-read fails unexpectedly.
          }

          const remainingCategories = Object.keys(persistedLibrary)
            .filter((key) => key !== 'meta')
            .sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()));
          const nextCategory = remainingCategories[0] || '';
          const nextTestKey = nextCategory
            ? Object.keys((persistedLibrary as any)[nextCategory] || {}).sort((a, b) => a.toLowerCase().localeCompare(b.toLowerCase()))[0] || ''
            : '';

          setPsychTestsLibrary(persistedLibrary);
          setSelectedPsychCategory(nextCategory);
          setSelectedPsychTestKey(nextTestKey);
        } catch (e: any) {
          setError(e?.message || 'Failed to save psych tests library');
        } finally {
          setSaving(false);
        }
      }
    });
  };

  function parseKeyValueLines(input: string): Record<string, string> {
    const out: Record<string, string> = {};
    const lines = (input || '').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;

      // Support plain-language separators while still storing { key: value }.
      // Examples users can type:
      // - "VCI — Verbal Comprehension Index"
      // - "VCI - Verbal Comprehension Index"
      // - "VCI: Verbal Comprehension Index"
      // - "VCI = Verbal Comprehension Index"
      let idx = trimmed.indexOf(':');
      let sepLen = 1;
      if (idx <= 0) {
        idx = trimmed.indexOf('—');
        sepLen = 1;
      }
      if (idx <= 0) {
        idx = trimmed.indexOf(' = ');
        sepLen = 3;
      }
      if (idx <= 0) {
        idx = trimmed.indexOf(' - ');
        sepLen = 3;
      }
      if (idx <= 0) {
        idx = trimmed.indexOf(' – ');
        sepLen = 3;
      }

      if (idx <= 0) continue;
      const key = trimmed.slice(0, idx).trim();
      const value = trimmed.slice(idx + sepLen).trim();
      if (!key) continue;
      out[key] = value;
    }
    return out;
  }

  function formatKeyValueLines(obj: Record<string, string> | undefined): string {
    if (!obj) return '';
    return Object.entries(obj)
      .map(([k, v]) => `${k} — ${v}`)
      .join('\n');
  }

  function parseScoringLines(input: string): Record<string, string> {
    const out = parseKeyValueLines(input);
    const freeform: string[] = [];
    const lines = (input || '').split('\n');
    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      let idx = trimmed.indexOf(':');
      if (idx <= 0) idx = trimmed.indexOf('—');
      if (idx <= 0) idx = trimmed.indexOf(' = ');
      if (idx <= 0) idx = trimmed.indexOf(' - ');
      if (idx <= 0) idx = trimmed.indexOf(' – ');
      if (idx <= 0) freeform.push(trimmed);
    }
    if (freeform.length > 0) out[SCORING_NOTES_KEY] = freeform.join('\n');
    return out;
  }

  function formatScoringLines(obj: Record<string, string> | undefined): string {
    if (!obj) return '';
    const notes = String(obj[SCORING_NOTES_KEY] || '').trim();
    const kv = Object.entries(obj)
      .filter(([k]) => k !== SCORING_NOTES_KEY)
      .map(([k, v]) => `${k} — ${v}`)
      .join('\n');
    if (!kv) return notes;
    if (!notes) return kv;
    return `${kv}\n${notes}`;
  }

  if (!isOpen) return null;

  const updateEntry = (id: string, patch: Partial<TerminologyEntry>) => {
    setLibrary(prev => ({
      ...prev,
      terminology: (prev.terminology || []).map(e => (e.id === id ? { ...e, ...patch } : e))
    }));
  };

  const deleteSelectedTerminology = () => {
    if (!selectedTermId) return;
    const nextLibrary: TerminologyLibrary = ({
      ...library,
      terminology: (library.terminology || []).filter(e => e.id !== selectedTermId)
    });
    setLibrary(nextLibrary);
    const remaining = nextLibrary.terminology || [];
    setSelectedTermId(remaining[0]?.id || '');
    setTermEditMode('view');
    setTermDraft(null);
    setTermAliasesInput('');
    setTermStarterPackMode(false);
    setSelectedStarterPackId('');
    setError(null);
    setSaving(true);
    saveTerminologyLibrary(nextLibrary)
      .catch((e: any) => {
        setError(e?.message || 'Failed to save terminology library');
      })
      .finally(() => setSaving(false));
  };

  const deleteTerminologyCategoryAndTerms = (categoryName: string) => {
    const category = String(categoryName || '').trim();
    if (!category) return;
    const normalized = category.toLowerCase();
    if (normalized === 'other') return;
    setPendingConfirmAction({
      title: `Delete ${category}?`,
      message: `Delete category "${category}" and all terms in it? This cannot be undone.`,
      confirmText: 'Delete all',
      variant: 'danger',
      icon: 'trash-2',
      action: () => {
        const nextLibrary: TerminologyLibrary = {
          ...library,
          categories: (library.categories || []).filter(c => String(c || '').trim().toLowerCase() !== normalized),
          terminology: (library.terminology || []).filter(
            (entry) => String(entry.category || '').trim().toLowerCase() !== normalized
          )
        };
        setLibrary(nextLibrary);
        const remaining = nextLibrary.terminology || [];
        if (!remaining.some((entry) => entry.id === selectedTermId)) {
          setSelectedTermId(remaining[0]?.id || '');
          setTermEditMode('view');
          setTermDraft(null);
          setTermAliasesInput('');
        }
        setError(null);
        setSaving(true);
        saveTerminologyLibrary(nextLibrary)
          .catch((e: any) => {
            setError(e?.message || 'Failed to save terminology library');
          })
          .finally(() => setSaving(false));
      }
    });
  };

  const addTerminologyStarterPack = (packId: string) => {
    const pack = terminologyStarterPacks.find((item) => item.id === packId);
    if (!pack) return;

    const existingIds = new Set((library.terminology || []).map((entry) => entry.id));
    const existingCanonicals = new Set(
      (library.terminology || [])
        .map((entry) => trimTerminologyText(entry.canonical).toLowerCase())
        .filter(Boolean)
    );

    const entriesToAdd = pack.entries
      .filter((entry) => {
        const canonical = trimTerminologyText(entry.canonical).toLowerCase();
        return !existingIds.has(entry.id) && (!canonical || !existingCanonicals.has(canonical));
      })
      .map((entry) => ({
        ...entry,
        aliases: [...(entry.aliases || [])]
      }));

    const nextLibrary: TerminologyLibrary = {
      ...library,
      categories: uniqueSortedCategories([
        ...(library.categories || []),
        pack.category,
        ...pack.entries.map((entry) => String(entry.category || '').trim()).filter(Boolean)
      ]),
      terminology: entriesToAdd.length > 0 ? [...(library.terminology || []), ...entriesToAdd] : [...(library.terminology || [])]
    };

    if (entriesToAdd.length === 0 && (nextLibrary.categories || []).length === (library.categories || []).length) {
      setError(null);
      return;
    }

    setLibrary(nextLibrary);
    if (entriesToAdd[0]?.id) setSelectedTermId(entriesToAdd[0].id);
    setTermStarterPackMode(false);
    setSelectedStarterPackId('');
    setError(null);
    setSaving(true);
    saveTerminologyLibrary(nextLibrary)
      .catch((e: any) => {
        setError(e?.message || 'Failed to save terminology library');
      })
      .finally(() => setSaving(false));
  };

  const startEditTerminology = () => {
    if (!selectedTerm) return;
    setTermDraft({ ...selectedTerm });
    setTermAliasesInput((selectedTerm.aliases || []).join(', '));
    setTermEditMode('edit');
    setTermStarterPackMode(false);
  };

  const startAddTerminology = () => {
    const draft: TerminologyEntry = { id: newId(), category: undefined, aliases: [], canonical: '', definition: '' };
    setTermDraft(draft);
    setTermAliasesInput('');
    setTermEditMode('add');
    setTermNewCategoryMode(false);
    setTermNewCategoryName('');
    setTermStarterPackMode(false);
  };

  const confirmNewTerminologyCategory = () => {
    const category = termNewCategoryName.trim();
    if (!category) return;
    const alreadyExists = terminologyCategories.some(c => c.toLowerCase() === category.toLowerCase());
    if (alreadyExists) {
      setTermNewCategoryMode(false);
      setTermNewCategoryName('');
      setError(null);
      return;
    }

    const nextLibrary: TerminologyLibrary = {
      ...library,
      categories: [...(library.categories || []), category]
    };
    setLibrary(nextLibrary);
    setTermNewCategoryMode(false);
    setTermNewCategoryName('');
    setSaving(true);
    setError(null);
    saveTerminologyLibrary(nextLibrary)
      .catch((e: any) => {
        setError(e?.message || 'Failed to save terminology library');
      })
      .finally(() => setSaving(false));
  };

  const moveTerminologyCategoryToOther = (categoryName: string) => {
    const category = String(categoryName || '').trim();
    if (!category) return;
    const normalized = category.toLowerCase();
    if (normalized === 'other') return;
    setPendingConfirmAction({
      title: `Move ${category} to Other?`,
      message: `Remove category "${category}" and move its terms to Other?`,
      confirmText: 'Move to Other',
      variant: 'warning',
      icon: 'alert-triangle',
      action: () => {
        const nextLibrary: TerminologyLibrary = {
          ...library,
          categories: (library.categories || []).filter(c => String(c || '').trim().toLowerCase() !== normalized),
          terminology: (library.terminology || []).map(e =>
            String(e.category || '').trim().toLowerCase() === normalized
              ? { ...e, category: 'Other' }
              : e
          )
        };
        setLibrary(nextLibrary);
        setError(null);
        setSaving(true);
        saveTerminologyLibrary(nextLibrary)
          .catch((e: any) => {
            setError(e?.message || 'Failed to save terminology library');
          })
          .finally(() => setSaving(false));
      }
    });
  };

  const cancelTerminologyEdit = () => {
    setTermEditMode('view');
    setTermDraft(null);
    setTermAliasesInput('');
  };

  const saveTerminologyDraft = () => {
    if (!termDraft) return;
    const aliases = parseTerminologyAliasesInput(termAliasesInput);
    const canonical = String(termDraft.canonical || '').trim();
    const definition = termDraft.definition != null ? String(termDraft.definition).trim() : '';
    if (!canonical || (aliases.length === 0 && !definition)) {
      setError('Please add a preferred term, plus either an alias/short form or an explanation.');
      return;
    }

    const entry: TerminologyEntry = {
      ...termDraft,
      category: String(termDraft.category || '').trim() || undefined,
      aliases,
      canonical,
      definition: definition || undefined
    };

    setSaving(true);
    setError(null);

    const nextLibrary: TerminologyLibrary = (() => {
      const list = library.terminology || [];
      const exists = list.some(e => e.id === entry.id);
      return {
        ...library,
        categories: uniqueSortedCategories([
          ...(library.categories || []),
          ...(entry.category ? [entry.category] : [])
        ]),
        terminology: exists ? list.map(e => (e.id === entry.id ? entry : e)) : [...list, entry]
      };
    })();

    setLibrary(nextLibrary);

    setSelectedTermId(entry.id);
    setTermEditMode('view');
    setTermDraft(null);
    setTermAliasesInput('');

    saveTerminologyLibrary(nextLibrary)
      .catch((e: any) => {
        setError(e?.message || 'Failed to save terminology library');
      })
      .finally(() => setSaving(false));
  };

  // Persistence happens when you click Save in the editor.

  const revertTerminology = async () => {
    setPendingConfirmAction({
      title: 'Reset terminology?',
      message: 'Reset terminology to default? This removes custom additions and edits.',
      confirmText: 'Reset terminology',
      variant: 'danger',
      icon: 'alert-triangle',
      action: async () => {
        setSaving(true);
        setError(null);
        try {
          const reverted = await revertTerminologyToDefault();
          setLibrary(reverted);
          setSelectedTermId((reverted.terminology || [])[0]?.id || '');
          setTermEditMode('view');
          setTermDraft(null);
          setTermAliasesInput('');
          setTermSearch('');
          setTermNewCategoryMode(false);
          setTermNewCategoryName('');
          setTermStarterPackMode(false);
          setSelectedStarterPackId('');
        } catch (e: any) {
          setError(e?.message || 'Failed to revert terminology to default');
        } finally {
          setSaving(false);
        }
      }
    });
  };

  const revertPsychTests = async () => {
    setPendingConfirmAction({
      title: 'Reset psychological tests?',
      message: 'Reset psychological tests to default? This removes custom additions and edits.',
      confirmText: 'Reset tests',
      variant: 'danger',
      icon: 'alert-triangle',
      action: async () => {
        setSaving(true);
        setError(null);
        try {
          await revertPsychTestsToDefault();
          const raw = await loadActivePsychTestsLibraryRaw();
          try {
            const parsed = JSON.parse(raw);
            setPsychTestsLibrary(parsed as TestLibrary);
            setPsychTestsParseError(null);
          } catch (e: any) {
            setPsychTestsLibrary(null);
            setPsychTestsParseError(e?.message || 'Invalid psych tests JSON');
          }
          setPsychMode('view');
          setPsychDraft(null);
          setPsychAliasesInput('');
          setPsychIndicesInput('');
          setPsychSubtestsInput('');
          setPsychScoringInput('');
          setPsychSearch('');
          setPsychAddCategoryMode(false);
          setPsychNewCategoryName('');
        } catch (e: any) {
          setError(e?.message || 'Failed to revert psych tests to default');
        } finally {
          setSaving(false);
        }
      }
    });
  };

  const runScan = async () => {
    try {
      const built = await buildDefinitionsBlockFromText(scanInput);
      setScanResult(built.definitionsText || '[No matches]');
    } catch (e: any) {
      setScanResult(`Scan failed: ${e?.message || String(e)}`);
    }
  };

  return (
    <div className="r-modal-overlay" onMouseDown={overlayHandlers.onMouseDown} onClick={overlayHandlers.onClick}>
      <div className="r-modal reference-libraries-modal" onClick={(e) => e.stopPropagation()}>
        <div className="modal-header">
          <h2>Reference Libraries</h2>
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
          <div style={{ display: 'flex', justifyContent: 'center', marginBottom: 12 }}>
            <div
              role="tablist"
              aria-label="Reference library tabs"
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 0,
                borderBottom: '1px solid var(--color-border)',
                paddingBottom: 'var(--space-sm)'
              }}
            >
              <div
                role="tab"
                aria-selected={tab === 'terminology'}
                tabIndex={0}
                 onClick={() => {
                   setTab('terminology');
                   setTermEditMode('view');
                   setPsychMode('view');
                   setPsychDraft(null);
                 }}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setTab('terminology'); }}
                onMouseEnter={() => setHoverTab('terminology')}
                onMouseLeave={() => setHoverTab(null)}
                style={{
                  cursor: 'pointer',
                  padding: 'var(--space-sm) var(--space-md)',
                  borderRadius: 0,
                  borderTopLeftRadius: 'var(--radius-sm)',
                  borderTopRightRadius: 'var(--radius-sm)',
                  fontWeight: 600,
                  background: tab === 'terminology' ? 'var(--tab-bg-active)' : (hoverTab === 'terminology' ? 'var(--tab-bg-hover)' : 'transparent'),
                  color: tab === 'terminology' ? 'var(--tab-text-active)' : 'var(--color-text)',
                  userSelect: 'none'
                }}
                // Slight rounding on the top corners to avoid hard edges
                // (uses token radii; no hard-coded values)
                onMouseDown={(e) => e.preventDefault()}
                className={tab === 'terminology' ? 'active' : ''}
              >
                Terminology
              </div>
              {canUsePsychTests && (
                <>
                  <div style={{ width: 1, height: 18, background: 'var(--color-border)', margin: '0 var(--space-md)' }} />

                  <div
                    role="tab"
                    aria-selected={tab === 'psych_tests'}
                    tabIndex={0}
                    onClick={() => {
                      setTab('psych_tests');
                      setTermEditMode('view');
                      setPsychMode('view');
                      setPsychDraft(null);
                    }}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setTab('psych_tests'); }}
                    onMouseEnter={() => setHoverTab('psych_tests')}
                    onMouseLeave={() => setHoverTab(null)}
                    style={{
                      cursor: 'pointer',
                      padding: 'var(--space-sm) var(--space-md)',
                      borderRadius: 0,
                      borderTopLeftRadius: 'var(--radius-sm)',
                      borderTopRightRadius: 'var(--radius-sm)',
                      fontWeight: 600,
                      background: tab === 'psych_tests' ? 'var(--tab-bg-active)' : (hoverTab === 'psych_tests' ? 'var(--tab-bg-hover)' : 'transparent'),
                      color: tab === 'psych_tests' ? 'var(--tab-text-active)' : 'var(--color-text)',
                      userSelect: 'none'
                    }}
                    className={tab === 'psych_tests' ? 'active' : ''}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    Psychological Tests
                  </div>
                </>
              )}
            </div>
          </div>

          {error ? (
            <div className="text-muted" style={{ marginBottom: 12, color: 'var(--color-error)' }}>{error}</div>
          ) : null}

          <div className="ref-lib-layout">
            <section className="ref-lib-pane ref-lib-pane-detail">
              {tab === 'terminology' ? (
                <>
                  <div className="ref-lib-detail-header">
                    <div className="text-muted ref-lib-selected-title">
                      {termStarterPackMode
                        ? (selectedStarterPack ? `${selectedStarterPack.label} starter pack` : 'Starter packs')
                        : buildTerminologySelectionTitle(selectedTerm)}
                    </div>
                    <div className="ref-lib-actions-row">
                      {termStarterPackMode ? (
                        <>
                          <button
                            className="btn btn-sm btn-secondary"
                            style={{ minWidth: 96 }}
                            onClick={() => {
                              setTermStarterPackMode(false);
                              setSelectedStarterPackId('');
                            }}
                            disabled={saving || loading}
                          >
                            Back to terms
                          </button>
                          <button
                            className="btn btn-sm btn-primary"
                            style={{ minWidth: 96 }}
                            onClick={() => selectedStarterPack && addTerminologyStarterPack(selectedStarterPack.id)}
                            disabled={saving || loading || !selectedStarterPack || selectedStarterPack.addedCount >= selectedStarterPack.totalCount}
                          >
                            {selectedStarterPack && selectedStarterPack.addedCount >= selectedStarterPack.totalCount ? 'Added' : 'Add pack'}
                          </button>
                        </>
                      ) : termEditMode === 'view' ? (
                        <>
                          <button className="btn btn-sm btn-secondary" style={{ minWidth: 84 }} onClick={startEditTerminology} disabled={saving || loading || !selectedTerm}>Edit</button>
                          <button className="btn btn-sm btn-secondary" style={{ minWidth: 84 }} onClick={deleteSelectedTerminology} disabled={saving || loading || !selectedTerm}>Delete</button>
                        </>
                      ) : (
                        <>
                          <button className="btn btn-sm btn-primary" style={{ minWidth: 84 }} onClick={saveTerminologyDraft} disabled={saving || loading}>Save</button>
                          <button className="btn btn-sm btn-secondary" style={{ minWidth: 84 }} onClick={cancelTerminologyEdit} disabled={saving || loading}>Cancel</button>
                        </>
                      )}
                    </div>
                  </div>

                  {termStarterPackMode ? (
                    <div className="text-muted ref-lib-preview">
                      {selectedStarterPack ? (
                        <>
                          <div className="ref-lib-preview-row"><strong>Category:</strong> {selectedStarterPack.category}</div>
                          <div className="ref-lib-preview-row"><strong>Description:</strong> {selectedStarterPack.description}</div>
                          <div className="ref-lib-preview-row"><strong>Included terms:</strong> {selectedStarterPack.entries.length}</div>
                          <div className="ref-lib-preview-row"><strong>Already in your library:</strong> {selectedStarterPack.addedCount}/{selectedStarterPack.totalCount}</div>
                          <div className="ref-lib-preview-block">
                            <strong>Pack terms:</strong>
                            <div style={{ marginTop: 8, display: 'grid', gap: 2 }}>
                              {selectedStarterPack.entries.map((entry) => {
                                const aliases = (entry.aliases || []).map((alias) => trimTerminologyText(alias)).filter(Boolean);
                                return (
                                  <div key={entry.id} style={{ padding: '4px 0', borderBottom: '1px solid var(--color-border-subtle, var(--color-border))' }}>
                                    <div style={{ fontWeight: 600, lineHeight: 1.35 }}>{entry.canonical}</div>
                                    {aliases.length > 0 ? (
                                      <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.35 }}>
                                        Aliases: {aliases.join(', ')}
                                      </div>
                                    ) : null}
                                    {entry.definition ? (
                                      <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.35 }}>
                                        {entry.definition}
                                      </div>
                                    ) : null}
                                  </div>
                                );
                              })}
                            </div>
                          </div>
                        </>
                      ) : (
                        <div>Select a starter pack on the left.</div>
                      )}
                    </div>
                  ) : termEditMode === 'view' ? (
                    <div className="text-muted ref-lib-preview">
                      {selectedTerm ? (
                        <>
                          {selectedTerm.category ? (
                            <div className="ref-lib-preview-row"><strong>Category:</strong> {selectedTerm.category}</div>
                          ) : null}
                          <div className="ref-lib-preview-row"><strong>Aliases & alternate wording:</strong> {(selectedTerm.aliases || []).join(', ') || '[none]'}</div>
                          <div className="ref-lib-preview-row"><strong>Preferred term:</strong> {selectedTerm.canonical || '[none]'}</div>
                          {selectedTerm.definition?.trim() ? (
                            <div className="ref-lib-preview-row"><strong>Explanation:</strong> {selectedTerm.definition.trim()}</div>
                          ) : null}
                        </>
                      ) : (
                        <div>Select an entry on the left.</div>
                      )}
                    </div>
                  ) : (
                    <div className="r-card bg-card border-card p-md ref-lib-editor-card">
                      <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8 }}>
                        <div>
                          <div className="text-muted" style={fieldLabelStyle}>
                            Category
                          </div>
                          <select
                            className="text-input input-shadow"
                            value={termDraft?.category || ''}
                            onChange={(e) => setTermDraft(prev => (prev ? { ...prev, category: e.target.value || undefined } : prev))}
                            style={{ width: '100%', height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-sm)', font: 'inherit' }}
                            disabled={saving || loading}
                          >
                            <option value="">None</option>
                            {(() => {
                              const current = String(termDraft?.category || '').trim();
                              const needsCurrent = current && !terminologyCategories.includes(current);
                              const cats = needsCurrent
                                ? uniqueSortedCategories([...terminologyCategories, current])
                                : terminologyCategories;
                              return cats.map(c => (
                                <option key={c} value={c}>{toTitleCaseLabel(c)}</option>
                              ));
                            })()}
                          </select>
                        </div>
                        <div>
                          <div className="text-muted" style={fieldLabelStyle}>
                            Aliases, short forms, or alternate wording
                          </div>
                          <textarea
                            className="text-input input-shadow ref-lib-autogrow"
                            style={{ width: '100%', minHeight: 70, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                            value={termAliasesInput}
                            onChange={(e) => {
                              autoGrowTextarea(e.currentTarget);
                              const raw = e.target.value;
                              setTermAliasesInput(raw);
                              const aliases = parseTerminologyAliasesInput(raw);
                              setTermDraft(prev => (prev ? { ...prev, aliases } : prev));
                            }}
                            onInput={(e) => autoGrowTextarea(e.currentTarget)}
                            placeholder="Optional. Separate with commas or new lines"
                            data-help="Add only the short forms or alternate wording you actually use. You can separate aliases with commas or put one per line. Leave this blank if you want the preferred term itself to carry the explanation."
                            disabled={saving || loading}
                          />
                          <div className="text-muted" style={{ fontSize: 12, marginTop: 6 }}>
                            Optional. Use commas or enter one alias per line. Leave blank if you want the preferred term itself to carry the explanation.
                          </div>
                        </div>
                        <div>
                          <div className="text-muted" style={fieldLabelStyle}>
                            Preferred / expanded term
                          </div>
                          <input
                            className="text-input input-shadow"
                            value={termDraft?.canonical || ''}
                            onChange={(e) => setTermDraft(prev => (prev ? { ...prev, canonical: e.target.value } : prev))}
                            placeholder="e.g., Suicidal ideation"
                            data-help="This is the full preferred term. If you add an explanation, the model can use it when this full term appears."
                            style={{ width: '100%', height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-xs)', font: 'inherit' }}
                            disabled={saving || loading}
                          />
                        </div>
                        <div>
                          <div className="text-muted" style={fieldLabelStyle}>
                            Explanation or usage guidance
                          </div>
                          <textarea
                            className="text-input input-shadow ref-lib-autogrow"
                            style={{ width: '100%', minHeight: 90, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                            value={termDraft?.definition || ''}
                            onChange={(e) => {
                              autoGrowTextarea(e.currentTarget);
                              setTermDraft(prev => (prev ? { ...prev, definition: e.target.value } : prev));
                            }}
                            onInput={(e) => autoGrowTextarea(e.currentTarget)}
                            placeholder="Optional. If filled in, the model can use this when either an alias or the preferred term appears."
                            data-help="Add a concise explanation or usage note when you want the model to receive more than a shorthand expansion."
                            disabled={saving || loading}
                          />
                        </div>

                      </div>
                    </div>
                  )}

                  {!termStarterPackMode && terminologyPreviewEntry ? (
                    <div className="r-panel border-panel" style={{ marginTop: 'var(--space-sm)', padding: 'var(--space-md)' }}>
                      <div style={{ fontWeight: 600, marginBottom: 6 }}>How LocalScribe uses this</div>
                      <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.45 }}>
                        {terminologyBehaviorText}
                      </div>
                      {terminologyInjectionPreview ? (
                        <div className="ref-lib-preview-block" style={{ marginTop: 'var(--space-sm)' }}>
                          <strong>Definition injection preview:</strong>
                          <div className="ref-lib-pre-wrap" style={{ marginTop: 6 }}>{terminologyInjectionPreview}</div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}

                  {isDev ? (
                    <div style={{ marginTop: 16 }}>
                      <div className="text-muted" style={{ marginBottom: 6 }}>
                        Dev-only: scan preview
                      </div>
                      <textarea
                        className="text-input ref-lib-autogrow"
                        style={{ width: '100%', minHeight: 100, resize: 'none', overflow: 'hidden' }}
                        placeholder="Paste clinical input here to preview the injected # DEFINITIONS block"
                        value={scanInput}
                        onChange={(e) => {
                          autoGrowTextarea(e.currentTarget);
                          setScanInput(e.target.value);
                        }}
                        onInput={(e) => autoGrowTextarea(e.currentTarget)}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-end', marginTop: 8 }}>
                        <button className="btn btn-sm btn-secondary" onClick={runScan}>Scan</button>
                      </div>
                      <pre
                        className="r-panel border-panel"
                        style={{ whiteSpace: 'pre-wrap', marginTop: 'var(--space-sm)', padding: 'var(--space-md)', background: 'var(--color-bg-muted)' }}
                      >
                        {scanResult}
                      </pre>
                    </div>
                  ) : null}
                </>
              ) : (
                <>
                  {psychTestsParseError ? (
                    <div className="text-muted" style={{ marginBottom: 12, color: 'var(--color-error)' }}>
                      {psychTestsParseError}
                    </div>
                  ) : null}

                  <div className="ref-lib-detail-header">
                    <div className="text-muted ref-lib-selected-title">
                      {psychMode === 'add'
                        ? 'Add new test'
                        : selectedPsychTestKey
                          ? `${selectedPsychTestKey} — ${selectedPsychTest?.name || ''}`
                          : 'Select a test'}
                    </div>
                    <div className="ref-lib-actions-row">
                      {psychMode === 'view' ? (
                        <>
                          <button className="btn btn-sm btn-secondary" style={{ minWidth: 84 }} onClick={startEditPsychTest} disabled={!selectedPsychTest || saving || loading}>Edit</button>
                          <button className="btn btn-sm btn-secondary" style={{ minWidth: 84 }} onClick={deleteSelectedPsychTest} disabled={!selectedPsychTest || saving || loading}>Delete</button>
                        </>
                      ) : (
                        <>
                          <button className="btn btn-sm btn-primary" style={{ minWidth: 84 }} onClick={savePsychDraftToLibrary} disabled={saving || loading}>Save</button>
                          <button className="btn btn-sm btn-secondary" style={{ minWidth: 84 }} onClick={cancelPsychEdit} disabled={saving || loading}>Cancel</button>
                        </>
                      )}
                    </div>
                  </div>

                  {psychMode === 'view' ? (
                    <div className="text-muted ref-lib-preview">
                      {selectedPsychTest ? (
                        <>
                          <div className="ref-lib-preview-row"><strong>Short name:</strong> {selectedPsychTestKey}</div>
                          <div className="ref-lib-preview-row"><strong>Full name:</strong> {selectedPsychTest.name || ''}</div>
                          {selectedPsychTest.description ? (
                            <div className="ref-lib-preview-row"><strong>Description:</strong> {selectedPsychTest.description}</div>
                          ) : null}
                          {selectedPsychTest.indices && Object.keys(selectedPsychTest.indices).length > 0 ? (
                            <div className="ref-lib-preview-block">
                              <strong>Indices:</strong>
                              <div className="ref-lib-pre-wrap">{formatKeyValueLines(selectedPsychTest.indices)}</div>
                            </div>
                          ) : null}
                          {selectedPsychTest.subtests && Object.keys(selectedPsychTest.subtests).length > 0 ? (
                            <div className="ref-lib-preview-block">
                              <strong>Subtests:</strong>
                              <div className="ref-lib-pre-wrap">{formatKeyValueLines(selectedPsychTest.subtests)}</div>
                            </div>
                          ) : null}
                          {selectedPsychTest.scoring && Object.keys(selectedPsychTest.scoring).length > 0 ? (
                            <div className="ref-lib-preview-block">
                              <strong>Scoring:</strong>
                              <div className="ref-lib-pre-wrap">{formatScoringLines(selectedPsychTest.scoring)}</div>
                            </div>
                          ) : null}
                        </>
                      ) : (
                        <div>Select a test on the left.</div>
                      )}
                    </div>
                  ) : (
                    <div className="r-card bg-card border-card p-md ref-lib-editor-card">
                      {psychDraft ? (
                        <div style={{ display: 'grid', gridTemplateColumns: '1fr', gap: 8 }}>
                          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 'var(--space-sm)' }}>
                            <div>
                              <div className="text-muted" style={fieldLabelStyle}>
                                Category
                              </div>
                              <select
                                className="text-input input-shadow"
                                value={psychDraft.category}
                                onChange={(e) => setPsychDraft(prev => prev ? { ...prev, category: e.target.value } : prev)}
                                disabled={saving || loading}
                                style={{ width: '100%', height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-sm)', font: 'inherit' }}
                              >
                                {psychCategories.map(c => (
                                  <option key={c} value={c}>{toTitleCaseLabel(formatPsychCategoryLabel(c))}</option>
                                ))}
                              </select>
                            </div>
                            <div>
                              <div className="text-muted" style={fieldLabelStyle}>
                                Short name (test key)
                              </div>
                              <input
                                className="text-input input-shadow"
                                value={psychDraft.testKey}
                                onChange={(e) => setPsychDraft(prev => prev ? { ...prev, testKey: e.target.value } : prev)}
                                placeholder="e.g., WISC-V"
                                disabled={saving || loading}
                                style={{ height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-xs)', font: 'inherit' }}
                              />
                            </div>
                          </div>

                          <div>
                            <div className="text-muted" style={fieldLabelStyle}>
                              Full name
                            </div>
                            <input
                              className="text-input input-shadow"
                              value={psychDraft.metadata.name || ''}
                              onChange={(e) => setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, name: e.target.value } } : prev)}
                              placeholder="e.g., Wechsler Intelligence Scale for Children — Fifth Edition"
                              disabled={saving || loading}
                              style={{ width: '100%', height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-xs)', font: 'inherit' }}
                            />
                          </div>

                          <div>
                            <div className="text-muted" style={fieldLabelStyle}>
                              Aliases
                            </div>
                            <div className="text-muted" style={{ fontSize: 12, marginBottom: 6 }}>
                              Enter one per line or separate with commas.
                            </div>
                            <textarea
                              className="text-input input-shadow ref-lib-autogrow"
                              style={{ width: '100%', minHeight: 70, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                              value={psychAliasesInput}
                              onChange={(e) => {
                                autoGrowTextarea(e.currentTarget);
                                const raw = e.target.value;
                                setPsychAliasesInput(raw);
                                const aliases = parseListEntries(raw);
                                setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, aliases } } : prev);
                              }}
                              onInput={(e) => autoGrowTextarea(e.currentTarget)}
                              placeholder="One per line or comma-separated"
                              disabled={saving || loading}
                            />
                          </div>

                          <div>
                            <div className="text-muted" style={fieldLabelStyle}>
                              Description
                            </div>
                            <textarea
                              className="text-input input-shadow ref-lib-autogrow"
                              style={{ width: '100%', minHeight: 90, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                              value={psychDraft.metadata.description || ''}
                              onChange={(e) => {
                                autoGrowTextarea(e.currentTarget);
                                setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, description: e.target.value } } : prev);
                              }}
                              onInput={(e) => autoGrowTextarea(e.currentTarget)}
                              placeholder="What this test measures, typical use, key context"
                              disabled={saving || loading}
                            />
                          </div>

                          <div>
                            <div className="text-muted" style={fieldLabelStyle}>
                              Indices
                            </div>
                            <div className="text-muted" style={{ fontSize: 12, marginBottom: 6 }}>
                              One per line as short name and description, like: VCI — Verbal Comprehension Index
                            </div>
                            <textarea
                              className="text-input input-shadow ref-lib-autogrow"
                              style={{ width: '100%', minHeight: 90, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                              value={psychIndicesInput}
                              onChange={(e) => {
                                autoGrowTextarea(e.currentTarget);
                                const raw = e.target.value;
                                setPsychIndicesInput(raw);
                                setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, indices: parseKeyValueLines(raw) } } : prev);
                              }}
                              onInput={(e) => autoGrowTextarea(e.currentTarget)}
                              placeholder="One per line, like: VCI — Verbal Comprehension Index"
                              disabled={saving || loading}
                            />
                          </div>

                          <div>
                            <div className="text-muted" style={fieldLabelStyle}>
                              Subtests
                            </div>
                            <div className="text-muted" style={{ fontSize: 12, marginBottom: 6 }}>
                              One per line as subtest and description, like: Digit Span — Working memory subtest
                            </div>
                            <textarea
                              className="text-input input-shadow ref-lib-autogrow"
                              style={{ width: '100%', minHeight: 90, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                              value={psychSubtestsInput}
                              onChange={(e) => {
                                autoGrowTextarea(e.currentTarget);
                                const raw = e.target.value;
                                setPsychSubtestsInput(raw);
                                setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, subtests: parseKeyValueLines(raw) } } : prev);
                              }}
                              onInput={(e) => autoGrowTextarea(e.currentTarget)}
                              placeholder="One per line, like: Digit Span — Working memory subtest"
                              disabled={saving || loading}
                            />
                          </div>

                          <div className="r-panel border-panel" style={{ padding: 'var(--space-sm)', font: 'inherit' }}>
                            <div className="text-muted" style={{ ...fieldLabelStyle, marginBottom: 6 }}>
                              Score types (select all that apply)
                            </div>
                            {(['standard', 'tscore', 'scaled', 'percentile', 'raw', 'custom'] as PsychScoreType[]).map(t => {
                              const selectedTypes = selectedTypesFromScoring(psychDraft.metadata.scoring);
                              const checked = selectedTypes.has(t);
                              const labelMap: Record<PsychScoreType, string> = {
                                standard: 'Standard (100/15)',
                                tscore: 'T-score (50/10)',
                                scaled: 'Scaled (10/3)',
                                percentile: 'Percentile',
                                raw: 'Raw',
                                custom: 'Measure-specific'
                              };
                              return (
                                <label key={t} style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, cursor: saving || loading ? 'not-allowed' : 'pointer' }}>
                                  <input
                                    type="checkbox"
                                    checked={checked}
                                    disabled={saving || loading}
                                    onChange={() => {
                                      if (!psychDraft) return;
                                      const existing = psychDraft.metadata.scoring || {};
                                      const next: Record<string, string> = { ...existing };
                                      if (checked) {
                                        delete next[t];
                                      } else if (!next[t]) {
                                        next[t] = scoreTypeToScoringText(t);
                                      }
                                      const normalized = Object.keys(next).length === 0 ? undefined : next;
                                      setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, scoring: normalized } } : prev);
                                      setPsychScoringInput(formatScoringLines(normalized || {}));
                                    }}
                                  />
                                  <span>{labelMap[t]}</span>
                                </label>
                              );
                            })}
                          </div>

                          <div className="text-muted" style={{ ...fieldLabelStyle, marginTop: 2 }}>
                            Scoring/interpretation notes to aid AI model understanding. Use one item per line. Use
                            `Label — description` for named score types, or plain lines for general notes.
                          </div>
                          <textarea
                            className="text-input input-shadow ref-lib-autogrow"
                            style={{ width: '100%', minHeight: 90, font: 'inherit', resize: 'none', overflow: 'hidden' }}
                            value={psychScoringInput}
                            onChange={(e) => {
                              autoGrowTextarea(e.currentTarget);
                              const raw = e.target.value;
                              setPsychScoringInput(raw);
                              setPsychDraft(prev => prev ? { ...prev, metadata: { ...prev.metadata, scoring: parseScoringLines(raw) } } : prev);
                            }}
                            onInput={(e) => autoGrowTextarea(e.currentTarget)}
                            placeholder="Scoring notes"
                            disabled={saving || loading}
                          />
                        </div>
                      ) : (
                        <div className="text-muted">No test selected</div>
                      )}
                    </div>
                  )}

                </>
              )}
            </section>

            <section className="ref-lib-pane ref-lib-pane-browser">
              {tab === 'terminology' ? (
                <>
                  <div className="ref-lib-toolbar-wrap">
                    <div className="ref-lib-toolbar">
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={startAddTerminology}
                        disabled={saving || loading}
                        style={{ minWidth: 96 }}
                      >
                        Add term
                      </button>
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={() => setTermNewCategoryMode(v => !v)}
                        disabled={saving || loading}
                        style={{ minWidth: 120 }}
                      >
                        New category
                      </button>
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={() => {
                          setTermStarterPackMode(v => {
                            const next = !v;
                            if (next && !selectedStarterPackId) {
                              setSelectedStarterPackId(terminologyStarterPackStatus[0]?.id || '');
                            }
                            if (!next) setSelectedStarterPackId('');
                            return next;
                          });
                        }}
                        disabled={saving || loading || termEditMode !== 'view'}
                        style={{ minWidth: 118 }}
                        data-help="Add an opt-in starter pack of definition-focused terms for a specialty area."
                      >
                        {termStarterPackMode ? 'Hide packs' : 'Starter packs'}
                      </button>
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={revertTerminology}
                        disabled={saving || loading || termEditMode !== 'view'}
                        style={{ minWidth: 142 }}
                      >
                        Reset to default
                      </button>
                      <div
                        className="ref-lib-search-field"
                        onMouseDown={(e) => {
                          if (e.target === e.currentTarget) {
                            e.preventDefault();
                            termSearchInputRef.current?.focus();
                          }
                        }}
                        onClick={() => termSearchInputRef.current?.focus()}
                      >
                        <input
                          ref={termSearchInputRef}
                          className="text-input input-shadow ref-lib-search-input"
                          placeholder="Search"
                          value={termSearch}
                          onChange={(e) => setTermSearch(e.target.value)}
                          style={{
                            width: '100%',
                            height: 'var(--control-height, 36px)',
                            borderRadius: 'var(--radius-sm)',
                            font: 'inherit'
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {termNewCategoryMode ? (
                    <div className="r-card bg-card border-card p-md" style={{ marginBottom: 'var(--space-sm)' }}>
                      <div className="text-muted" style={{ fontSize: '13px', marginBottom: '6px' }}>
                        Add a new category name (used to group terminology)
                      </div>
                      <input
                        className="text-input input-shadow"
                        placeholder="New category name"
                        value={termNewCategoryName}
                        onChange={(e) => setTermNewCategoryName(e.target.value)}
                        disabled={saving || loading}
                        style={{ height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-xs)', font: 'inherit' }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-start', gap: 'var(--space-sm)', marginTop: 'var(--space-sm)' }}>
                        <button
                          className="btn btn-sm btn-secondary"
                          onClick={() => {
                            setTermNewCategoryMode(false);
                            setTermNewCategoryName('');
                          }}
                          disabled={saving || loading}
                        >
                          Cancel
                        </button>
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={confirmNewTerminologyCategory}
                          disabled={saving || loading || !termNewCategoryName.trim()}
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  ) : null}

                  {termStarterPackMode ? (
                    <div className="r-card bg-card border-card p-md" style={{ marginBottom: 'var(--space-sm)' }}>
                      <div style={{ fontWeight: 600, marginBottom: 6 }}>Starter packs</div>
                      <div className="text-muted" style={{ fontSize: 12, marginBottom: 10 }}>
                        Select a pack here to review its included terms on the right. The main terminology list stays available below.
                      </div>
                      <div style={{ display: 'grid', gap: 8 }}>
                        {terminologyStarterPackStatus.map((pack) => {
                          const fullyAdded = pack.addedCount >= pack.totalCount;
                          const active = selectedStarterPack?.id === pack.id;
                          return (
                            <div
                              key={pack.id}
                              className="r-panel border-panel"
                              role="button"
                              tabIndex={saving || loading ? -1 : 0}
                              onClick={() => {
                                if (saving || loading) return;
                                setSelectedStarterPackId(pack.id);
                              }}
                              onKeyDown={(e) => {
                                if (saving || loading) return;
                                if (e.key === 'Enter' || e.key === ' ') {
                                  e.preventDefault();
                                  setSelectedStarterPackId(pack.id);
                                }
                              }}
                              aria-disabled={saving || loading}
                              style={{
                                padding: 'var(--space-sm)',
                                display: 'grid',
                                gap: 6,
                                width: '100%',
                                textAlign: 'left',
                                borderColor: active ? 'var(--color-accent, var(--color-border))' : undefined,
                                boxShadow: active ? '0 0 0 1px var(--color-accent, var(--color-border)) inset' : undefined,
                                cursor: saving || loading ? 'not-allowed' : 'pointer'
                              }}
                              data-help={`Preview the ${pack.label} starter pack on the right.`}
                            >
                              <div>
                                <div style={{ fontWeight: 600 }}>{pack.label}</div>
                                <div className="text-muted" style={{ fontSize: 12 }}>{pack.description}</div>
                              </div>
                              <div className="text-muted" style={{ fontSize: 12 }}>
                                {pack.addedCount}/{pack.totalCount} terms already in your library
                              </div>
                              <div style={{ display: 'flex', justifyContent: 'flex-end' }}>
                                <button
                                  className="btn btn-sm btn-secondary"
                                  onClick={(e) => {
                                    e.stopPropagation();
                                    addTerminologyStarterPack(pack.id);
                                  }}
                                  disabled={saving || loading || termEditMode !== 'view' || fullyAdded}
                                  data-help={`Add ${pack.label} starter terms to your terminology library.`}
                                >
                                  {fullyAdded ? 'Added' : 'Add pack'}
                                </button>
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  ) : null}

                  <div className="text-muted" style={{ fontSize: 12, margin: '2px 0 6px 0', fontWeight: 600 }}>
                    {termStarterPackMode ? 'Your terminology library (still available while previewing packs)' : 'Your terminology library'}
                  </div>

                  <div className="r-panel border-panel ref-lib-browser-list">
                    {terminologyCategoryGroups.length === 0 ? (
                      <div className="text-muted" style={{ padding: 'var(--space-md)' }}>No matches</div>
                    ) : (
                      terminologyCategoryGroups.map(group => (
                        <React.Fragment key={group.category}>
                          <div className="select-group-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                            <span>{group.category}</span>
                            {group.category.toLowerCase() !== 'other' ? (
                              <div style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                                <button
                                  type="button"
                                  aria-label={`Move terms from ${group.category} to Other`}
                                  title={`Move terms from ${group.category} to Other`}
                                  onClick={() => moveTerminologyCategoryToOther(group.category)}
                                  disabled={saving || loading || termEditMode !== 'view'}
                                  data-help="Remove this category label but keep the terms by moving them to Other."
                                  style={{
                                    border: '1px solid var(--color-border)',
                                    borderRadius: 999,
                                    background: 'var(--color-surface)',
                                    color: 'var(--color-text-muted)',
                                    minHeight: 24,
                                    padding: '0 8px',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    cursor: saving || loading || termEditMode !== 'view' ? 'not-allowed' : 'pointer'
                                  }}
                                >
                                  Move to Other
                                </button>
                                <button
                                  type="button"
                                  aria-label={`Delete category ${group.category} and all terms`}
                                  title={`Delete category ${group.category} and all terms`}
                                  onClick={() => deleteTerminologyCategoryAndTerms(group.category)}
                                  disabled={saving || loading || termEditMode !== 'view'}
                                  data-help="Delete this category and every term inside it. Useful for removing an imported starter pack you do not want."
                                  style={{
                                    border: '1px solid var(--color-border)',
                                    borderRadius: 999,
                                    background: 'var(--color-surface)',
                                    color: 'var(--color-text-muted)',
                                    minHeight: 24,
                                    padding: '0 8px',
                                    fontSize: 11,
                                    fontWeight: 600,
                                    cursor: saving || loading || termEditMode !== 'view' ? 'not-allowed' : 'pointer'
                                  }}
                                >
                                  Delete all
                                </button>
                              </div>
                            ) : null}
                          </div>
                          {group.entries.length === 0 ? (
                            <div className="text-muted" style={{ padding: '8px 14px', fontSize: 12 }}>
                              No terms in this category yet
                            </div>
                          ) : (
                            group.entries.map(e => {
                              const active = e.id === selectedTermId;
                              const abbrevText = (e.aliases || []).slice(0, 4).join(', ') || e.canonical || '[Preferred term]';
                              const abbrevSuffix = (e.aliases || []).length > 4 ? '…' : '';
                              return (
                                <button
                                  key={e.id}
                                  className={`ref-lib-list-item ${active ? 'active' : ''}`}
                                  onClick={() => {
                                    if (termEditMode !== 'view') return;
                                    setSelectedTermId(e.id);
                                    setTermEditMode('view');
                                    setTermDraft(null);
                                  }}
                                  disabled={termEditMode !== 'view'}
                                >
                                  <div style={{ display: 'grid', gridTemplateColumns: '120px 1fr', gap: 'var(--space-md)', alignItems: 'baseline' }}>
                                    <div style={{ fontSize: 13, fontWeight: 600, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis' }}>
                                      {abbrevText}{abbrevSuffix}
                                    </div>
                                    <div className="text-muted" style={{ fontSize: 12, whiteSpace: 'nowrap', overflow: 'hidden', textOverflow: 'ellipsis', textAlign: 'left' }}>
                                      {e.canonical || '[Expanded term]'}
                                    </div>
                                  </div>
                                </button>
                              );
                            })
                          )}
                        </React.Fragment>
                      ))
                    )}
                  </div>
                </>
              ) : (
                <>
                  <div className="ref-lib-toolbar-wrap">
                    <div className="ref-lib-toolbar">
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={startAddPsychTest}
                        disabled={saving || loading || !psychTestsLibrary || psychMode !== 'view'}
                        style={{ minWidth: 96 }}
                      >
                        Add test
                      </button>
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={() => {
                          setPsychAddCategoryMode(true);
                          setPsychNewCategoryName('');
                          setError(null);
                        }}
                        disabled={saving || loading || !psychTestsLibrary || psychMode !== 'view'}
                        style={{ minWidth: 110 }}
                      >
                        Add category
                      </button>
                      <button
                        className="btn btn-sm btn-secondary"
                        onClick={revertPsychTests}
                        disabled={saving || loading || !psychTestsLibrary || psychMode !== 'view'}
                        style={{ minWidth: 142 }}
                      >
                        Reset to default
                      </button>
                      <div
                        className="ref-lib-search-field"
                        onMouseDown={(e) => {
                          if (e.target === e.currentTarget) {
                            e.preventDefault();
                            psychSearchInputRef.current?.focus();
                          }
                        }}
                        onClick={() => psychSearchInputRef.current?.focus()}
                      >
                        <input
                          ref={psychSearchInputRef}
                          className="text-input input-shadow ref-lib-search-input"
                          placeholder="Search"
                          value={psychSearch}
                          onChange={(e) => setPsychSearch(e.target.value)}
                          style={{
                            width: '100%',
                            height: 'var(--control-height, 36px)',
                            borderRadius: 'var(--radius-sm)'
                          }}
                        />
                      </div>
                    </div>
                  </div>

                  {psychAddCategoryMode ? (
                    <div className="r-card bg-card border-card p-md" style={{ marginBottom: 'var(--space-sm)' }}>
                      <div className="text-muted" style={{ fontSize: '13px', marginBottom: '6px' }}>
                        Add a new category name (used to group tests)
                      </div>
                      <input
                        className="text-input input-shadow"
                        placeholder="New category name"
                        value={psychNewCategoryName}
                        onChange={(e) => setPsychNewCategoryName(e.target.value)}
                        disabled={saving || loading}
                        style={{ height: 'var(--control-height, 36px)', borderRadius: 'var(--radius-xs)', font: 'inherit' }}
                      />
                      <div style={{ display: 'flex', justifyContent: 'flex-start', gap: 'var(--space-sm)', marginTop: 'var(--space-sm)' }}>
                        <button className="btn btn-sm btn-secondary" onClick={() => {
                          setPsychAddCategoryMode(false);
                          setPsychNewCategoryName('');
                          setError(null);
                        }}>Cancel</button>
                        <button
                          className="btn btn-sm btn-primary"
                          onClick={() => {
                            if (!psychTestsLibrary) return;
                            const name = psychNewCategoryName.trim();
                            if (!name) return;
                            if ((psychTestsLibrary as any)?.[name]) {
                              setError(`Category already exists: ${name}`);
                              return;
                            }
                            setPsychTestsLibrary(prev => {
                              if (!prev) return prev;
                              const next: any = { ...prev };
                              next[name] = next[name] || {};
                              return next as TestLibrary;
                            });
                            setSelectedPsychCategory(name);
                            setPsychAddCategoryMode(false);
                            setPsychNewCategoryName('');
                            setError(null);
                            setSaving(true);
                            const next: any = { ...(psychTestsLibrary as any) };
                            next[name] = next[name] || {};
                            saveActivePsychTestsLibrary(next as TestLibrary)
                              .catch((e: any) => {
                                setError(e?.message || 'Failed to save psych tests library');
                              })
                              .finally(() => setSaving(false));
                          }}
                          disabled={saving || loading || !psychNewCategoryName.trim()}
                        >
                          Add
                        </button>
                      </div>
                    </div>
                  ) : null}

                  <div className="r-panel border-panel ref-lib-browser-list">
                    {filteredPsychTests.length === 0 ? (
                      <div className="text-muted" style={{ padding: 'var(--space-md)' }}>No matches</div>
                    ) : (
                      (() => {
                        let lastCategory = '';
                        return filteredPsychTests.map(t => {
                          const active = t.category === selectedPsychCategory && t.testKey === selectedPsychTestKey;
                          const showHeader = t.category !== lastCategory;
                          lastCategory = t.category;
                          return (
                            <React.Fragment key={`${t.category}:${t.testKey}`}>
                              {showHeader ? (
                                <div className="select-group-header" style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 8 }}>
                                  <span>{formatPsychCategoryLabel(t.category)}</span>
                                  <button
                                    type="button"
                                    aria-label={`Delete category ${formatPsychCategoryLabel(t.category)} and all tests`}
                                    title={`Delete category ${formatPsychCategoryLabel(t.category)} and all tests`}
                                    onClick={() => deletePsychCategoryAndTests(t.category)}
                                    disabled={saving || loading || psychMode !== 'view'}
                                    style={{
                                      border: '1px solid var(--color-border)',
                                      borderRadius: 999,
                                      background: 'var(--color-surface)',
                                      color: 'var(--color-text-muted)',
                                      minHeight: 24,
                                      padding: '0 8px',
                                      fontSize: 11,
                                      fontWeight: 600,
                                      cursor: saving || loading || psychMode !== 'view' ? 'not-allowed' : 'pointer'
                                    }}
                                  >
                                    Delete all
                                  </button>
                                </div>
                              ) : null}
                              <button
                                className={`ref-lib-list-item ${active ? 'active' : ''}`}
                                onClick={() => {
                                  if (psychMode !== 'view') return;
                                  setSelectedPsychCategory(t.category);
                                  setSelectedPsychTestKey(t.testKey);
                                  setPsychMode('view');
                                }}
                                disabled={psychMode !== 'view'}
                              >
                                <div style={{ fontSize: 13, fontWeight: 600 }}>{t.testKey}</div>
                                <div className="text-muted" style={{ fontSize: 12 }}>{t.name}</div>
                              </button>
                            </React.Fragment>
                          );
                        });
                      })()
                    )}
                  </div>
                </>
              )}
            </section>
          </div>
        </div>

        <div className="modal-footer" style={{ display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center' }}>
          <div className="text-muted" style={{ fontSize: 12, lineHeight: 1.45 }}>
            {tab === 'terminology'
              ? (termStarterPackMode
                  ? 'Pick a starter pack on the left to review what it adds before importing it.'
                  : `${selectedTerm || termDraft
                      ? 'This does two things: abbreviations can expand into the full term you want written out, and explanations can teach LocalScribe what a term means. If you only add abbreviations, LocalScribe will just expand them. If you also add an explanation, LocalScribe can use that explanation when it sees either the abbreviation or the full term.'
                      : 'This does two things: it can expand your abbreviations into the full term you want written out, and it can store definitions that teach LocalScribe what a term means.'}`)
              : 'Tests you save here help LocalScribe recognize assessments and use the right score language in drafts.'}
          </div>
        </div>
      </div>

      {pendingConfirmAction ? (
        <ConfirmModal
          isOpen={true}
          onClose={() => setPendingConfirmAction(null)}
          onConfirm={() => {
            void pendingConfirmAction.action();
          }}
          title={pendingConfirmAction.title}
          message={pendingConfirmAction.message}
          confirmText={pendingConfirmAction.confirmText}
          cancelText="Cancel"
          variant={pendingConfirmAction.variant || 'info'}
          icon={pendingConfirmAction.icon ?? 'help-circle'}
        />
      ) : null}
    </div>
  );
});


