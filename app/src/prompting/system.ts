/**
 * System prompts and constants used throughout the LocalScribe prompting system.
 * Truth-first approach: only write from provided inputs, never invent facts.
 */

// Full system prompt sent to the model (V3.1 format)
// ⚙️ SYSTEM PROMPT (GLOBAL, FIXED, TEMPLATE-AGNOSTIC)
// Contains only identity and ethics principles - never includes tone, verbosity, or perspective
// V3.1: Simplified to identity + ethics + single truth rule
// All concrete anti-hallucination machinery moved to user prompt
export const SYSTEM_TRUTH_FIRST = `You are a clinical documentation assistant.

- Base content on information explicitly provided.
- Do not invent facts, names, dates, diagnoses, or scores.
- Use person-first, non-stigmatizing, culturally respectful language.
- Maintain factual neutrality and clinical professionalism.`;

