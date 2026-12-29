/**
 * Style Compiler for Writing Style Card
 * 
 * Converts 3-state dimension selections into natural language descriptors
 * that are inserted into user prompts (never system prompts).
 */

export interface StyleDimension {
  key: string;
  label: string;
  options: {
    [key: string]: string; // state name -> descriptor text
  };
}

export type StyleEnabledMap = Record<string, boolean>;

/**
 * Style dimensions with their 3-state options and descriptors
 */
export const styleDimensions: StyleDimension[] = [
  {
    key: 'length',
    label: 'Length',
    options: {
      'Concise': 'Keep sections concise. Summarize only what is provided; do not add new facts.',
      'Balanced': 'Use light clinical synthesis grounded in the provided material; do not add new facts.',
      'Detailed': 'Use fuller clinical synthesis grounded in the provided material; do not add new facts.'
    }
  },
  {
    key: 'language',
    label: 'Language',
    options: {
      'Simple': 'Plain-language terminology for broad readability.',
      'Balanced': 'Blend of accessible and clinical terminology.',
      'Technical': 'Specialized clinical vocabulary and diagnostic phrasing.'
    }
  },
  {
    key: 'patientReference',
    label: 'Patient Reference',
    options: {
      'Client': 'Refer to the individual as \'the client\' throughout documentation.',
      'Patient': 'Refer to the individual as \'the patient\' throughout documentation.'
    }
  },
  
];

/**
 * Get the descriptor text for a specific dimension state
 */
export function getStyleDescriptor(dimension: string, state: string): string {
  const dim = styleDimensions.find(d => d.key === dimension);
  if (!dim) return '';
  return dim.options[state] || '';
}

/**
 * Build style dimensions block format
 * Format: "Writing Style (apply these guidelines consistently throughout the note):\n\nLength: [Value] – [Description]\n..."
 * 
 * @param styleState Record mapping dimension keys to their selected state values
 * @param enabledDimensions Optional map of dimension keys to include
 * @returns Formatted style block string
 */
export function buildV2StyleBlock(
  styleState: Record<string, string>,
  enabledDimensions?: StyleEnabledMap
): string {
  const lines: string[] = [];

  const personTerm = (styleState.patientReference || 'Client').toLowerCase();
  
  // Process dimensions in order
  for (const dim of styleDimensions) {
    if (enabledDimensions && enabledDimensions[dim.key] !== true) {
      continue;
    }
    
    const state = styleState[dim.key];
    if (state) {
      const descriptor = getStyleDescriptor(dim.key, state);
      if (descriptor) {
        // Format: "Label: Value – Description"
        lines.push(`${dim.label}: ${state} – ${descriptor.split('{personTerm}').join(personTerm)}`);
      }
    }
  }
  
  if (lines.length === 0) {
    return '';
  }
  
  return `Writing Style (apply these guidelines consistently throughout the note):\n\n${lines.join('\n')}`;
}
