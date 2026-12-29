/**
 * Test cases for markdown rendering verification.
 * These represent various output patterns from different models (Phi-4-mini, Qwen, etc.)
 * 
 * To test: Copy these into the app's output pane or use in unit tests.
 */

// Test Case 1: Basic headers (h1-h6)
export const TEST_HEADERS = `# Main Title (H1)

## Section Header (H2)

### Subsection (H3)

#### Sub-subsection (H4)

##### Minor Header (H5)

###### Smallest Header (H6)

Regular paragraph text after headers.
`;

// Test Case 2: Headers without proper spacing (common model quirk)
export const TEST_HEADERS_NO_SPACING = `## Subjective:The patient reports feeling anxious.
## Objective:Patient appears alert and oriented.
## Assessment:Generalized anxiety disorder.
## Plan:Continue current medication.`;

// Test Case 3: Mixed content with lists
export const TEST_MIXED_CONTENT = `## Clinical Assessment

The patient presented with the following symptoms:

- Persistent anxiety
- Sleep disturbances
- Difficulty concentrating

### Treatment Plan

1. Continue current medication regimen
2. Schedule follow-up in 2 weeks
3. Refer to cognitive behavioral therapy

**Important:** Monitor for side effects.
`;

// Test Case 4: Nested lists
export const TEST_NESTED_LISTS = `## Recommendations

- Primary interventions:
  - Medication adjustment
  - Weekly therapy sessions
  - Sleep hygiene education
- Secondary interventions:
  - Family therapy
  - Support group referral

1. First priority
   a. Sub-item one
   b. Sub-item two
2. Second priority
   a. Another sub-item
`;

// Test Case 5: Blockquotes (patient quotes)
export const TEST_BLOCKQUOTES = `## Patient Statements

> "I've been feeling much better since starting the new medication."

The patient also noted:

> "My sleep has improved significantly, and I'm able to focus at work again."

### Clinician Notes

These statements indicate positive treatment response.
`;

// Test Case 6: Bold and italic text
export const TEST_EMPHASIS = `## Assessment Summary

The patient shows **significant improvement** in mood symptoms. *Anxiety levels* have decreased from severe to moderate.

**Key findings:**
- *Reduced* panic attacks
- **Improved** sleep quality
- *Better* appetite

***Critical note:*** Continue monitoring for relapse.
`;

// Test Case 7: Code blocks (for technical notes)
export const TEST_CODE_BLOCKS = `## Medication Dosages

Current prescriptions:

\`Sertraline 50mg\` - once daily

\`\`\`
Medication Schedule:
- Morning: Sertraline 50mg
- Evening: Trazodone 50mg PRN
\`\`\`

Lab values: \`TSH: 2.1\`, \`CBC: WNL\`
`;

// Test Case 8: Tables (clinical data)
export const TEST_TABLES = `## Assessment Scores

| Measure | Score | Interpretation |
|---------|-------|----------------|
| PHQ-9 | 12 | Moderate depression |
| GAD-7 | 8 | Mild anxiety |
| PCL-5 | 28 | Below threshold |

### Score Trends

| Date | PHQ-9 | GAD-7 |
|------|-------|-------|
| 01/15 | 18 | 14 |
| 02/15 | 15 | 11 |
| 03/15 | 12 | 8 |
`;

// Test Case 9: Horizontal rules (section breaks)
export const TEST_HORIZONTAL_RULES = `## Session Summary

Patient discussed work-related stressors.

---

## Treatment Progress

Medication compliance is good.

---

## Next Steps

Schedule follow-up appointment.
`;

// Test Case 10: CamelCase artifacts (model quirk)
export const TEST_CAMELCASE = `## ClinicalAssessment

ThePatient presented with anxietySymptoms.MoodAppeared stable.SleepPatterns have improved.

## TreatmentPlan

ContinueMedication and scheduleFollowUp.`;

// Test Case 11: Missing spaces after punctuation
export const TEST_MISSING_SPACES = `## Assessment

The patient reports improvement.Sleep has normalized.Appetite is good.Energy levels are better.

## Plan

Continue current treatment.Schedule follow-up in two weeks.Consider medication adjustment if needed.`;

// Test Case 12: SOAP Note format (common clinical template)
export const TEST_SOAP_NOTE = `## Subjective

Patient reports feeling "much better" since last visit. Denies suicidal ideation. Sleep improved to 7 hours/night. Appetite normal.

## Objective

- Appearance: Well-groomed, appropriate dress
- Behavior: Cooperative, good eye contact
- Speech: Normal rate and rhythm
- Mood: "Good"
- Affect: Euthymic, congruent
- Thought process: Linear, goal-directed
- Thought content: No SI/HI, no delusions
- Cognition: Alert and oriented x4

## Assessment

1. Major Depressive Disorder, recurrent, moderate - improving
2. Generalized Anxiety Disorder - stable

## Plan

1. Continue Sertraline 100mg daily
2. Continue weekly psychotherapy
3. Return in 4 weeks
4. Labs: TSH, CBC at next visit
`;

// Test Case 13: Qwen-style output (tends to be more structured)
export const TEST_QWEN_STYLE = `## Clinical Documentation

### Patient Information
**Name:** [Redacted]
**Date of Service:** 03/15/2024
**Provider:** Dr. Smith

### Chief Complaint
Patient presents for follow-up of depression and anxiety.

### History of Present Illness
The patient is a 35-year-old individual with a history of major depressive disorder and generalized anxiety disorder. They report:
- Improved mood over the past month
- Decreased anxiety symptoms
- Better sleep quality (7-8 hours/night)
- No side effects from current medications

### Mental Status Examination
| Domain | Finding |
|--------|---------|
| Appearance | Well-groomed |
| Behavior | Cooperative |
| Mood | "Better" |
| Affect | Euthymic |
| Thought Process | Logical |

### Assessment and Plan
**Diagnosis:** MDD, recurrent, in partial remission; GAD, stable

**Plan:**
1. Continue current medication regimen
2. Follow-up in 4 weeks
3. Continue therapy
`;

// Test Case 14: Phi-4-mini style output (tends to be more concise)
export const TEST_PHI4_STYLE = `## Session Note

**Date:** 03/15/2024

### Summary
Pt reports improved mood and sleep. Denies SI/HI. Medication well-tolerated.

### MSE
- Mood: "good"
- Affect: bright, full range
- Thought: linear, no psychosis

### Plan
- Continue meds
- F/U 4 weeks
- PRN support available
`;

// Test Case 15: Letter format
export const TEST_LETTER_FORMAT = `# Referral Letter

**To:** Dr. Jane Smith, Psychiatrist
**From:** Dr. John Doe, Primary Care
**Date:** March 15, 2024
**Re:** Patient Referral for Psychiatric Evaluation

---

Dear Dr. Smith,

I am writing to refer the above-named patient for psychiatric evaluation and management.

## Reason for Referral

The patient has been experiencing persistent depressive symptoms that have not adequately responded to initial treatment.

## Current Medications

- Sertraline 100mg daily (started 3 months ago)
- Trazodone 50mg PRN for sleep

## Relevant History

> Patient states: "I just can't seem to shake this feeling of hopelessness."

Please contact my office if you require additional information.

Sincerely,

**Dr. John Doe, MD**
*Primary Care Physician*
`;

// All test cases for easy iteration
export const ALL_TEST_CASES = {
  'Basic Headers': TEST_HEADERS,
  'Headers No Spacing': TEST_HEADERS_NO_SPACING,
  'Mixed Content': TEST_MIXED_CONTENT,
  'Nested Lists': TEST_NESTED_LISTS,
  'Blockquotes': TEST_BLOCKQUOTES,
  'Emphasis': TEST_EMPHASIS,
  'Code Blocks': TEST_CODE_BLOCKS,
  'Tables': TEST_TABLES,
  'Horizontal Rules': TEST_HORIZONTAL_RULES,
  'CamelCase Artifacts': TEST_CAMELCASE,
  'Missing Spaces': TEST_MISSING_SPACES,
  'SOAP Note': TEST_SOAP_NOTE,
  'Qwen Style': TEST_QWEN_STYLE,
  'Phi-4 Style': TEST_PHI4_STYLE,
  'Letter Format': TEST_LETTER_FORMAT,
};
