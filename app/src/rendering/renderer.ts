/**
 * Content renderer for LocalScribe Editor.
 * Converts SectionEnvelope into display formats (letter, report, plain).
 */

import type { SectionEnvelope } from '../prompting/sectionOrchestrator';
import { convertCsvSectionsToMarkdownTables } from '../lib/text/csvTables';
import { renderMarkdownToHtml } from '../lib/text/markdownRender';

export type RenderMode = 'letter' | 'report' | 'plain';

export interface RenderResult {
  html: string;
  md: string;
  text: string;
}

/**
 * Main renderer function that converts SectionEnvelope to display content.
 */
export function renderSection(
  envelope: SectionEnvelope,
  mode: RenderMode
): RenderResult {
  // Determine content type and extract content
  const content = extractContent(envelope);

  // Apply mode-specific rendering
  switch (mode) {
    case 'letter':
      return renderLetterMode(content);
    case 'report':
      return renderReportMode(content);
    case 'plain':
      return renderPlainMode(content);
    default:
      return renderPlainMode(content);
  }
}

/**
 * Extract content from SectionEnvelope, preferring structured over narrative.
 */
function extractContent(envelope: SectionEnvelope): string {
  // If we have structured JSON content, use it
  if (envelope.json_content) {
    return renderStructuredContent(envelope.json_content, envelope.schema_id);
  }

  // Fall back to narrative content
  return convertCsvSectionsToMarkdownTables(envelope.content || '');
}

/**
 * Render structured JSON content into readable text.
 */
function renderStructuredContent(data: Record<string, any>, schemaId?: string): string {
  if (!data) return '';

  // Handle different schema types
  switch (schemaId) {
    case 'assessment.v1':
      return renderAssessment(data);
    case 'plan.v1':
      return renderPlan(data);
    case 'recommendations.v1':
      return renderRecommendations(data);
    case 'treatment.v1':
      return renderTreatment(data);
    case 'termination.v1':
      return renderTermination(data);
    default:
      // Generic JSON rendering
      return renderGenericStructured(data);
  }
}

/**
 * Render assessment section content.
 */
function renderAssessment(data: Record<string, any>): string {
  const parts: string[] = [];

  if (data.diagnosis) {
    parts.push(`**Diagnosis:** ${data.diagnosis}`);
  }

  if (data.differentialDiagnosis && Array.isArray(data.differentialDiagnosis)) {
    parts.push(`**Differential Diagnosis:** ${data.differentialDiagnosis.join(', ')}`);
  }

  if (data.severity) {
    parts.push(`**Severity:** ${data.severity}`);
  }

  if (data.confidence) {
    parts.push(`**Confidence:** ${data.confidence}`);
  }

  return parts.join('\n\n');
}

/**
 * Render plan section content.
 */
function renderPlan(data: Record<string, any>): string {
  const parts: string[] = [];

  if (data.treatments && Array.isArray(data.treatments)) {
    parts.push(`**Treatments:**\n${data.treatments.map((t: string) => `- ${t}`).join('\n')}`);
  }

  if (data.medications && Array.isArray(data.medications)) {
    const meds = data.medications.map((med: any) =>
      `- ${med.name || 'Unknown'}: ${med.dosage || ''} ${med.frequency || ''} ${med.duration || ''}`.trim()
    );
    parts.push(`**Medications:**\n${meds.join('\n')}`);
  }

  if (data.followUp) {
    parts.push(`**Follow-up:** ${data.followUp}`);
  }

  if (data.referrals && Array.isArray(data.referrals)) {
    parts.push(`**Referrals:** ${data.referrals.join(', ')}`);
  }

  return parts.join('\n\n');
}

/**
 * Render recommendations section content.
 */
function renderRecommendations(data: Record<string, any>): string {
  const parts: string[] = [];

  if (data.lifestyle && Array.isArray(data.lifestyle)) {
    parts.push(`**Lifestyle Recommendations:**\n${data.lifestyle.map((r: string) => `- ${r}`).join('\n')}`);
  }

  if (data.preventive && Array.isArray(data.preventive)) {
    parts.push(`**Preventive Care:**\n${data.preventive.map((r: string) => `- ${r}`).join('\n')}`);
  }

  if (data.monitoring && Array.isArray(data.monitoring)) {
    parts.push(`**Monitoring:**\n${data.monitoring.map((r: string) => `- ${r}`).join('\n')}`);
  }

  if (data.education && Array.isArray(data.education)) {
    parts.push(`**Patient Education:**\n${data.education.map((r: string) => `- ${r}`).join('\n')}`);
  }

  return parts.join('\n\n');
}

/**
 * Render treatment section content.
 */
function renderTreatment(data: Record<string, any>): string {
  const parts: string[] = [];

  if (data.procedures && Array.isArray(data.procedures)) {
    parts.push(`**Procedures:**\n${data.procedures.map((p: string) => `- ${p}`).join('\n')}`);
  }

  if (data.therapies && Array.isArray(data.therapies)) {
    parts.push(`**Therapies:**\n${data.therapies.map((t: string) => `- ${t}`).join('\n')}`);
  }

  if (data.interventions && Array.isArray(data.interventions)) {
    parts.push(`**Interventions:**\n${data.interventions.map((i: string) => `- ${i}`).join('\n')}`);
  }

  if (data.outcomes) {
    const outcomes = data.outcomes;
    const outcomeParts: string[] = [];
    if (outcomes.immediate) outcomeParts.push(`Immediate: ${outcomes.immediate}`);
    if (outcomes.expected) outcomeParts.push(`Expected: ${outcomes.expected}`);
    if (outcomes.monitored !== undefined) outcomeParts.push(`Monitored: ${outcomes.monitored ? 'Yes' : 'No'}`);
    if (outcomeParts.length > 0) {
      parts.push(`**Outcomes:**\n${outcomeParts.join('\n')}`);
    }
  }

  return parts.join('\n\n');
}

/**
 * Render termination section content.
 */
function renderTermination(data: Record<string, any>): string {
  const parts: string[] = [];

  if (data.dischargeStatus) {
    parts.push(`**Discharge Status:** ${data.dischargeStatus}`);
  }

  if (data.dischargeInstructions) {
    parts.push(`**Discharge Instructions:** ${data.dischargeInstructions}`);
  }

  if (data.followUpScheduled !== undefined) {
    parts.push(`**Follow-up Scheduled:** ${data.followUpScheduled ? 'Yes' : 'No'}`);
  }

  if (data.nextAppointment) {
    parts.push(`**Next Appointment:** ${data.nextAppointment}`);
  }

  if (data.careTransition) {
    parts.push(`**Care Transition:** ${data.careTransition}`);
  }

  return parts.join('\n\n');
}

/**
 * Render generic structured content.
 */
function renderGenericStructured(data: Record<string, any>): string {
  const parts: string[] = [];

  for (const [key, value] of Object.entries(data)) {
    if (Array.isArray(value)) {
      parts.push(`**${key}:**\n${value.map((item: any) => `- ${item}`).join('\n')}`);
    } else if (typeof value === 'object' && value !== null) {
      parts.push(`**${key}:**\n${renderGenericStructured(value)}`);
    } else {
      parts.push(`**${key}:** ${value}`);
    }
  }

  return parts.join('\n\n');
}

/**
 * Render content in letter mode (formal, HTML-friendly).
 */
function renderLetterMode(content: string): RenderResult {
  const md = content;

  // Convert markdown to HTML
  const html = markdownToHtml(content);

  // For text, keep basic formatting
  const text = content;

  return { html, md, text };
}

/**
 * Render content in report mode (structured, professional).
 */
function renderReportMode(content: string): RenderResult {
  // Add report formatting
  const md = content ? `## Report\n\n${content}` : '';
  const html = markdownToHtml(md);
  const text = content;

  return { html, md, text };
}

/**
 * Render content in plain mode (with markdown formatting).
 */
function renderPlainMode(content: string): RenderResult {
  // Convert markdown to HTML for display
  const html = markdownToHtml(content);
  
  return {
    html,
    md: content,
    text: content
  };
}

/**
 * Convert markdown to HTML.
 */
function markdownToHtml(markdown: string): string {
  if (!markdown) return '';
  return renderMarkdownToHtml(markdown);
}

/**
 * Basic markdown to HTML conversion (fallback when markdown-it not available).
 */
function basicMarkdownToHtml(markdown: string): string {
  if (!markdown) return '';

  let html = markdown;

  // Headers
  html = html.replace(/^### (.*$)/gim, '<h3>$1</h3>');
  html = html.replace(/^## (.*$)/gim, '<h2>$1</h2>');
  html = html.replace(/^# (.*$)/gim, '<h1>$1</h1>');

  // Bold
  html = html.replace(/\*\*(.*?)\*\*/g, '<strong>$1</strong>');

  // Italic
  html = html.replace(/\*(.*?)\*/g, '<em>$1</em>');

  // Lists
  html = html.replace(/^\- (.*$)/gim, '<li>$1</li>');
  html = html.replace(/(<li>.*<\/li>)/s, '<ul>$1</ul>');

  // Line breaks
  html = html.replace(/\n/g, '<br>');

  return html;
}
