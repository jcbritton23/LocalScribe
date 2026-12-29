/**
 * Telemetry store for capturing generation metrics.
 * Stores data in RAM only (not persisted).
 */

import { makeAutoObservable } from 'mobx';

export interface GenerationTelemetry {
  id: string;
  timestamp: number;
  latency: number;
  engine: string;
  tokensIn?: number;
  tokensOut?: number;
  usedBlocks: string[];
  mode: 'append' | 'overwrite' | 'new_revision';
  templateKey: string;
  sectionKey: string;
  success: boolean;
  error?: string;
}

class TelemetryStore {
  entries: GenerationTelemetry[] = [];
  maxEntries: number = 1000; // Keep only the most recent entries

  constructor() {
    makeAutoObservable(this);
  }

  // Add a new telemetry entry
  addEntry(entry: Omit<GenerationTelemetry, 'id' | 'timestamp'>) {
    const telemetryEntry: GenerationTelemetry = {
      ...entry,
      id: Math.random().toString(36).slice(2),
      timestamp: Date.now()
    };

    this.entries.push(telemetryEntry);

    // Maintain max entries limit
    if (this.entries.length > this.maxEntries) {
      this.entries = this.entries.slice(-this.maxEntries);
    }
  }

  // Get all entries
  getEntries(): GenerationTelemetry[] {
    return [...this.entries];
  }

  // Get entries for a specific template
  getEntriesForTemplate(templateKey: string): GenerationTelemetry[] {
    return this.entries.filter(entry => entry.templateKey === templateKey);
  }

  // Get entries for a specific mode
  getEntriesForMode(mode: 'append' | 'overwrite' | 'new_revision'): GenerationTelemetry[] {
    return this.entries.filter(entry => entry.mode === mode);
  }

  // Get recent entries (last N entries)
  getRecentEntries(count: number = 10): GenerationTelemetry[] {
    return this.entries.slice(-count);
  }

  // Get success rate for recent generations
  getSuccessRate(recentCount: number = 50): number {
    const recent = this.getRecentEntries(recentCount);
    if (recent.length === 0) return 0;

    const successful = recent.filter(entry => entry.success).length;
    return (successful / recent.length) * 100;
  }

  // Get average latency for recent generations
  getAverageLatency(recentCount: number = 50): number {
    const recent = this.getRecentEntries(recentCount);
    if (recent.length === 0) return 0;

    const totalLatency = recent.reduce((sum, entry) => sum + entry.latency, 0);
    return totalLatency / recent.length;
  }

  // Get average tokens used
  getAverageTokens(recentCount: number = 50): { in: number; out: number } {
    const recent = this.getRecentEntries(recentCount).filter(entry =>
      entry.tokensIn !== undefined && entry.tokensOut !== undefined
    );

    if (recent.length === 0) return { in: 0, out: 0 };

    const totalIn = recent.reduce((sum, entry) => sum + (entry.tokensIn || 0), 0);
    const totalOut = recent.reduce((sum, entry) => sum + (entry.tokensOut || 0), 0);

    return {
      in: totalIn / recent.length,
      out: totalOut / recent.length
    };
  }

  // Clear all entries
  clear() {
    this.entries = [];
  }

  // Export entries for analysis (JSON format)
  exportEntries(): string {
    return JSON.stringify(this.entries, null, 2);
  }
}

export const telemetryStore = new TelemetryStore();

// Hook for React components
export const useTelemetryStore = () => telemetryStore;
