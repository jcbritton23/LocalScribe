import { ValidationResult, ValidationStatus, SectionMatch, QualityCheck, MeasuresValidation } from '../types';
import type { MeasuresResult } from '../types/measures';
import { templateStore } from '../stores/templateStore';

export class ValidationService {
  private static readonly MIN_SECTION_LENGTH = 20; // Minimum characters for required sections
  private static readonly LENGTH_TOLERANCE = 0.2; // ±20% tolerance for token count
  private static readonly PLACEHOLDER_PATTERNS = [
    /\{\{.*?\}\}/g,           // {{placeholder}}
    /<placeholder>/gi,         // <placeholder>
    /\[.*?\]/g,               // [placeholder]
    /<.*?>/g,                 // <tag>
  ];
  private static readonly PLACEHOLDER_EXCERPT_LIMIT = 3; // Show first 3 placeholder excerpts

  /**
   * Main validation method that calls the API and processes results
   */
  static async validateContent(
    draft: string,
    templateKey: string,
    styleCardName?: string,
    measuresResult?: MeasuresResult | null
  ): Promise<ValidationResult> {
    try {
      // Call the validation API
      const response = await fetch('/v1/validate', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          draft,
          templateKey,
          styleCardName
        })
      });

      if (!response.ok) {
        throw new Error(`Validation failed: ${response.statusText}`);
      }

      const apiResult = await response.json();
      return this.processValidationResult(apiResult, draft, templateKey, measuresResult);

    } catch (error) {
      console.error('Validation API call failed:', error);
      
      // Fallback to local validation
      return this.performLocalValidation(draft, templateKey, measuresResult);
    }
  }

  /**
   * Process API validation result and enhance with local checks
   */
  private static processValidationResult(
    apiResult: any,
    draft: string,
    templateKey: string,
    measuresResult?: MeasuresResult | null
  ): ValidationResult {
    // Start with API result
    const result: ValidationResult = {
      status: apiResult.status || 'issues',
      sectionMatches: apiResult.sectionMatches || [],
      qualityChecks: apiResult.qualityChecks || [],
      targetTokenCount: apiResult.targetTokenCount,
      actualTokenCount: apiResult.actualTokenCount,
      validationTime: apiResult.validationTime
    };

    // Enhance with local validation if needed
    if (!result.sectionMatches.length) {
      result.sectionMatches = this.validateSectionHeaders(draft, templateKey);
    }

    if (!result.qualityChecks.length) {
      result.qualityChecks = this.performQualityChecks(draft, templateKey, result.targetTokenCount, result.actualTokenCount);
    }

    // Add measures validation if template requires it
    if (!result.measuresValidation) {
      result.measuresValidation = this.validateMeasures(templateKey, measuresResult);
    }

    // Compute final status
    result.status = this.computeValidationStatus(result);

    return result;
  }

  /**
   * Perform local validation when API is unavailable
   */
  private static performLocalValidation(draft: string, templateKey: string, measuresResult?: MeasuresResult | null): ValidationResult {
    const startTime = Date.now();
    
    // Validate section headers
    const sectionMatches = this.validateSectionHeaders(draft, templateKey);

    // Perform quality checks
    const qualityChecks = this.performQualityChecks(draft, templateKey);

    // Validate measures if template requires them
    const measuresValidation = this.validateMeasures(templateKey, measuresResult);

    // Compute status
    const status = this.computeValidationStatus({ sectionMatches, qualityChecks, measuresValidation });

    return {
      status,
      sectionMatches,
      qualityChecks,
      measuresValidation,
      validationTime: Date.now() - startTime
    };
  }

  /**
   * Validate measures presence and completeness
   */
  private static validateMeasures(templateKey: string, measuresResult?: MeasuresResult | null): MeasuresValidation | undefined {
    const template = templateStore.getTemplateByKey(templateKey);

    // If template doesn't require measures, return undefined
    if (!template?.needsMeasures) {
      return undefined;
    }

    const hasMeasures = !!(measuresResult?.rows && measuresResult.rows.length > 0);
    const presentSubscales: string[] = [];
    const requiredSubscales: string[] = [];

    // For now, we don't enforce specific subscales - just check presence
    // In the future, this could be expanded to check for specific required subscales
    if (hasMeasures && measuresResult!.rows) {
      // Collect all unique subscales present
      const subscalesSet = new Set<string>();
      for (const row of measuresResult!.rows) {
        if (row.subscale) {
          subscalesSet.add(row.subscale);
        }
      }
      presentSubscales.push(...Array.from(subscalesSet));
    }

    const missingSubscales: string[] = [];
    // For now, no specific subscales are required
    // Future enhancement: could define required subscales per template

    return {
      requiredSubscales,
      hasMeasures,
      presentSubscales,
      missingSubscales
    };
  }

  /**
   * Validate section headers against template requirements
   */
  private static validateSectionHeaders(draft: string, templateKey: string): SectionMatch[] {
    const template = this.getTemplateSections(templateKey);
    if (!template.length) return [];

    return template.map(requiredSection => {
      const sectionFound = this.findSectionInDraft(draft, requiredSection);
      const sectionContent = this.extractSectionContent(draft, requiredSection);
      
      return {
        section: requiredSection,
        ok: sectionFound && sectionContent.length >= this.MIN_SECTION_LENGTH,
        missing: sectionFound ? undefined : [requiredSection],
        notes: sectionFound 
          ? sectionContent.length < this.MIN_SECTION_LENGTH 
            ? `Section too short (${sectionContent.length} chars, need ${this.MIN_SECTION_LENGTH}+)`
            : undefined
          : 'Section not found'
      };
    });
  }

  /**
   * Perform quality checks according to new validation semantics
   * Focus on structure and quality, no PHI detection
   */
  private static performQualityChecks(draft: string, templateKey: string, targetTokenCount?: number, actualTokenCount?: number): QualityCheck[] {
    const checks: QualityCheck[] = [];

    // Check for placeholders (critical for green status)
    const placeholderInfo = this.checkPlaceholders(draft);
    checks.push({
      id: 'placeholders',
      label: 'No Placeholders Present',
      pass: placeholderInfo.count === 0,
      note: placeholderInfo.count > 0
        ? `Found ${placeholderInfo.count} placeholder(s): ${placeholderInfo.excerpts.join(', ')}`
        : 'All content is final',
      critical: true
    });

    // Check length band (target vs actual)
    if (targetTokenCount && actualTokenCount) {
      const tolerance = targetTokenCount * this.LENGTH_TOLERANCE;
      const minAcceptable = targetTokenCount - tolerance;
      const maxAcceptable = targetTokenCount + tolerance;

      const inBand = actualTokenCount >= minAcceptable && actualTokenCount <= maxAcceptable;

      checks.push({
        id: 'length_band',
        label: 'Length Band Check',
        pass: inBand,
        note: inBand
          ? `Token count ${actualTokenCount} within target range (${minAcceptable}-${maxAcceptable})`
          : `Token count ${actualTokenCount} outside target range ${targetTokenCount} ±${Math.round(tolerance)}`
      });
    }

    return checks;
  }

  /**
   * Compute final validation status based on new semantics
   *
   * Green (ready): All required sections present; headers match template (case-insensitive, punctuation-tolerant); no placeholders; measures present if required
   * Yellow (warnings): Headers OK, but minor checks fail (e.g., a required section content length < 20 chars, total length outside band, or measures missing some subscales)
   * Red (issues): Missing/mismatched required section headers, any section entirely empty, or required measures missing entirely
   */
  private static computeValidationStatus(result: {
    sectionMatches: SectionMatch[],
    qualityChecks: QualityCheck[],
    measuresValidation?: MeasuresValidation
  }): ValidationStatus {
    // Check for critical issues (missing/mismatched headers or empty sections)
    const headerIssues = result.sectionMatches.filter(match => !match.ok);
    const emptySections = result.sectionMatches.filter(match =>
      match.notes && match.notes.includes('Section too short')
    );

    // Check for missing required measures (critical issue)
    const measuresRequiredMissing = result.measuresValidation && !result.measuresValidation.hasMeasures;

    if (headerIssues.length > 0 || emptySections.length > 0 || measuresRequiredMissing) {
      return 'issues';
    }

    // Check for placeholders (critical for green status)
    const placeholderCheck = result.qualityChecks.find(check => check.id === 'placeholders');
    if (placeholderCheck && !placeholderCheck.pass) {
      return 'issues';
    }

    // Check for minor issues (length problems or missing subscales)
    const lengthCheck = result.qualityChecks.find(check => check.id === 'length_band');
    const hasMissingSubscales = result.measuresValidation && result.measuresValidation.missingSubscales.length > 0;

    if (lengthCheck && !lengthCheck.pass || hasMissingSubscales) {
      return 'warnings';
    }

    // Check for short sections (but not empty)
    const shortSections = result.sectionMatches.filter(match =>
      match.ok && match.notes && match.notes.includes('Section too short')
    );
    if (shortSections.length > 0) {
      return 'warnings';
    }

    return 'ready';
  }

  /**
   * Find section in draft content
   */
  private static findSectionInDraft(draft: string, sectionName: string): boolean {
    const patterns = [
      new RegExp(`^\\s*${this.escapeRegex(sectionName)}\\s*:`, 'mi'),
      new RegExp(`^\\s*${this.escapeRegex(sectionName)}\\s*$`, 'mi'),
      new RegExp(`\\n\\s*${this.escapeRegex(sectionName)}\\s*:`, 'mi'),
      new RegExp(`\\n\\s*${this.escapeRegex(sectionName)}\\s*$`, 'mi')
    ];

    return patterns.some(pattern => pattern.test(draft));
  }

  /**
   * Extract content for a specific section
   */
  private static extractSectionContent(draft: string, sectionName: string): string {
    const sectionPattern = new RegExp(
      `^\\s*${this.escapeRegex(sectionName)}\\s*:?\\s*\\n([\\s\\S]*?)(?=\\n\\s*[A-Z][a-zA-Z\\s]*:?\\s*$|$)`,
      'mi'
    );
    
    const match = draft.match(sectionPattern);
    return match ? match[1].trim() : '';
  }

  /**
   * Check for placeholder text and return excerpts
   */
  private static checkPlaceholders(draft: string): { count: number; excerpts: string[] } {
    const excerpts: string[] = [];
    let totalCount = 0;

    for (const pattern of this.PLACEHOLDER_PATTERNS) {
      const matches = draft.match(pattern);
      if (matches) {
        totalCount += matches.length;
        // Extract first few excerpts for display
        for (const match of matches.slice(0, this.PLACEHOLDER_EXCERPT_LIMIT - excerpts.length)) {
          const excerpt = match.length > 20 ? match.substring(0, 20) + '...' : match;
          excerpts.push(excerpt);
        }
      }
      if (excerpts.length >= this.PLACEHOLDER_EXCERPT_LIMIT) break;
    }

    return { count: totalCount, excerpts };
  }

  /**
   * Find empty required sections
   */
  private static findEmptySections(draft: string, templateKey: string): string[] {
    const template = this.getTemplateSections(templateKey);
    return template.filter(section => {
      const content = this.extractSectionContent(draft, section);
      return content.length < this.MIN_SECTION_LENGTH;
    });
  }



  /**
   * Get template sections for validation
   */
  private static getTemplateSections(templateKey: string): string[] {
    const templateSections: Record<string, string[]> = {
      'SOAP Note': ['Subjective', 'Objective', 'Assessment', 'Plan'],
      'Consultation Report': ['Reason for Consultation', 'History', 'Examination', 'Impression', 'Recommendations'],
      'Discharge Summary': ['Admission Diagnosis', 'Hospital Course', 'Discharge Diagnosis', 'Discharge Instructions'],
      'Referral Letter': ['Patient Information', 'Reason for Referral', 'Clinical Summary', 'Request'],
      'General Correspondence': ['Subject', 'Body', 'Closing']
    };

    return templateSections[templateKey] || [];
  }

  /**
   * Escape regex special characters
   */
  private static escapeRegex(string: string): string {
    return string.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  }
}
