import { Note, PreservedContent } from '../types';
import { Template, TemplateSection } from '../stores/templateStore';
import { Attachment, AttachmentScope } from '../types';

/**
 * Keys in PreservedContent that are metadata (not section content).
 * Used to safely filter entries when reconstructing drafts or mapping content.
 * NOTE: 'content' is NOT metadata — it holds the raw draft text.
 */
const PRESERVED_CONTENT_META_KEYS = new Set(['templateKey', 'timestamp', 'templateInputs']);


export interface TemplateSwitchResult {
  success: boolean;
  preservedContent: PreservedContent;
  unassignedContent: string[];
  mappedContent: { [sectionName: string]: string };
  attachmentChanges: AttachmentChange[];
  error?: string;
}

export interface AttachmentChange {
  attachmentId: string;
  oldScope: AttachmentScope;
  newScope: AttachmentScope;
  oldSection?: string;
  newSection?: string;
  reassigned: boolean;
}

export class TemplateSwitchingService {
  private static getSectionName(section: TemplateSection | undefined): string {
    if (!section) return 'content';
    return section.name || section.title || section.key || 'content';
  }

  /**
   * Switch template while preserving content and handling attachments
   */
  static switchTemplate(
    note: Note,
    newTemplate: Template,
    oldTemplate: Template
  ): TemplateSwitchResult {
    // Apply changes directly to the note object
    return this.switchTemplateInPlace(note, newTemplate, oldTemplate);
  }

  /**
   * Internal method that applies changes directly to the note
   */
  private static switchTemplateInPlace(
    note: Note,
    newTemplate: Template,
    oldTemplate: Template
  ): TemplateSwitchResult {
    try {
      // Preserve full existing draft content and move it to the first section
      const firstSection = newTemplate.sections && newTemplate.sections.length > 0
        ? newTemplate.sections[0]
        : undefined;

      // Build preserved content object (keep entire draft under 'content')
      const preservedContent: PreservedContent = {
        content: note.draft || '',
        templateInputs: note.templateInputs ? { ...note.templateInputs } : undefined,
        templateKey: oldTemplate.key,
        timestamp: Date.now()
      } as PreservedContent;

      // Map entire draft to the first section of the new template (or 'content' if no sections)
      const mappedContent: { [sectionName: string]: string } = {};
      if (firstSection) {
        mappedContent[this.getSectionName(firstSection)] = (note.draft || '').trim();
      } else {
        mappedContent['content'] = (note.draft || '').trim();
      }

      // No unassigned content in this simplified preservation strategy
      const unassignedContent: string[] = [];

      // Reassign all section-scoped attachments to the first section of the new template
      const attachmentChanges = this.handleAttachmentScopeChanges(
        note.attachments || [],
        oldTemplate,
        newTemplate
      );

      // Apply attachment changes to the note
      this.applyAttachmentChanges(note, attachmentChanges);

      // Build new draft content with placeholders for other sections
      const newDraft = this.buildNewDraftContent(mappedContent, newTemplate);

      // Apply changes directly to the note
      note.draft = newDraft;
      note.preservedContent = preservedContent;
      note.unassignedContent = unassignedContent;

      // Store previous template for undo
      note.lastTemplateKey = oldTemplate.key;

      return {
        success: true,
        preservedContent,
        unassignedContent,
        mappedContent,
        attachmentChanges
      };
      
    } catch (error) {
      return {
        success: false,
        preservedContent: {
          templateKey: oldTemplate.key,
          timestamp: Date.now()
        },
        unassignedContent: [],
        mappedContent: {},
        attachmentChanges: [],
        error: error instanceof Error ? error.message : 'Template switching failed'
      };
    }
  }
  
  /**
   * Extract content from draft by section names
   */
  private static extractContentBySections(draft: string, template: Template): { [sectionName: string]: string } {
    const sections: { [sectionName: string]: string } = {};

    // If draft is empty, return empty sections
    if (!draft || !draft.trim()) {
      return sections;
    }

    if (!template.sections || template.sections.length === 0) {
      // For templates without sections (like Free Text), preserve entire content
      sections['content'] = draft;
      return sections;
    }

    // Split content by section headers
    const lines = draft.split('\n');
    let currentSection = '';
    let currentContent: string[] = [];
    let hasFoundSections = false;

    for (const line of lines) {
      // Check if line is a section header
      const sectionMatch = this.isSectionHeader(line, template.sections);

      if (sectionMatch) {
        // Save previous section content
        if (currentSection && currentContent.length > 0) {
          sections[currentSection] = currentContent.join('\n').trim();
        }

        // Start new section
        currentSection = sectionMatch;
        currentContent = [];
        hasFoundSections = true;
      } else {
        // Add line to current section content
        // Always collect content, even if no section header has been found yet
        currentContent.push(line);
      }
    }

    // Save last section content
    if (currentSection && currentContent.length > 0) {
      sections[currentSection] = currentContent.join('\n').trim();
    }

    // Handle different scenarios for content preservation
    if (!hasFoundSections && draft.trim()) {
      // No section headers found - preserve entire content as unstructured
      sections['content'] = draft.trim();
    } else if (hasFoundSections && currentContent.length > 0 && !currentSection) {
      // Content before first section header - add to first section or as separate content
      const firstSection = template.sections[0];
      if (firstSection) {
        sections[this.getSectionName(firstSection)] = currentContent.join('\n').trim();
      }
    }

    return sections;
  }
  
  /**
   * Check if a line is a section header
   */
  private static isSectionHeader(line: string, sections: TemplateSection[]): string | null {
    const trimmedLine = line.trim();
    
    for (const section of sections) {
      // Case-insensitive matching with some flexibility for formatting
      const sectionName = this.getSectionName(section).toLowerCase();
      const lineLower = trimmedLine.toLowerCase();
      
      // Check for various header formats
      if (
        lineLower === sectionName ||
        lineLower === `# ${sectionName}` ||
        lineLower === `## ${sectionName}` ||
        lineLower === `### ${sectionName}` ||
        lineLower === `${sectionName}:` ||
        lineLower === `${sectionName} -` ||
        lineLower === `${sectionName} –` ||
        lineLower === `${sectionName} —`
      ) {
        return this.getSectionName(section); // Return the original case
      }
    }
    
    return null;
  }
  
  /**
   * Map content from old template to new template sections
   */
  private static mapContentToNewTemplate(
    oldContent: { [sectionName: string]: string },
    newTemplate: Template
  ): { mappedContent: { [sectionName: string]: string }, unassignedContent: string[] } {
    // Work with a shallow copy to avoid mutating the caller's object.
    const content: { [sectionName: string]: string } = { ...oldContent };
    const mappedContent: { [sectionName: string]: string } = {};
    const unassignedContent: string[] = [];

    if (!newTemplate.sections || newTemplate.sections.length === 0) {
      // For templates without sections, combine all content
      const allContent = Object.values(content).join('\n\n');
      mappedContent['content'] = allContent;
      return { mappedContent, unassignedContent };
    }

    // Handle unstructured content (when old content only has 'content' section)
    if (content['content'] && Object.keys(content).length === 1) {
      // Place unstructured content in the first section of the new template
      const firstSection = newTemplate.sections[0];
      if (firstSection) {
        mappedContent[this.getSectionName(firstSection)] = content['content'];
        return { mappedContent, unassignedContent };
      }
    }

    // Also handle mixed content where 'content' exists alongside other sections
    if (content['content']) {
      // If we have unstructured content, place it in the first available section
      // that doesn't already have mapped content
      const availableSection = newTemplate.sections.find(section =>
        !mappedContent[this.getSectionName(section)] || mappedContent[this.getSectionName(section)].trim() === ''
      );

      if (availableSection) {
        mappedContent[this.getSectionName(availableSection)] = content['content'];
      } else {
        // If all sections have content, append to the first section
        const firstSection = newTemplate.sections[0];
        if (firstSection) {
          const firstSectionName = this.getSectionName(firstSection);
          if (mappedContent[firstSectionName]) {
            mappedContent[firstSectionName] += '\n\n' + content['content'];
          } else {
            mappedContent[firstSectionName] = content['content'];
          }
        }
      }

      // Remove the 'content' key since we've handled it
      delete content['content'];
    }

    // Collect unmapped content for fallback placement
    const unmappedContent: Array<{sectionName: string, content: string}> = [];

    // Try to map content to new sections
    for (const [oldSectionName, content] of Object.entries(oldContent)) {
      // Skip empty content
      if (!content.trim()) continue;

      const newSection = this.findMatchingSection(oldSectionName, newTemplate.sections);

      if (newSection) {
        const newSectionName = this.getSectionName(newSection);
        // Conservative mapping: avoid splitting structured content
        if (this.shouldPreserveSectionStructure(oldSectionName) &&
            this.isComplexContent(content)) {
          // For complex structured content, keep it together
          mappedContent[newSectionName] = content;
        } else if (mappedContent[newSectionName]) {
          // If section already has content, append with separator
          mappedContent[newSectionName] += '\n\n' + content;
        } else {
          mappedContent[newSectionName] = content;
        }
      } else {
        // Content couldn't be mapped, collect for fallback
        unmappedContent.push({sectionName: oldSectionName, content});
      }
    }

    // Fallback: Append unmapped content to the first section of the new template (no markers)
    if (unmappedContent.length > 0 && newTemplate.sections && newTemplate.sections.length > 0) {
      const firstSection = newTemplate.sections[0];
      const firstSectionName = this.getSectionName(firstSection);
      const fallbackContent = unmappedContent
        .map(item => `## ${item.sectionName}\n${item.content}`)
        .join('\n\n');

      if (mappedContent[firstSectionName]) {
        // Append to existing content in first section
        mappedContent[firstSectionName] += '\n\n' + fallbackContent;
      } else {
        // Place in first section
        mappedContent[firstSectionName] = fallbackContent;
      }

      // Clear unmapped content since it's been placed
      unassignedContent.length = 0;
    } else if (unmappedContent.length > 0) {
      // Fallback for templates without sections (shouldn't happen but safety net)
      unassignedContent.push(...unmappedContent.map(item => `${item.sectionName}:\n${item.content}`));
    }

    return { mappedContent, unassignedContent };
  }

  /**
   * Check if section should preserve its structure (don't split)
   */
  private static shouldPreserveSectionStructure(sectionName: string): boolean {
    const preserveSections = [
      'Client Goals', 'Objectives', 'Interventions', 'Responsibility',
      'Timeline', 'Evaluation', 'SummaryDiagnosisPlan'
    ];

    return preserveSections.some(s => sectionName.toLowerCase().includes(s.toLowerCase()));
  }

  /**
   * Check if content is complex (has multiple paragraphs or structured elements)
   */
  private static isComplexContent(content: string): boolean {
    const paragraphs = content.split('\n\n').filter(p => p.trim().length > 0);
    const lines = content.split('\n').filter(l => l.trim().length > 0);

    // Complex if: multiple paragraphs, bullet points, numbered lists, or long content
    return paragraphs.length > 2 ||
           lines.some(line => /^[-*•]\s/.test(line)) || // Bullet points
           lines.some(line => /^\d+\.\s/.test(line)) || // Numbered lists
           content.length > 500; // Long content
  }
  
  /**
   * Find matching section in new template with conservative template mappings
   */
  private static findMatchingSection(
    oldSectionName: string,
    newSections: TemplateSection[]
  ): TemplateSection | null {
    const oldNameLower = oldSectionName.toLowerCase();

    // First pass: exact matches and conservative template mappings
    for (const section of newSections) {
      const sectionName = this.getSectionName(section);
      const newNameLower = sectionName.toLowerCase();

      // Exact match (highest priority)
      if (oldNameLower === newNameLower) {
        return section;
      }

      // Conservative template mappings (SOAP ↔ DAP ↔ BIRP)
      const templateMappings = this.getConservativeTemplateMappings(oldSectionName, sectionName);
      if (templateMappings.includes(oldNameLower) || templateMappings.includes(newNameLower)) {
        return section;
      }

      // Common variations from our enhanced list
      const variations = this.getSectionVariations(sectionName);
      if (variations.some(v => v.toLowerCase() === oldNameLower)) {
        return section;
      }
    }

    // Second pass: partial matches (less aggressive)
    for (const section of newSections) {
      const sectionName = this.getSectionName(section);
      const newNameLower = sectionName.toLowerCase();

      // Partial match (e.g., "Physical Exam" matches "Physical Examination")
      if (oldNameLower.includes(newNameLower) || newNameLower.includes(oldNameLower)) {
        // Be more conservative with partial matches for structured templates
        if (!this.isStructuredTemplateSection(sectionName) ||
            this.isSafePartialMatch(oldSectionName, sectionName)) {
          return section;
        }
      }
    }

    return null;
  }

  /**
   * Get conservative template-to-template mappings
   */
  private static getConservativeTemplateMappings(oldSection: string, newSection: string): string[] {
    const mappings: { [key: string]: string[] } = {
      // SOAP to DAP/BIRP flow
      'Subjective': ['Data', 'Behavior'],
      'Data': ['Subjective', 'Behavior'],
      'Behavior': ['Subjective', 'Data'],

      // Assessment variations
      'Assessment': ['SummaryDiagnosisPlan', 'Impression'],
      'SummaryDiagnosisPlan': ['Assessment', 'Impression'],

      // Keep Plan conservative
      'Plan': ['Recommendations'],
      'Recommendations': ['Plan'],

      // BIRP specific
      'Intervention': ['Plan'],
      'Response': ['Assessment'],

      // Treatment Plan - be very conservative, don't split
      'Client Goals': ['Goals'],
      'Objectives': ['Goals'],
      'Interventions': ['Plan'],
      'Responsibility': [],
      'Timeline': [],
      'Evaluation': ['Assessment']
    };

    return mappings[oldSection] || mappings[newSection] || [];
  }

  /**
   * Check if a section is from a structured template that needs conservative handling
   */
  private static isStructuredTemplateSection(sectionName: string): boolean {
    const structuredSections = [
      'Client Goals', 'Objectives', 'Interventions', 'Responsibility',
      'Timeline', 'Evaluation', 'SummaryDiagnosisPlan'
    ];
    return structuredSections.some(s => sectionName.toLowerCase().includes(s.toLowerCase()));
  }

  /**
   * Check if partial match is safe for structured content
   */
  private static isSafePartialMatch(oldSection: string, newSection: string): boolean {
    // Allow some safe partial matches
    const safePairs = [
      ['Physical Exam', 'Examination'],
      ['Chief Complaint', 'Complaint'],
      ['Hospital Course', 'Course'],
      ['Discharge Instructions', 'Instructions']
    ];

    return safePairs.some(([a, b]) =>
      (oldSection.toLowerCase().includes(a.toLowerCase()) && newSection.toLowerCase().includes(b.toLowerCase())) ||
      (oldSection.toLowerCase().includes(b.toLowerCase()) && newSection.toLowerCase().includes(a.toLowerCase()))
    );
  }
  
  /**
   * Get common variations of section names with conservative template mappings
   */
  private static getSectionVariations(sectionName: string): string[] {
    const variations: string[] = [sectionName];

    // Common abbreviations and variations
    const commonVariations: { [key: string]: string[] } = {
      'Physical Examination': ['Physical Exam', 'Exam', 'Physical'],
      'Assessment': ['Assessment', 'Impression', 'Diagnosis'],
      'Plan': ['Plan', 'Treatment Plan', 'Recommendations'],
      'History': ['History', 'Hx', 'Patient History'],
      'Chief Complaint': ['Chief Complaint', 'CC', 'Complaint'],
      'Discharge Instructions': ['Discharge Instructions', 'Instructions', 'Discharge'],
      'Hospital Course': ['Hospital Course', 'Course', 'Hospital Stay']
    };

    // Conservative template mappings for SOAP/DAP/BIRP transitions
    const templateMappings: { [key: string]: string[] } = {
      // SOAP Subjective → DAP Data → BIRP Behavior (conservative flow)
      'Subjective': ['Subjective', 'Data', 'Behavior'],
      'Data': ['Data', 'Subjective', 'Behavior'],
      'Behavior': ['Behavior', 'Subjective', 'Data'],

      // SOAP Assessment → DAP Assessment → Psych Eval SummaryDiagnosisPlan
      'Assessment': ['Assessment', 'SummaryDiagnosisPlan', 'Impression'],
      'SummaryDiagnosisPlan': ['SummaryDiagnosisPlan', 'Assessment', 'Impression'],

      // Plan mappings (conservative - keep as Plan)
      'Plan': ['Plan', 'Recommendations'],

      // Objective doesn't map well - keep conservative
      'Objective': ['Objective'], // No cross-template mapping

      // Additional conservative mappings
      'Intervention': ['Intervention', 'Plan'],
      'Response': ['Response', 'Assessment'],
      'Recommendations': ['Recommendations', 'Plan'],

      // Treatment Plan fields - keep conservative, don't split automatically
      'Client Goals': ['Client Goals', 'Goals'],
      'Objectives': ['Objectives', 'Goals'],
      'Interventions': ['Interventions', 'Plan'],
      'Responsibility': ['Responsibility'],
      'Timeline': ['Timeline'],
      'Evaluation': ['Evaluation', 'Assessment']
    };

    // First check template mappings (higher priority)
    if (templateMappings[sectionName]) {
      variations.push(...templateMappings[sectionName]);
    }

    // Then add common variations
    if (commonVariations[sectionName]) {
      variations.push(...commonVariations[sectionName]);
    }

    // Remove duplicates
    return [...new Set(variations)];
  }
  
  /**
   * Apply attachment changes to the note
   */
  private static applyAttachmentChanges(note: Note, changes: AttachmentChange[]): void {
    if (!note.attachments) return;

    for (const change of changes) {
      const attachment = note.attachments.find(a => a.id === change.attachmentId);
      if (attachment) {
        attachment.scope = change.newScope;
        attachment.sectionName = change.newSection;
        (attachment as any).reassigned = change.reassigned;
      }
    }
  }

  /**
   * Handle attachment scope changes when switching templates
   */
  private static handleAttachmentScopeChanges(
    attachments: Attachment[],
    oldTemplate: Template,
    newTemplate: Template
  ): AttachmentChange[] {
    const changes: AttachmentChange[] = [];

    const firstSection = newTemplate.sections?.[0];
    for (const attachment of attachments) {
      if (attachment.scope === 'section') {
        if (firstSection) {
          // Always move section-scoped attachments to the first section of the new template
          changes.push({
            attachmentId: attachment.id,
            oldScope: 'section',
            newScope: 'section',
            oldSection: (attachment as any).sectionName,
            newSection: this.getSectionName(firstSection),
            reassigned: true
          });
        } else {
          // No sections available, move to note level as fallback
          changes.push({
            attachmentId: attachment.id,
            oldScope: 'section',
            newScope: 'note',
            oldSection: (attachment as any).sectionName,
            newSection: undefined,
            reassigned: true
          });
        }
      }
    }

    return changes;
  }
  
  /**
   * Build new draft content from mapped content
   */
  private static buildNewDraftContent(
    mappedContent: { [sectionName: string]: string },
    template: Template
  ): string {
    if (!template.sections || template.sections.length === 0) {
      // For templates without sections, return content directly
      return mappedContent['content'] || '';
    }

    const sections: string[] = [];

    // Only include sections that have actual content; empty ones will show
    // their placeholder via the textarea (UI), not in the draft.
    for (const section of template.sections) {
      const sectionName = this.getSectionName(section);
      const content = mappedContent[sectionName];
      if (content && content.trim()) {
        sections.push(`${sectionName}\n${content}`);
      }
    }

    return sections.join('\n\n');
  }
  
  /**
   * Restore content from preserved content
   */
  static restoreFromPreservedContent(
    note: Note,
    template: Template
  ): { mappedContent: { [sectionName: string]: string }, unassignedContent: string[] } {
    if (!note.preservedContent) {
      return { mappedContent: {}, unassignedContent: [] };
    }

    // Extract only string-valued section content, skipping metadata keys.
    const contentOnly: { [key: string]: string } = {};
    for (const [key, value] of Object.entries(note.preservedContent)) {
      if (PRESERVED_CONTENT_META_KEYS.has(key)) continue;
      if (typeof value === 'string') contentOnly[key] = value;
    }
    // 'content' is a real content key, not metadata — include it if present.
    if (typeof (note.preservedContent as any)['content'] === 'string') {
      contentOnly['content'] = (note.preservedContent as any)['content'];
    }

    return this.mapContentToNewTemplate(contentOnly, template);
  }
  
  /**
   * Undo template switch
   */
  static undoTemplateSwitch(note: Note): boolean {
    if (!note.lastTemplateKey || !note.preservedContent) {
      return false;
    }
    
    // Restore previous template
    note.templateKey = note.lastTemplateKey;
    
    // Restore previous content
    if (note.preservedContent['content']) {
      note.draft = note.preservedContent['content'];
    } else {
      // Reconstruct from sections, skipping all non-content metadata keys.
      const sections: string[] = [];
      for (const [sectionName, content] of Object.entries(note.preservedContent)) {
        if (PRESERVED_CONTENT_META_KEYS.has(sectionName)) continue;
        if (typeof content !== 'string') continue;
        sections.push(`${sectionName}\n${content}`);
      }
      note.draft = sections.join('\n\n');
    }

    // Restore templateInput
    if ((note.preservedContent as any).templateInputs) {
      note.templateInputs = { ...(note.preservedContent as any).templateInputs };
    }
    
    // Clear preserved content
    note.preservedContent = undefined;
    note.unassignedContent = undefined;
    note.lastTemplateKey = undefined;
    
    return true;
  }
}
