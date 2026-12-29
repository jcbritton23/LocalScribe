// app/src/stores/uiRuntimeStore.ts
import { makeAutoObservable } from 'mobx';

class UIRuntimeStore {
  // Tracks in-flight abort controllers for UI tasks
  inFlight: { [key: string]: AbortController } = {};

  constructor() {
    makeAutoObservable(this);
  }

  startTask(key: string): AbortController {
    // Cancel any existing task for this key before starting a new one
    const existing = this.inFlight[key];
    if (existing) {
      try { existing.abort(); } catch {}
    }
    const controller = new AbortController();
    this.inFlight[key] = controller;
    return controller;
  }

  cancelTask(key: string) {
    const existing = this.inFlight[key];
    if (existing) {
      try { existing.abort(); } catch {}
      delete this.inFlight[key];
    }
  }

  cancelAll() {
    for (const key of Object.keys(this.inFlight)) {
      try { this.inFlight[key].abort(); } catch {}
    }
    this.inFlight = {};
  }
}

export const uiRuntimeStore = new UIRuntimeStore();
export const useUIRuntimeStore = () => uiRuntimeStore;

