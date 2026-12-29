import { ValidationResult } from './validation';
import { Attachment } from './attachment';

export type JobPhase = 'idle' | 'queued' | 'retrieving' | 'assembling' | 'writing' | 'validating' | 'done' | 'error';

// RS-1 — Session RAG source types
export interface RagSource { id: string; type: 'transcript' | 'measure' | 'pdf' | 'docx' | 'note' }

export interface Note {
  id: string;
  title: string;          // template name, e.g., "Free Text"
  templateKey: string;    // internal template id
  draft: string;          // rendered text (AI-generated output)
  templateInputs?: Record<string, string>; // user input text for each template section
  jobPhase: JobPhase;
  errorMessage?: string;  // error message when jobPhase is 'error'
  validation?: ValidationResult;
  styleCardName?: string; // applied named card (legacy)
  // RS-1 — style pointers on Note (persisted)
  styleCardId?: string;
  styleCustomText?: string; // ≤1200 chars
  appendMode?: boolean;   // checkbox state
  regenerateMode?: 'append' | 'overwrite' | 'new-revision'; // regenerate behavior
  includedSections?: Set<string>; // sections to include in generation
  attachments?: Attachment[]; // attachments associated with this note
  preservedContent?: PreservedContent; // content preserved from template switching
  unassignedContent?: string[]; // content that couldn't be mapped to new template
  lastTemplateKey?: string; // previous template key for undo functionality
  hasGeneratedContent?: boolean; // whether this note has ever had generated content
  // Per-note overrides for section instructions
  sectionInstructionOverrides?: Record<string, string>;

  // Per-note: allow disabling phrasebook application for this note
  phrasebookEnabled?: boolean; // defaults to true when undefined

  // RS-1 — session evidence pool and per-section pins
  sessionRagSources?: RagSource[]; // evidence pool
  sections?: { key: string; include?: boolean; pinnedSourceIds?: string[] }[];

  // UI state (non-critical): per-note collapse settings
  writingStyleCollapsed?: boolean;
  jobStartedAt?: number;
  jobCompletedAt?: number;
}

export interface PreservedContent {
  [sectionName: string]: any; // section name -> content mapping (mixed with metadata)
  templateKey: string; // template this content was preserved from
  timestamp: number; // when the content was preserved
}
