import { makeAutoObservable } from 'mobx';
import type { Phrasebook } from '../types/phrasebook';
import { settingsStore } from './settingsStore';

class PhrasebookStore implements Phrasebook {
  avoid: string[] = [];
  prefer: string[] = [];

  constructor() {
    makeAutoObservable(this);
    // Initialize from settings
    const s = settingsStore.getUnifiedSettings();
    if (Array.isArray(s.phrasebookUse)) this.prefer = s.phrasebookUse.map((x) => (x || '').trim()).filter(Boolean);
    if (Array.isArray(s.phrasebookAvoid)) this.avoid = s.phrasebookAvoid.map((x) => (x || '').trim()).filter(Boolean);
  }

  setAvoid(lines: string[]) {
    this.avoid = (lines || []).map(s => (s || '').trim()).filter(Boolean);
  }
  setPrefer(lines: string[]) {
    this.prefer = (lines || []).map(s => (s || '').trim()).filter(Boolean);
  }
  addRule(avoid: string, prefer: string) {
    const a = (avoid || '').trim();
    const p = (prefer || '').trim();
    if (!a || !p) return;
    this.avoid.push(a);
    this.prefer.push(p);
    // Persist to settings
    settingsStore.updateLegacyPrivacySettings({
      phrasebookUse: [...this.prefer],
      phrasebookAvoid: [...this.avoid],
    }).catch(() => {});
  }
  clear() {
    this.avoid = [];
    this.prefer = [];
    settingsStore.updateLegacyPrivacySettings({
      phrasebookUse: [],
      phrasebookAvoid: [],
    }).catch(() => {});
  }

  removePrefer(index: number) {
    if (index < 0 || index >= this.prefer.length) return;
    this.prefer.splice(index, 1);
    settingsStore.updateLegacyPrivacySettings({
      phrasebookUse: [...this.prefer],
      phrasebookAvoid: [...this.avoid],
    }).catch(() => {});
  }
  removeAvoid(index: number) {
    if (index < 0 || index >= this.avoid.length) return;
    this.avoid.splice(index, 1);
    settingsStore.updateLegacyPrivacySettings({
      phrasebookUse: [...this.prefer],
      phrasebookAvoid: [...this.avoid],
    }).catch(() => {});
  }
  saveAll(prefer: string[], avoid: string[]) {
    this.prefer = (prefer || []).map((s) => (s || '').trim()).filter(Boolean);
    this.avoid = (avoid || []).map((s) => (s || '').trim()).filter(Boolean);
    settingsStore.updateLegacyPrivacySettings({
      phrasebookUse: [...this.prefer],
      phrasebookAvoid: [...this.avoid],
    }).catch(() => {});
  }
}

export const phrasebookStore = new PhrasebookStore();
export const usePhrasebookStore = () => phrasebookStore;
