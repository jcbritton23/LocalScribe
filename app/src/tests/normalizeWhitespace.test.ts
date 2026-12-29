/**
 * Unit tests for normalizeWhitespace function.
 * Tests various model output quirks that need to be fixed for proper markdown rendering.
 * 
 * Run with: npx vitest run src/tests/normalizeWhitespace.test.ts
 */

// The normalizeWhitespace function (copied from StreamedMarkdown.tsx for testing)
function normalizeWhitespace(text: string): string {
  let normalized = text;
  
  // Fix missing space after colons before capital letters (but not in markdown headers)
  normalized = normalized.replace(/:([A-Z])(?!\n)/g, ': $1');

  // Fix missing space after bold label that includes colon inside the bold span
  normalized = normalized.replace(/(\*\*[^*\n]+:\*\*)(?!\s)([^\n])/g, '$1 $2');
  
  // Fix missing space after periods before capital letters
  normalized = normalized.replace(/([.!?])([A-Z])(?![#\d])/g, '$1 $2');
  
  // Fix lowercase-to-uppercase word boundaries (camelCase artifacts)
  normalized = normalized.replace(/([a-z])([A-Z][a-z])/g, '$1 $2');

  // Ensure markdown headers have a space after # marks (models sometimes emit "##Header")
  normalized = normalized.replace(/(#{1,6})(?=[A-Za-z])/g, '$1 ');
  
  // Ensure markdown headers have proper spacing (newline before # headers)
  // IMPORTANT: Don't match inside an existing header like "## Header".
  normalized = normalized.replace(/([^\n#])(\n?)(#{1,6}\s)/g, (match, before, newline, header) => {
    if (newline) return match;
    return before + '\n\n' + header;
  });
  
  // Ensure proper spacing after headers
  normalized = normalized.replace(/(#{1,6}\s+[^\n]+)(\n)([^\n#])/g, '$1\n\n$3');
  
  // Fix bold markers that got split across blocks/spaces.
  // Only tighten whitespace *inside* bold spans; never across newlines.
  normalized = normalized
    .split('\n')
    .map((line) => {
      let out = line;
      // "** text**" -> "**text**" (only when a closing "**" exists later on the line)
      out = out.replace(/\*\*\s+(?=[^*\n]*\*\*)/g, '**');
      // "**text **" -> "**text**" (only when preceded by an opening "**" on the line)
      out = out.replace(/(\*\*[^*\n]+?)\s+\*\*/g, '$1**');
      return out;
    })
    .join('\n');
  
  // Replace multiple consecutive spaces with single space (preserve line indentation)
  normalized = normalized
    .split('\n')
    .map((line) => {
      const match = line.match(/^([ \t]*)(.*)$/);
      if (!match) return line;
      const indent = match[1];
      const rest = match[2].replace(/[ \t]+/g, ' ');
      return indent + rest;
    })
    .join('\n');
  
  // Normalize excessive newlines
  normalized = normalized.replace(/\n{3,}/g, '\n\n');
  
  return normalized.trim();
}

// Test cases
describe('normalizeWhitespace', () => {
  describe('colon spacing', () => {
    it('adds space after colon before capital letter', () => {
      expect(normalizeWhitespace('Subjective:The patient')).toBe('Subjective: The patient');
    });
    
    it('adds newline after header when followed by content', () => {
      expect(normalizeWhitespace('## Section:\nContent')).toBe('## Section:\n\nContent');
    });
  });
  
  describe('period spacing', () => {
    it('adds space after period before capital letter', () => {
      expect(normalizeWhitespace('First sentence.Second sentence')).toBe('First sentence. Second sentence');
    });
    
    it('handles multiple sentences', () => {
      expect(normalizeWhitespace('One.Two.Three')).toBe('One. Two. Three');
    });
    
    it('preserves numbered lists', () => {
      expect(normalizeWhitespace('1. Item one\n2. Item two')).toBe('1. Item one\n2. Item two');
    });
  });
  
  describe('camelCase artifacts', () => {
    it('splits camelCase words', () => {
      expect(normalizeWhitespace('ThePatient presented')).toBe('The Patient presented');
    });
    
    it('handles multiple camelCase words', () => {
      expect(normalizeWhitespace('ClinicalAssessment shows goodProgress')).toBe('Clinical Assessment shows good Progress');
    });
    
    it('preserves intentional acronyms like PhD', () => {
      // PhD should not be split because 'h' is lowercase followed by 'D' uppercase
      // but our regex only matches lowercase followed by uppercase+lowercase
      expect(normalizeWhitespace('The PhD candidate')).toBe('The PhD candidate');
    });
  });
  
  describe('markdown header spacing', () => {
    it('adds newline before header when missing', () => {
      const input = 'Some text## Header';
      const expected = 'Some text\n\n## Header';
      expect(normalizeWhitespace(input)).toBe(expected);
    });
    
    it('preserves existing newline before header', () => {
      const input = 'Some text\n## Header';
      expect(normalizeWhitespace(input)).toBe('Some text\n## Header');
    });
    
    it('adds newline after header when followed by content', () => {
      const input = '## Header\nContent here';
      const expected = '## Header\n\nContent here';
      expect(normalizeWhitespace(input)).toBe(expected);
    });
  });
  
  describe('bold/italic markers', () => {
    it('removes space after opening bold marker', () => {
      expect(normalizeWhitespace('** text**')).toBe('**text**');
    });
    
    it('removes space before closing bold marker', () => {
      expect(normalizeWhitespace('**text **')).toBe('**text**');
    });

    it('does not remove newlines before bold', () => {
      const input = 'Sentence one.\n\n**Score Type/Scale**: Text';
      expect(normalizeWhitespace(input)).toBe(input);
    });
  });
  
  describe('whitespace normalization', () => {
    it('collapses multiple spaces', () => {
      expect(normalizeWhitespace('too    many   spaces')).toBe('too many spaces');
    });
    
    it('normalizes excessive newlines', () => {
      expect(normalizeWhitespace('para1\n\n\n\npara2')).toBe('para1\n\npara2');
    });
    
    it('trims leading/trailing whitespace', () => {
      expect(normalizeWhitespace('  content  ')).toBe('content');
    });
  });
  
  describe('list indentation', () => {
    it('preserves bullet list indentation', () => {
      expect(normalizeWhitespace('- Item one\n  - Nested item')).toBe('- Item one\n  - Nested item');
    });
    
    it('preserves numbered list indentation', () => {
      expect(normalizeWhitespace('1. Item one\n   a. Sub-item')).toBe('1. Item one\n   a. Sub-item');
    });
  });
  
  describe('real-world model outputs', () => {
    it('handles Qwen-style SOAP headers', () => {
      const input = '## Subjective:The patient reports feeling anxious.## Objective:Patient appears alert.';
      const result = normalizeWhitespace(input);
      expect(result).toContain('## Subjective:');
      expect(result).toContain(': The patient');
      expect(result).toContain('\n\n## Objective:');
    });
    
    it('handles Phi-4-mini compact output', () => {
      const input = '**Date:** 03/15/2024\n**Summary:**Pt reports improved mood.';
      const result = normalizeWhitespace(input);
      expect(result).toContain('**Summary:** Pt');
    });
  });
});

// Run tests if this file is executed directly
if (typeof describe === 'undefined') {
  console.log('Running manual tests...');
  
  const tests = [
    ['Subjective:The patient', 'Subjective: The patient'],
    ['First.Second', 'First. Second'],
    ['ThePatient presented', 'The Patient presented'],
    ['too    many   spaces', 'too many spaces'],
  ];
  
  let passed = 0;
  let failed = 0;
  
  for (const [input, expected] of tests) {
    const result = normalizeWhitespace(input);
    if (result === expected) {
      console.log(`✓ "${input}" => "${result}"`);
      passed++;
    } else {
      console.log(`✗ "${input}" => "${result}" (expected: "${expected}")`);
      failed++;
    }
  }
  
  console.log(`\nResults: ${passed} passed, ${failed} failed`);
}
