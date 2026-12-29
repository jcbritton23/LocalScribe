// Common types used across the LocalScribe application

// Export new types
export * from './validation';
export * from './note';
export * from './attachment';
export * from './languageLibrary';
export * from './dictation';
export * from './measures';
export * from './phrasebook';

// Export interface types
export interface ExportOptions {
  logo: boolean;
  header: boolean;
  footer: boolean;
  pageNumbers: boolean;
  fileType: 'pdf';
  password: string;
  auditLoggingEnabled?: boolean;
  templateKey?: string;
}

// Export StyleCard types from store
export type { StyleCard, StyleSliders, StyleComparison } from '../stores/styleCardsStore';

// Legacy types (keeping for backward compatibility during transition)
export interface LegacyNote {
  id: string;
  title: string;
  content: string;
  createdAt: string;
  updatedAt: string;
  template?: string;
}

export interface ValidationCheck {
  id: string;
  label: string;
  ok: boolean;
}

export interface LegacyValidationResult {
  quality_score: number;
  checks: ValidationCheck[];
  metrics: {
    total_ms: number;
  };
}

export interface GenerateRequest {
  prompt: string;
  template?: string;
  max_tokens?: number;
  temperature?: number;
}

export interface TransformRequest {
  input_json: any;
  transform_type: string;
}

export interface STTMessage {
  type: 'partial' | 'final';
  text: string;
}
