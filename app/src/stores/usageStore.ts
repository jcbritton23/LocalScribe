// app/src/stores/usageStore.ts
import { makeAutoObservable } from "mobx";
import { settingsStore } from "./settingsStore";
export type TemplateKey = string;

export type UsageSnapshot = {
  at: number;                 // epoch ms
  gens: number;               // count for this event (usually 1)
  tokensOut: number;          // output tokens for event
  msFirstToken: number;       // latency ms
  msTotal: number;            // total ms
  templateKey?: TemplateKey;  // optional
  engine: 'fast' | 'performance';
  retries: number;            // # of retries for this event
  upgraded: boolean;          // if escalated engine
  refineCount?: number;       // count of refinements (typically 0 or 1 per generation event)
  trialEligible?: boolean;    // whether this event counts against free-trial create-draft credits
};

export type DictationUsage = {
  at: number;
  minutes: number;
  type: 'live' | 'session'; // live (whisper chunked) vs session/media (whisper)
};

export type DictationUsageDetail = {
  at: number;
  engine: 'whispercpp' | 'session_medium' | 'sherpa';
  mode: 'live' | 'verify';
  sessionSeconds: number;
  segments?: number;
  avgSegmentSec?: number;
  maxSegmentSec?: number;
  confidenceAvg?: number;
  hotwordsLoaded?: boolean;
  language?: string;
  cpuPctPeak?: number;
  ramMbPeak?: number;
  errors?: number;
  lastErrCode?: string;
  offlineOnly?: boolean;
  egressBlocked?: boolean;
};

export type AttachmentUsageDetail = {
  at: number;
  attachmentCount: number;
  types: { image: number; pdf: number; doc: number; other: number };
  totalBytes: number;
  maxBytesItem: number;
  source: 'dragdrop' | 'filepicker' | 'paste' | 'unknown';
  conversionSteps?: string[];
  conversionErrors?: number;
};

export type ExportUsageDetail = {
  at: number;
  event: 'attempt' | 'result';
  type: 'pdf';
  success?: boolean;
  cancelled?: boolean;
  bytes?: number;
  metadataScrubbed?: boolean;
  sha256?: string;
};


export type NetworkUsageEvent = {
  at: number;
  event: 'blocked' | 'allowed';
};

export type GuardState = 'open' | 'guarded' | 'airgap';
export type GuardUsageEvent = {
  at: number;
  from: GuardState;
  to: GuardState;
  reason?: string;
};

export type QualityStats = {
  jsonSchemaPassPct: number;
  noNewFactsPct: number;
  lengthBandOkPct: number;
  styleOkPct: number;
  microRepairRatePct: number;
};

export type Rollups = {
  creditsUsed: number; // out of 50 trial
  creditsLeft: number;
  byDay: Record<string, { gens: number; tokensOut: number; msFirstToken: number; msTotal: number; refines: number }>;
  byTemplate: Record<string, { gens: number; tokensOut: number; refines: number; msFirstToken: number; msTotal: number; retries: number }>;
  throughputByTemplate?: Record<string, number>;
  engineMix: { fast: number; performance: number };
  retries: number;
  upgrades: number;
  dictationMins: { live: number; session: number };
  quality: QualityStats;
  sessionFiles: { transcripts: number; pdfs: number };
  exports?: { attempts: number; success: number; failed: number; cancelled: number };
  network?: { blocked: number; allowed: number };
  guard?: { changes: number };
  timeSaved: {
    total: number;
    byType: { note: number; report: number; letter: number };
    totalNote: number;
    totalReport: number;
    totalLetter: number;
    avgSavedPerWeek: number;
    periodDays: number;
  };
};

export function getTemplateType(key: string): 'note' | 'report' | 'letter' {
  const k = key.toLowerCase();
  if (k.includes('report') || k.includes('eval') || k.includes('complex')) return 'report';
  if (k.includes('letter') || k.includes('referral')) return 'letter';
  return 'note'; // default to note for SOAP, DAP, etc.
}

class UsageStore {
  // Raw data storage
  private usageSnapshots: UsageSnapshot[] = [];
  private dictationUsage: DictationUsage[] = [];
  private dictationDetails: DictationUsageDetail[] = [];
  private attachmentDetails: AttachmentUsageDetail[] = [];
  private exportDetails: ExportUsageDetail[] = [];
  private networkEvents: NetworkUsageEvent[] = [];
  private guardEvents: GuardUsageEvent[] = [];
  private sessionFiles: { transcripts: number; pdfs: number } = { transcripts: 0, pdfs: 0 };

  // Credit tracking (independent of privacy settings)
  creditsAvailable: number = 50;
  creditsUsed: number = 0;
  purchaseDate: number | null = null;
  totalGenerationLimit: number = 50;
  postWindowBaselineUsed: number | null = null;
  lastThresholdReached: number | null = null;
  onCreditThresholdReached?: (remaining: number) => void;

  // Privacy state (will be managed by privacyStore)
  private privacyState: { localMetrics: 'OFF' | 'SESSION' | 'PERSISTED'; includeThroughputByTemplate: boolean } = {
    localMetrics: 'OFF',
    includeThroughputByTemplate: false
  };

  // Persistence
  private readonly STORAGE_KEY = 'localscribe_usage_rollups';
  private hasStorage(): boolean {
    return typeof localStorage !== 'undefined';
  }

  constructor() {
    makeAutoObservable(this);
    this.loadPersistedData();
  }

  recordGeneration(snap: UsageSnapshot) {
    if (this.privacyState.localMetrics === 'OFF') return;

    this.usageSnapshots.push(snap);

    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  get isInInitial24hWindow(): boolean {
    return false;
  }

  get trialWindowHoursRemaining(): number {
    return 0;
  }

  // Compatibility getters for older views. Drafts never consume credits.
  get trialGenerationsUsed(): number { return 0; }
  get remainingTrialGenerations(): number { return this.totalGenerationLimit; }
  get canStartNewDraft(): boolean { return true; }

  get canGenerate(): boolean {
    return this.canStartNewDraft;
  }

  recordDictation(usage: DictationUsage) {
    if (this.privacyState.localMetrics === 'OFF') return;

    this.dictationUsage.push(usage);

    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  recordDictationDetail(detail: DictationUsageDetail) {
    if (this.privacyState.localMetrics === 'OFF') return;
    this.dictationDetails.push(detail);
    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  recordAttachmentDetail(detail: AttachmentUsageDetail) {
    if (this.privacyState.localMetrics === 'OFF') return;
    this.attachmentDetails.push(detail);
    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  recordExportDetail(detail: ExportUsageDetail) {
    if (this.privacyState.localMetrics === 'OFF') return;
    this.exportDetails.push(detail);
    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  recordNetworkEvent(event: NetworkUsageEvent) {
    if (this.privacyState.localMetrics === 'OFF') return;
    this.networkEvents.push(event);
    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  recordGuardEvent(event: GuardUsageEvent) {
    if (this.privacyState.localMetrics === 'OFF') return;
    this.guardEvents.push(event);
    if (this.privacyState.localMetrics === 'PERSISTED') {
      this.persistRollups();
    }
  }

  setSessionFiles(counts: { transcripts?: number; pdfs?: number }) {
    if (counts.transcripts !== undefined) this.sessionFiles.transcripts = counts.transcripts;
    if (counts.pdfs !== undefined) this.sessionFiles.pdfs = counts.pdfs;
  }

  setPrivacyState(state: { localMetrics: 'OFF' | 'SESSION' | 'PERSISTED'; includeThroughputByTemplate: boolean }) {
    this.privacyState = state;
    if (state.localMetrics === 'PERSISTED') {
      this.loadPersistedData();
    }
  }

  reset() {
    this.usageSnapshots = [];
    this.dictationUsage = [];
    this.dictationDetails = [];
    this.attachmentDetails = [];
    this.exportDetails = [];
    this.networkEvents = [];
    this.guardEvents = [];
    this.sessionFiles = { transcripts: 0, pdfs: 0 };
    if (this.hasStorage()) {
      localStorage.removeItem(this.STORAGE_KEY);
    }
  }

  clearUsageData() {
    this.reset();
  }

  // Computed rollups
  get rollups(): Rollups {
    const now = Date.now();
    const fourteenDaysAgo = now - (14 * 24 * 60 * 60 * 1000);

    // Filter to last 14 days
    const recentSnapshots = this.usageSnapshots.filter(s => s.at >= fourteenDaysAgo);
    const recentDictation = this.dictationUsage.filter(d => d.at >= fourteenDaysAgo);

    // Calculate by day
    const byDay: Record<string, { gens: number; tokensOut: number; msFirstToken: number; msTotal: number; refines: number }> = {};
    recentSnapshots.forEach(snap => {
      const day = new Date(snap.at).toISOString().split('T')[0];
      if (!byDay[day]) {
        byDay[day] = { gens: 0, tokensOut: 0, msFirstToken: 0, msTotal: 0, refines: 0 };
      }
      byDay[day].gens += snap.gens;
      byDay[day].tokensOut += snap.tokensOut;
      byDay[day].msFirstToken += snap.msFirstToken;
      byDay[day].msTotal += snap.msTotal;
      byDay[day].refines += (snap.refineCount || 0);
    });

    // Calculate by template
    const byTemplate: Record<string, { gens: number; tokensOut: number; refines: number; msFirstToken: number; msTotal: number; retries: number }> = {};

    recentSnapshots.forEach(snap => {
      if (snap.templateKey) {
        if (!byTemplate[snap.templateKey]) {
          byTemplate[snap.templateKey] = { gens: 0, tokensOut: 0, refines: 0, msFirstToken: 0, msTotal: 0, retries: 0 };
        }
        byTemplate[snap.templateKey].gens += snap.gens;
        byTemplate[snap.templateKey].tokensOut += snap.tokensOut;
        byTemplate[snap.templateKey].refines += (snap.refineCount || 0);
        byTemplate[snap.templateKey].msFirstToken += snap.msFirstToken;
        byTemplate[snap.templateKey].msTotal += snap.msTotal;
        byTemplate[snap.templateKey].retries += snap.retries;
      }
    });

    // Calculate engine mix
    const engineMix = { fast: 0, performance: 0 };
    recentSnapshots.forEach(snap => {
      engineMix[snap.engine]++;
    });

    const throughputByTemplate: Record<string, number> = {};
    if (this.privacyState.includeThroughputByTemplate) {
      const totals: Record<string, { tokensOut: number; msTotal: number }> = {};
      recentSnapshots.forEach(snap => {
        if (snap.templateKey) {
          if (!totals[snap.templateKey]) {
            totals[snap.templateKey] = { tokensOut: 0, msTotal: 0 };
          }
          totals[snap.templateKey].tokensOut += snap.tokensOut;
          totals[snap.templateKey].msTotal += snap.msTotal;
        }
      });
      (Object.keys(totals)).forEach(key => {
        const totalMs = totals[key].msTotal;
        throughputByTemplate[key] = totalMs > 0
          ? Math.round((totals[key].tokensOut / totalMs) * 1000)
          : 0;
      });
    }

    // Calculate retries and upgrades
    const retries = recentSnapshots.reduce((sum, snap) => sum + snap.retries, 0);
    const upgrades = recentSnapshots.filter(snap => snap.upgraded).length;

    // Calculate dictation minutes
    const dictationMins = { live: 0, session: 0 };
    recentDictation.forEach(usage => {
      dictationMins[usage.type] += usage.minutes;
    });

    const exports = this.exportDetails.reduce(
      (acc, detail) => {
        if (detail.event === 'attempt') acc.attempts += 1;
        if (detail.event === 'result') {
          if (detail.cancelled) acc.cancelled += 1;
          else if (detail.success) acc.success += 1;
          else acc.failed += 1;
        }
        return acc;
      },
      { attempts: 0, success: 0, failed: 0, cancelled: 0 }
    );

    const network = this.networkEvents.reduce(
      (acc, event) => {
        if (event.event === 'blocked') acc.blocked += 1;
        if (event.event === 'allowed') acc.allowed += 1;
        return acc;
      },
      { blocked: 0, allowed: 0 }
    );

    const guard = { changes: this.guardEvents.length };

    // Calculate quality stats (mock for now)
    const quality: QualityStats = {
      jsonSchemaPassPct: 94 + Math.random() * 5,
      noNewFactsPct: 96 + Math.random() * 3,
      lengthBandOkPct: 92 + Math.random() * 6,
      styleOkPct: 88 + Math.random() * 10,
      microRepairRatePct: 12 + Math.random() * 8
    };

    // Calculate detailed estimated time saved
    const estimates = (settingsStore as any).getLegacySettings()?.timeSavedEstimates || { note: 10, report: 20, letter: 15 };
    const timeSaved = {
      total: 0,
      byType: estimates,
      totalNote: 0,
      totalReport: 0,
      totalLetter: 0,
      avgSavedPerWeek: 0,
      periodDays: 14
    };

    recentSnapshots.forEach(snap => {
      if (snap.refineCount && snap.refineCount > 0) return; // Skip refinements for time saved

      const type = getTemplateType(snap.templateKey || '');
      const saved = (snap.gens || 1) * (estimates[type] || 10);
      timeSaved.total += saved;
      if (type === 'note') timeSaved.totalNote += saved;
      else if (type === 'report') timeSaved.totalReport += saved;
      else if (type === 'letter') timeSaved.totalLetter += saved;
    });

    timeSaved.avgSavedPerWeek = Math.round(timeSaved.total / 2); // 14 days = 2 weeks

    return {
      creditsUsed: this.creditsUsed,
      creditsLeft: Math.max(0, this.creditsAvailable - this.creditsUsed),
      byDay,
      byTemplate,
      throughputByTemplate: this.privacyState.includeThroughputByTemplate ? throughputByTemplate : undefined,
      engineMix,
      retries,
      upgrades,
      dictationMins,
      quality,
      sessionFiles: this.sessionFiles,
      exports,
      network,
      guard,
      timeSaved
    };
  }

  // Demo data seeding
  seedDemoData() {
    if ((import.meta as any).env?.DEV_SEED !== 'true') return;

    const now = Date.now();
    const templates: TemplateKey[] = ['soap', 'dap', 'intake', 'psycheval', 'txplan', 'letter'];
    const engines: UsageSnapshot['engine'][] = ['fast', 'performance'];

    // Mock 14 days of data
    for (let i = 0; i < 14; i++) {
      const dayStart = now - (i * 24 * 60 * 60 * 1000);
      const gensPerDay = Math.floor(Math.random() * 12); // 0-12 generations per day

      for (let j = 0; j < gensPerDay; j++) {
        const snap: UsageSnapshot = {
          at: dayStart + (j * 60 * 60 * 1000) + Math.random() * 60 * 60 * 1000,
          gens: 1,
          tokensOut: 200 + Math.random() * 800,
          msFirstToken: 600 + Math.random() * 1200,
          msTotal: 1000 + Math.random() * 2000,
          templateKey: templates[Math.floor(Math.random() * templates.length)],
          engine: engines[Math.floor(Math.random() * engines.length)],
          retries: Math.random() < 0.1 ? 1 : 0,
          upgraded: Math.random() < 0.05
        };
        this.usageSnapshots.push(snap);
      }

      // Add some dictation usage
      if (Math.random() < 0.3) {
        const dictation: DictationUsage = {
          at: dayStart + Math.random() * 24 * 60 * 60 * 1000,
          minutes: 5 + Math.random() * 20,
          type: Math.random() < 0.7 ? 'live' : 'session'
        };
        this.dictationUsage.push(dictation);
      }
    }

    // Set some session files
    this.sessionFiles = {
      transcripts: Math.floor(Math.random() * 5),
      pdfs: Math.floor(Math.random() * 3)
    };
  }

  private persistRollups() {
    if (this.privacyState.localMetrics !== 'PERSISTED') return;
    if ((import.meta as any).env?.MODE === 'test') return;
    if (!this.hasStorage()) return;

    const data = {
      snapshots: this.usageSnapshots,
      dictation: this.dictationUsage,
      dictationDetails: this.dictationDetails,
      attachments: this.attachmentDetails,
      exports: this.exportDetails,
      network: this.networkEvents,
      guards: this.guardEvents,
      files: this.sessionFiles
    };

    try {
      localStorage.setItem(this.STORAGE_KEY, JSON.stringify(data));
    } catch (e) {
      console.warn('Failed to persist usage data:', e);
    }
  }

  private loadPersistedData() {
    if (this.privacyState.localMetrics !== 'PERSISTED') return;

    const stored = this.hasStorage() ? localStorage.getItem(this.STORAGE_KEY) : null;
    if (stored) {
      try {
        const data = JSON.parse(stored);
        if (data.snapshots) this.usageSnapshots = data.snapshots;
        if (data.dictation) this.dictationUsage = data.dictation;
        if (data.dictationDetails) this.dictationDetails = data.dictationDetails;
        if (data.attachments) this.attachmentDetails = data.attachments;
        if (data.exports) this.exportDetails = data.exports;
        if (data.network) this.networkEvents = data.network;
        if (data.guards) this.guardEvents = data.guards;
        if (data.files) this.sessionFiles = data.files;
      } catch (e) {
        console.warn('Failed to load persisted usage data:', e);
        // If verify fails, maybe clear it?
        // localStorage.removeItem(this.STORAGE_KEY);
      }
    }
  }
}

export const usageStore = new UsageStore();

// Global demo function for development (browser only)
if ((import.meta as any).env?.DEV && typeof window !== 'undefined') {
  (window as any).seedUsage = () => usageStore.seedDemoData();
  (window as any).__recordGenerationDemo = (snap: Partial<UsageSnapshot>) => {
    const fullSnap: UsageSnapshot = {
      at: Date.now(),
      gens: 1,
      tokensOut: 500,
      msFirstToken: 800,
      msTotal: 1500,
      templateKey: 'soap',
      engine: 'fast',
      retries: 0,
      upgraded: false,
      ...snap
    };
    usageStore.recordGeneration(fullSnap);
  };
}
