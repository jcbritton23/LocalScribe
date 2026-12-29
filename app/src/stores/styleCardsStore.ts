import { invoke } from '@tauri-apps/api/core';
import { appDataDir } from '@tauri-apps/api/path';
import { makeAutoObservable, runInAction } from "mobx";

const STYLE_STORAGE_KEYS = {
  styleCards: 'localscribe_style_cards',
  currentStyleCardId: 'localscribe_current_style_card_id',
  customDimensions: 'localscribe_style_custom_dimensions',
  customText: 'localscribe_style_custom_text',
  customEnabled: 'localscribe_style_custom_enabled'
} as const;

const MAX_CUSTOM_STYLE_CHARS = 1200;
const STYLE_CARDS_PERSISTENCE_FILE = 'style_cards.json';

interface StyleCardsPersistenceFile {
  meta?: {
    schema_version?: string;
    updated?: string;
  };
  customStyleCards?: StyleCard[];
  currentStyleCardId?: string;
  customDimensions?: Partial<StyleDimensions>;
  customEnabled?: Partial<StyleEnabledMap>;
  customText?: string;
}

function normalizeDir(path: string): string {
  return String(path || '').replace(/[\\/]+$/, '');
}

function joinPath(baseDir: string, fileName: string): string {
  const base = normalizeDir(baseDir);
  const sep = base.includes('\\') ? '\\' : '/';
  return `${base}${sep}${fileName}`;
}

function uniqueStrings(values: string[]): string[] {
  return [...new Set(values.filter(Boolean))];
}

function addLegacyBases(baseDir: string): string[] {
  const out: string[] = [baseDir];
  if (baseDir.includes('com.localscribe.desktop')) {
    out.push(baseDir.replace('com.localscribe.desktop', 'com.localscribe.app'));
  }
  if (baseDir.includes('com.localscribe.app')) {
    out.push(baseDir.replace('com.localscribe.app', 'com.localscribe.desktop'));
  }
  return out;
}

async function getStyleCardsPaths(): Promise<string[]> {
  const baseDirs: string[] = [];

  try {
    const fromPathApi = await appDataDir();
    if (fromPathApi) baseDirs.push(normalizeDir(fromPathApi));
  } catch {
    // no-op
  }

  try {
    const fromInvoke = await invoke<string>('get_app_data_dir');
    if (fromInvoke) baseDirs.push(normalizeDir(fromInvoke));
  } catch {
    // no-op
  }

  return uniqueStrings(baseDirs.flatMap(addLegacyBases)).map((base) => joinPath(base, STYLE_CARDS_PERSISTENCE_FILE));
}

export interface StyleCard {
  id: string;
  name: string;
  isCustom: boolean;
  isPreset: boolean;
  dimensions: StyleDimensions;
  enabled?: StyleEnabledMap;
  description?: string;
  customText?: string;
  customPhrases?: string[];
  snippets?: string[];
}

export interface StyleDimensions {
  length: 'Concise' | 'Balanced' | 'Detailed';
  language: 'Simple' | 'Balanced' | 'Technical';
  patientReference: 'Patient' | 'Client';
}

export type StyleEnabledMap = Record<keyof StyleDimensions, boolean>;

const STYLE_DIMENSION_KEYS: Array<keyof StyleDimensions> = [
  'length',
  'language',
  'patientReference'
];

const DEFAULT_ENABLED: StyleEnabledMap = {
  length: true,
  language: true,
  patientReference: true
};

// Legacy interface for backward compatibility during migration
export interface StyleSliders {
  verbosity: number;
  bulletPoints: number;
  certainty: number;
  interpretation: number;
  passiveActive: number;
}

export interface StyleComparison {
  variantA: StyleCard;
  variantB: StyleCard;
  inputs: string;
  outputA?: string;
  outputB?: string;
}

class StyleCardsStore {
  styleCards: StyleCard[] = [
    {
      id: 'accuracy-first',
      name: 'Standard',
      isCustom: false,
      isPreset: true,
      description: 'Default. Balanced, traceable to the input. Avoids filler and unsupported detail.',
      dimensions: {
        length: 'Balanced',
        language: 'Simple',
        patientReference: 'Client'
      },
      enabled: { ...DEFAULT_ENABLED }
    },
    {
      id: 'concise',
      name: 'Concise',
      isCustom: false,
      isPreset: true,
      description: 'Shorter sections that summarize only what is in the input.',
      dimensions: {
        length: 'Concise',
        language: 'Simple',
        patientReference: 'Client'
      },
      enabled: { ...DEFAULT_ENABLED }
    },
    {
      id: 'accuracy-first-detailed',
      name: 'Detailed',
      isCustom: false,
      isPreset: true,
      description: 'More elaboration while staying strictly grounded in the input.',
      dimensions: {
        length: 'Detailed',
        language: 'Simple',
        patientReference: 'Client'
      },
      enabled: { ...DEFAULT_ENABLED }
    },
    {
      id: 'technical-language',
      name: 'Clinical (Technical)',
      isCustom: false,
      isPreset: true,
      description: 'Uses more clinical terminology without adding new facts.',
      dimensions: {
        length: 'Balanced',
        language: 'Technical',
        patientReference: 'Client'
      },
      enabled: { ...DEFAULT_ENABLED }
    }
  ];

  currentStyleCard: StyleCard | null = null;
  customDimensions: StyleDimensions = {
    length: 'Balanced',
    language: 'Balanced',
    patientReference: 'Client'
  };
  customEnabled: StyleEnabledMap = { ...DEFAULT_ENABLED };
  customText: string = '';
  customPhrases: string[] = [];
  phraseBudgetError: string = '';
  // Used to force UI updates on resets
  dimensionsVersion: number = 0;

  private loadedFromStorage: boolean = false;
  private persistTimer: number | null = null;

  // A/B Comparison
  comparison: StyleComparison | null = null;
  showComparison: boolean = false;

  constructor() {
    makeAutoObservable(this);

    this.hydrateFromStorage();
    void this.hydrateFromDisk();

    if (typeof window !== 'undefined') {
      window.addEventListener('beforeunload', () => {
        if (this.persistTimer != null) {
          window.clearTimeout(this.persistTimer);
          this.persistTimer = null;
        }
        void this.persistToDisk();
      });
    }

    // Set default current style card to first preset if nothing persisted
    if (!this.currentStyleCard) {
      this.currentStyleCard = this.styleCards[0];
      if (this.currentStyleCard) {
        this.customDimensions = { ...this.currentStyleCard.dimensions };
        this.customEnabled = this.normalizeEnabledMap(this.currentStyleCard.enabled);
        this.customText = this.currentStyleCard.customText || '';
        this.customPhrases = this.getPhrasesForCard(this.currentStyleCard);
      }
      this.persistToStorage();
    }
  }

  private normalizeEnabledMap(enabled?: Partial<StyleEnabledMap>): StyleEnabledMap {
    return { ...DEFAULT_ENABLED, ...(enabled || {}) };
  }

  private applyEnabledToCustom(enabled?: Partial<StyleEnabledMap>) {
    const normalized = this.normalizeEnabledMap(enabled);
    for (const key of STYLE_DIMENSION_KEYS) {
      this.customEnabled[key] = normalized[key];
    }
  }

  private ensureCardEnabled(card: StyleCard): StyleCard {
    const normalized = this.normalizeEnabledMap(card.enabled);
    if (card.enabled) {
      return { ...card, enabled: normalized };
    }
    return { ...card, enabled: normalized };
  }

  private normalizePhrasesFromText(text: string): string[] {
    const rawLines = (text || '').split(/\r?\n/).map(s => s.trim()).filter(Boolean);
    const out: string[] = [];
    const seen = new Set<string>();
    for (const line of rawLines) {
      const key = line.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push(line);
    }
    return out;
  }

  private getPhrasesForCard(card: StyleCard): string[] {
    const fromField = Array.isArray(card.customPhrases) ? card.customPhrases : undefined;
    const fromLegacy = Array.isArray(card.snippets) ? card.snippets : undefined;
    if (fromField && fromField.length > 0) return [...fromField];
    if (fromLegacy && fromLegacy.length > 0) return [...fromLegacy];
    if ((card.customText || '').trim().length > 0) return this.normalizePhrasesFromText(card.customText || '');
    return [];
  }

  private phrasesToText(phrases: string[]): string {
    return (phrases || []).map(p => (p || '').trim()).filter(Boolean).join('\n');
  }

  private hydrateFromStorage() {
    try {
      const defaultPresets = this.styleCards.filter(c => c?.isPreset);
      const rawCards = localStorage.getItem(STYLE_STORAGE_KEYS.styleCards);
      const rawCurrentId = localStorage.getItem(STYLE_STORAGE_KEYS.currentStyleCardId);
      const rawDims = localStorage.getItem(STYLE_STORAGE_KEYS.customDimensions);
      const rawEnabled = localStorage.getItem(STYLE_STORAGE_KEYS.customEnabled);
      const rawText = localStorage.getItem(STYLE_STORAGE_KEYS.customText);

      if (!rawCards && !rawCurrentId && !rawDims && !rawText) {
        this.loadedFromStorage = false;
        return;
      }

      if (rawCards) {
        const parsed = JSON.parse(rawCards);
        if (Array.isArray(parsed)) {
          const normalized = parsed.map((c: any) => {
            if (!c || typeof c !== 'object') return c;
            if (!Array.isArray(c.customPhrases) && Array.isArray(c.snippets)) {
              const merged = { ...c, customPhrases: c.snippets };
              return this.ensureCardEnabled(merged);
            }
            return this.ensureCardEnabled(c as StyleCard);
          }) as StyleCard[];

          // Presets are authoritative from code defaults (names/descriptions may change).
          // Keep only persisted custom cards.
          const persistedCustom = normalized.filter(c => c && typeof c === 'object' && !c.isPreset);
          this.styleCards = [...defaultPresets, ...persistedCustom];
        }
      }

      if (rawCurrentId) {
        const card = this.styleCards.find(c => c.id === rawCurrentId) || null;
        this.currentStyleCard = card;
        if (!this.currentStyleCard && this.styleCards.length > 0) {
          this.currentStyleCard = this.styleCards[0];
          localStorage.setItem(STYLE_STORAGE_KEYS.currentStyleCardId, this.currentStyleCard.id);
        }
      }

      if (rawDims) {
        const dims = JSON.parse(rawDims);
        if (dims && typeof dims === 'object') {
          this.customDimensions = { ...this.customDimensions, ...(dims as Partial<StyleDimensions>) };
        }
      }

      if (rawEnabled) {
        const enabled = JSON.parse(rawEnabled);
        if (enabled && typeof enabled === 'object') {
          this.customEnabled = { ...this.customEnabled, ...(enabled as Partial<StyleEnabledMap>) };
        }
      }

      // Per-card phrases: start with the selected card buffer for UI editing.
      if (!this.currentStyleCard && this.styleCards.length > 0) {
        this.customPhrases = this.getPhrasesForCard(this.styleCards[0]);
      } else if (this.currentStyleCard) {
        this.customPhrases = this.getPhrasesForCard(this.currentStyleCard);
      }

      // If there is an unsaved working buffer, it should be fully editable.
      // Keep text + phrase list in sync so users can edit/delete restored phrases.
      if (typeof rawText === 'string') {
        this.customText = rawText;
        this.customPhrases = this.normalizePhrasesFromText(rawText);
      }

      // Persist merged list (drops removed presets and updates preset labels to the current code defaults)
      localStorage.setItem(STYLE_STORAGE_KEYS.styleCards, JSON.stringify(this.styleCards));

      this.loadedFromStorage = true;
    } catch {
      this.loadedFromStorage = false;
    }
  }

  private normalizePersistedCard(card: any): StyleCard | null {
    if (!card || typeof card !== 'object') return null;

    const id = String(card.id || '').trim();
    const name = String(card.name || '').trim();
    if (!id || !name) return null;

    const dimensions = card.dimensions && typeof card.dimensions === 'object'
      ? {
          length: (card.dimensions.length || 'Balanced') as StyleDimensions['length'],
          language: (card.dimensions.language || 'Balanced') as StyleDimensions['language'],
          patientReference: (card.dimensions.patientReference || 'Client') as StyleDimensions['patientReference']
        }
      : {
          length: 'Balanced' as const,
          language: 'Balanced' as const,
          patientReference: 'Client' as const
        };

    const customPhrases = Array.isArray(card.customPhrases)
      ? card.customPhrases.map((phrase: any) => String(phrase || '').trim()).filter(Boolean)
      : Array.isArray(card.snippets)
        ? card.snippets.map((phrase: any) => String(phrase || '').trim()).filter(Boolean)
        : undefined;

    return this.ensureCardEnabled({
      id,
      name,
      isCustom: card.isCustom !== false,
      isPreset: false,
      description: card.description != null ? String(card.description) : undefined,
      dimensions,
      enabled: card.enabled,
      customText: card.customText != null ? String(card.customText).slice(0, MAX_CUSTOM_STYLE_CHARS) : undefined,
      customPhrases,
      snippets: customPhrases
    });
  }

  private async hydrateFromDisk() {
    try {
      const paths = await getStyleCardsPaths();
      let snapshot: StyleCardsPersistenceFile | null = null;

      for (const path of paths) {
        try {
          const exists = await invoke<boolean>('file_exists', { path });
          if (!exists) continue;
          const json = await invoke<string>('load_settings', { path });
          snapshot = JSON.parse(json) as StyleCardsPersistenceFile;
          break;
        } catch {
          // try next path
        }
      }

      if (!snapshot) {
        if (this.loadedFromStorage || this.customStyleCards.length > 0 || (this.customText || '').trim().length > 0) {
          this.schedulePersistToDisk();
        }
        return;
      }

      const defaultPresets = this.styleCards.filter(c => c?.isPreset);
      const persistedCustom = Array.isArray(snapshot.customStyleCards)
        ? snapshot.customStyleCards
            .map((card) => this.normalizePersistedCard(card))
            .filter(Boolean) as StyleCard[]
        : [];

      runInAction(() => {
        this.styleCards = [...defaultPresets, ...persistedCustom];

        const currentId = String(snapshot?.currentStyleCardId || '').trim();
        this.currentStyleCard =
          this.styleCards.find(c => c.id === currentId)
          || this.currentStyleCard
          || this.styleCards[0]
          || null;

        if (snapshot.customDimensions && typeof snapshot.customDimensions === 'object') {
          this.customDimensions = { ...this.customDimensions, ...snapshot.customDimensions };
        } else if (this.currentStyleCard) {
          this.customDimensions = { ...this.currentStyleCard.dimensions };
        }

        if (snapshot.customEnabled && typeof snapshot.customEnabled === 'object') {
          this.customEnabled = { ...this.customEnabled, ...snapshot.customEnabled };
        } else if (this.currentStyleCard) {
          this.customEnabled = this.normalizeEnabledMap(this.currentStyleCard.enabled);
        }

        if (typeof snapshot.customText === 'string') {
          this.customText = snapshot.customText.slice(0, MAX_CUSTOM_STYLE_CHARS);
          this.customPhrases = this.normalizePhrasesFromText(this.customText);
        } else if (this.currentStyleCard) {
          this.customText = this.currentStyleCard.customText || '';
          this.customPhrases = this.getPhrasesForCard(this.currentStyleCard);
        }
      });
    } catch {
      // no-op; localStorage/defaults remain available
    }
  }

  private buildPersistencePayload(): StyleCardsPersistenceFile {
    return {
      meta: {
        schema_version: '1',
        updated: new Date().toISOString()
      },
      customStyleCards: this.customStyleCards.map(card => ({
        ...card,
        isCustom: true,
        isPreset: false,
        dimensions: { ...card.dimensions },
        enabled: { ...this.normalizeEnabledMap(card.enabled) },
        customPhrases: Array.isArray(card.customPhrases) ? [...card.customPhrases] : undefined,
        snippets: undefined
      })),
      currentStyleCardId: this.currentStyleCard?.id || '',
      customDimensions: { ...this.customDimensions },
      customEnabled: { ...this.customEnabled },
      customText: this.customText || ''
    };
  }

  private schedulePersistToDisk() {
    if (typeof window === 'undefined') return;
    if (this.persistTimer != null) {
      window.clearTimeout(this.persistTimer);
    }
    this.persistTimer = window.setTimeout(() => {
      this.persistTimer = null;
      void this.persistToDisk();
    }, 150);
  }

  private async persistToDisk() {
    try {
      const paths = await getStyleCardsPaths();
      if (paths.length === 0) return;
      const contents = JSON.stringify(this.buildPersistencePayload(), null, 2);
      for (const path of paths) {
        try {
          await invoke('save_settings', { path, contents });
          return;
        } catch {
          // try next path
        }
      }
    } catch {
      // Ignore persistence failures; localStorage fallback remains
    }
  }

  private persistToStorage() {
    try {
      localStorage.setItem(STYLE_STORAGE_KEYS.styleCards, JSON.stringify(this.styleCards));
      localStorage.setItem(STYLE_STORAGE_KEYS.currentStyleCardId, this.currentStyleCard?.id || '');
      localStorage.setItem(STYLE_STORAGE_KEYS.customDimensions, JSON.stringify(this.customDimensions));
      localStorage.setItem(STYLE_STORAGE_KEYS.customEnabled, JSON.stringify(this.customEnabled));
      localStorage.setItem(STYLE_STORAGE_KEYS.customText, this.customText || '');
    } catch {
      // Ignore persistence failures
    }
    this.schedulePersistToDisk();
  }

  applyModelDefaultsIfUnset(modelName: string) {
    if (this.loadedFromStorage) {
      return;
    }

    const name = (modelName || '').toLowerCase();
    const isPhi = name.includes('phi');
    const isQwen17 = name.includes('qwen') && (name.includes('1.7b') || name.includes('1b'));

    // Default to the accuracy-first preset
    const base = this.styleCards.find(c => c.id === 'accuracy-first') || this.styleCards[0];
    if (base) {
      this.currentStyleCard = base;
    }

    if (isPhi) {
      this.customDimensions = {
        length: 'Balanced',
        language: 'Simple',
        patientReference: 'Client'
      };
    } else if (isQwen17) {
      this.customDimensions = {
        length: 'Balanced',
        language: 'Balanced',
        patientReference: 'Client'
      };
    }

    this.customEnabled = { ...DEFAULT_ENABLED };
    this.customText = '';
    this.persistToStorage();
  }

  // Get all preset style cards
  get presetStyleCards() {
    return this.styleCards.filter(card => card.isPreset);
  }

  // Get all custom style cards
  get customStyleCards() {
    return this.styleCards.filter(card => card.isCustom);
  }

  // Set current style card
  setCurrentStyleCard(styleCard: StyleCard) {
    this.currentStyleCard = this.ensureCardEnabled(styleCard);
    this.customDimensions = { ...styleCard.dimensions };
    this.customEnabled = this.normalizeEnabledMap(this.currentStyleCard.enabled);
    this.customText = styleCard.customText || '';
    this.customPhrases = this.getPhrasesForCard(styleCard);
    this.dimensionsVersion++;
    this.persistToStorage();
  }

  // Update custom dimension
  updateDimension<K extends keyof StyleDimensions>(dimensionKey: K, value: StyleDimensions[K]) {
    this.customDimensions[dimensionKey] = value;
    this.persistToStorage();
  }

  setDimensionEnabled<K extends keyof StyleDimensions>(dimensionKey: K, enabled: boolean) {
    this.customEnabled[dimensionKey] = enabled;
    this.persistToStorage();
  }

  setAllDimensionsEnabled(enabled: boolean) {
    for (const key of STYLE_DIMENSION_KEYS) {
      this.customEnabled[key] = enabled;
    }
    this.persistToStorage();
  }

  // Update custom text (with truncation to 1200 chars)
  setCustomText(text: string) {
    this.customText = text.slice(0, MAX_CUSTOM_STYLE_CHARS);
    this.customPhrases = this.normalizePhrasesFromText(this.customText);
    this.phraseBudgetError = '';

    // Keep as pending working changes; user explicitly saves into a custom card via "Save changes".
    this.persistToStorage();
  }

  addPhrase(phrase: string) {
    const trimmed = (phrase || '').trim();
    if (!trimmed) return;
    if (this.customPhrases.some(s => s.toLowerCase() === trimmed.toLowerCase())) return;

    const nextPhrases = [...this.customPhrases, trimmed];
    const nextText = this.phrasesToText(nextPhrases);
    if (nextText.length > MAX_CUSTOM_STYLE_CHARS) {
      this.phraseBudgetError = `Custom style phrases are limited to ${MAX_CUSTOM_STYLE_CHARS} characters total.`;
      return;
    }
    this.customPhrases = nextPhrases;
    this.customText = nextText;
    this.phraseBudgetError = '';

    // Keep as pending working changes; persist working buffer only.
    this.persistToStorage();
  }

  removePhrase(phrase: string) {
    const target = (phrase || '').trim();
    if (!target) return;
    this.customPhrases = this.customPhrases.filter(s => s !== target);
    this.customText = this.phrasesToText(this.customPhrases).slice(0, MAX_CUSTOM_STYLE_CHARS);
    this.phraseBudgetError = '';

    // Keep as pending working changes; persist working buffer only.
    this.persistToStorage();
  }

  updatePhrase(oldPhrase: string, newPhrase: string) {
    const oldTrim = (oldPhrase || '').trim();
    const nextTrim = (newPhrase || '').trim();
    if (!oldTrim || !nextTrim) return;

    const idx = this.customPhrases.findIndex(p => p === oldTrim);
    if (idx === -1) return;

    const dup = this.customPhrases.some((p, i) => i !== idx && p.toLowerCase() === nextTrim.toLowerCase());
    if (dup) return;

    const next = [...this.customPhrases];
    next[idx] = nextTrim;

    const nextText = this.phrasesToText(next);
    if (nextText.length > MAX_CUSTOM_STYLE_CHARS) {
      this.phraseBudgetError = `Custom style phrases are limited to ${MAX_CUSTOM_STYLE_CHARS} characters total.`;
      return;
    }
    this.customPhrases = next;
    this.customText = nextText;
    this.phraseBudgetError = '';

    // Keep as pending working changes; persist working buffer only.
    this.persistToStorage();
  }

  // Save current custom dimensions as a new preset
  saveAsPreset(name: string, description?: string) {
    const newPreset: StyleCard = {
      id: `custom-${Date.now()}`,
      name,
      isCustom: true,
      isPreset: false,
      description,
      dimensions: { ...this.customDimensions },
      enabled: { ...this.customEnabled },
      customText: this.customText || undefined,
      customPhrases: this.customPhrases.length > 0 ? [...this.customPhrases] : undefined
    };

    this.styleCards.push(newPreset);
    this.currentStyleCard = newPreset;
    this.persistToStorage();
    return newPreset;
  }

  updateCurrentCustomCard(description?: string) {
    if (!this.currentStyleCard || !this.currentStyleCard.isCustom || this.currentStyleCard.isPreset) {
      return;
    }

    const idx = this.styleCards.findIndex(c => c.id === this.currentStyleCard?.id);
    if (idx === -1) return;

    const updated: StyleCard = {
      ...this.styleCards[idx],
      description: description ?? this.styleCards[idx].description,
      dimensions: { ...this.customDimensions },
      enabled: { ...this.customEnabled },
      customText: this.customText || undefined,
      customPhrases: this.customPhrases.length > 0 ? [...this.customPhrases] : undefined
    };

    this.styleCards[idx] = updated;
    this.currentStyleCard = updated;
    this.persistToStorage();
  }

  addImportedStyleCard(style: Omit<StyleCard, 'id'> & { id?: string }) {
    const created: StyleCard = {
      id: style.id || `custom-${Date.now()}-${Math.random().toString(16).slice(2)}`,
      name: style.name,
      isCustom: true,
      isPreset: false,
      dimensions: { ...style.dimensions },
      enabled: style.enabled ? { ...style.enabled } : undefined,
      description: style.description,
      customText: style.customText,
      customPhrases: style.customPhrases ? [...style.customPhrases] : undefined,
      snippets: style.customPhrases ? [...style.customPhrases] : style.snippets ? [...style.snippets] : undefined,
    };
    this.styleCards.push(created);
    this.persistToStorage();
    return created;
  }

  // Delete custom style card
  deleteCustomStyleCard(id: string) {
    this.styleCards = this.styleCards.filter(card => card.id !== id);

    // If we deleted the current card, switch to first preset
    if (this.currentStyleCard?.id === id) {
      this.currentStyleCard = this.presetStyleCards[0];
      this.customDimensions = { ...this.currentStyleCard.dimensions };
      this.customEnabled = this.normalizeEnabledMap(this.currentStyleCard.enabled);
      this.customText = this.currentStyleCard.customText || '';
      this.customPhrases = this.getPhrasesForCard(this.currentStyleCard);
    }

    this.persistToStorage();
  }

  // Reset custom dimensions to current style card
  resetToCurrent() {
    if (this.currentStyleCard) {
      // Update each dimension individually to ensure MobX reactivity
      const presetDimensions = this.currentStyleCard.dimensions;
      this.customDimensions.length = presetDimensions.length;
      this.customDimensions.language = presetDimensions.language;
      this.customDimensions.patientReference = presetDimensions.patientReference;
      this.applyEnabledToCustom(this.currentStyleCard.enabled);
      this.customText = this.currentStyleCard.customText || '';
      this.customPhrases = this.getPhrasesForCard(this.currentStyleCard);
      this.dimensionsVersion++;
      this.persistToStorage();
    }
  }

  startComparison(variantA: StyleCard, variantB: StyleCard, inputs: string) {
    this.comparison = {
      variantA,
      variantB,
      inputs
    };
    this.showComparison = true;
  }

  setComparisonOutput(variant: 'A' | 'B', output: string) {
    if (this.comparison) {
      if (variant === 'A') {
        this.comparison.outputA = output;
      } else {
        this.comparison.outputB = output;
      }
    }
  }

  clearComparison() {
    this.comparison = null;
    this.showComparison = false;
  }

  toggleComparison() {
    this.showComparison = !this.showComparison;
  }

  // Get style card by ID
  getStyleCardById(id: string): StyleCard | undefined {
    return this.styleCards.find(card => card.id === id);
  }

  // Get style card by name
  getStyleCardByName(name: string): StyleCard | undefined {
    return this.styleCards.find(card => card.name === name);
  }

  // Export current style card for use in notes
  exportCurrentStyleCard(): StyleCard | null {
    if (!this.currentStyleCard) return null;

    return {
      ...this.currentStyleCard,
      dimensions: { ...this.customDimensions },
      enabled: { ...this.customEnabled },
      customText: this.customText || undefined,
      customPhrases: this.customPhrases.length > 0 ? [...this.customPhrases] : undefined
    };
  }

  // Export compact style snapshot for prompts
  toCompact() {
    return {
      name: this.currentStyleCard?.name || 'Custom',
      dimensions: { ...this.customDimensions },
      enabled: { ...this.customEnabled },
      customText: this.customText,
      description: this.currentStyleCard?.description
    };
  }
}

export const styleCardsStore = new StyleCardsStore();

// Hook for React components
export const useStyleCardsStore = () => styleCardsStore;
