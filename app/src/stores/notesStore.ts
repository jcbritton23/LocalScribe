// app/src/stores/notesStore.ts
import { makeAutoObservable } from "mobx"
import { Note, JobPhase, ValidationResult } from "../types"
import { ValidationService } from "../services/validationService";
// import { attachmentCache } from "./attachmentCache"; // Removed - using sessionAttachmentsStore instead
import type { MeasuresResult } from "../types/measures";
import { TemplateSwitchingService } from "../services/templateSwitchingService";
import { templateStore, type Template } from "./templateStore";
import { sessionAttachmentsStore } from "./sessionAttachmentsStore";
import type { TemplateSection } from "../templates/types";
import { licenseStore } from "./licenseStore";

const NOTES_STORE_DEBUG = false;

function scrubNoteAttachmentReferences(note: Note) {
  note.attachments = [];
  note.sessionRagSources = [];
  if (Array.isArray(note.sections)) {
    note.sections = note.sections.map(section => ({
      ...section,
      pinnedSourceIds: []
    }));
  }
}

class NotesStore {
  notes: Note[] = []
  activeNoteId: string | null = null
  constructor() {
    makeAutoObservable(this)
  }

  // Create new note with "+" button
  createNote(templateKey: string, title: string) {
    const id = Math.random().toString(36).slice(2)
    const resolvedTemplateKey = licenseStore.canUseTemplate(templateKey) ? templateKey : this.getFallbackTemplateKey()
    const template = this.getTemplateByKey(resolvedTemplateKey)
    const includedSections: Set<string> = template && template.sections.length > 0
      ? new Set(template.sections.map((s: TemplateSection) => s.key || s.name || `section-${s.key || s.name || 'content'}`))
      : new Set()

    const note: Note = {
      id,
      title,
      templateKey: resolvedTemplateKey,
      draft: "",
      jobPhase: 'idle',
      appendMode: false,
      regenerateMode: 'overwrite',  // Default to overwrite - version tabs handle history
      includedSections,
      hasGeneratedContent: false,
      sectionInstructionOverrides: {},
      writingStyleCollapsed: true,
      phrasebookEnabled: true
    }
    this.notes.push(note)
    this.activeNoteId = id
    return note
  }

  // Template input management
  setTemplateInput(noteId: string, sectionKey: string, input: string) {
    const note = this.notes.find(n => n.id === noteId);
    if (note) {
      if (!note.templateInputs) {
        note.templateInputs = {};
      }
      note.templateInputs[sectionKey] = input;
    }
  }

  getTemplateInput(noteId: string, sectionKey: string): string | undefined {
    const note = this.notes.find(n => n.id === noteId);
    return note?.templateInputs?.[sectionKey];
  }

  getTemplateInputs(noteId: string): Record<string, string> {
    const note = this.notes.find(n => n.id === noteId);
    return note?.templateInputs || {};
  }

  clearTemplateInputs(noteId: string) {
    const note = this.notes.find(n => n.id === noteId);
    if (note) {
      note.templateInputs = {};
    }
  }

  // Legacy compatibility methods
  addNote(noteData: any) {
    const id = Math.random().toString(36).slice(2)
    const requestedTemplateKey = noteData.template || 'Simple Note'
    const templateKey = licenseStore.canUseTemplate(requestedTemplateKey)
      ? requestedTemplateKey
      : this.getFallbackTemplateKey()
    const template = this.getTemplateByKey(templateKey)
    const includedSections: Set<string> = template && template.sections.length > 0
      ? new Set(template.sections.map((s: TemplateSection) => s.key || s.name || `section-${s.key || s.name || 'content'}`))
      : new Set()

    const note: Note = {
      id,
      title: noteData.title || 'New Note',
      templateKey,
      draft: noteData.content || "",
      jobPhase: 'idle',
      appendMode: false,
      regenerateMode: 'append',
      includedSections,
      hasGeneratedContent: false,
      sectionInstructionOverrides: {},
      writingStyleCollapsed: true,
      phrasebookEnabled: true
    }
    this.notes.push(note)
    return note
  }

  // UI state: Writing Style collapse per-note
  setWritingStyleCollapsed(noteId: string, collapsed: boolean) {
    const note = this.notes.find(n => n.id === noteId);
    if (note) note.writingStyleCollapsed = collapsed;
  }

  getWritingStyleCollapsed(noteId: string): boolean | undefined {
    const note = this.notes.find(n => n.id === noteId);
    return note?.writingStyleCollapsed;
  }

  // Section instruction overrides (per-note)
  setSectionInstruction(noteId: string, sectionKey: string, text: string) {
    const note = this.notes.find(n => n.id === noteId);
    if (!note) return;
    if (!note.sectionInstructionOverrides) note.sectionInstructionOverrides = {};
    note.sectionInstructionOverrides[sectionKey] = text;
  }

  getSectionInstruction(noteId: string, sectionKey: string): string | undefined {
    const note = this.notes.find(n => n.id === noteId);
    return note?.sectionInstructionOverrides?.[sectionKey];
  }


  removeNote(id: string) {
    this.closeNote(id)
  }

  // Section inclusion management
  toggleSectionInclusion(noteId: string, sectionKey: string, include: boolean) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      if (!note.includedSections) {
        note.includedSections = new Set()
      }
      if (include) {
        note.includedSections.add(sectionKey)
      } else {
        note.includedSections.delete(sectionKey)
      }
    }
  }

  setSectionInclusion(noteId: string, sectionKey: string, include: boolean) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      if (!note.includedSections) {
        note.includedSections = new Set()
      }
      if (include) {
        note.includedSections.add(sectionKey)
      } else {
        note.includedSections.delete(sectionKey)
      }
    }
  }

  getIncludedSections(noteId: string): Set<string> {
    const note = this.notes.find(n => n.id === noteId)
    if (!note) return new Set()

    // If includedSections is not set or empty, initialize it with all sections
    if (!note.includedSections || note.includedSections.size === 0) {
      const template = this.getTemplateByKey(note.templateKey)
      if (template && template.sections && template.sections.length > 0) {
        note.includedSections = new Set(template.sections.map((s: TemplateSection) => s.key || s.name || `section-${s.key || s.name || 'content'}`))
      } else {
        note.includedSections = new Set()
      }
    }

    return note.includedSections
  }

  // Regenerate mode management
  setRegenerateMode(noteId: string, mode: 'append' | 'overwrite' | 'new-revision') {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      note.regenerateMode = mode
    }
  }

  getRegenerateMode(noteId: string): 'append' | 'overwrite' | 'new-revision' {
    const note = this.notes.find(n => n.id === noteId)
    return note?.regenerateMode || 'overwrite'  // Default to overwrite - version tabs handle history
  }

  /**
   * Append an instruction line to all included sections for the next generation pass.
   * If a section already has an override, append the new line if not present.
   */
  appendInstructionToIncludedSections(noteId: string, instructionLine: string) {
    const note = this.notes.find(n => n.id === noteId)
    if (!note) return

    let included = this.getIncludedSections(noteId)
    if (!note.sectionInstructionOverrides) note.sectionInstructionOverrides = {}

    // If template has no explicit sections, apply to default 'content'
    if (!included || included.size === 0) {
      included = new Set<string>(['content'])
    }

    for (const sectionKey of included) {
      const existing = note.sectionInstructionOverrides[sectionKey] || ''
      if (existing.includes(instructionLine)) continue
      const next = existing ? `${existing}\n\n${instructionLine}` : instructionLine
      note.sectionInstructionOverrides[sectionKey] = next
    }
  }

  // Clone note for "new revision" mode
  cloneNoteForRevision(noteId: string): Note | null {
    const originalNote = this.notes.find(n => n.id === noteId)
    if (!originalNote) return null

    const clonedId = Math.random().toString(36).slice(2)
    const clonedNote: Note = {
      ...originalNote,
      id: clonedId,
      title: `${originalNote.title} (Revision)`,
      draft: originalNote.draft,
      jobPhase: 'idle',
      validation: undefined,
      includedSections: originalNote.includedSections ? new Set(originalNote.includedSections) : new Set()
    }

    this.notes.push(clonedNote)
    this.activeNoteId = clonedId
    return clonedNote
  }

  updateNote(
    id: string,
    updates: Partial<Note> & { withMigration?: boolean } = {}
  ) {
    const note = this.notes.find(n => n.id === id)
    if (!note) return

    const { withMigration = false, ...rest } = updates

    // Only migrate when explicitly requested
    if (rest.templateKey && rest.templateKey !== note.templateKey) {
      if (!licenseStore.canUseTemplate(rest.templateKey)) {
        return;
      }
      if (withMigration) {
        this.handleTemplateSwitch(note, rest.templateKey)
        // templateKey is applied inside handleTemplateSwitch on success
        delete (rest as any).templateKey
      } else {
        // Safe: switch the template key, keep the user's draft as-is
        note.templateKey = rest.templateKey
        delete (rest as any).templateKey
      }
    }

    Object.assign(note, rest)
  }

  /**
   * Build new draft content from mapped content
   */
  private buildNewDraftContent(mappedContent: { [sectionName: string]: string }, template: any): string {
    if (!template.sections || template.sections.length === 0) {
      // For templates without sections, return content directly
      return mappedContent['content'] || '';
    }

    const sections: string[] = [];

    for (const section of template.sections) {
      const content = mappedContent[section.name];
      if (content && content.length > 0) {
        sections.push(`${section.name}\n${content}`);
      }
    }

    // If no sections have actual content, make sure we return something meaningful
    const result = sections.join('\n\n');
    return result || '';
  }

  /**
   * Safe template change without content migration
   */
  setTemplateOnly(id: string, templateKey: string, title?: string) {
    const note = this.notes.find(n => n.id === id)
    if (!note) return
    if (!licenseStore.canUseTemplate(templateKey)) return
    note.templateKey = templateKey
    if (title) note.title = title
  }

  private getFallbackTemplateKey(): string {
    const allowed = templateStore.templates.find((t) => !t.meta?.deprecated && licenseStore.canUseTemplate(t.key));
    if (allowed?.key) return allowed.key;
    return 'Simple Note';
  }

  /**
   * Update session attachments to work with new template
   */
  private updateSessionAttachmentsForNewTemplate(oldTemplateKey: string, newTemplateKey: string) {
    // Get all session attachments
    const allSessionAttachments = sessionAttachmentsStore.attachments

    for (const attachment of allSessionAttachments) {
      // If attachment was specifically bound to old template, update it to new template
      if (Array.isArray(attachment.useWith) && attachment.useWith.includes(oldTemplateKey)) {
        // Remove old template and add new template
        const updatedUseWith = attachment.useWith
          .filter(templateKey => templateKey !== oldTemplateKey)
          .concat(newTemplateKey)

        // Remove duplicates
        const uniqueUseWith = [...new Set(updatedUseWith)]

        sessionAttachmentsStore.updateAttachmentUseWith(attachment.id, uniqueUseWith)
      }
      // If attachment was set to "All Templates", it already works with all templates, so no change needed
      // If attachment was set to specific templates that don't include the old template, leave it as is
    }

    // Additionally: if an attachment is section-scoped and its section doesn't exist in the new template,
    // automatically re-scope it to the entire note.
    try {
      const newTemplate = templateStore.getTemplateByKey(newTemplateKey);
      const allowedKeys = new Set<string>((newTemplate?.sections || []).map((s: any) => String(s.key || s.name)));
      const allowedNames = new Set<string>((newTemplate?.sections || []).map((s: any) => String(s.name || s.title || s.key)));

      for (const att of allSessionAttachments) {
        if (att.scope === 'section') {
          const sec = String(att.sectionName || (att as any).useWithSectionKey || '');
          const has = sec && (allowedKeys.has(sec) || allowedNames.has(sec));
          if (!has) {
            sessionAttachmentsStore.updateAttachmentScope(att.id, 'note');
            sessionAttachmentsStore.updateAttachmentSectionName(att.id, '');
            sessionAttachmentsStore.updateAttachmentSectionKey(att.id, undefined);
            (att as any).reassigned = true;
          }
        }
      }
    } catch { }
  }

  /**
   * Handle template switching with content preservation
   */
  private handleTemplateSwitch(note: Note, newTemplateKey: string) {
    // Get old and new templates
    const oldTemplate = this.getTemplateByKey(note.templateKey)
    const newTemplate = this.getTemplateByKey(newTemplateKey)

    if (!oldTemplate || !newTemplate) {
      console.error('Template not found for switching')
      return
    }

    // Never interrupt an in-flight generation because of a template switch.
    // Mid-generation template changes should apply to future generations only.
    const isGenerating = ['queued', 'retrieving', 'assembling', 'writing', 'validating'].includes(note.jobPhase)
    if (isGenerating) {
      note.templateKey = newTemplateKey
      if (newTemplate.sections && newTemplate.sections.length > 0) {
        note.includedSections = new Set(
          newTemplate.sections.map((s: TemplateSection) => s.key || s.name || `section-${s.key || s.name || 'content'}`)
        )
      } else {
        note.includedSections = new Set()
      }
      this.updateSessionAttachmentsForNewTemplate(oldTemplate.key, newTemplate.key)
      return
    }

    // Use TemplateSwitchingService to handle the switch (it applies changes directly to the note)
    const result = TemplateSwitchingService.switchTemplate(note, newTemplate, oldTemplate)

    if (result.success) {
      // Update note with new template key
      note.templateKey = newTemplateKey

      // Update included sections for the new template (all sections included by default)
      if (newTemplate.sections && newTemplate.sections.length > 0) {
        note.includedSections = new Set(newTemplate.sections.map((s: TemplateSection) => s.key || s.name || `section-${s.key || s.name || 'content'}`))
      } else {
        note.includedSections = new Set()
      }

      // Update session attachments to work with new template
      this.updateSessionAttachmentsForNewTemplate(oldTemplate.key, newTemplate.key)

      // Reset job phase and validation
      note.jobPhase = 'idle'
      note.validation = undefined

      // Show undo toast (this will be handled by the UI)
      this.showUndoTemplateSwitchToast(note.id)

    } else {
      console.error('Template switching failed:', result.error)
    }
  }

  /**
   * Get template by key (delegates to templateStore). If not found, synthesize a minimal template
   * so switching works for any template key, including unregistered seeds.
   */
  private getTemplateByKey(templateKey: string): Template {
    const fromStore = templateStore.getTemplateByKey(templateKey) as Template | undefined;
    if (fromStore) return fromStore;

    // Synthesize a minimal template with a single "Content" section
    return {
      id: `synthetic-${templateKey.toLowerCase().replace(/\s+/g, '-')}`,
      key: templateKey,
      name: templateKey,
      category: 'Misc',
      isCustom: false,
      sections: [
        { key: 'Content', title: 'Content', name: 'Content', required: true }
      ]
    } as Template;
  }

  /**
   * Show undo template switch toast
   */
  private showUndoTemplateSwitchToast(noteId: string) {
    // This will be handled by the UI layer
    // For now, we'll just log it
    console.log(`Template switch completed for note ${noteId}. Show undo toast.`)
  }

  // Per-note phrasebook enable toggle
  setPhrasebookEnabled(noteId: string, enabled: boolean) {
    const note = this.notes.find(n => n.id === noteId);
    if (note) note.phrasebookEnabled = enabled;
  }
  getPhrasebookEnabled(noteId: string): boolean {
    const note = this.notes.find(n => n.id === noteId);
    return note?.phrasebookEnabled !== false; // default true
  }

  /**
   * RS-2 — One-time migration (safe, silent)
   * Strip legacy attachment references that should not persist across sessions.
   */
  private migrateLegacyOnOpen(note: Note) {
    try {
      const anyNote = note as any;
      const flagKey = '__legacyRagMigrated';
      if (anyNote[flagKey]) return;

      scrubNoteAttachmentReferences(note);

      const template = this.getTemplateByKey(note.templateKey);
      if (!note.sections) note.sections = [];

      const secIndex = new Map<string, { key: string; include?: boolean; pinnedSourceIds?: string[] }>();
      for (const s of note.sections) secIndex.set(s.key, { ...s, pinnedSourceIds: [] });

      const included = (note as any).includedSections instanceof Set ? (note as any).includedSections as Set<string> : undefined;

      for (const sec of template.sections) {
        const key = (sec as any).key || (sec as any).name || 'content';
        const entry: { key: string; include?: boolean; pinnedSourceIds?: string[] } = secIndex.get(key) || { key, pinnedSourceIds: [] };
        if (included) entry.include = included.has(key);

        const legacyInstr = (sec as any).instruction as string | undefined;
        if (legacyInstr && /\b(tone|voice|style)\b/i.test(legacyInstr)) {
          const text = legacyInstr.trim();
          if (text) {
            const divider = note.styleCustomText ? '\n\n—\n' : '';
            note.styleCustomText = (note.styleCustomText || '') + divider + text.slice(0, 1200);
          }
        }

        secIndex.set(key, entry);
      }

      note.sections = template.sections
        .map((s: any) => secIndex.get((s as any).key || (s as any).name || 'content'))
        .filter(Boolean) as { key: string; include?: boolean; pinnedSourceIds?: string[] }[];
      note.sessionRagSources = [];
      note.attachments = [];

      anyNote[flagKey] = true;
      console.debug('Sanitized legacy attachment refs on note open', { noteId: note.id, templateKey: note.templateKey });
    } catch (e) {
      console.warn('Legacy migration skipped', e);
    }
  }

  // Close note
  closeNote(id: string) {
    const note = this.notes.find(n => n.id === id)
    if (note) scrubNoteAttachmentReferences(note)
    this.notes = this.notes.filter(n => n.id !== id)
    if (this.activeNoteId === id) {
      this.activeNoteId = this.notes.length ? this.notes[0].id : null
    }
  }

  /** Clear all notes from memory. Used on app exit for HIPAA/data safety. */
  clearAllForExit(): void {
    this.notes.forEach(note => {
      scrubNoteAttachmentReferences(note);
    });
    this.notes = []
    this.activeNoteId = null
  }

  // Set active note
  setActiveNote(id: string) {
    this.activeNoteId = id
    const note = this.notes.find(n => n.id === id)
    if (note) this.migrateLegacyOnOpen(note)
  }

  // Get active note
  get activeNote() {
    return this.notes.find(n => n.id === this.activeNoteId) || null
  }

  // Check if note should show Generate or Regenerate button
  shouldShowGenerate(noteId: string): boolean {
    const note = this.notes.find(n => n.id === noteId)
    return note ? !note.hasGeneratedContent : true
  }

  // Generate new content (overwrites existing draft)
  async generate(noteId: string, options?: any) {
    const note = this.notes.find(n => n.id === noteId)
    if (!note) return

    try {
      // Start generation process
      note.jobPhase = 'queued'

      // Simulate phase transitions
      await this.simulatePhaseTransitions(noteId)

      // Generate content (this would be replaced with actual API call)
      const generatedContent = await this.generateContent(note)

      // Set the draft (overwrites existing)
      note.draft = generatedContent
      note.hasGeneratedContent = true

      // Move to validation phase
      note.jobPhase = 'validating'

      // Call validation API
      const validation = await this.validateContent(note)
      note.validation = validation

      // Mark as done
      note.jobPhase = 'done'

    } catch (error) {
      console.error('Generation failed:', error)
      note.jobPhase = 'idle'
      // TODO: Show error message to user
    }
  }

  // Regenerate content (respects appendMode)
  async regenerate(noteId: string, options?: any) {
    const note = this.notes.find(n => n.id === noteId)
    if (!note) return

    try {
      // Start regeneration process
      note.jobPhase = 'queued'

      // Simulate phase transitions
      await this.simulatePhaseTransitions(noteId)

      // Generate new content
      const newContent = await this.generateContent(note)

      // Handle append mode
      if (note.appendMode && note.draft) {
        // Append new content to existing draft
        note.draft = note.draft + '\n\n' + newContent
      } else {
        // Replace existing draft
        note.draft = newContent
      }

      // Move to validation phase
      note.jobPhase = 'validating'

      // Call validation API
      const validation = await this.validateContent(note)
      note.validation = validation

      // Mark as done
      note.jobPhase = 'done'

    } catch (error) {
      console.error('Regeneration failed:', error)
      note.jobPhase = 'idle'
      // TODO: Show error message to user
    }
  }

  // Simulate phase transitions for demo purposes
  private async simulatePhaseTransitions(noteId: string) {
    const phases: JobPhase[] = ['retrieving', 'assembling', 'writing']

    for (const phase of phases) {
      this.updateJobPhase(noteId, phase)
      // Simulate processing time
      await new Promise(resolve => setTimeout(resolve, 800))
    }
  }

  // Generate content (placeholder for actual API integration)
  private async generateContent(note: Note): Promise<string> {
    // This would be replaced with actual content generation API call
    const template = note.templateKey
    const style = note.styleCardName || 'Neutral Professional'

    // Simulate API delay
    await new Promise(resolve => setTimeout(resolve, 500))

    // Generate sample content based on template
    let content = ''

    switch (template) {
      case 'SOAP Note':
        content = `Subjective:
Patient presents with [chief complaint]. History includes [relevant details].

Objective:
Appearance/behavior/engagement: [observations]
Mental Status Examination (MSE): [findings]

Assessment:
Primary diagnosis: [diagnosis]
Differential diagnoses: [alternatives]

Plan:
1. [treatment plan]
2. [follow-up instructions]
3. [medications if applicable]`
        break

      case 'Free Text':
        content = `Clinical Note - ${new Date().toLocaleDateString()}

Patient Information:
[Patient details and presentation]

Clinical Assessment:
[Clinical findings and impressions]

Treatment Plan:
[Recommended interventions and follow-up]

Notes:
[Additional observations and recommendations]`
        break

      default:
        content = `Template: ${template}
Style: ${style}

[Generated content would appear here based on the selected template and style preferences.]`
    }

    return content
  }

  // Validate content via ValidationService
  private async validateContent(note: Note): Promise<ValidationResult> {
    try {
      // Get measures data from attachments if available
      let measuresResult: MeasuresResult | null = null;

      if (note.attachments && note.attachments.length > 0) {
        // Get measures from the first attachment that has measures
        // In the future, this could aggregate measures from multiple attachments
        for (const attachment of note.attachments) {
          const attachmentData = sessionAttachmentsStore.getAttachmentById(attachment.id);
          if (attachmentData?.measures) {
            measuresResult = attachmentData.measures;
            break;
          }
        }
      }

      return await ValidationService.validateContent(
        note.draft,
        note.templateKey,
        note.styleCardName,
        measuresResult
      );
    } catch (error) {
      console.error('Validation failed:', error);

      // Return mock validation result for demo purposes
      return this.getMockValidationResult(note);
    }
  }

  // Mock validation result for demo purposes
  private getMockValidationResult(note: Note): ValidationResult {
    const hasContent = note.draft && note.draft.trim().length > 0;
    const isSOAP = note.templateKey === 'SOAP Note';

    if (!hasContent) {
      return {
        status: 'issues',
        sectionMatches: [],
        qualityChecks: [
          {
            id: 'content',
            label: 'Content Present',
            pass: false,
            note: 'No content generated',
            critical: true
          }
        ]
      };
    }

    if (isSOAP) {
      const sections = ['Subjective', 'Objective', 'Assessment', 'Plan'];
      const sectionMatches = sections.map(section => {
        const hasSection = note.draft.includes(section);
        const sectionContent = this.extractSectionContent(note.draft, section);

        return {
          section,
          ok: hasSection && sectionContent.length >= 20,
          missing: hasSection ? undefined : [section],
          notes: hasSection && sectionContent.length < 20
            ? `Section too short (${sectionContent.length} chars, need 20+)`
            : undefined
        };
      });

      const allSectionsPresent = sectionMatches.every(match => match.ok);
      const hasPlaceholders = /\{\{.*?\}\}|<placeholder>|\[.*?\]/.test(note.draft);

      // Check for measures if template requires them
      let measuresValidation = undefined;
      const template = templateStore.getTemplateByKey(note.templateKey);
      if (template?.needsMeasures) {
        // Check if note has attachments with measures
        let hasMeasures = false;
        if (note.attachments && note.attachments.length > 0) {
          for (const attachment of note.attachments) {
            const attachmentData = sessionAttachmentsStore.getAttachmentById(attachment.id);
            if (attachmentData?.measures?.rows?.length) {
              hasMeasures = true;
              break;
            }
          }
        }

        measuresValidation = {
          requiredSubscales: [],
          hasMeasures,
          presentSubscales: hasMeasures ? ['Mock Subscale'] : [],
          missingSubscales: hasMeasures ? [] : ['Required subscale missing']
        };
      }

      // Adjust status based on measures validation
      let finalStatus: 'ready' | 'warnings' | 'issues' = hasPlaceholders ? 'issues' : (allSectionsPresent ? 'ready' : 'warnings');
      if (measuresValidation && !measuresValidation.hasMeasures) {
        finalStatus = 'issues'; // Missing required measures is a critical issue
      }

      return {
        status: finalStatus,
        sectionMatches,
        qualityChecks: [
          {
            id: 'sections',
            label: 'Required Sections',
            pass: allSectionsPresent,
            note: allSectionsPresent ? 'All sections present' : 'Missing required sections'
          },
          {
            id: 'placeholders',
            label: 'No Placeholders Present',
            pass: !hasPlaceholders,
            note: hasPlaceholders ? 'Document contains placeholder text' : 'All content is final',
            critical: true
          },
          {
            id: 'length',
            label: 'Content Length',
            pass: note.draft.length > 100,
            note: `Content length: ${note.draft.length} characters`
          },
          {
            id: 'formatting',
            label: 'Formatting Quality',
            pass: true,
            note: 'Proper formatting applied'
          }
        ],
        measuresValidation
      };
    }

    // Check for measures if template requires them
    let measuresValidation = undefined;
    const template = templateStore.getTemplateByKey(note.templateKey);
    if (template?.needsMeasures) {
      // Check if note has attachments with measures
      let hasMeasures = false;
      if (note.attachments && note.attachments.length > 0) {
        for (const attachment of note.attachments) {
          const attachmentData = sessionAttachmentsStore.getAttachmentById(attachment.id);
          if (attachmentData?.measures?.rows?.length) {
            hasMeasures = true;
            break;
          }
        }
      }

      measuresValidation = {
        requiredSubscales: [],
        hasMeasures,
        presentSubscales: hasMeasures ? ['Mock Subscale'] : [],
        missingSubscales: hasMeasures ? [] : ['Required subscale missing']
      };
    }

    // Adjust status based on measures validation
    let finalStatus: 'ready' | 'warnings' | 'issues' = 'ready';
    if (measuresValidation && !measuresValidation.hasMeasures) {
      finalStatus = 'issues'; // Missing required measures is a critical issue
    }

    return {
      status: finalStatus,
      sectionMatches: [],
      qualityChecks: [
        {
          id: 'content',
          label: 'Content Present',
          pass: true,
          note: 'Content generated successfully'
        },
        {
          id: 'length',
          label: 'Content Length',
          pass: note.draft.length > 50,
          note: `Content length: ${note.draft.length} characters`
        },
        {
          id: 'formatting',
          label: 'Formatting Quality',
          pass: true,
          note: 'Proper formatting applied'
        }
      ],
      measuresValidation
    };
  }

  // Helper method to extract section content
  private extractSectionContent(draft: string, sectionName: string): string {
    const sectionPattern = new RegExp(
      `^\\s*${sectionName}\\s*:?\\s*\\n([\\s\\S]*?)(?=\\n\\s*[A-Z][a-zA-Z\\s]*:?\\s*$|$)`,
      'mi'
    );

    const match = draft.match(sectionPattern);
    return match ? match[1].trim() : '';
  }

  setAppendMode(noteId: string, appendMode: boolean) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      note.appendMode = appendMode
    }
  }

  setStyleCard(noteId: string, styleCardName: string) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      note.styleCardName = styleCardName
    }
  }

  setStyleCardOverride(noteId: string, styleCardId: string | null | undefined, styleCardName?: string) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      note.styleCardId = styleCardId || undefined
      note.styleCardName = styleCardId ? (styleCardName || '') : undefined
    }
  }

  setDraft(noteId: string, draft: string, isGenerated: boolean = false) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      // Debug logging (disabled - too verbose)
      // console.log('[NotesStore] setDraft:', { noteId, draftLength: draft.length, draftPreview: draft.substring(0, 100) + '...', isGenerated });
      note.draft = draft
      if (isGenerated) {
        note.hasGeneratedContent = true
      }
    }
  }

  // Update job phase
  updateJobPhase(noteId: string, phase: JobPhase) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      if (NOTES_STORE_DEBUG) {
        console.log('[NotesStore] updateJobPhase:', { noteId, oldPhase: note.jobPhase, newPhase: phase });
      }
      const now = Date.now();

      // Starting a new job: clear timing + errors.
      if (phase === 'queued') {
        note.jobStartedAt = undefined;
        note.jobCompletedAt = undefined;
        note.errorMessage = undefined;
      }

      // Mark job start when we actually begin writing/model execution.
      if (phase === 'writing' && !note.jobStartedAt) {
        note.jobStartedAt = now;
      }

      // Mark job completion for ETA/throughput stats.
      if ((phase === 'done' || phase === 'error' || phase === 'idle') && note.jobStartedAt) {
        note.jobCompletedAt = now;
      }

      // Clear stale error message once we leave the error state.
      if (phase !== 'error') {
        note.errorMessage = undefined;
      }
      note.jobPhase = phase
    }
  }

  // Set error state with message
  setError(noteId: string, errorMessage: string) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      if (NOTES_STORE_DEBUG) {
        console.log('[NotesStore] setError:', { noteId, oldPhase: note.jobPhase, errorMessage });
      }
      note.jobPhase = 'error'
      note.errorMessage = errorMessage
    }
  }

  // Update validation result
  updateValidation(noteId: string, validation: ValidationResult) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      note.validation = validation
    }
  }

  // Get notes by template
  getNotesByTemplate(templateKey: string) {
    return this.notes.filter(n => n.templateKey === templateKey)
  }

  // Get notes by job phase
  getNotesByPhase(phase: JobPhase) {
    return this.notes.filter(n => n.jobPhase === phase)
  }

  // Reset note to idle state
  resetNote(noteId: string) {
    const note = this.notes.find(n => n.id === noteId)
    if (note) {
      note.jobPhase = 'idle'
      note.validation = undefined
    }
  }
}

export const notesStore = new NotesStore()

// Hook for React components
export const useNotesStore = () => notesStore




