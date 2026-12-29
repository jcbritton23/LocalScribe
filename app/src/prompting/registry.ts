/**
 * Prompt Registry for section-specific generation specs.
 * Provides fallback instructions for template sections.
 */

import { templateStore } from '../stores/templateStore';
import { logger } from '../lib/logger';

export interface SectionSpec {
  instruction: string;
}

/**
 * Default instruction when none is provided
 */
const DEFAULT_INSTRUCTION = 'Write this section using only the provided inputs; be concise.';

/**
 * Gets the section spec for a given template and section.
 * Falls back to template editor instructions or sensible defaults.
 */
export function getSectionSpec(templateKey: string, sectionKey: string): SectionSpec {
  try {
    // Get template and section from store
    const template = templateStore.getTemplateByKey(templateKey);
    if (!template) {
      logger.warn('Registry', 'Template not found, using defaults', { templateKey, sectionKey });
      return { instruction: DEFAULT_INSTRUCTION };
    }

    const section = template.sections.find(s => s.key === sectionKey);
    if (!section) {
      logger.warn('Registry', 'Section not found in template, using defaults', { templateKey, sectionKey });
      return { instruction: DEFAULT_INSTRUCTION };
    }

    // Get instruction from template section
    const instruction = section.instruction || section.customInstructions || DEFAULT_INSTRUCTION;

    logger.debug('Registry', 'Built section spec from template', {
      templateKey,
      sectionKey,
      hasInstruction: !!section.instruction
    });

    return { instruction };

  } catch (error) {
    logger.error('Registry', 'Failed to get section spec, using defaults', {
      templateKey,
      sectionKey,
      error: error instanceof Error ? error.message : String(error)
    });
    return { instruction: DEFAULT_INSTRUCTION };
  }
}

/**
 * Gets all section specs for a template
 */
export function getTemplateSectionSpecs(templateKey: string): Record<string, SectionSpec> {
  const template = templateStore.getTemplateByKey(templateKey);
  if (!template) {
    logger.warn('Registry', 'Template not found for section specs', { templateKey });
    return {};
  }

  const specs: Record<string, SectionSpec> = {};
  template.sections.forEach(section => {
    specs[section.key] = getSectionSpec(templateKey, section.key);
  });

  return specs;
}

/**
 * Validates that all seeded sections can resolve to specs
 */
export function validateSeededSections(): { valid: boolean; issues: string[] } {
  const issues: string[] = [];

  try {
    templateStore.templates.forEach(template => {
      if (template.meta?.deprecated) return; // Skip deprecated templates

      template.sections.forEach(section => {
        try {
          const spec = getSectionSpec(template.key, section.key);
          if (!spec.instruction) {
            issues.push(`${template.key}.${section.key}: Missing instruction`);
          }
        } catch (error) {
          issues.push(`${template.key}.${section.key}: Failed to resolve spec - ${error instanceof Error ? error.message : String(error)}`);
        }
      });
    });
  } catch (error) {
    issues.push(`Validation failed: ${error instanceof Error ? error.message : String(error)}`);
  }

  return {
    valid: issues.length === 0,
    issues
  };
}

// Legacy exports for backwards compatibility
export const PROMPT_REGISTRY: Record<string, SectionSpec> = {};
