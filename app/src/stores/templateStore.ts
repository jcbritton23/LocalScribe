// app/src/stores/templateStore.ts
import { makeAutoObservable, reaction } from "mobx"
import { TemplateSpec, TemplateSection, LegacyTemplate, LegacyTemplateSection } from "../templates/types"
import { STARTER_TEMPLATES } from "../templates/seeds"
import { loadTemplatesPersistence, saveTemplatesPersistence, type TemplateOverride } from "../services/templatesService"
import { licenseStore } from "./licenseStore"

// Extended Template interface with new fields
export interface Template extends TemplateSpec {
  id: string;
  needsMeasures?: boolean;
  isCustom?: boolean;
}

// Re-export TemplateSection for backward compatibility
export type { TemplateSection, TemplateSpec, LegacyTemplate, LegacyTemplateSection } from "../templates/types"

class TemplateStore {
  templates: Template[] = [
    {
      id: 'free-text',
      key: 'Free Text',
      name: 'Free Text',
      category: 'Notes',
      sections: [],
      isCustom: false
    },
    {
      id: 'soap-note',
      key: 'SOAP Note',
      name: 'SOAP Note',
      category: 'Notes',
      sections: [
        { key: 'Subjective', title: 'Subjective', name: 'Subjective', required: true },
        { key: 'Objective', title: 'Objective', name: 'Objective', required: true },
        { key: 'Assessment', title: 'Assessment', name: 'Assessment', required: true },
        { key: 'Plan', title: 'Plan', name: 'Plan', required: true }
      ],
      isCustom: false
    },
    {
      id: 'consultation-report',
      key: 'Consultation Report',
      name: 'Consultation Report',
      category: 'Reports',
      sections: [
        { key: 'Reason for Consultation', title: 'Reason for Consultation', name: 'Reason for Consultation', required: true },
        { key: 'History', title: 'History', name: 'History', required: true },
        { key: 'Examination', title: 'Examination', name: 'Examination', required: true },
        { key: 'Impression', title: 'Impression', name: 'Impression', required: true },
        { key: 'Recommendations', title: 'Recommendations', name: 'Recommendations', required: true }
      ],
      isCustom: false
    },
    {
      id: 'discharge-summary',
      key: 'Discharge Summary',
      name: 'Discharge Summary',
      category: 'Reports',
      sections: [
        { key: 'Reason for Discharge', title: 'Reason for Discharge', name: 'Reason for Discharge', required: true, instruction: 'Document why care is ending in private practice (goals met, transfer, client choice, non-attendance, relocation, or other documented reason).' },
        { key: 'Presenting Concerns and Diagnosis', title: 'Presenting Concerns and Diagnosis', name: 'Presenting Concerns and Diagnosis', required: true, instruction: 'Summarize initial presenting concerns and diagnosis history relevant to this treatment episode.' },
        { key: 'Course of Treatment', title: 'Course of Treatment', name: 'Course of Treatment', required: true, instruction: 'Summarize treatment duration/frequency, interventions used, and response to treatment.' },
        { key: 'Goals and Outcomes (Met/Partially Met/Not Met)', title: 'Goals and Outcomes (Met/Partially Met/Not Met)', name: 'Goals and Outcomes (Met/Partially Met/Not Met)', required: true, instruction: 'List each treatment goal and indicate whether it was Met, Partially Met, or Not Met with brief supporting evidence.' },
        { key: 'Condition at Discharge and Risk/Protective Factors', title: 'Condition at Discharge and Risk/Protective Factors', name: 'Condition at Discharge and Risk/Protective Factors', required: true, instruction: 'Describe current status at discharge and any documented risk/protective factors; do not infer missing negatives.' },
        { key: 'Aftercare Plan and Referrals', title: 'Aftercare Plan and Referrals', name: 'Aftercare Plan and Referrals', required: true, instruction: 'Provide continued-care recommendations, referrals, follow-up planning, and safety resources if documented.' }
      ],
      isCustom: false
    },
    {
      id: 'referral-letter',
      key: 'Referral Letter',
      name: 'Referral Letter',
      category: 'Letters',
      sections: [
        { key: 'Patient Information', title: 'Patient Information', name: 'Patient Information', required: true },
        { key: 'Reason for Referral', title: 'Reason for Referral', name: 'Reason for Referral', required: true },
        { key: 'Clinical Summary', title: 'Clinical Summary', name: 'Clinical Summary', required: true },
        { key: 'Request', title: 'Request', name: 'Request', required: true }
      ],
      isCustom: false
    },
    {
      id: 'correspondence',
      key: 'Correspondence',
      name: 'General Correspondence',
      category: 'Letters',
      sections: [
        { key: 'Subject', title: 'Subject', name: 'Subject', required: true },
        { key: 'Body', title: 'Body', name: 'Body', required: true },
        { key: 'Closing', title: 'Closing', name: 'Closing', required: true }
      ],
      isCustom: false
    }
  ]

  private customTemplates: TemplateSpec[] = []
  private overridesBySeedKey: Record<string, TemplateOverride> = {}
  private deletedTemplateKeys = new Set<string>()
  private baseTemplates: Template[] = []
  private persistQueue: Promise<void> = Promise.resolve()
  isLoaded: boolean = false

  private getEntitlementTierSafe(): string | null {
    // Avoid module-init crashes during circular import startup:
    // licenseStore -> internetAccessGuard -> notesStore -> templateStore -> licenseStore.
    try {
      return licenseStore?.entitlementTier ?? null
    } catch {
      return null
    }
  }

  // Product rule (beta): no template should hard-require measures.
  // Keep legacy field support for backward compatibility, but strip it from runtime templates.
  private removeTemplateMeasuresRequirements() {
    this.templates = this.templates.map((template) => {
      if (!(template as any).needsMeasures) return template;
      const cloned: any = {
        ...template,
        sections: (template.sections || []).map((s) => ({ ...s })),
        meta: template.meta ? { ...template.meta } : template.meta,
        defaults: template.defaults ? { ...template.defaults } : template.defaults,
      };
      delete cloned.needsMeasures;
      return cloned as Template;
    });

    this.customTemplates = this.customTemplates.map((spec) => {
      if (!(spec as any).needsMeasures) return spec;
      const cloned: any = {
        ...spec,
        sections: (spec.sections || []).map((s) => ({ ...s })),
        meta: spec.meta ? { ...spec.meta } : spec.meta,
        defaults: spec.defaults ? { ...spec.defaults } : spec.defaults,
      };
      delete cloned.needsMeasures;
      return cloned as TemplateSpec;
    });
  }

  constructor() {
    makeAutoObservable(this)
    // Mark Free Text as deprecated (will be replaced by Simple Note)
    this.deprecateFreeText()
    // Merge starter templates
    this.mergeStarterTemplates()
    // Backfill instruction text and fix known descriptions
    this.ensureStandardInstructions()
    // Beta policy: measures remain optional context, never a hard template requirement.
    this.removeTemplateMeasuresRequirements()
    // Capture a clean baseline (seed/default only) for Pro mode.
    this.baseTemplates = this.cloneTemplates(this.templates)
    // Load persisted custom templates + overrides (appData/templates.json)
    this.initializeAsync()
    reaction(
      () => this.getEntitlementTierSafe(),
      () => {
        if (!this.getEntitlementTierSafe()) return
        this.refreshTemplatesForEntitlement()
      }
    )
  }

  private async initializeAsync(): Promise<void> {
    try {
      const persisted = await loadTemplatesPersistence()
      this.customTemplates = persisted.customTemplates
      this.overridesBySeedKey = persisted.overrides
      this.deletedTemplateKeys = new Set(persisted.deletedTemplateKeys || [])
      this.removeTemplateMeasuresRequirements()
      this.refreshTemplatesForEntitlement()
    } finally {
      this.isLoaded = true
    }
  }

  private templatesUnlocked(): boolean {
    const entitlementTier = this.getEntitlementTierSafe()
    if (!entitlementTier) return true
    return entitlementTier === 'trial' || entitlementTier === 'studio'
  }

  private cloneTemplates(source: Template[]): Template[] {
    return source.map((t) => ({
      ...t,
      sections: (t.sections || []).map((s) => ({ ...s })),
      meta: t.meta ? { ...t.meta } : t.meta,
      defaults: t.defaults ? { ...t.defaults } : t.defaults,
    }))
  }

  private refreshTemplatesForEntitlement() {
    if (this.templatesUnlocked()) {
      this.rebuildFromSeedsAndPersistence()
      return
    }
    // Pro mode: always use clean built-in templates only.
    this.templates = this.cloneTemplates(this.baseTemplates)
    this.ensureStandardInstructions()
  }

  private async persistAsync(): Promise<void> {
    this.persistQueue = this.persistQueue
      .catch(() => undefined)
      .then(() => saveTemplatesPersistence({
        customTemplates: this.customTemplates,
        overrides: this.overridesBySeedKey,
        deletedTemplateKeys: Array.from(this.deletedTemplateKeys),
      }))
    await this.persistQueue
  }

  async flushPersistenceQueue(): Promise<void> {
    try {
      await this.persistQueue
    } catch {
      // Best effort: quit flow should not be blocked by persistence failures.
    }
  }

  private getSeedByKey(seedKey: string): TemplateSpec | undefined {
    return STARTER_TEMPLATES.find(t => t.key === seedKey)
  }

  isSeededTemplate(templateKey: string): boolean {
    return !!this.getSeedByKey(templateKey)
  }

  revertTemplateToSeed(templateKey: string) {
    this.deletedTemplateKeys.delete(templateKey)
    delete this.overridesBySeedKey[templateKey]
    this.rebuildFromSeedsAndPersistence()
    void this.persistAsync()
  }

  private applyOverride(seed: TemplateSpec, override?: TemplateOverride): TemplateSpec {
    if (!override) return seed

    const seedSections = seed.sections || []
    const seedByKey = new Map(seedSections.map(s => [s.key, s]))

    const removed = new Set((override.removedSectionKeys || []).filter(Boolean))

    const patchedSeedSections: TemplateSection[] = seedSections
      .filter(s => !removed.has(s.key))
      .map(s => {
        const patch = override.sections?.[s.key]
        const merged: TemplateSection = {
          ...s,
          ...(patch || {}),
          level: (patch?.level as any) || (s as any).level || 1,
          parentKey:
            patch && Object.prototype.hasOwnProperty.call(patch, 'parentKey')
              ? ((patch as any).parentKey === null ? undefined : (patch as any).parentKey)
              : (s as any).parentKey,
        }
        merged.name = merged.title
        merged.required = merged.required !== false
        return merged
      })

    const addedSections: TemplateSection[] = []
    if (override.addedSections) {
      for (const s of Object.values(override.addedSections)) {
        if (!s?.key) continue
        if (seedByKey.has(s.key)) continue
        if (removed.has(s.key)) continue
        addedSections.push({
          ...s,
          level: (s as any).level || 1,
          name: s.title,
          required: true,
        })
      }
    }

    const allByKey = new Map<string, TemplateSection>()
    patchedSeedSections.forEach(s => allByKey.set(s.key, s))
    addedSections.forEach(s => allByKey.set(s.key, s))

    const order = (override.sectionOrder || []).filter(Boolean)
    let ordered: TemplateSection[]
    if (order.length > 0) {
      const used = new Set<string>()
      ordered = order
        .map(k => {
          const sec = allByKey.get(k)
          if (!sec) return null
          used.add(k)
          return sec
        })
        .filter(Boolean) as TemplateSection[]

      // Append any remaining seed sections (including new ones added in seeds later)
      for (const s of patchedSeedSections) {
        if (!used.has(s.key)) ordered.push(s), used.add(s.key)
      }
      // Append any remaining added sections
      for (const s of addedSections) {
        if (!used.has(s.key)) ordered.push(s), used.add(s.key)
      }
    } else {
      ordered = [...patchedSeedSections, ...addedSections]
    }

    return {
      ...seed,
      name: override.name ?? seed.name,
      category: override.category ?? seed.category,
      thinkingEnabled: override.thinkingEnabled ?? seed.thinkingEnabled,
      pairedWritingStyleId: Object.prototype.hasOwnProperty.call(override, 'pairedWritingStyleId')
        ? (override.pairedWritingStyleId || undefined)
        : seed.pairedWritingStyleId,
      sections: ordered,
    }
  }

  private rebuildFromSeedsAndPersistence() {
    // Start from clean built-in baseline, then apply persisted Studio/Trial customization.
    this.templates = this.cloneTemplates(
      this.baseTemplates.filter((template) => !this.deletedTemplateKeys.has(template.key))
    )

    // Apply overrides to seeded templates
    for (const seed of STARTER_TEMPLATES) {
      const ov = this.overridesBySeedKey[seed.key]
      if (!ov) continue

      const base = this.getTemplateByKey(seed.key)
      if (!base) continue

      const effective = this.applyOverride(seed, ov)
      const idx = this.templates.findIndex(t => t.key === seed.key)
      if (idx !== -1) {
        this.templates[idx] = {
          ...base,
          ...effective,
          sections: (effective.sections || []).map(s => ({
            ...s,
            key: s.key,
            title: s.title || s.name || s.key,
            name: s.title || s.name || s.key,
            required: true,
            level: (s as any).level || 1,
            parentKey: (s as any).parentKey,
          }))
        }
      }
    }

    // Add persisted custom templates (non-seeded)
    const existingKeys = new Set(this.templates.map(t => t.key))
    for (const spec of this.customTemplates) {
      if (!spec?.key || existingKeys.has(spec.key)) continue
      const template: Template = {
        id: spec.id || `custom-${spec.key}`,
        isCustom: true,
        ...spec,
        category: spec.category || 'Misc',
        thinkingEnabled: spec.thinkingEnabled,
        pairedWritingStyleId: spec.pairedWritingStyleId,
        sections: (spec.sections || []).map(s => ({
          ...s,
          name: s.title,
          required: true,
          level: (s as any).level || 1,
          parentKey: (s as any).parentKey,
        })),
      }
      this.templates.push(template)
      existingKeys.add(template.key)
    }

    this.removeTemplateMeasuresRequirements()
    this.ensureStandardInstructions()
  }

  getTemplateByKey(key: string): Template | undefined {
    return this.templates.find(t => t.key === key)
  }

  getTemplateById(id: string): Template | undefined {
    return this.templates.find(t => t.id === id)
  }

  private normalizeTemplateIdentity(value: string | undefined): string {
    return String(value || '').trim().replace(/\s+/g, ' ').toLowerCase()
  }

  addTemplate(template: Template) {
    this.templates.push(template)
  }

  addCustomTemplate(template: Omit<Template, 'id' | 'isCustom'>) {
    const customTemplate: Template = {
      ...template,
      id: `custom-${Date.now()}`,
      isCustom: true
    }
    this.templates.push(customTemplate)

    // Persist as a full spec (custom templates are not based on seeds)
    this.customTemplates.push({
      key: customTemplate.key,
      name: customTemplate.name,
      category: customTemplate.category || 'Misc',
      thinkingEnabled: customTemplate.thinkingEnabled,
      pairedWritingStyleId: customTemplate.pairedWritingStyleId,
      sections: (customTemplate.sections || []).map(s => ({
        key: s.key,
        title: s.title,
        level: (s as any).level,
        parentKey: (s as any).parentKey,
        instruction: (s as any).instruction,
        customInstructions: (s as any).customInstructions,
      })),
      version: customTemplate.version,
      meta: customTemplate.meta,
      defaults: customTemplate.defaults,
    })
    void this.persistAsync()

    return customTemplate
  }

  // Mark Free Text as deprecated (replaced by Simple Note)
  deprecateFreeText() {
    const freeTextTemplate = this.templates.find(t => t.key === 'Free Text')
    if (freeTextTemplate) {
      freeTextTemplate.meta = {
        ...freeTextTemplate.meta,
        deprecated: true,
        replacedBy: 'Simple Note'
      }
    }
  }

  // Merge starter templates, replacing hardcoded ones with seeds
  mergeStarterTemplates() {
    STARTER_TEMPLATES.forEach(seed => {
      const existing = this.getTemplateByKey(seed.key)
      if (existing) {
        // Replace existing template with seed data
        const templateIndex = this.templates.findIndex(t => t.key === seed.key)
        if (templateIndex !== -1) {
          this.templates[templateIndex] = {
            ...seed,
            id: existing.id, // Keep existing ID
            isCustom: existing.isCustom, // Keep custom flag
            sections: seed.sections.map(section => ({
              ...section,
              // Legacy compatibility - map title to name
              name: section.title,
              required: true,
              level: (section as any).level || 1,
              parentKey: (section as any).parentKey,
            }))
          }
        }
      } else {
        // Add new template from seed
        const template: Template = {
          ...seed,
          id: `starter-${seed.key.toLowerCase().replace(/\s+/g, '-')}`,
          isCustom: false,
          sections: seed.sections.map(section => ({
            ...section,
            // Legacy compatibility - map title to name
            name: section.title,
            required: true,
            level: (section as any).level || 1,
            parentKey: (section as any).parentKey,
          }))
        }
        this.templates.push(template)
      }
    })

    // ✅ Normalize ALL templates to ensure sections have key and title properties
    this.templates.forEach(template => {
      if (template.sections) {
        template.sections = template.sections.map(section => {
          const sectionKey = section.key || section.title || section.name || `section-${Math.random().toString(36).substr(2, 9)}`;
          const sectionTitle = section.title || section.name || sectionKey;
          return {
            ...section,
            key: sectionKey,  // ✅ guaranteed string fallback
            title: sectionTitle,  // ✅ guaranteed string
            name: section.name || sectionTitle,  // Ensure name is set
            required: section.required !== false, // Default to required if not specified
            level: (section as any).level || 1,
            parentKey: (section as any).parentKey,
          };
        });
      }
    });
  }

  // Add or fix instruction text where missing
  ensureStandardInstructions() {
    this.templates.forEach((t) => {
      if (!t.sections) return;
      t.sections.forEach((s: any) => {
        if (!s.instruction || s.instruction.trim().length === 0) {
          s.instruction = `Generate the ${String(s.title || s.name).toLowerCase()} based on provided facts and context.`;
        }
        // NOTE: Do not overwrite seeded/template-editor instructions.
        // Previously, SOAP Objective was forcibly overridden here, which made updates in `templates/seeds.ts`
        // appear to "not load" at runtime. Only backfill when instruction is missing.
        if (t.key === 'SOAP Note') {
          const key = String(s.key || s.title || '').toLowerCase();
          const hasCustom = typeof (s as any).customInstructions === 'string' && (s as any).customInstructions.trim().length > 0;
          if (key === 'objective' && !hasCustom && (!s.instruction || s.instruction.trim().length === 0)) {
            s.instruction =
              'Mental Status Examination (MSE) narrative only. Include clinician-observed or directly elicited findings supported by the provided material. Do not include non-MSE content.';
          }
        }
      });
    });
  }

  // Add some sample custom templates for demonstration
  addSampleCustomTemplates() {
    this.addCustomTemplate({
      name: 'Custom Assessment',
      key: 'Custom Assessment',
      sections: [
        { key: 'Patient History', title: 'Patient History', name: 'Patient History', required: true },
        { key: 'Clinical Findings', title: 'Clinical Findings', name: 'Clinical Findings', required: true },
        { key: 'Recommendations', title: 'Recommendations', name: 'Recommendations', required: true }
      ]
    });

    this.addCustomTemplate({
      name: 'Specialty Report',
      key: 'Specialty Report',
      sections: [
        { key: 'Specialty Assessment', title: 'Specialty Assessment', name: 'Specialty Assessment', required: true },
        { key: 'Treatment Plan', title: 'Treatment Plan', name: 'Treatment Plan', required: true },
        { key: 'Follow-up', title: 'Follow-up', name: 'Follow-up', required: true }
      ]
    });
  }

  // Template Editor helper methods
  updateSectionInstruction(templateKey: string, sectionKey: string, instruction: string) {
    const template = this.getTemplateByKey(templateKey)
    if (template) {
      const section = template.sections.find(s => s.key === sectionKey)
      if (section) {
        // RS-1: store as customInstructions; keep legacy field for compatibility
        ;(section as any).instruction = instruction
        ;(section as any).customInstructions = instruction
        void this.persistTemplateChange(templateKey)
      }
    }
  }

  updateSectionMeta(
    templateKey: string,
    sectionKey: string,
    patch: Partial<Pick<TemplateSection, 'title' | 'level' | 'parentKey'>>
  ) {
    const template = this.getTemplateByKey(templateKey)
    if (!template) return

    const section = template.sections.find(s => s.key === sectionKey)
    if (!section) return

    if (patch.title != null) {
      section.title = patch.title
      section.name = patch.title
    }
    if (patch.level != null) (section as any).level = patch.level
    if (Object.prototype.hasOwnProperty.call(patch, 'parentKey')) (section as any).parentKey = patch.parentKey

    void this.persistTemplateChange(templateKey)
  }

  // Removed legacy style example attach/detach methods (style is global)

  addSection(templateKey: string, sectionData: Partial<TemplateSection>) {
    const template = this.getTemplateByKey(templateKey)
    if (template) {
      const newSection: TemplateSection = {
        key: sectionData.key || `section-${Date.now()}`,
        title: sectionData.title || 'New Section',
        level: sectionData.level || 1,
        parentKey: sectionData.parentKey,
        instruction: sectionData.instruction || '',
        placeholder: sectionData.placeholder || '',
        ...sectionData
      }
      template.sections.push(newSection)
      void this.persistTemplateChange(templateKey)
    }
  }

  removeSection(templateKey: string, sectionKey: string) {
    const template = this.getTemplateByKey(templateKey)
    if (template) {
      template.sections = template.sections.filter(s => s.key !== sectionKey)
      void this.persistTemplateChange(templateKey)
    }
  }

  reorderSections(templateKey: string, newOrder: string[]) {
    const template = this.getTemplateByKey(templateKey)
    if (template) {
      const reorderedSections = newOrder.map(key =>
        template.sections.find(s => s.key === key)
      ).filter(Boolean) as TemplateSection[]
      template.sections = reorderedSections
      void this.persistTemplateChange(templateKey)
    }
  }

  createTemplateFromExisting(existingTemplateKey: string, newName: string, newKey: string) {
    const existing = this.getTemplateByKey(existingTemplateKey)
    if (existing) {
      const stableKey = `custom-${Date.now()}`
      const newTemplate: Template = {
        ...existing,
        id: stableKey,
        name: newName,
        key: stableKey,
        isCustom: true,
        sections: existing.sections.map(section => ({
          ...section,
          instruction: '' // Clear instructions for new template
        }))
      }
      this.templates.push(newTemplate)
      this.customTemplates.push({
        key: newTemplate.key,
        name: newTemplate.name,
        category: newTemplate.category || 'Misc',
        thinkingEnabled: newTemplate.thinkingEnabled,
        pairedWritingStyleId: newTemplate.pairedWritingStyleId,
        sections: (newTemplate.sections || []).map(s => ({
          key: s.key,
          title: s.title,
          level: (s as any).level,
          parentKey: (s as any).parentKey,
          instruction: (s as any).instruction,
          customInstructions: (s as any).customInstructions,
        })),
      })
      void this.persistAsync()
      return newTemplate
    }
    return null
  }

  createNewTemplate(name: string, sections: TemplateSection[], category: Template['category'] = 'Misc') {
    const stableKey = `custom-${Date.now()}`
    const newTemplate: Template = {
      id: stableKey,
      key: stableKey,
      name: name,
      category: category || 'Misc',
      sections: sections,
      isCustom: true
    }
    this.templates.push(newTemplate)

    this.customTemplates.push({
      key: newTemplate.key,
      name: newTemplate.name,
      category: newTemplate.category,
      thinkingEnabled: newTemplate.thinkingEnabled,
      pairedWritingStyleId: newTemplate.pairedWritingStyleId,
      sections: (newTemplate.sections || []).map(s => ({
        key: s.key,
        title: s.title,
        level: (s as any).level,
        parentKey: (s as any).parentKey,
        instruction: (s as any).instruction,
        customInstructions: (s as any).customInstructions,
      })),
    })
    void this.persistAsync()

    return newTemplate
  }

  updateTemplateName(templateKey: string, newName: string) {
    const template = this.getTemplateByKey(templateKey)
    if (template) {
      template.name = newName
      void this.persistTemplateChange(templateKey)
    }
  }

  setTemplateThinking(templateKey: string, enabled: boolean) {
    const template = this.getTemplateByKey(templateKey)
    if (!template) return
    template.thinkingEnabled = enabled
    void this.persistTemplateChange(templateKey)
  }

  updateTemplateCategory(templateKey: string, category: Template['category']) {
    const template = this.getTemplateByKey(templateKey)
    if (!template) return
    template.category = (category || 'Misc') as any
    void this.persistTemplateChange(templateKey)
  }

  setTemplatePairedWritingStyle(templateKey: string, styleId: string | null | undefined) {
    const template = this.getTemplateByKey(templateKey)
    if (!template) return
    template.pairedWritingStyleId = styleId || undefined
    void this.persistTemplateChange(templateKey)
  }

  clearTemplatePairedWritingStyle(templateKey: string) {
    this.setTemplatePairedWritingStyle(templateKey, null)
  }

  removeTemplate(identifier: string) {
    let index = this.templates.findIndex(t => t.id === identifier)
    if (index === -1) {
      index = this.templates.findIndex(t => t.key === identifier)
    }
    if (index > -1) {
      const template = this.templates[index]
      this.templates.splice(index, 1)
      if (template && this.isSeededTemplate(template.key)) {
        this.deletedTemplateKeys.add(template.key)
        delete this.overridesBySeedKey[template.key]
      } else if (template?.isCustom) {
        this.customTemplates = this.customTemplates.filter(t => t.key !== template.key)
      }
      void this.persistAsync()
    }
  }

  removeTemplatesByIdentity(name: string, category?: Template['category']) {
    const normalizedName = this.normalizeTemplateIdentity(name)
    const normalizedCategory = this.normalizeTemplateIdentity(category || 'Misc')
    const matches = this.templates
      .filter((template) =>
        this.normalizeTemplateIdentity(template.name) === normalizedName
        && this.normalizeTemplateIdentity(template.category || 'Misc') === normalizedCategory
      )
      .map((template) => template.key)

    for (const key of matches) {
      this.removeTemplate(key)
    }
  }

  private persistTemplateChange(templateKey: string) {
    const template = this.getTemplateByKey(templateKey)
    if (!template) return

    if (template.isCustom) {
      const idx = this.customTemplates.findIndex(t => t.key === template.key)
      const spec: TemplateSpec = {
        key: template.key,
        name: template.name,
        category: template.category || 'Misc',
        thinkingEnabled: template.thinkingEnabled,
        pairedWritingStyleId: template.pairedWritingStyleId || undefined,
        sections: (template.sections || []).map(s => ({
          key: s.key,
          title: s.title,
          level: (s as any).level || 1,
          parentKey: (s as any).parentKey,
          instruction: (s as any).instruction,
          customInstructions: (s as any).customInstructions,
        })),
      }
      if (idx === -1) this.customTemplates.push(spec)
      else this.customTemplates[idx] = spec
      void this.persistAsync()
      return
    }

    const seed = this.getSeedByKey(templateKey)
    if (!seed) return

    const seedByKey = new Map((seed.sections || []).map(s => [s.key, s]))
    const current = template.sections || []

    const removedSectionKeys = (seed.sections || [])
      .map(s => s.key)
      .filter(k => !current.some(cs => cs.key === k))

    const addedSections: Record<string, TemplateSection> = {}
    for (const s of current) {
      if (!seedByKey.has(s.key)) {
        addedSections[s.key] = {
          key: s.key,
          title: s.title,
          level: (s as any).level || 1,
          parentKey: (s as any).parentKey,
          instruction: (s as any).instruction,
          customInstructions: (s as any).customInstructions,
        }
      }
    }

    const sections: Record<string, any> = {}
    for (const s of current) {
      const seedSection = seedByKey.get(s.key)
      if (!seedSection) continue

      const seedInstruction =
        (seedSection as any).customInstructions || (seedSection as any).instruction || ''
      const curInstruction = (s as any).customInstructions || (s as any).instruction || ''

      const patch: any = {}
      if (s.title !== seedSection.title) patch.title = s.title

      const curLevel = (s as any).level || 1
      const seedLevel = (seedSection as any).level || 1
      if (curLevel !== seedLevel) patch.level = curLevel

      const curParent = (s as any).parentKey
      const seedParent = (seedSection as any).parentKey
      if (curParent !== seedParent) patch.parentKey = curParent ?? null

      if (curInstruction !== seedInstruction) patch.customInstructions = curInstruction

      if (Object.keys(patch).length > 0) sections[s.key] = patch
    }

    const sectionOrder = current.map(s => s.key)

    this.overridesBySeedKey[templateKey] = {
      name: template.name !== seed.name ? template.name : undefined,
      category: template.category !== seed.category ? template.category : undefined,
      thinkingEnabled: template.thinkingEnabled,
      pairedWritingStyleId: template.pairedWritingStyleId || undefined,
      sectionOrder,
      removedSectionKeys: removedSectionKeys.length > 0 ? removedSectionKeys : undefined,
      sections: Object.keys(sections).length > 0 ? sections : undefined,
      addedSections: Object.keys(addedSections).length > 0 ? addedSections : undefined,
    }

    void this.persistAsync()
  }
}

export const templateStore = new TemplateStore()

// Hook for React components
export const useTemplateStore = () => templateStore
