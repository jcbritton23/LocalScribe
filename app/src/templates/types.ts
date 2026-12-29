export interface TemplateSection {
  key: string;
  title: string;
  /**
   * Heading level for markdown output.
   * 1 => ##, 2 => ###, 3 => ####
   */
  level?: 1 | 2 | 3;
  /**
   * For nested sections, points to the parent section key at level-1.
   * level 2 => parent is level 1
   * level 3 => parent is level 2
   */
  parentKey?: string;
  // RS-1: Template holds structure + micro instructions only
  customInstructions?: string; // micro, authoring hints per section
  // Removed: template-level style example attachments (style is global)
  // misc flags
  flags?: Record<string, boolean>;
  // Legacy compatibility fields (kept to avoid breaking callers during transition)
  /**
   * @deprecated use `title`
   */
  name?: string;
  /**
   * @deprecated inclusion is per-note; keep for legacy rendering
   */
  required?: boolean;
  /**
   * @deprecated UI-only hint, not part of RS-1 template spec
   */
  placeholder?: string;
  /**
   * @deprecated use `customInstructions`
   */
  instruction?: string;
}

export interface TemplateSpec {
  thinkingEnabled?: boolean; // Unset: Reports on, all other categories off.
  key: string;
  name: string;
  pairedWritingStyleId?: string | null;
  category?: "Notes" | "Reports" | "Letters" | "Client-Facing" | "Utility" | "Misc";
  sections: TemplateSection[];
  // RS-1: Pointers only (ids), not embedded content
  defaults?: { rubricId?: string; styleExampleIds?: string[] };
  version?: number;
  meta?: Record<string, any>;
  // Legacy compatibility fields
  id?: string;
  needsMeasures?: boolean;
  isCustom?: boolean;
}

// Legacy interface for backward compatibility
export interface LegacyTemplate {
  id: string;
  name: string;
  key: string;
  sections: LegacyTemplateSection[];
  needsMeasures?: boolean;
  isCustom?: boolean;
}

export interface LegacyTemplateSection {
  name: string;
  required: boolean;
  placeholder?: string;
}

export function templateUsesThinking(template: Pick<TemplateSpec, 'category' | 'thinkingEnabled'> | null | undefined): boolean {
  return template?.thinkingEnabled ?? template?.category === 'Reports';
}
