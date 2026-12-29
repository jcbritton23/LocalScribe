import type { TerminologyEntry } from '../services/referenceLibrariesService';

export interface TerminologyStarterPack {
  id: string;
  label: string;
  description: string;
  category: string;
  entries: TerminologyEntry[];
}

const musicTherapyEntries: TerminologyEntry[] = [
  {
    id: 'starter_mt_coreg_music',
    category: 'Music Therapy',
    aliases: ['coreg'],
    canonical: 'Co-regulation through music',
    definition: 'Using paced, responsive music to support regulation.'
  },
  {
    id: 'starter_mt_entrainment',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Entrainment',
    definition: 'Using rhythm to synchronize movement, breathing, attention, or affect.'
  },
  {
    id: 'starter_mt_affect_matching',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Affect matching',
    definition: 'Matching music to the client\'s affect before guiding change.'
  },
  {
    id: 'starter_mt_therapeutic_singing',
    category: 'Music Therapy',
    aliases: ['TS'],
    canonical: 'Therapeutic singing',
    definition: 'Using singing intentionally to support engagement, expression, recall, co-regulation, or skill practice.'
  },
  {
    id: 'starter_mt_therapeutic_improvisation',
    category: 'Music Therapy',
    aliases: ['improv'],
    canonical: 'Therapeutic improvisation',
    definition: 'Spontaneous music-making for expression, attunement, and processing.'
  },
  {
    id: 'starter_mt_songwriting',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Songwriting',
    definition: 'Creating lyrics or music to support expression, meaning, and coping.'
  },
  {
    id: 'starter_mt_lyric_analysis',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Lyric analysis',
    definition: 'Using song lyrics to explore themes, feelings, coping patterns, identity, or insight.'
  },
  {
    id: 'starter_mt_recreative_methods',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Re-creative music therapy',
    definition: 'Using familiar songs to support participation, memory, and connection.'
  },
  {
    id: 'starter_mt_receptive_listening',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Receptive music listening',
    definition: 'Intentional music listening for reflection, regulation, recall, or processing.'
  },
  {
    id: 'starter_mt_music_imagery',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Music and imagery',
    definition: 'Using music and imagery to support insight and processing.'
  },
  {
    id: 'starter_mt_relaxation',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Music-assisted relaxation',
    definition: 'Using music to support calming, breathing, and recovery after stress.'
  },
  {
    id: 'starter_mt_reminiscence',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Music-facilitated reminiscence',
    definition: 'Using familiar music to support recall, identity, and life review.'
  },
  {
    id: 'starter_mt_group_drumming',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Group drumming',
    definition: 'Shared rhythmic music-making for engagement, attention, and cohesion.'
  },
  {
    id: 'starter_mt_call_response',
    category: 'Music Therapy',
    aliases: ['call and response'],
    canonical: 'Call-and-response',
    definition: 'Structured musical turn-taking for attention and reciprocity.'
  },
  {
    id: 'starter_mt_iso_principle',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Iso principle',
    definition: 'Matching current arousal in music before guiding toward a new state.'
  },
  {
    id: 'starter_mt_preferred_music',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Preferred music',
    definition: 'Using client-preferred music to support engagement and rapport.'
  },
  {
    id: 'starter_mt_music_performance',
    category: 'Music Therapy',
    aliases: [],
    canonical: 'Therapeutic music performance',
    definition: 'Using performance or rehearsal to support confidence and expression.'
  },
  {
    id: 'starter_mt_ras',
    category: 'Music Therapy',
    aliases: ['RAS'],
    canonical: 'Rhythmic auditory stimulation',
    definition: 'NMT technique using rhythm to support gait timing and cadence.'
  },
  {
    id: 'starter_mt_pse',
    category: 'Music Therapy',
    aliases: ['PSE'],
    canonical: 'Patterned sensory enhancement',
    definition: 'NMT technique using music to cue posture and functional movement.'
  },
  {
    id: 'starter_mt_timp',
    category: 'Music Therapy',
    aliases: ['TIMP'],
    canonical: 'Therapeutic instrumental music performance',
    definition: 'NMT technique using instruments to practice functional movement.'
  },
  {
    id: 'starter_mt_mit',
    category: 'Music Therapy',
    aliases: ['MIT'],
    canonical: 'Melodic intonation therapy',
    definition: 'Using melody and rhythm to support expressive speech.'
  },
  {
    id: 'starter_mt_rsc',
    category: 'Music Therapy',
    aliases: ['RSC'],
    canonical: 'Rhythmic speech cuing',
    definition: 'Using rhythm to support speech timing and pacing.'
  }
];

const slpEntries: TerminologyEntry[] = [
  {
    id: 'starter_slp_receptive_language',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Receptive language',
    definition: 'Understanding spoken, written, or symbolic language.'
  },
  {
    id: 'starter_slp_expressive_language',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Expressive language',
    definition: 'Using language to express needs, ideas, and information.'
  },
  {
    id: 'starter_slp_pragmatic_language',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Pragmatic language',
    definition: 'Social use of language in interaction and conversation.'
  },
  {
    id: 'starter_slp_social_communication',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Social communication',
    definition: 'Functional communication in social contexts.'
  },
  {
    id: 'starter_slp_aac',
    category: 'Speech-Language Pathology',
    aliases: ['AAC'],
    canonical: 'Augmentative and Alternative Communication',
    definition: 'Communication supports such as picture systems, boards, or devices.'
  },
  {
    id: 'starter_slp_articulation',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Articulation',
    definition: 'Production of individual speech sounds with appropriate placement and clarity.'
  },
  {
    id: 'starter_slp_phonology',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Phonology',
    definition: 'Sound-system patterns and rules that affect how speech sounds are organized and used in words.'
  },
  {
    id: 'starter_slp_fluency',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Fluency',
    definition: 'Smoothness and flow of speech, including rate, effort, and continuity of verbal output.'
  },
  {
    id: 'starter_slp_stuttering',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Stuttering',
    definition: 'Speech disruptions such as repetitions, prolongations, or blocks that affect fluency and ease of speaking.'
  },
  {
    id: 'starter_slp_apraxia',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Apraxia of speech',
    definition: 'Motor planning difficulty that affects the ability to sequence and produce speech movements accurately.'
  },
  {
    id: 'starter_slp_dysarthria',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Dysarthria',
    definition: 'Speech impairment related to weakness, incoordination, or reduced control of the speech musculature.'
  },
  {
    id: 'starter_slp_dysphagia',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Dysphagia',
    definition: 'Difficulty with swallowing that may affect safety, efficiency, or tolerance of oral intake.'
  },
  {
    id: 'starter_slp_auditory_comprehension',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Auditory comprehension',
    definition: 'Understanding language that is heard, including questions, directions, and spoken narratives.'
  },
  {
    id: 'starter_slp_word_finding',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Word-finding',
    definition: 'Ability to retrieve specific vocabulary efficiently during communication.'
  },
  {
    id: 'starter_slp_language_formulation',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Language formulation',
    definition: 'Organizing thoughts into coherent spoken or written language with appropriate grammar and sequence.'
  },
  {
    id: 'starter_slp_semantics',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Semantics',
    definition: 'Word meanings and concept knowledge that support understanding and use of language.'
  },
  {
    id: 'starter_slp_syntax',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Syntax',
    definition: 'Rules for combining words into grammatically organized phrases and sentences.'
  },
  {
    id: 'starter_slp_morphology',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Morphology',
    definition: 'Use and understanding of the smallest meaningful parts of language, such as tense markers or plurals.'
  },
  {
    id: 'starter_slp_narrative_language',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Narrative language',
    definition: 'Ability to understand and produce organized stories or event descriptions with clear sequence and details.'
  },
  {
    id: 'starter_slp_cognitive_communication',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Cognitive-communication',
    definition: 'Communication abilities influenced by attention, memory, executive functioning, and problem solving.'
  },
  {
    id: 'starter_slp_voice',
    category: 'Speech-Language Pathology',
    aliases: [],
    canonical: 'Voice',
    definition: 'Quality, pitch, loudness, and endurance of vocal production during speech.'
  }
];

const otEntries: TerminologyEntry[] = [
  {
    id: 'starter_ot_adls',
    category: 'Occupational Therapy',
    aliases: ['ADLs'],
    canonical: 'Activities of daily living',
    definition: 'Basic self-care tasks such as dressing, bathing, toileting, grooming, and feeding.'
  },
  {
    id: 'starter_ot_iadls',
    category: 'Occupational Therapy',
    aliases: ['IADLs'],
    canonical: 'Instrumental activities of daily living',
    definition: 'More complex daily tasks such as meals, medications, and routines.'
  },
  {
    id: 'starter_ot_sensory_processing',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Sensory processing',
    definition: 'How sensory information is noticed, interpreted, and responded to across daily activities.'
  },
  {
    id: 'starter_ot_sensory_modulation',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Sensory modulation',
    definition: 'Regulating responses to sensory input so the client can remain organized and engaged.'
  },
  {
    id: 'starter_ot_self_regulation',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Self-regulation',
    definition: 'Managing arousal, attention, emotion, and behavior to support participation in daily routines.'
  },
  {
    id: 'starter_ot_bilateral_coordination',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Bilateral coordination',
    definition: 'Using both sides of the body together in a coordinated and efficient way.'
  },
  {
    id: 'starter_ot_fine_motor',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Fine motor coordination',
    definition: 'Coordinated hand and finger control needed for precision tasks such as writing, fastening, and tool use.'
  },
  {
    id: 'starter_ot_vmi',
    category: 'Occupational Therapy',
    aliases: ['VMI'],
    canonical: 'Visual-motor integration',
    definition: 'Coordinating visual input with motor output for tasks such as copying, drawing, and spacing on the page.'
  },
  {
    id: 'starter_ot_executive_functioning',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Executive functioning',
    definition: 'Planning, organization, initiation, inhibition, and self-monitoring.'
  },
  {
    id: 'starter_ot_motor_planning',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Motor planning',
    definition: 'Generating, sequencing, and carrying out new or multi-step motor actions efficiently.'
  },
  {
    id: 'starter_ot_postural_stability',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Postural stability',
    definition: 'Maintaining trunk and shoulder control to support sustained sitting, reach, hand use, and endurance.'
  },
  {
    id: 'starter_ot_hand_strength',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Hand strength',
    definition: 'Grip and pinch strength needed for functional manipulation of objects and tools.'
  },
  {
    id: 'starter_ot_functional_participation',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Functional participation',
    definition: 'Engagement in meaningful daily tasks, routines, and roles across home, school, work, and community settings.'
  },
  {
    id: 'starter_ot_transition_tolerance',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Transition tolerance',
    definition: 'Ability to shift between tasks, demands, or environments with manageable distress and support needs.'
  },
  {
    id: 'starter_ot_body_awareness',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Body awareness',
    definition: 'Awareness of body position, movement, and force to support coordination and safe participation.'
  },
  {
    id: 'starter_ot_praxis',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Praxis',
    definition: 'Ability to conceptualize, plan, and carry out novel or multi-step motor actions.'
  },
  {
    id: 'starter_ot_graphomotor_skills',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Graphomotor skills',
    definition: 'Motor and visual-motor abilities used for writing, spacing, pencil control, and written output.'
  },
  {
    id: 'starter_ot_handwriting',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Handwriting',
    definition: 'Functional written output involving letter formation, legibility, spacing, alignment, and endurance.'
  },
  {
    id: 'starter_ot_sensory_discrimination',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Sensory discrimination',
    definition: 'Ability to notice and interpret qualities of sensory input such as location, intensity, and form.'
  },
  {
    id: 'starter_ot_activities_tolerance',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Activity tolerance',
    definition: 'Ability to sustain attention, effort, and participation across functional tasks for an expected duration.'
  },
  {
    id: 'starter_ot_oculomotor_control',
    category: 'Occupational Therapy',
    aliases: [],
    canonical: 'Oculomotor control',
    definition: 'Coordinated visual tracking, shifting, and fixation needed for reading, copying, and functional visual tasks.'
  }
];

const ptEntries: TerminologyEntry[] = [
  {
    id: 'starter_pt_gait_training',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Gait training',
    definition: 'Targeted practice to improve walking pattern, safety, efficiency, and endurance.'
  },
  {
    id: 'starter_pt_functional_mobility',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Functional mobility',
    definition: 'Moving safely through daily environments and routines.'
  },
  {
    id: 'starter_pt_balance_training',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Balance training',
    definition: 'Activities designed to improve postural stability, equilibrium reactions, and fall safety.'
  },
  {
    id: 'starter_pt_postural_control',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Postural control',
    definition: 'Maintaining and adjusting body position for stability during sitting, standing, and movement.'
  },
  {
    id: 'starter_pt_rom',
    category: 'Physical Therapy',
    aliases: ['ROM'],
    canonical: 'Range of motion',
    definition: 'Amount of movement available at a joint or body region.'
  },
  {
    id: 'starter_pt_arom',
    category: 'Physical Therapy',
    aliases: ['AROM'],
    canonical: 'Active range of motion',
    definition: 'Joint movement produced by the client\'s own muscle activation.'
  },
  {
    id: 'starter_pt_prom',
    category: 'Physical Therapy',
    aliases: ['PROM'],
    canonical: 'Passive range of motion',
    definition: 'Joint movement provided by an outside force such as the therapist or gravity rather than active muscle effort.'
  },
  {
    id: 'starter_pt_mmt',
    category: 'Physical Therapy',
    aliases: ['MMT'],
    canonical: 'Manual muscle testing',
    definition: 'Clinical assessment of muscle strength through resisted movement and graded performance.'
  },
  {
    id: 'starter_pt_transfer_training',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Transfer training',
    definition: 'Practice moving between positions or surfaces such as sit-to-stand, bed, chair, or toilet transfers.'
  },
  {
    id: 'starter_pt_endurance_training',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Endurance training',
    definition: 'Building activity tolerance for sustained movement and functional participation over time.'
  },
  {
    id: 'starter_pt_weight_bearing',
    category: 'Physical Therapy',
    aliases: ['weight bearing'],
    canonical: 'Weight-bearing',
    definition: 'Accepting or shifting body weight through a limb or body part during posture and movement.'
  },
  {
    id: 'starter_pt_gross_motor_coordination',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Gross motor coordination',
    definition: 'Coordinated large-body movement used for mobility, play, exercise, and functional tasks.'
  },
  {
    id: 'starter_pt_stair_negotiation',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Stair negotiation',
    definition: 'Safe and efficient movement up and down stairs, often with attention to balance, sequencing, and support needs.'
  },
  {
    id: 'starter_pt_core_stability',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Core stability',
    definition: 'Trunk control and proximal stability that support posture, balance, and movement efficiency.'
  },
  {
    id: 'starter_pt_spasticity_management',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Spasticity management',
    definition: 'Interventions used to reduce the functional impact of increased muscle tone on movement and positioning.'
  },
  {
    id: 'starter_pt_bed_mobility',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Bed mobility',
    definition: 'Ability to reposition, roll, scoot, or transition in bed safely and effectively.'
  },
  {
    id: 'starter_pt_ambulation',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Ambulation',
    definition: 'Functional walking ability across surfaces, distances, and environments.'
  },
  {
    id: 'starter_pt_therapeutic_exercise',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Therapeutic exercise',
    definition: 'Structured exercise used to improve strength, mobility, endurance, balance, or motor control.'
  },
  {
    id: 'starter_pt_strength_training',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Strength training',
    definition: 'Intervention focused on improving force production for movement, posture, and functional tasks.'
  },
  {
    id: 'starter_pt_activity_tolerance',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Activity tolerance',
    definition: 'Ability to sustain physical activity with adequate endurance and recovery for functional participation.'
  },
  {
    id: 'starter_pt_sit_to_stand',
    category: 'Physical Therapy',
    aliases: [],
    canonical: 'Sit-to-stand transfer',
    definition: 'Functional transition from seated to standing with attention to strength, balance, and safety.'
  }
];

const neuropsychologyEntries: TerminologyEntry[] = [
  {
    id: 'starter_np_attention',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Attention',
    definition: 'Capacity to notice, sustain, and direct focus toward relevant information or tasks.'
  },
  {
    id: 'starter_np_sustained_attention',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Sustained attention',
    definition: 'Ability to maintain consistent focus over time without losing track of the task.'
  },
  {
    id: 'starter_np_selective_attention',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Selective attention',
    definition: 'Ability to focus on relevant information while filtering out competing distractions.'
  },
  {
    id: 'starter_np_divided_attention',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Divided attention',
    definition: 'Ability to allocate attention across more than one task or source of information.'
  },
  {
    id: 'starter_np_working_memory',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Working memory',
    definition: 'Holding and mentally manipulating information over a brief period to complete a task.'
  },
  {
    id: 'starter_np_processing_speed',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Processing speed',
    definition: 'Rate at which simple or routine information can be perceived, understood, and acted on accurately.'
  },
  {
    id: 'starter_np_executive_functioning',
    category: 'Neuropsychology',
    aliases: ['EF'],
    canonical: 'Executive functioning',
    definition: 'Higher-order skills such as planning, inhibition, flexibility, and self-monitoring.'
  },
  {
    id: 'starter_np_inhibition',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Inhibition',
    definition: 'Ability to suppress an automatic, impulsive, or no-longer-useful response.'
  },
  {
    id: 'starter_np_cognitive_flexibility',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Cognitive flexibility',
    definition: 'Ability to adapt thinking or behavior in response to changing demands, rules, or feedback.'
  },
  {
    id: 'starter_np_set_shifting',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Set shifting',
    definition: 'Ability to shift efficiently between tasks, mental sets, or response strategies.'
  },
  {
    id: 'starter_np_verbal_learning',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Verbal learning',
    definition: 'Encoding and acquisition of spoken or word-based information across repeated exposure.'
  },
  {
    id: 'starter_np_delayed_recall',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Delayed recall',
    definition: 'Ability to retrieve previously learned information after a time delay.'
  },
  {
    id: 'starter_np_recognition_memory',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Recognition memory',
    definition: 'Ability to identify previously learned material when it is presented again.'
  },
  {
    id: 'starter_np_visuospatial_functioning',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Visuospatial functioning',
    definition: 'Ability to perceive, analyze, and organize visual-spatial relationships and nonverbal patterns.'
  },
  {
    id: 'starter_np_premorbid_functioning',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Premorbid functioning',
    definition: 'Estimated level of cognitive functioning before injury, illness, or neurological change.'
  },
  {
    id: 'starter_np_encoding',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Encoding',
    definition: 'Initial learning process by which new information is registered for later recall or recognition.'
  },
  {
    id: 'starter_np_retention',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Retention',
    definition: 'Ability to store information over time after it has been learned.'
  },
  {
    id: 'starter_np_naming',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Confrontation naming',
    definition: 'Ability to retrieve and say the names of visually presented objects or pictures.'
  },
  {
    id: 'starter_np_verbal_fluency',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Verbal fluency',
    definition: 'Ability to generate words efficiently within a category or according to a letter-based rule.'
  },
  {
    id: 'starter_np_visuoconstruction',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Visuoconstruction',
    definition: 'Ability to reproduce or organize visual-spatial material into an accurate design or figure.'
  },
  {
    id: 'starter_np_initiation',
    category: 'Neuropsychology',
    aliases: [],
    canonical: 'Initiation',
    definition: 'Ability to begin tasks, generate responses, or get started without excessive prompting.'
  }
];

const psychologicalTestingEntries: TerminologyEntry[] = [
  {
    id: 'starter_testing_behavioral_observations',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Behavioral observations',
    definition: 'Observations of behavior, engagement, effort, and test-taking during evaluation.'
  },
  {
    id: 'starter_testing_response_style',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Response style',
    definition: 'Pattern in how a person answers items, including consistency, acquiescence, minimization, or exaggeration.'
  },
  {
    id: 'starter_testing_symptom_validity',
    category: 'Psychological Testing',
    aliases: ['SVT'],
    canonical: 'Symptom validity',
    definition: 'Evidence regarding whether reported symptoms appear credible and interpretable in the testing context.'
  },
  {
    id: 'starter_testing_performance_validity',
    category: 'Psychological Testing',
    aliases: ['PVT'],
    canonical: 'Performance validity',
    definition: 'Evidence regarding whether cognitive test performance is sufficiently valid for interpretation.'
  },
  {
    id: 'starter_testing_validity_scales',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Validity scales',
    definition: 'Scales designed to evaluate response consistency, symptom reporting style, or interpretability of test results.'
  },
  {
    id: 'starter_testing_norm_referenced',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Norm-referenced interpretation',
    definition: 'Interpreting scores by comparing them to a relevant normative sample rather than to absolute mastery criteria.'
  },
  {
    id: 'starter_testing_raw_score',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Raw score',
    definition: 'Direct score before conversion into norm-based or derived score metrics.'
  },
  {
    id: 'starter_testing_standard_score',
    category: 'Psychological Testing',
    aliases: ['SS'],
    canonical: 'Standard score',
    definition: 'Norm-based score typically centered at 100 with a standard deviation of 15.'
  },
  {
    id: 'starter_testing_t_score',
    category: 'Psychological Testing',
    aliases: ['T-score', 'T score'],
    canonical: 'T-score',
    definition: 'Norm-based score typically centered at 50 with a standard deviation of 10.'
  },
  {
    id: 'starter_testing_scaled_score',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Scaled score',
    definition: 'Norm-based score commonly centered at 10 with a standard deviation of 3.'
  },
  {
    id: 'starter_testing_percentile_rank',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Percentile rank',
    definition: 'Percentage of the normative sample scoring at or below a given score.'
  },
  {
    id: 'starter_testing_base_rate',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Base rate',
    definition: 'How common or uncommon a pattern, symptom, or score is in a relevant comparison group.'
  },
  {
    id: 'starter_testing_confidence_interval',
    category: 'Psychological Testing',
    aliases: ['CI'],
    canonical: 'Confidence interval',
    definition: 'Estimated range around a score that reflects measurement error and likely true-score variation.'
  },
  {
    id: 'starter_testing_composite_score',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Composite score',
    definition: 'Score derived from combining multiple subtests or scales into a broader summary index.'
  },
  {
    id: 'starter_testing_clinical_elevation',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Clinical elevation',
    definition: 'Score range suggesting a clinically meaningful level of concern relative to test norms or cutoffs.'
  },
  {
    id: 'starter_testing_subtest',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Subtest',
    definition: 'Individual component of a larger assessment used to measure a more specific skill or construct.'
  },
  {
    id: 'starter_testing_index_score',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Index score',
    definition: 'Derived score summarizing performance across related subtests within a broader domain.'
  },
  {
    id: 'starter_testing_test_battery',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Test battery',
    definition: 'Set of measures selected together to assess multiple domains or answer specific referral questions.'
  },
  {
    id: 'starter_testing_sem',
    category: 'Psychological Testing',
    aliases: ['SEM'],
    canonical: 'Standard error of measurement',
    definition: 'Estimate of score variability due to measurement error rather than true change in ability or symptoms.'
  },
  {
    id: 'starter_testing_qualitative_analysis',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Qualitative analysis',
    definition: 'Interpretation that considers process observations, error patterns, strategy use, and behavior in addition to scores.'
  },
  {
    id: 'starter_testing_converging_evidence',
    category: 'Psychological Testing',
    aliases: [],
    canonical: 'Converging evidence',
    definition: 'Consistent findings across multiple measures, informants, settings, or methods that support an interpretation.'
  }
];

const schoolPsychologyEntries: TerminologyEntry[] = [
  {
    id: 'starter_school_mtss',
    category: 'School Psychology',
    aliases: ['MTSS'],
    canonical: 'Multi-tiered system of supports',
    definition: 'Framework for tiered academic, behavioral, and social-emotional supports.'
  },
  {
    id: 'starter_school_rti',
    category: 'School Psychology',
    aliases: ['RTI'],
    canonical: 'Response to intervention',
    definition: 'Process of monitoring how a student responds to increasingly targeted instruction or intervention.'
  },
  {
    id: 'starter_school_progress_monitoring',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Progress monitoring',
    definition: 'Repeated measurement used to track student response to instruction or intervention over time.'
  },
  {
    id: 'starter_school_curriculum_based_measurement',
    category: 'School Psychology',
    aliases: ['CBM'],
    canonical: 'Curriculum-based measurement',
    definition: 'Brief academic probes used to measure skill growth and instructional response over time.'
  },
  {
    id: 'starter_school_psych_achievement_discrepancy',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Academic achievement',
    definition: 'Performance in school-related skill areas such as reading, writing, and mathematics.'
  },
  {
    id: 'starter_school_adaptive_behavior',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Adaptive behavior',
    definition: 'Conceptual, social, and practical daily-living skills used to function independently and safely.'
  },
  {
    id: 'starter_school_social_emotional_functioning',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Social-emotional functioning',
    definition: 'Emotional, behavioral, and interpersonal functioning that affects school participation and adjustment.'
  },
  {
    id: 'starter_school_executive_functioning',
    category: 'School Psychology',
    aliases: ['EF'],
    canonical: 'Executive functioning',
    definition: 'Skills such as planning, organization, inhibition, working memory, and self-monitoring that support school performance.'
  },
  {
    id: 'starter_school_behavior_rating_scales',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Behavior rating scales',
    definition: 'Standardized questionnaires used to gather information about behavior, attention, emotional concerns, or adaptive skills across settings.'
  },
  {
    id: 'starter_school_classroom_observation',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Classroom observation',
    definition: 'Direct observation of student behavior, engagement, and instructional context within the school environment.'
  },
  {
    id: 'starter_school_fba',
    category: 'School Psychology',
    aliases: ['FBA'],
    canonical: 'Functional behavioral assessment',
    definition: 'Process for identifying why a behavior is occurring.'
  },
  {
    id: 'starter_school_bip',
    category: 'School Psychology',
    aliases: ['BIP'],
    canonical: 'Behavior intervention plan',
    definition: 'Written plan to reduce problem behavior and teach replacement skills.'
  },
  {
    id: 'starter_school_pbis',
    category: 'School Psychology',
    aliases: ['PBIS'],
    canonical: 'Positive behavioral interventions and supports',
    definition: 'Schoolwide framework for promoting positive behavior, prevention, and tiered support.'
  },
  {
    id: 'starter_school_sld',
    category: 'School Psychology',
    aliases: ['SLD'],
    canonical: 'Specific learning disability',
    definition: 'Disability category involving significant difficulty in one or more academic skill areas despite appropriate instruction.'
  },
  {
    id: 'starter_school_seligibility',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Eligibility determination',
    definition: 'Team-based decision regarding whether evaluation data support qualification for special education services.'
  },
  {
    id: 'starter_school_sel',
    category: 'School Psychology',
    aliases: ['SEL'],
    canonical: 'Social-emotional learning',
    definition: 'Development of self-awareness, self-management, social awareness, relationship skills, and responsible decision-making.'
  },
  {
    id: 'starter_school_intervention_fidelity',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Intervention fidelity',
    definition: 'Extent to which an intervention is delivered as intended so response data can be interpreted accurately.'
  },
  {
    id: 'starter_school_consultation',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Consultation',
    definition: 'Collaborative problem-solving with educators, caregivers, or teams to support student functioning and intervention planning.'
  },
  {
    id: 'starter_school_transition_planning',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Transition planning',
    definition: 'Planning supports and goals for key school transitions, including grade changes, program changes, or postsecondary preparation.'
  },
  {
    id: 'starter_school_ecological_factors',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Ecological factors',
    definition: 'Environmental and contextual influences such as classroom demands, family context, peer relationships, and school climate.'
  },
  {
    id: 'starter_school_skill_deficit',
    category: 'School Psychology',
    aliases: [],
    canonical: 'Skill deficit',
    definition: 'Difficulty due to not yet having a skill, rather than failing to use a skill that is already present.'
  }
];

const abaBehaviorSupportEntries: TerminologyEntry[] = [
  {
    id: 'starter_aba_antecedent',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Antecedent',
    definition: 'What happens immediately before a behavior and may set the occasion for it.'
  },
  {
    id: 'starter_aba_behavior',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Behavior',
    definition: 'Observable and measurable action performed by the learner.'
  },
  {
    id: 'starter_aba_consequence',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Consequence',
    definition: 'What happens immediately after a behavior and may affect the likelihood of that behavior happening again.'
  },
  {
    id: 'starter_aba_reinforcement',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Reinforcement',
    definition: 'Consequence that increases the future likelihood of a behavior.'
  },
  {
    id: 'starter_aba_positive_reinforcement',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Positive reinforcement',
    definition: 'Increasing behavior by adding a preferred or meaningful consequence after the behavior occurs.'
  },
  {
    id: 'starter_aba_negative_reinforcement',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Negative reinforcement',
    definition: 'Increasing behavior by removing or reducing an aversive condition after the behavior occurs.'
  },
  {
    id: 'starter_aba_extinction',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Extinction',
    definition: 'Withholding the maintaining consequence for a behavior so that the behavior decreases over time.'
  },
  {
    id: 'starter_aba_prompting',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Prompting',
    definition: 'Providing cues or assistance to increase the likelihood of a correct response.'
  },
  {
    id: 'starter_aba_prompt_fading',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Prompt fading',
    definition: 'Gradually reducing prompts so the learner can respond more independently.'
  },
  {
    id: 'starter_aba_shaping',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Shaping',
    definition: 'Teaching a new skill by reinforcing closer and closer approximations of the target behavior.'
  },
  {
    id: 'starter_aba_chaining',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Chaining',
    definition: 'Teaching a multi-step skill by breaking it into smaller parts and linking those steps together.'
  },
  {
    id: 'starter_aba_generalization',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Generalization',
    definition: 'Using a learned skill across different settings, people, materials, or situations.'
  },
  {
    id: 'starter_aba_maintenance',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Maintenance',
    definition: 'Continuing to use a learned skill over time after direct teaching has decreased or ended.'
  },
  {
    id: 'starter_aba_fct',
    category: 'ABA / Behavior Support',
    aliases: ['FCT'],
    canonical: 'Functional communication training',
    definition: 'Teaching a communication response that serves the same function as a challenging behavior.'
  },
  {
    id: 'starter_aba_preference_assessment',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Preference assessment',
    definition: 'Structured method for identifying items, activities, or interactions that may function as reinforcers.'
  },
  {
    id: 'starter_aba_function_of_behavior',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Function of behavior',
    definition: 'Purpose a behavior serves, such as access, escape, attention, or sensory input.'
  },
  {
    id: 'starter_aba_replacement_behavior',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Replacement behavior',
    definition: 'Alternative behavior taught to serve the same function as a challenging behavior in a safer or more adaptive way.'
  },
  {
    id: 'starter_aba_differential_reinforcement',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Differential reinforcement',
    definition: 'Reinforcing a desired behavior while withholding reinforcement for a less desired behavior.'
  },
  {
    id: 'starter_aba_discrete_trial_training',
    category: 'ABA / Behavior Support',
    aliases: ['DTT'],
    canonical: 'Discrete trial training',
    definition: 'Structured teaching format using clear instructions, responses, and consequences in repeated trials.'
  },
  {
    id: 'starter_aba_natural_environment_teaching',
    category: 'ABA / Behavior Support',
    aliases: ['NET'],
    canonical: 'Natural environment teaching',
    definition: 'Teaching skills within ongoing routines, play, and naturally occurring opportunities.'
  },
  {
    id: 'starter_aba_token_economy',
    category: 'ABA / Behavior Support',
    aliases: [],
    canonical: 'Token economy',
    definition: 'System in which earned tokens are exchanged for backup reinforcers to strengthen target behaviors.'
  }
];

const cbtEntries: TerminologyEntry[] = [
  {
    id: 'starter_cbt_automatic_thoughts',
    category: 'CBT',
    aliases: [],
    canonical: 'Automatic thoughts',
    definition: 'Rapid, situation-linked thoughts that influence emotion and behavior.'
  },
  {
    id: 'starter_cbt_cognitive_distortions',
    category: 'CBT',
    aliases: [],
    canonical: 'Cognitive distortions',
    definition: 'Habitual errors in thinking such as catastrophizing, all-or-nothing thinking, or overgeneralization.'
  },
  {
    id: 'starter_cbt_cognitive_restructuring',
    category: 'CBT',
    aliases: [],
    canonical: 'Cognitive restructuring',
    definition: 'Identifying, examining, and modifying unhelpful thoughts or beliefs.'
  },
  {
    id: 'starter_cbt_core_beliefs',
    category: 'CBT',
    aliases: [],
    canonical: 'Core beliefs',
    definition: 'Deeply held beliefs about the self, others, or the world that shape interpretation of experience.'
  },
  {
    id: 'starter_cbt_intermediate_beliefs',
    category: 'CBT',
    aliases: [],
    canonical: 'Intermediate beliefs',
    definition: 'Underlying rules, assumptions, or attitudes that link core beliefs with automatic thoughts.'
  },
  {
    id: 'starter_cbt_behavioral_activation',
    category: 'CBT',
    aliases: ['BA'],
    canonical: 'Behavioral activation',
    definition: 'Increasing engagement in meaningful or rewarding activities to reduce avoidance and depressed mood.'
  },
  {
    id: 'starter_cbt_exposure',
    category: 'CBT',
    aliases: [],
    canonical: 'Exposure',
    definition: 'Planned and gradual contact with feared situations, thoughts, or sensations to reduce avoidance and anxiety.'
  },
  {
    id: 'starter_cbt_response_prevention',
    category: 'CBT',
    aliases: ['RP'],
    canonical: 'Response prevention',
    definition: 'Reducing or delaying rituals, checking, reassurance seeking, or other habitual coping responses after exposure.'
  },
  {
    id: 'starter_cbt_thought_record',
    category: 'CBT',
    aliases: [],
    canonical: 'Thought record',
    definition: 'Structured tool for examining a situation, emotions, automatic thoughts, evidence, and alternative perspectives.'
  },
  {
    id: 'starter_cbt_behavioral_experiment',
    category: 'CBT',
    aliases: [],
    canonical: 'Behavioral experiment',
    definition: 'Planned activity used to test a belief, prediction, or feared outcome in real life.'
  },
  {
    id: 'starter_cbt_socratic_questioning',
    category: 'CBT',
    aliases: [],
    canonical: 'Socratic questioning',
    definition: 'Guided questioning used to examine evidence, assumptions, and alternative viewpoints.'
  },
  {
    id: 'starter_cbt_safety_behaviors',
    category: 'CBT',
    aliases: [],
    canonical: 'Safety behaviors',
    definition: 'Actions used to prevent feared outcomes that can inadvertently maintain anxiety or avoidance.'
  },
  {
    id: 'starter_cbt_avoidance',
    category: 'CBT',
    aliases: [],
    canonical: 'Avoidance',
    definition: 'Escaping, postponing, or not entering situations, thoughts, or emotions that feel distressing.'
  },
  {
    id: 'starter_cbt_coping_skills',
    category: 'CBT',
    aliases: [],
    canonical: 'Coping skills',
    definition: 'Practical strategies for managing distress, solving problems, and responding more effectively.'
  },
  {
    id: 'starter_cbt_reappraisal',
    category: 'CBT',
    aliases: [],
    canonical: 'Cognitive reappraisal',
    definition: 'Reframing the meaning of a situation in a way that reduces emotional distress and increases flexibility.'
  }
];

const actEntries: TerminologyEntry[] = [
  {
    id: 'starter_act_psychological_flexibility',
    category: 'ACT',
    aliases: [],
    canonical: 'Psychological flexibility',
    definition: 'Ability to stay in contact with present experience and act in line with values, even when thoughts or feelings are difficult.'
  },
  {
    id: 'starter_act_cognitive_defusion',
    category: 'ACT',
    aliases: [],
    canonical: 'Cognitive defusion',
    definition: 'Stepping back from thoughts so they are experienced as mental events rather than literal truths that must control behavior.'
  },
  {
    id: 'starter_act_acceptance',
    category: 'ACT',
    aliases: [],
    canonical: 'Acceptance',
    definition: 'Making room for internal experiences without unnecessary struggle or avoidance.'
  },
  {
    id: 'starter_act_experiential_avoidance',
    category: 'ACT',
    aliases: [],
    canonical: 'Experiential avoidance',
    definition: 'Attempts to escape, suppress, or control internal experiences in ways that narrow behavior or functioning.'
  },
  {
    id: 'starter_act_values',
    category: 'ACT',
    aliases: [],
    canonical: 'Values',
    definition: 'Chosen life directions or qualities of action that provide meaning and guidance.'
  },
  {
    id: 'starter_act_values_clarification',
    category: 'ACT',
    aliases: [],
    canonical: 'Values clarification',
    definition: 'Process of identifying what matters most so behavior can be guided by personal values.'
  },
  {
    id: 'starter_act_committed_action',
    category: 'ACT',
    aliases: [],
    canonical: 'Committed action',
    definition: 'Values-based behavior carried out consistently, including small workable steps and persistence over time.'
  },
  {
    id: 'starter_act_present_moment_awareness',
    category: 'ACT',
    aliases: [],
    canonical: 'Present-moment awareness',
    definition: 'Flexible attention to what is happening here and now rather than getting pulled into automatic reactions.'
  },
  {
    id: 'starter_act_self_as_context',
    category: 'ACT',
    aliases: [],
    canonical: 'Self-as-context',
    definition: 'Perspective from which thoughts, feelings, and roles can be noticed without being reduced to them.'
  },
  {
    id: 'starter_act_fusion',
    category: 'ACT',
    aliases: [],
    canonical: 'Cognitive fusion',
    definition: 'Becoming entangled with thoughts so they dominate attention and behavior.'
  },
  {
    id: 'starter_act_willingness',
    category: 'ACT',
    aliases: [],
    canonical: 'Willingness',
    definition: 'Open stance toward making room for discomfort when doing so supports meaningful action.'
  },
  {
    id: 'starter_act_workability',
    category: 'ACT',
    aliases: [],
    canonical: 'Workability',
    definition: 'Evaluating whether a thought pattern or behavior actually helps move life in a useful direction.'
  },
  {
    id: 'starter_act_observer_self',
    category: 'ACT',
    aliases: [],
    canonical: 'Observer self',
    definition: 'Experiential perspective of noticing thoughts, feelings, and sensations without being defined by them.'
  },
  {
    id: 'starter_act_creative_hopelessness',
    category: 'ACT',
    aliases: [],
    canonical: 'Creative hopelessness',
    definition: 'Recognizing that repeated efforts to control inner experience may not be working, creating openness to a new approach.'
  },
  {
    id: 'starter_act_control_agenda',
    category: 'ACT',
    aliases: [],
    canonical: 'Control agenda',
    definition: 'Pattern of trying to control or eliminate unwanted internal experiences even when that strategy becomes costly.'
  }
];

const dbtEntries: TerminologyEntry[] = [
  {
    id: 'starter_dbt_wise_mind',
    category: 'DBT',
    aliases: [],
    canonical: 'Wise mind',
    definition: 'Balanced state that integrates emotion and reason to guide effective action.'
  },
  {
    id: 'starter_dbt_mindfulness',
    category: 'DBT',
    aliases: [],
    canonical: 'Mindfulness',
    definition: 'Intentional, present-focused awareness practiced with openness and reduced judgment.'
  },
  {
    id: 'starter_dbt_distress_tolerance',
    category: 'DBT',
    aliases: [],
    canonical: 'Distress tolerance',
    definition: 'Skills for surviving crisis and getting through intense emotion without making things worse.'
  },
  {
    id: 'starter_dbt_emotion_regulation',
    category: 'DBT',
    aliases: [],
    canonical: 'Emotion regulation',
    definition: 'Skills for understanding emotions, reducing vulnerability, and responding more effectively.'
  },
  {
    id: 'starter_dbt_interpersonal_effectiveness',
    category: 'DBT',
    aliases: [],
    canonical: 'Interpersonal effectiveness',
    definition: 'Skills for asking for needs, setting limits, and maintaining relationships and self-respect.'
  },
  {
    id: 'starter_dbt_chain_analysis',
    category: 'DBT',
    aliases: [],
    canonical: 'Chain analysis',
    definition: 'Step-by-step review of events, vulnerabilities, thoughts, feelings, and behaviors leading up to a target behavior.'
  },
  {
    id: 'starter_dbt_opposite_action',
    category: 'DBT',
    aliases: [],
    canonical: 'Opposite action',
    definition: 'Choosing an action opposite to an emotion-driven urge when the emotion or urge is not effective for the situation.'
  },
  {
    id: 'starter_dbt_radical_acceptance',
    category: 'DBT',
    aliases: [],
    canonical: 'Radical acceptance',
    definition: 'Fully acknowledging reality as it is in the present moment without approving of it or giving up on change.'
  },
  {
    id: 'starter_dbt_validation',
    category: 'DBT',
    aliases: [],
    canonical: 'Validation',
    definition: 'Communicating that an internal experience makes sense in context, even when behavior still needs to change.'
  },
  {
    id: 'starter_dbt_dialectics',
    category: 'DBT',
    aliases: [],
    canonical: 'Dialectics',
    definition: 'Holding seemingly opposite truths at the same time, such as acceptance and change.'
  },
  {
    id: 'starter_dbt_tipp',
    category: 'DBT',
    aliases: ['TIPP'],
    canonical: 'TIPP skills',
    definition: 'Crisis skills using temperature, intense exercise, paced breathing, and paired muscle relaxation to reduce acute arousal.'
  },
  {
    id: 'starter_dbt_please',
    category: 'DBT',
    aliases: ['PLEASE'],
    canonical: 'PLEASE skills',
    definition: 'Reducing vulnerability to emotion dysregulation by caring for physical health, sleep, eating, substances, and exercise.'
  },
  {
    id: 'starter_dbt_dear_man',
    category: 'DBT',
    aliases: ['DEAR MAN'],
    canonical: 'DEAR MAN',
    definition: 'Interpersonal effectiveness strategy for asking clearly, asserting needs, and increasing the likelihood of an effective response.'
  },
  {
    id: 'starter_dbt_give',
    category: 'DBT',
    aliases: ['GIVE'],
    canonical: 'GIVE',
    definition: 'Relationship effectiveness skills emphasizing gentleness, interest, validation, and an easy manner.'
  },
  {
    id: 'starter_dbt_fast',
    category: 'DBT',
    aliases: ['FAST'],
    canonical: 'FAST',
    definition: 'Self-respect effectiveness skills emphasizing fairness, reduced over-apology, sticking to values, and truthfulness.'
  }
];

const artTherapyEntries: TerminologyEntry[] = [
  {
    id: 'starter_art_image_making',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Image making',
    definition: 'Creating visual forms to express internal experience, narrative, symbol, or emotion through art materials.'
  },
  {
    id: 'starter_art_directive',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Directive art therapy',
    definition: 'Structured art intervention with clear prompts or tasks designed to support a specific therapeutic goal.'
  },
  {
    id: 'starter_art_nondirective',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Non-directive art therapy',
    definition: 'Open-ended art-making that emphasizes client choice, spontaneity, and self-directed expression.'
  },
  {
    id: 'starter_art_visual_journaling',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Visual journaling',
    definition: 'Combining image and reflection to document thoughts and emotional process.'
  },
  {
    id: 'starter_art_externalization',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Externalization',
    definition: 'Using art to make internal thoughts or feelings visible and explorable.'
  },
  {
    id: 'starter_art_containment',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Containment',
    definition: 'Using structure, boundaries, or image-based holding to help make overwhelming emotional material feel more manageable.'
  },
  {
    id: 'starter_art_symbolic_expression',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Symbolic expression',
    definition: 'Communicating ideas or emotional meaning through images, symbols, metaphor, and visual representation.'
  },
  {
    id: 'starter_art_process_over_product',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Process over product',
    definition: 'Therapeutic emphasis on the experience of making art rather than the finished appearance of the artwork.'
  },
  {
    id: 'starter_art_collage',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Collage',
    definition: 'Art-making method that uses selection, arrangement, and combination of materials to support reflection and expression.'
  },
  {
    id: 'starter_art_mask_making',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Mask making',
    definition: 'Art intervention used to explore identity, roles, self-presentation, and internal versus external experience.'
  },
  {
    id: 'starter_art_grounding_through_materials',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Grounding through art materials',
    definition: 'Using art materials to support regulation and present-moment focus.'
  },
  {
    id: 'starter_art_trauma_informed',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Trauma-informed art therapy',
    definition: 'Art therapy approach emphasizing safety, choice, pacing, and avoidance of overwhelming exposure to traumatic material.'
  },
  {
    id: 'starter_art_art_based_assessment',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Art-based assessment',
    definition: 'Using artwork, process observations, and client narrative to gather information relevant to therapeutic understanding.'
  },
  {
    id: 'starter_art_narrative_reframing',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Narrative reframing through art',
    definition: 'Using art-making to revise, reorganize, or re-author personal narratives and meaning.'
  },
  {
    id: 'starter_art_resource_image',
    category: 'Art Therapy',
    aliases: [],
    canonical: 'Resource image',
    definition: 'Created image that represents safety, support, strength, or coping and can be revisited during distress.'
  }
];

const danceMovementTherapyEntries: TerminologyEntry[] = [
  {
    id: 'starter_dmt_mirroring',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Mirroring',
    definition: 'Reflecting aspects of a client\'s movement to support attunement, empathy, and relational connection.'
  },
  {
    id: 'starter_dmt_kinesthetic_empathy',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Kinesthetic empathy',
    definition: 'Embodied understanding of another person through movement attunement.'
  },
  {
    id: 'starter_dmt_body_awareness',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Body awareness',
    definition: 'Awareness of body sensations, posture, tension, movement patterns, and internal states.'
  },
  {
    id: 'starter_dmt_grounding',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Grounding',
    definition: 'Movement or body-based strategies used to increase stability, orientation, and present-moment regulation.'
  },
  {
    id: 'starter_dmt_attunement',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Movement attunement',
    definition: 'Responsive adjustment of movement, rhythm, and presence to support relational safety and connection.'
  },
  {
    id: 'starter_dmt_movement_metaphor',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Movement metaphor',
    definition: 'Use of movement qualities or gestures to symbolize emotional themes, conflict, identity, or life experience.'
  },
  {
    id: 'starter_dmt_movement_observation',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Movement observation',
    definition: 'Clinical observation of posture, gesture, rhythm, and movement patterns.'
  },
  {
    id: 'starter_dmt_body_action_reflection',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Body action and reflection',
    definition: 'Alternating between movement experience and verbal reflection to deepen awareness and integration.'
  },
  {
    id: 'starter_dmt_movement_repertoire',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Movement repertoire',
    definition: 'Range of movement options available to a person for expression, regulation, interaction, and adaptation.'
  },
  {
    id: 'starter_dmt_rhythm_regulation',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Rhythm-based regulation',
    definition: 'Using rhythm, pacing, and repeated movement patterns to support regulation and organization.'
  },
  {
    id: 'starter_dmt_boundary_work',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Boundary work',
    definition: 'Movement exploration of interpersonal space, proximity, limits, and relational safety.'
  },
  {
    id: 'starter_dmt_group_synchrony',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Group synchrony',
    definition: 'Coordinated movement within a group to support cohesion, shared rhythm, and social connection.'
  },
  {
    id: 'starter_dmt_authentic_movement',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Authentic movement',
    definition: 'Practice of moving from internal impulse while being witnessed in a supportive, reflective therapeutic context.'
  },
  {
    id: 'starter_dmt_movement_patterning',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Movement patterning',
    definition: 'Recurring movement habits or organization styles that can reflect regulation, relationship, and coping patterns.'
  },
  {
    id: 'starter_dmt_sensorimotor_integration',
    category: 'Dance/Movement Therapy',
    aliases: [],
    canonical: 'Sensorimotor integration',
    definition: 'Coordinating sensation and movement to support functional organization.'
  }
];

export const terminologyStarterPacks: TerminologyStarterPack[] = [
  {
    id: 'music_therapy',
    label: 'Music Therapy',
    description: 'Definitions for common music-therapy interventions and process language.',
    category: 'Music Therapy',
    entries: musicTherapyEntries
  },
  {
    id: 'speech_language_pathology',
    label: 'Speech-Language Pathology',
    description: 'Definitions for communication, language, speech, and swallowing terminology.',
    category: 'Speech-Language Pathology',
    entries: slpEntries
  },
  {
    id: 'occupational_therapy',
    label: 'Occupational Therapy',
    description: 'Definitions for participation, regulation, sensory, and functional-skill terminology.',
    category: 'Occupational Therapy',
    entries: otEntries
  },
  {
    id: 'physical_therapy',
    label: 'Physical Therapy',
    description: 'Definitions for mobility, balance, range-of-motion, and movement-based terminology.',
    category: 'Physical Therapy',
    entries: ptEntries
  },
  {
    id: 'neuropsychology',
    label: 'Neuropsychology',
    description: 'Definitions for core neurocognitive domains and common interpretation concepts.',
    category: 'Neuropsychology',
    entries: neuropsychologyEntries
  },
  {
    id: 'psychological_testing',
    label: 'Psychological Testing',
    description: 'Definitions for test interpretation, score language, validity, and evaluation process terms.',
    category: 'Psychological Testing',
    entries: psychologicalTestingEntries
  },
  {
    id: 'school_psychology',
    label: 'School Psychology',
    description: 'Definitions for common school-based assessment, intervention, and eligibility language.',
    category: 'School Psychology',
    entries: schoolPsychologyEntries
  },
  {
    id: 'aba_behavior_support',
    label: 'ABA / Behavior Support',
    description: 'Definitions for common behavior-analytic and positive behavior support terminology.',
    category: 'ABA / Behavior Support',
    entries: abaBehaviorSupportEntries
  },
  {
    id: 'art_therapy',
    label: 'Art Therapy',
    description: 'Definitions for common art therapy methods, process language, and expressive arts concepts.',
    category: 'Art Therapy',
    entries: artTherapyEntries
  },
  {
    id: 'dance_movement_therapy',
    label: 'Dance/Movement Therapy',
    description: 'Definitions for common dance/movement therapy concepts, relational movement work, and body-based process language.',
    category: 'Dance/Movement Therapy',
    entries: danceMovementTherapyEntries
  },
  {
    id: 'cbt',
    label: 'CBT',
    description: 'Definitions for common cognitive-behavioral therapy concepts and intervention language.',
    category: 'CBT',
    entries: cbtEntries
  },
  {
    id: 'act',
    label: 'ACT',
    description: 'Definitions for common acceptance and commitment therapy concepts and process terms.',
    category: 'ACT',
    entries: actEntries
  },
  {
    id: 'dbt',
    label: 'DBT',
    description: 'Definitions for common dialectical behavior therapy concepts and skills language.',
    category: 'DBT',
    entries: dbtEntries
  }
];
