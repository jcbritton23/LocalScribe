import { TemplateSpec } from './types';

const ASSESSMENT_TABLE_REQUIREMENT =
  'Use valid markdown tables. Organize scores into separate tables by assessment measure. Include only columns supported by the provided data (e.g., subscale, score type, value, percentile, standard score), and do not include empty columns.';

export const STARTER_TEMPLATES: TemplateSpec[] = [
  {
    key: 'Simple Note',
    name: 'Simple Note',
    category: 'Notes',
    sections: [
      {
        key: 'content',
        title: 'Clinical Narrative',
        instruction: 'Summarize the main points, key findings, important observations, clinical impressions, diagnoses, symptoms, interventions, recommendations, and significant context. Focus on the most relevant and actionable information. Write in coherent narrative paragraphs (not bullet points or terse fragments) unless the clinician input explicitly requires list formatting.',
        placeholder: 'Start writing your note...'
      }
    ],
    version: 1,
    meta: { replaces: 'Free Text' }
  },
  {
    key: 'Session Summary',
    name: 'Session Summary',
    category: 'Client-Facing',
    sections: [
      {
        key: 'summary',
        title: 'Session Summary',
        instruction: 'Write a client-friendly, plain-language summary of the session that is appropriate to share with the client. Use a warm, supportive tone. Avoid clinical jargon, internal clinician notes, and sensitive speculation. Include only information that would be appropriate to print or email to the client.',
        placeholder: 'A brief, client-friendly summary of what was discussed...'
      },
      {
        key: 'themes_progress',
        title: 'Key Themes & Progress',
        instruction: 'List the main themes that came up and any progress, wins, or changes noticed since last session. Keep it concise and client-facing.',
        placeholder: 'Key themes:\n- ...\nProgress:\n- ...'
      },
      {
        key: 'skills_takeaways',
        title: 'Skills & Takeaways',
        instruction: 'Summarize skills practiced, tools discussed, coping strategies, or key takeaways the client can remember and apply between sessions.',
        placeholder: 'Skills/tools:\n- ...\nTakeaways:\n- ...'
      },
      {
        key: 'next_steps',
        title: 'Next Steps (Before Next Session)',
        instruction: 'Provide clear, actionable next steps such as practice items, reflection prompts, or gentle homework. If none were agreed on, suggest 1-2 optional ideas consistent with the session content.',
        placeholder: 'Before next session:\n- ...'
      },
      {
        key: 'logistics',
        title: 'Reminders',
        instruction: 'Include any client-facing logistics or reminders (next appointment plan, what to bring, optional resources). Do not include internal administrative details that should not be shared.',
        placeholder: 'Reminders:\n- Next session: ...\n- Resources: ...'
      }
    ],
    version: 1,
    meta: { clientFacing: true }
  },
  {
    key: 'SOAP Note',
    name: 'SOAP Note',
    category: 'Notes',
    sections: [
      {
        key: 'subjective',
        title: 'Subjective',
        instruction: "Client's reported concerns, updates, and subjective experience. Include SI/HI and other risk-status statements here when they are client-reported or explicitly documented in the clinician input. Keep risk-status documentation stated once, and avoid repeating the same denial/status language verbatim in other sections.",
        placeholder: 'Patient reports...'
      },
      {
        key: 'objective',
        title: 'Objective',
        instruction: "Write a concise narrative paragraph describing the client's observable presentation. Use the clinician's input where provided; default to within-normal-limits language for anything not noted. Client-reported data, symptom ratings, and screening scores can be included as reported without qualification. Do not enumerate absences or restate the same finding multiple ways. Keep interpretation for Assessment. Prioritize observable/MSE content in Objective; avoid repeating SI/HI or risk-status statements here when they are already captured in Subjective. This is a mental health session note. Do not include medical findings such as vital signs or physical examination results. Example unremarkable: \"Client presented as well-groomed and cooperative, with clear and organized speech and affect congruent with reported mood. Communication was coherent and goal-directed, with no notable concerns expressed.\"",
        placeholder: 'Client presented as...'
      },
      {
        key: 'assessment',
        title: 'Assessment',
        instruction: "Write a concise synthesizing paragraph integrating the client's presenting concerns and observable presentation. Include any clinical observations or impressions embedded in the clinician's input. Connect symptoms to a working formulation. Do not restate what was already documented in Subjective or Objective, including verbatim SI/HI or risk-status statements.",
        placeholder: 'Assessment: ...'
      },
      {
        key: 'plan',
        title: 'Plan',
        instruction: 'Write plan elements grounded in the clinician input. You may include concise goal-aligned next steps when they are directly supported by documented goals, current strategies, or stated treatment focus. Do not introduce new modalities, referrals, or scheduling/timing language not supported by the input. Do not include routine or default follow-up wording unless explicitly documented. If neither explicit plan content nor clearly supported goal-aligned next steps are present, output exactly: "Not documented in provided information."',
        placeholder: 'Plan: ...'
      }
    ],
    version: 1
  },
  {
    key: 'DAP Note',
    name: 'DAP Note',
    category: 'Notes',
    sections: [
      {
        key: 'data',
        title: 'Data',
        instruction: 'Objective information, observations, and client statements.',
        placeholder: 'Client presented with...'
      },
      {
        key: 'assessment',
        title: 'Assessment',
        instruction: 'Clinical assessment and analysis.',
        placeholder: 'Assessment of client\'s current situation...'
      },
      {
        key: 'plan',
        title: 'Plan',
        instruction: 'Interventions and next steps that are explicitly documented in the clinician input. Do not infer or introduce additional recommendations, timing, or scheduling language. Do not add default follow-up statements unless explicitly provided. If no plan content is documented, output exactly: "Not documented in provided information."',
        placeholder: 'Plan includes...'
      }
    ],
    version: 1
  },
  {
    key: 'Intervention-Response Note',
    name: 'Intervention-Response Note',
    category: 'Notes',
    sections: [
      {
        key: 'intervention',
        title: 'Intervention',
        instruction: 'Client presentation, session focus, and clinician interventions. Include relevant client status (mood, symptoms, safety) and therapeutic techniques used.',
        placeholder: 'Client presented with... Interventions included...'
      },
      {
        key: 'response',
        title: 'Response / Progress Toward Goals',
        instruction: 'Client response to interventions and observed progress toward treatment goals.',
        placeholder: 'Client responded by...'
      },
      {
        key: 'plan',
        title: 'Plan',
        instruction: 'Next steps, homework, follow-up focus, referrals, or coordination of care.',
        placeholder: 'Plan includes...'
      }
    ],
    version: 1
  },
  {
    key: 'BIRP Note',
    name: 'BIRP Note',
    category: 'Notes',
    sections: [
      {
        key: 'behavior',
        title: 'Behavior',
        instruction: 'Client behaviors, symptoms, and presentation.',
        placeholder: 'Client exhibited...'
      },
      {
        key: 'intervention',
        title: 'Intervention',
        instruction: 'Interventions, techniques, and therapeutic approaches.',
        placeholder: 'Interventions included...'
      },
      {
        key: 'response',
        title: 'Response',
        instruction: 'Client\'s response to interventions and progress.',
        placeholder: 'Client responded by...'
      },
      {
        key: 'plan',
        title: 'Plan',
        instruction: 'Future interventions and treatment goals.',
        placeholder: 'Next session will focus on...'
      }
    ],
    version: 1
  },
  {
    key: 'Intake Report',
    name: 'Intake Report',
    category: 'Reports',
    sections: [
      {
        key: 'demographics',
        title: 'Demographics',
        instruction: 'Basic client information and contact details.',
        placeholder: 'Name: \nDOB: \nPhone: \nAddress: ...'
      },
      {
        key: 'presenting_problem',
        title: 'Presenting Problem',
        instruction: 'The client\'s chief complaint and reason for seeking services.',
        placeholder: 'Client seeks services for...'
      },
      {
        key: 'history',
        title: 'History',
        instruction: 'Comprehensive history organized into the subsections below.',
        placeholder: 'Client reports history of...'
      },
      {
        key: 'history_personal_social',
        title: 'Personal/Social History',
        level: 2,
        parentKey: 'history',
        instruction: 'Personal and social background relevant to the presenting problem (relationships, living situation, supports, developmental context if provided).',
        placeholder: ''
      },
      {
        key: 'history_medical',
        title: 'Medical History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant medical history, conditions, medications, and medical care details that are documented.',
        placeholder: ''
      },
      {
        key: 'history_psychiatric',
        title: 'Psychiatric History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant psychiatric/mental health history including prior diagnoses, treatment, hospitalizations, and symptom course if documented.',
        placeholder: ''
      },
      {
        key: 'history_family',
        title: 'Family History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant family history (medical, psychiatric, social) as documented.',
        placeholder: ''
      },
      {
        key: 'history_substance_use',
        title: 'Substance Use History',
        level: 2,
        parentKey: 'history',
        instruction: 'Substance use history (current/past use, patterns, related concerns) as documented.',
        placeholder: ''
      },
      {
        key: 'mental_status',
        title: 'Mental Status Examination',
        instruction: 'Current mental status examination findings.',
        placeholder: 'On examination, client presented...'
      },
      {
        key: 'assessment',
        title: 'Assessment',
        instruction: 'Clinical assessment, diagnostic impressions, and case formulation.',
        placeholder: 'Initial assessment indicates...'
      },
      {
        key: 'recommendations',
        title: 'Recommendations',
        instruction: 'Recommended treatment plan, level of care, and next steps.',
        placeholder: 'Recommended treatment includes...'
      }
    ],
    version: 2
  },
  {
    key: 'Psychological Evaluation',
    name: 'Psychological Evaluation',
    category: 'Reports',
    sections: [
      {
        key: 'reason_for_evaluation',
        title: 'Reason for Evaluation',
        instruction: 'The purpose and referral question for this evaluation.',
        placeholder: 'This evaluation was requested to assess...'
      },
      {
        key: 'history',
        title: 'History',
        instruction: 'Comprehensive history organized into the subsections below.',
        placeholder: 'Client history includes...'
      },
      {
        key: 'history_personal_social',
        title: 'Personal/Social History',
        level: 2,
        parentKey: 'history',
        instruction: 'Personal and social background relevant to the referral question (relationships, living situation, supports, developmental context if provided).',
        placeholder: ''
      },
      {
        key: 'history_medical',
        title: 'Medical History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant medical history, conditions, medications, and medical care details that are documented.',
        placeholder: ''
      },
      {
        key: 'history_psychiatric',
        title: 'Psychiatric History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant psychiatric/mental health history including prior diagnoses, treatment, hospitalizations, and symptom course if documented.',
        placeholder: ''
      },
      {
        key: 'history_family',
        title: 'Family History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant family history (medical, psychiatric, social) as documented.',
        placeholder: ''
      },
      {
        key: 'history_substance_use',
        title: 'Substance Use History',
        level: 2,
        parentKey: 'history',
        instruction: 'Substance use history (current/past use, patterns, related concerns) as documented.',
        placeholder: ''
      },
      {
        key: 'history_educational_vocational',
        title: 'Educational/Vocational History',
        level: 2,
        parentKey: 'history',
        instruction: 'Educational and/or vocational background relevant to functioning and the referral question, as documented.',
        placeholder: ''
      },
      {
        key: 'behavioral_observations',
        title: 'Behavioral Observations',
        instruction: 'Observations of client behavior, engagement, effort, and test-taking approach during the evaluation.',
        placeholder: 'During the evaluation, the client...'
      },
      {
        key: 'assessment_methods',
        title: 'Assessment Methods',
        instruction: 'Assessment tools, interviews, and procedures used.',
        placeholder: 'Assessment methods included...'
      },
      {
        key: 'assessment_scores',
        title: 'Assessment Scores',
        instruction: `Assessment scores. ${ASSESSMENT_TABLE_REQUIREMENT}`,
        placeholder: 'Assessment,Subscale,Score Type,Value,Date\nPHQ-9,Total,Score,12,2024-01-15'
      },
      {
        key: 'findings',
        title: 'Findings',
        instruction: 'Narrative interpretation of test results, scores, and assessment data. Interpret only the test scores explicitly provided (e.g., specific subtests, indices, percentiles, standard/scaled scores). Do not infer or add missing subtests/indices. Synthesize findings to identify patterns, strengths, weaknesses, and clinical implications.',
        placeholder: 'Assessment findings indicate...'
      },
      {
        key: 'summary',
        title: 'Summary',
        instruction: 'Write a narrative that synthesizes all relevant documented findings into a coherent clinical picture. Connecting and integrating information that is present in the input is not inference; it is the purpose of this section. Draw explicit relationships across history, behavioral observations, measures/testing, and other documented sources. Build toward the diagnostic impression. This section should read as analysis, not source-by-source restatement. Use as many paragraphs as needed for clinical clarity: brief cases may need one paragraph; complex cases should use multiple.',
        placeholder: 'In summary, the evaluation findings indicate...'
      },
      {
        key: 'diagnostic_impressions',
        title: 'Diagnostic Impressions',
        instruction: 'List of diagnoses based on the evaluation findings and clinical input. Include diagnostic specifiers when supported, but do not include DSM-5 diagnostic codes.',
        placeholder: 'Diagnostic impressions:\n1. [Diagnosis]\n2. [Diagnosis]'
      },
      {
        key: 'recommendations',
        title: 'Recommendations',
        instruction: 'Treatment recommendations and follow-up plans. These recommendations should follow from the evaluation documented in this report; this report is the formal evaluation. Begin recommendations with treatment and intervention, not diagnosis. The first recommendation should address treatment, referral, or school accommodations.',
        placeholder: 'Recommendations include...'
      }
    ],
    version: 3
  },
  {
    key: 'Neuropsychological Evaluation',
    name: 'Neuropsychological Evaluation',
    category: 'Reports',
    sections: [
      {
        key: 'reason_for_evaluation',
        title: 'Reason for Evaluation',
        instruction: 'The purpose, referral question, and specific cognitive concerns to be assessed.',
        placeholder: 'This evaluation was requested to assess...'
      },
      {
        key: 'history',
        title: 'History',
        instruction: 'Comprehensive history organized into the subsections below.',
        placeholder: 'Client history includes...'
      },
      {
        key: 'history_personal_social',
        title: 'Personal/Social History',
        level: 2,
        parentKey: 'history',
        instruction: 'Personal and social background relevant to the referral question (relationships, living situation, supports, developmental context if provided).',
        placeholder: ''
      },
      {
        key: 'history_medical',
        title: 'Medical History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant medical history, conditions, medications, and medical care details that are documented.',
        placeholder: ''
      },
      {
        key: 'history_psychiatric',
        title: 'Psychiatric History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant psychiatric/mental health history including prior diagnoses, treatment, hospitalizations, and symptom course if documented.',
        placeholder: ''
      },
      {
        key: 'history_family',
        title: 'Family History',
        level: 2,
        parentKey: 'history',
        instruction: 'Relevant family history (medical, psychiatric, social) as documented.',
        placeholder: ''
      },
      {
        key: 'history_substance_use',
        title: 'Substance Use History',
        level: 2,
        parentKey: 'history',
        instruction: 'Substance use history (current/past use, patterns, related concerns) as documented.',
        placeholder: ''
      },
      {
        key: 'history_educational_vocational',
        title: 'Educational/Vocational History',
        level: 2,
        parentKey: 'history',
        instruction: 'Educational and/or vocational background relevant to functioning and the referral question, as documented.',
        placeholder: ''
      },
      {
        key: 'behavioral_observations',
        title: 'Behavioral Observations',
        instruction: 'Observations of client behavior, engagement, effort, and test-taking approach during testing.',
        placeholder: 'During the evaluation, the client...'
      },
      {
        key: 'assessment_methods',
        title: 'Assessment Methods',
        instruction: 'Neuropsychological tests, interviews, and procedures administered.',
        placeholder: 'Assessment methods included...'
      },
      {
        key: 'assessment_scores',
        title: 'Assessment Scores',
        instruction: `Assessment scores. ${ASSESSMENT_TABLE_REQUIREMENT}`,
        placeholder: 'Assessment,Subscale,Score Type,Value,Date\nWAIS-IV,Full Scale IQ,Standard Score,98,2024-01-15'
      },
      {
        key: 'findings',
        title: 'Findings',
        instruction: 'Narrative interpretation of cognitive assessment results organized by domain (e.g., Attention/Executive Function, Memory, Language, Visuospatial, Motor, Emotional/Behavioral). Interpret only the test scores explicitly provided (e.g., specific subtests, indices, percentiles, standard/scaled scores). Do not infer or add missing subtests/indices. Synthesize findings to identify patterns, strengths, weaknesses, and clinical implications.',
        placeholder: 'Assessment findings indicate...'
      },
      {
        key: 'summary',
        title: 'Summary',
        instruction: 'Write a narrative that synthesizes all relevant documented findings into a coherent clinical picture. Connecting and integrating information that is present in the input is not inference; it is the purpose of this section. Draw explicit relationships across history, behavioral observations, measures/testing, and other documented sources. Build toward the diagnostic impression. This section should read as analysis, not source-by-source restatement. Use as many paragraphs as needed for clinical clarity: brief cases may need one paragraph; complex cases should use multiple.',
        placeholder: 'In summary, the neuropsychological evaluation findings indicate...'
      },
      {
        key: 'diagnostic_impressions',
        title: 'Diagnostic Impressions',
        instruction: 'List of diagnoses based on the evaluation findings and clinical input. Include diagnostic specifiers when supported, as well as neurocognitive diagnoses, but do not include DSM-5 diagnostic codes.',
        placeholder: 'Diagnostic impressions:\n1. [Diagnosis]\n2. [Diagnosis]'
      },
      {
        key: 'recommendations',
        title: 'Recommendations',
        instruction: 'Treatment recommendations, accommodations, compensatory strategies, and follow-up plans. These recommendations should follow from the evaluation documented in this report; this report is the formal evaluation. Begin recommendations with treatment and intervention, not diagnosis. The first recommendation should address treatment, referral, or school accommodations.',
        placeholder: 'Recommendations include...'
      }
    ],
    version: 2
  },
  {
    key: 'School Psychological Report',
    name: 'School Psychological Report',
    category: 'Reports',
    sections: [
      {
        key: 'identifying_information',
        title: 'Identifying Information',
        instruction: 'Student demographics including name, date of birth, age, grade, school, and evaluation dates.',
        placeholder: 'Student: \nDOB: \nAge: \nGrade: \nSchool: ...'
      },
      {
        key: 'reason_for_referral',
        title: 'Reason for Referral',
        instruction: 'Referral source, presenting concerns, and specific questions to be addressed by this evaluation.',
        placeholder: 'This evaluation was requested to...'
      },
      {
        key: 'background_information',
        title: 'Background Information',
        instruction: 'Comprehensive background information organized into the subsections below.',
        placeholder: 'Background information includes...'
      },
      {
        key: 'background_developmental',
        title: 'Developmental History',
        level: 2,
        parentKey: 'background_information',
        instruction: 'Developmental history as documented (pregnancy/birth, early milestones, developmental concerns).',
        placeholder: ''
      },
      {
        key: 'background_educational',
        title: 'Educational History',
        level: 2,
        parentKey: 'background_information',
        instruction: 'Educational history as documented (school performance, services/supports, attendance, learning concerns).',
        placeholder: ''
      },
      {
        key: 'background_medical',
        title: 'Medical History',
        level: 2,
        parentKey: 'background_information',
        instruction: 'Relevant medical history, conditions, medications, and care details that are documented.',
        placeholder: ''
      },
      {
        key: 'background_family',
        title: 'Family History',
        level: 2,
        parentKey: 'background_information',
        instruction: 'Relevant family history and context as documented.',
        placeholder: ''
      },
      {
        key: 'background_social_behavioral',
        title: 'Social/Behavioral History',
        level: 2,
        parentKey: 'background_information',
        instruction: 'Social and behavioral history as documented (peer relations, behavior at home/school, social-emotional functioning).',
        placeholder: ''
      },
      {
        key: 'behavioral_observations',
        title: 'Behavioral Observations',
        instruction: 'Observations of student behavior, engagement, effort, and test-taking approach during the evaluation.',
        placeholder: 'During the evaluation, the student...'
      },
      {
        key: 'assessment_methods',
        title: 'Assessment Methods',
        instruction: 'Tests administered, interviews conducted, records reviewed, and other assessment procedures.',
        placeholder: 'Assessment methods included...'
      },
      {
        key: 'assessment_scores',
        title: 'Assessment Scores',
        instruction: `All assessment scores including cognitive, academic, and social-emotional scores. ${ASSESSMENT_TABLE_REQUIREMENT}`,
        placeholder: 'Assessment,Subscale,Score Type,Value,Date\nWISC-V,Full Scale IQ,Standard Score,105,2024-01-15'
      },
      {
        key: 'cognitive_assessment',
        title: 'Cognitive Assessment',
        instruction: 'Narrative interpretation of intellectual/cognitive functioning results with index scores and synthesis of cognitive strengths and weaknesses.',
        placeholder: 'Cognitive assessment results indicate...'
      },
      {
        key: 'academic_assessment',
        title: 'Academic Assessment',
        instruction: 'Narrative interpretation of academic achievement results across reading, math, and written language with grade/age equivalents and synthesis of academic strengths and weaknesses.',
        placeholder: 'Academic assessment results indicate...'
      },
      {
        key: 'social_emotional',
        title: 'Social-Emotional and Behavioral Assessment',
        instruction: 'Narrative interpretation of social-emotional functioning, behavioral rating scales, and adaptive behavior results if applicable, and synthesis of social-emotional strengths and concerns.',
        placeholder: 'Social-emotional assessment indicates...'
      },
      {
        key: 'summary',
        title: 'Summary',
        instruction: 'Write a narrative that synthesizes all relevant documented findings into a coherent clinical picture. Connecting and integrating information that is present in the input is not inference; it is the purpose of this section. Draw explicit relationships across history, behavioral observations, measures/testing, and other documented sources. Build toward the eligibility determination and educational formulation. This section should read as analysis, not source-by-source restatement. Use as many paragraphs as needed for clinical clarity: brief cases may need one paragraph; complex cases should use multiple.',
        placeholder: 'In summary, assessment results indicate...'
      },
      {
        key: 'eligibility',
        title: 'Eligibility Determination',
        instruction: 'Special education eligibility determination and classification if applicable.',
        placeholder: 'Based on assessment results...'
      },
      {
        key: 'recommendations',
        title: 'Recommendations',
        instruction: 'Educational recommendations, interventions, accommodations, and IEP goals if applicable. These recommendations should follow from the evaluation documented in this report; this report is the formal evaluation. Begin recommendations with treatment and intervention, not diagnosis. The first recommendation should address treatment, referral, or school accommodations.',
        placeholder: 'Recommendations include...'
      }
    ],
    version: 1
  },
  {
    key: 'Treatment Plan',
    name: 'Treatment Plan',
    category: 'Reports',
    sections: [
      {
        key: 'presenting_problems',
        title: 'Presenting Problems',
        instruction: 'Current symptoms, concerns, and areas to be addressed in treatment.',
        placeholder: 'Client presents with...'
      },
      {
        key: 'goals_objectives',
        title: 'Goals and Objectives',
        instruction: 'Organize by goal with measurable objectives under each (e.g., ### Goal 1: [goal statement], then Objective 1.1, Objective 1.2; ### Goal 2: [goal statement], then Objective 2.1, etc.). Include target dates and measurement criteria.',
        placeholder: 'Goal 1: Client will...\n  Objective 1.1: ...'
      },
      {
        key: 'interventions',
        title: 'Interventions',
        instruction: 'Therapeutic interventions and approaches to be used, linked to goals where appropriate.',
        placeholder: 'Planned interventions include...'
      },
      {
        key: 'frequency_duration',
        title: 'Frequency and Duration',
        instruction: 'Session frequency, anticipated duration of treatment, and review schedule.',
        placeholder: 'Treatment will consist of...'
      },
      {
        key: 'evaluation',
        title: 'Evaluation and Discharge Criteria',
        instruction: 'How progress will be measured and criteria for successful completion of treatment.',
        placeholder: 'Progress will be evaluated by...'
      }
    ],
    version: 2
  },
  {
    key: 'Termination Summary',
    name: 'Termination Summary',
    category: 'Reports',
    sections: [
      {
        key: 'reason_for_discharge',
        title: 'Reason for Discharge',
        instruction: 'Document why treatment is ending (e.g., goals met, client choice, transfer of care, non-attendance, insurance/financial or relocation factors), based only on provided information.',
        placeholder: 'Treatment is ending because...'
      },
      {
        key: 'presenting_concerns_and_diagnosis',
        title: 'Presenting Concerns and Diagnosis',
        instruction: 'Summarize the initial presenting concerns and diagnosis history relevant to this episode of care.',
        placeholder: 'At intake, the client presented with...'
      },
      {
        key: 'course_of_treatment',
        title: 'Course of Treatment',
        instruction: 'Summarize treatment duration, frequency, major interventions/modalities used, and client engagement/response over the course of care.',
        placeholder: 'Treatment course included...'
      },
      {
        key: 'goals_and_outcomes',
        title: 'Goals and Outcomes (Met/Partially Met/Not Met)',
        instruction: 'List treatment goals and clearly indicate outcome status for each goal (Met, Partially Met, or Not Met) with concise supporting evidence.',
        placeholder: 'Goal 1: ... - Status: Met\nGoal 2: ... - Status: Partially Met'
      },
      {
        key: 'condition_at_discharge',
        title: 'Condition at Discharge and Risk/Protective Factors',
        instruction: 'Describe current clinical status at discharge, including any documented safety/risk factors and protective factors. Do not infer absent/negative findings.',
        placeholder: 'At discharge, the client presented as...'
      },
      {
        key: 'aftercare_plan',
        title: 'Aftercare Plan and Referrals',
        instruction: 'Provide recommendations for continued care, relapse prevention, referrals, crisis/safety resources if documented, and follow-up plan.',
        placeholder: 'Aftercare recommendations include...'
      }
    ],
    version: 2
  },
  {
    key: 'Professional Letter',
    name: 'Professional Letter',
    category: 'Letters',
    sections: [
      {
        key: 'letterhead',
        title: 'Letterhead',
        instruction: 'Professional letterhead with contact information. Only include details that are explicitly provided. If details are missing, use italic placeholders for Name and Address, and include Phone:, Email:, Date: with blank values.',
        placeholder: '*Name*\n*Address*\nPhone: \nEmail: \nDate: '
      },
      {
        key: 'date',
        title: 'Date',
        instruction: 'The date the letter is written, if explicitly provided.',
        placeholder: 'Date'
      },
      {
        key: 'recipient',
        title: 'Recipient Information',
        instruction: 'Recipient name and address, only if explicitly provided. If missing, use italic placeholders for Name and Address.',
        placeholder: '*Name*\n*Address*'
      },
      {
        key: 'salutation',
        title: 'Salutation',
        instruction: 'Professional salutation, only if recipient details are explicitly provided.',
        placeholder: 'Dear [Recipient],'
      },
      {
        key: 'body',
        title: 'Body',
        instruction: 'The main content of the letter.',
        placeholder: 'The purpose of this letter is to...'
      },
      {
        key: 'closing',
        title: 'Closing',
        instruction: 'Professional closing. Use only explicitly provided name/title details.',
        placeholder: 'Sincerely,\n\n[Your Name]\n[Your Title]'
      }
    ],
    version: 1
  },
  {
    key: 'Test Interpretation',
    name: 'Test Interpretation',
    category: 'Reports',
    sections: [
      {
        key: 'demographic_information',
        title: 'Demographic Information',
        instruction: 'Basic client demographic information including age, gender, date of birth, educational background, employment status, and relevant background context.',
        placeholder: 'Age: \nGender: \nDOB: \nEducation: \n...'
      },
      {
        key: 'behavioral_observations',
        title: 'Behavioral Observations',
        instruction: 'Behavioral observations during the assessment including client\'s appearance, engagement level, effort, attention, cooperation, emotional regulation, response style, test-taking behavior, interaction patterns, and any notable behaviors that may impact test interpretation.',
        placeholder: 'During testing, the client demonstrated...'
      },
      {
        key: 'assessment_administered',
        title: 'Assessment Administered',
        instruction: 'Assessment instruments, tests, questionnaires, and evaluation methods administered, including test names, dates administered, and administration context.',
        placeholder: 'Assessments administered:\n- [Test Name] (Date)\n- [Test Name] (Date)'
      },
      {
        key: 'assessment_scores',
        title: 'Assessment Scores',
        instruction: `Assessment scores. ${ASSESSMENT_TABLE_REQUIREMENT}`,
        placeholder: 'Assessment,Subscale,Score Type,Value,Date\nPHQ-9,Total,Score,12,2024-01-15'
      },
      {
        key: 'results',
        title: 'Results',
        instruction: 'Narrative interpretation of test results including relevant ranges, overall strengths and weaknesses, and relative strengths and weaknesses. Interpret only the test scores explicitly provided (e.g., specific subtests, indices, percentiles, standard/scaled scores). Do not infer or add missing subtests/indices. Synthesize findings to identify patterns and clinical implications.',
        placeholder: 'Test results:\n[Test Name]: Score / Percentile / Interpretation'
      },
      {
        key: 'summary',
        title: 'Summary',
        instruction: 'Write a narrative that synthesizes all relevant documented findings into a coherent clinical picture. Connecting and integrating information that is present in the input is not inference; it is the purpose of this section. Draw explicit relationships across history, behavioral observations, measures/testing, and other documented sources. Build toward the primary clinical conclusions. This section should read as analysis, not source-by-source restatement. Use as many paragraphs as needed for clinical clarity: brief cases may need one paragraph; complex cases should use multiple.',
        placeholder: 'Summary of findings...'
      }
    ],
    version: 1
  },
  {
    key: 'Session Summary',
    name: 'Session Summary',
    category: 'Client-Facing',
    sections: [
      {
        key: 'session_overview',
        title: 'Session Overview',
        instruction: 'A brief, client-friendly overview of what was discussed in the session. Use accessible language, avoid clinical jargon, and focus on the main topics and themes covered. Write in second person ("you") to address the client directly.',
        placeholder: 'In today\'s session, we discussed...'
      },
      {
        key: 'key_takeaways',
        title: 'Key Takeaways',
        instruction: 'The most important insights, realizations, or learnings from the session that the client should remember. Present as clear, actionable points the client can reflect on. Use simple, encouraging language.',
        placeholder: '• You recognized that...\n• An important insight was...'
      },
      {
        key: 'homework',
        title: 'Between-Session Practice',
        instruction: 'Specific activities, exercises, or practices for the client to work on before the next session. Be concrete and specific about what to do, when to do it, and how. Frame as supportive suggestions rather than demands.',
        placeholder: 'Before our next session, try to:\n• Practice...\n• Notice when...'
      },
      {
        key: 'next_steps',
        title: 'Looking Ahead',
        instruction: 'Brief preview of what will be addressed in future sessions and any scheduling information. Keep the tone warm and forward-looking.',
        placeholder: 'In our next session, we plan to...'
      }
    ],
    version: 1
  },
  {
    key: 'Referral Letter',
    name: 'Referral Letter',
    category: 'Letters',
    sections: [
      {
        key: 'header',
        title: 'Header',
        instruction: 'Professional letterhead including your name, credentials, practice name, address, phone, email, and the date, but only when explicitly provided. If details are missing, use italic placeholders for Name and Address, and include Phone:, Email:, Date: with blank values.',
        placeholder: '*Name*\n*Address*\nPhone: \nEmail: \nDate: '
      },
      {
        key: 'recipient',
        title: 'Recipient',
        instruction: 'The receiving provider\'s name and address, only if explicitly provided. If missing, use italic placeholders for Name and Address.',
        placeholder: '*Name*\n*Address*'
      },
      {
        key: 'referral_reason',
        title: 'Reason for Referral',
        instruction: 'Clear statement of why you are referring this client, what services or evaluation you are requesting, and any specific questions you would like addressed. Be specific about the clinical need.',
        placeholder: 'I am referring [Client Name] for...'
      },
      {
        key: 'clinical_summary',
        title: 'Clinical Summary',
        instruction: 'Relevant clinical history, current presentation, diagnoses, treatments tried, and current functioning. Include only information pertinent to the referral. Maintain appropriate confidentiality.',
        placeholder: '[Client Name] is a [age]-year-old [gender] who has been in treatment for...'
      },
      {
        key: 'current_treatment',
        title: 'Current Treatment',
        instruction: 'Current treatment modalities, medications, frequency of sessions, and treatment goals. Note what has been effective and what challenges remain.',
        placeholder: 'Current treatment includes:\n• Therapy: [frequency, modality]\n• Medications: [if applicable]'
      },
      {
        key: 'closing',
        title: 'Closing',
        instruction: 'Professional closing with offer to provide additional information, coordinate care, or discuss the case. Include your signature block.',
        placeholder: 'Please feel free to contact me if you have any questions or need additional information.\n\nSincerely,\n\n[Your Name], [Credentials]'
      }
    ],
    version: 1
  },
  {
    key: 'Progress Summary',
    name: 'Progress Summary',
    category: 'Reports',
    sections: [
      {
        key: 'treatment_period',
        title: 'Treatment Period',
        instruction: 'The time period covered by this summary, including start and end dates, number of sessions, and treatment setting.',
        placeholder: 'Period: [Start Date] to [End Date]\nSessions: [Number]\nSetting: [Individual/Group/etc.]'
      },
      {
        key: 'presenting_concerns',
        title: 'Presenting Concerns',
        instruction: 'Brief recap of the original presenting problems and treatment goals established at the beginning of the review period.',
        placeholder: 'At the start of this period, the client presented with...'
      },
      {
        key: 'progress_toward_goals',
        title: 'Progress Toward Goals',
        instruction: 'Specific progress made toward each treatment goal. Include measurable outcomes where available, behavioral changes observed, and client-reported improvements.',
        placeholder: 'Goal 1: [Goal]\n• Progress: [Description]\n• Evidence: [Specific examples]'
      },
      {
        key: 'interventions_used',
        title: 'Interventions Used',
        instruction: 'Therapeutic interventions and techniques employed during this period, including the client\'s response to each.',
        placeholder: 'Interventions included:\n• [Intervention]: [Response/Effectiveness]'
      },
      {
        key: 'current_status',
        title: 'Current Status',
        instruction: 'Current clinical presentation, symptom severity, functional level, and overall assessment of the client\'s current state.',
        placeholder: 'Currently, the client demonstrates...'
      },
      {
        key: 'recommendations',
        title: 'Recommendations',
        instruction: 'Recommendations for continued treatment, including suggested frequency, focus areas, potential referrals, and updated treatment goals.',
        placeholder: 'Recommendations:\n• Continue [treatment] at [frequency]\n• Focus on...'
      }
    ],
    version: 1
  },
  {
    key: 'De-identify Document (Placeholders)',
    name: 'De-identify Document (Placeholders)',
    category: 'Utility',
    sections: [
      {
        key: 'content',
        title: 'Content to Deidentify',
        instruction: 'De-identify PHI and PII by replacing identifiers with clear bracketed placeholders. Preserve the narrative, section structure, and headings while ensuring the document cannot be linked to any individual. Replace every occurrence of names, dates, locations, institutions, contact details, IDs, and unique identifiers. Use placeholders like [CLIENT NAME], [PROVIDER NAME], [DATE], [LOCATION], [INSTITUTION], [RELATIVE], [PHONE], [EMAIL], and [ID]. Keep the writing fluent and sentence-based; place placeholders into normal prose instead of outputting awkward token swaps. Use both short replacement logic and full sentence rewrites so repeated identifiers are consistently replaced. If headings are present in the input, keep them in place; if headings are implied but not explicitly labeled, infer and add minimal headings that match the document structure. Do not add any new facts.',
        placeholder: 'Paste the document you want to de-identify here...'
      }
    ],
    version: 1
  },
  {
    key: 'De-identify Document (Keep Narrative)',
    name: 'De-identify Document (Keep Narrative)',
    category: 'Utility',
    sections: [
      {
        key: 'content',
        title: 'Content to Deidentify',
        instruction: 'De-identify PHI and PII by removing or generalizing identifiers without adding placeholders. Preserve the narrative, section structure, and headings while ensuring the document cannot be linked to any individual. Remove or generalize every occurrence of names, dates, locations, institutions, contact details, IDs, and unique identifiers. Rewrite naturally in normal prose rather than mechanically swapping in short generic fragments. For locations, prefer a concrete broader level like the state, region, or country when that is sufficient, rather than vague wording. Use both short replacement logic and full sentence rewrites so repeated identifiers are fully de-identified while the narrative stays readable. If headings are present in the input, keep them in place; if headings are implied but not explicitly labeled, infer and add minimal headings that match the document structure. Do not add any new facts.',
        placeholder: 'Paste the document you want to de-identify here...'
      }
    ],
    version: 1
  },
  {
    key: 'Summary Sheet',
    name: 'Summary Sheet',
    category: 'Client-Facing',
    sections: [
      {
        key: 'client_information',
        title: 'Client Information',
        instruction: 'Brief client information that applies to the entire summary sheet. Include only basic universal information relevant to the client (e.g., name, age, date of birth). Format can use colons (e.g., "Name: John, Age: 25"). Omit evaluator-specific details such as evaluator name, referral source, or other internal information that is not relevant to the client. Keep it brief and simple. Only include information explicitly provided.',
        placeholder: 'Name: \nAge: \nDate of Birth: \n...'
      },
      {
        key: 'test_results',
        title: 'Test Results',
        instruction: `Create a client-facing summary of test scores organized by psychological test. For each test administered, include: (1) The full name of the test as a heading, (2) A brief description of the overall purpose of the measure (keep it concise - one to two sentences maximum. Use information provided by the user in test measure info when available), (3) A simple, brief statement in plain language explaining how to interpret the scores for this test (e.g., "Scores are standard scores where 100 is average - higher scores indicate better performance" or "Scores are T-scores where 50 is average - scores above 65 may indicate concerns" - use simple, client-friendly language that someone without psychological testing knowledge can understand. Keep it brief and concise, use information provided by the user when available). Do NOT interpret the actual scores in this section - only explain how to interpret the score type/scale in simple terms. (4) ${ASSESSMENT_TABLE_REQUIREMENT} Include an Interpretation column with 1-3 word interpretations such as "clinically significant", "average", "above average", "below average", or measure-specific interpretation language provided by the user. Use the test measure information provided by the user for test descriptions and measure-specific interpretation language. Balance using measure-specific language with consistency across tests for readability. Present all information in table format only - no narrative text. Keep both the description and score interpretation guide brief and simple. Organize each test as a separate section with its heading, description, score interpretation guide, and table.`,
        placeholder: '[Test Name]\n[Brief description]\n[How to interpret scores]\n\n| Measure/Scale | Subscale | Scores | Interpretation |\n|--------------|----------|--------|----------------|\n| ... | ... | ... | ... |'
      }
    ],
    version: 1,
    meta: { clientFacing: true }
  }
];
