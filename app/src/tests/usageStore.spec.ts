// app/src/tests/usageStore.spec.ts
import { usageStore } from '../stores/usageStore';
import { privacyStore } from '../stores/privacyStore';
import { FREE_PRODUCT_MODE } from '../licensing/productMode';

describe('UsageStore', () => {
  beforeEach(() => {
    // Reset stores before each test
    usageStore.reset();
    privacyStore.setLocalMetrics('SESSION');
  });

  describe('Privacy Gates', () => {
    it('should not collect data when localMetrics is OFF', () => {
      privacyStore.setLocalMetrics('OFF');
      
      const initialSnapshots = (usageStore as any).usageSnapshots.length;
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      expect((usageStore as any).usageSnapshots.length).toBe(initialSnapshots);
    });

    it('should collect data when localMetrics is SESSION', () => {
      privacyStore.setLocalMetrics('SESSION');
      
      const initialSnapshots = (usageStore as any).usageSnapshots.length;
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      expect((usageStore as any).usageSnapshots.length).toBe(initialSnapshots + 1);
    });

    it('should collect data when localMetrics is PERSISTED', () => {
      privacyStore.setLocalMetrics('PERSISTED');
      
      const initialSnapshots = (usageStore as any).usageSnapshots.length;
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      expect((usageStore as any).usageSnapshots.length).toBe(initialSnapshots + 1);
    });
  });

  describe('Trial Enforcement', () => {
    it('tracks create-new-draft usage directly against the 50-generation cap', () => {
      usageStore.creditsUsed = 0;

      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false,
        trialEligible: true
      });

      if (FREE_PRODUCT_MODE) {
        expect(usageStore.trialGenerationsUsed).toBe(0);
        expect(usageStore.remainingTrialGenerations).toBe(50);
        expect(usageStore.canStartNewDraft).toBe(true);
        return;
      }

      expect(usageStore.trialGenerationsUsed).toBe(1);
      expect(usageStore.remainingTrialGenerations).toBe(49);
      expect(usageStore.canStartNewDraft).toBe(true);
    });

    it('does not decrement trial credits for refine or transform events', () => {
      usageStore.creditsUsed = 0;

      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false,
        trialEligible: false,
        refineCount: 1
      });

      expect(usageStore.trialGenerationsUsed).toBe(0);
      expect(usageStore.remainingTrialGenerations).toBe(50);
    });

    it('blocks create-new-draft after 50 trial generations', () => {
      usageStore.creditsUsed = 50;

      expect(usageStore.trialGenerationsUsed).toBe(FREE_PRODUCT_MODE ? 0 : 50);
      if (FREE_PRODUCT_MODE) {
        expect(usageStore.remainingTrialGenerations).toBe(50);
        expect(usageStore.canStartNewDraft).toBe(true);
        return;
      }

      expect(usageStore.remainingTrialGenerations).toBe(0);
      expect(usageStore.canStartNewDraft).toBe(false);
    });
  });

  describe('Rollups Calculation', () => {
    it('should calculate byDay rollups correctly', () => {
      privacyStore.setLocalMetrics('SESSION');
      
      const today = new Date().toISOString().split('T')[0];
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      
      // Add data for today
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 2,
        tokensOut: 200,
        msFirstToken: 1000,
        msTotal: 2000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      // Add data for yesterday
      usageStore.recordGeneration({
        at: Date.now() - 24 * 60 * 60 * 1000,
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'dap',
        engine: 'performance',
        retries: 0,
        upgraded: false
      });
      
      const rollups = usageStore.rollups;
      
      expect(rollups.byDay[today]).toBeDefined();
      expect(rollups.byDay[today].gens).toBe(2);
      expect(rollups.byDay[today].tokensOut).toBe(200);
      
      expect(rollups.byDay[yesterday]).toBeDefined();
      expect(rollups.byDay[yesterday].gens).toBe(1);
      expect(rollups.byDay[yesterday].tokensOut).toBe(100);
    });

    it('should calculate byTemplate rollups correctly', () => {
      privacyStore.setLocalMetrics('SESSION');
      
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 150,
        msFirstToken: 600,
        msTotal: 1200,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      const rollups = usageStore.rollups;
      
      expect(rollups.byTemplate.soap.gens).toBe(2);
      expect(rollups.byTemplate.soap.tokensOut).toBe(250);
    });

    it('should calculate engine mix correctly', () => {
      privacyStore.setLocalMetrics('SESSION');
      
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 150,
        msFirstToken: 600,
        msTotal: 1200,
        templateKey: 'dap',
        engine: 'performance',
        retries: 0,
        upgraded: false
      });
      
      const rollups = usageStore.rollups;
      
      expect(rollups.engineMix.fast).toBe(1);
      expect(rollups.engineMix.performance).toBe(1);
    });

    it('should aggregate export usage details into exports rollup', () => {
      privacyStore.setLocalMetrics('SESSION');

      const now = Date.now();

      // One export attempt
      usageStore.recordExportDetail({
        at: now,
        event: 'attempt',
        type: 'pdf',
      });

      // One successful result
      usageStore.recordExportDetail({
        at: now,
        event: 'result',
        type: 'pdf',
        success: true,
      });

      // One cancelled result
      usageStore.recordExportDetail({
        at: now,
        event: 'result',
        type: 'pdf',
        cancelled: true,
      });

      // One failed result (neither success nor cancelled)
      usageStore.recordExportDetail({
        at: now,
        event: 'result',
        type: 'pdf',
      });

      const rollups = usageStore.rollups;

      expect(rollups.exports).toBeDefined();
      expect(rollups.exports?.attempts).toBe(1);
      expect(rollups.exports?.success).toBe(1);
      expect(rollups.exports?.cancelled).toBe(1);
      expect(rollups.exports?.failed).toBe(1);
    });

    it('should aggregate network events into network rollup', () => {
      privacyStore.setLocalMetrics('SESSION');

      const now = Date.now();

      usageStore.recordNetworkEvent({ at: now, event: 'blocked' });
      usageStore.recordNetworkEvent({ at: now, event: 'allowed' });
      usageStore.recordNetworkEvent({ at: now, event: 'allowed' });

      const rollups = usageStore.rollups;

      expect(rollups.network).toBeDefined();
      expect(rollups.network?.blocked).toBe(1);
      expect(rollups.network?.allowed).toBe(2);
    });

    it('should aggregate guard events into guard rollup', () => {
      privacyStore.setLocalMetrics('SESSION');

      const now = Date.now();

      usageStore.recordGuardEvent({
        at: now,
        from: 'open',
        to: 'guarded',
      });

      usageStore.recordGuardEvent({
        at: now + 1,
        from: 'guarded',
        to: 'airgap',
      });

      const rollups = usageStore.rollups;

      expect(rollups.guard).toBeDefined();
      expect(rollups.guard?.changes).toBe(2);
    });
  });

  describe('Reset Functionality', () => {
    it('should reset all data when reset is called', () => {
      privacyStore.setLocalMetrics('SESSION');
      
      // Add some data
      usageStore.recordGeneration({
        at: Date.now(),
        gens: 1,
        tokensOut: 100,
        msFirstToken: 500,
        msTotal: 1000,
        templateKey: 'soap',
        engine: 'fast',
        retries: 0,
        upgraded: false
      });
      
      usageStore.setSessionFiles({ transcripts: 5, pdfs: 2 });
      
      // Reset
      usageStore.reset();
      
      expect((usageStore as any).usageSnapshots.length).toBe(0);
      expect((usageStore as any).sessionFiles.transcripts).toBe(0);
      expect((usageStore as any).sessionFiles.pdfs).toBe(0);
    });
  });
});

describe('PrivacyStore', () => {
  beforeEach(() => {
    // Reset privacy settings
    privacyStore.setLocalMetrics('SESSION');
  });

  it('should update localMetrics correctly', () => {
    expect(privacyStore.localMetrics).toBe('SESSION');
    
    privacyStore.setLocalMetrics('PERSISTED');
    expect(privacyStore.localMetrics).toBe('PERSISTED');
    
    privacyStore.setLocalMetrics('OFF');
    expect(privacyStore.localMetrics).toBe('OFF');
  });

  it('should generate correct status pills', () => {
    const pills = privacyStore.statusPills;
    
    // Default state
    expect(pills).toHaveLength(1);
    expect(pills[0].text).toBe('Local - not saved after quit');
    expect(pills[0].variant).toBe('info');
    
    // PERSISTED state
    privacyStore.setLocalMetrics('PERSISTED');
    const persistedPills = privacyStore.statusPills;
    expect(persistedPills[0].text).toBe('Local - persisted');
    expect(persistedPills[0].variant).toBe('success');
    
    // OFF state
    privacyStore.setLocalMetrics('OFF');
    const offPills = privacyStore.statusPills;
    expect(offPills).toHaveLength(0);
  });
});
