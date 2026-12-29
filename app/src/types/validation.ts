export type ValidationStatus = 'ready' | 'warnings' | 'issues'; // no hard-block

export interface SectionMatch { 
  section: string; 
  ok: boolean; 
  missing?: string[]; 
  extra?: string[]; 
  notes?: string;
}

export interface QualityCheck {
  id: string;
  label: string;
  pass: boolean;
  note?: string;
  critical?: boolean; // Critical checks that cause 'issues' status
}

export interface MeasuresValidation {
  requiredSubscales?: string[]; // Required subscales for this template/section
  hasMeasures: boolean;         // Whether any measures are present
  presentSubscales: string[];   // Which subscales are present
  missingSubscales: string[];   // Which required subscales are missing
}

export interface ValidationResult {
  status: ValidationStatus;
  sectionMatches: SectionMatch[];
  qualityChecks: QualityCheck[]; // e.g., placeholders, no_new_facts, length_band
  measuresValidation?: MeasuresValidation; // Measures presence validation
  targetTokenCount?: number;
  actualTokenCount?: number;
  validationTime?: number; // milliseconds
}
