/**
 * Context policy separated into 3 layers:
 * 1) Ingest limits: attachment processing limits.
 * 2) Retrieval switch thresholds: when to prefer Smart Retrieval (RAG) vs full text.
 * 3) Inference hard limits: absolute prompt-context guardrails by runtime mode.
 */

export type ProcessingMode = 'CPU' | 'GPU';

export interface IngestLimits {
  pdfMaxPages: number;
  pdfMaxBytes: number;
  csvMaxRows: number;
  csvMaxCols: number;
  xlsxMaxRows: number;
  xlsxMaxCols: number;
}

export interface RetrievalSwitchThresholds {
  CPU: number;
  GPU: number;
}

export interface InferenceHardContextLimits {
  CPU: number;
  GPU: number;
}

export const CONTEXT_POLICY: {
  ingest: IngestLimits;
  retrievalSwitchTokens: RetrievalSwitchThresholds;
  inferenceHardContextTokens: InferenceHardContextLimits;
} = {
  ingest: {
    pdfMaxPages: 50,
    pdfMaxBytes: 25 * 1024 * 1024,
    csvMaxRows: 100,
    csvMaxCols: 100,
    xlsxMaxRows: 100,
    xlsxMaxCols: 100,
  },
  // Performance switch points (not hard rejection caps).
  retrievalSwitchTokens: {
    CPU: 8000,
    GPU: 24000,
  },
  // Absolute prompt-context safety guardrails.
  inferenceHardContextTokens: {
    CPU: 20000,
    GPU: 65536,
  },
};

export function getProcessingMode(gpuEnabled: boolean): ProcessingMode {
  return gpuEnabled ? 'GPU' : 'CPU';
}

export function getRetrievalSwitchThreshold(mode: ProcessingMode): number {
  return CONTEXT_POLICY.retrievalSwitchTokens[mode];
}

export function getInferenceHardContextLimit(mode: ProcessingMode): number {
  return CONTEXT_POLICY.inferenceHardContextTokens[mode];
}
