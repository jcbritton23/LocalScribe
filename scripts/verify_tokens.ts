#!/usr/bin/env tsx

import { readFileSync } from 'fs';
import { join } from 'path';

interface FigmaTokens {
  [key: string]: Record<string, any>;
}

function verifyTokens() {
  try {
    // Read the tokens file
    const tokensPath = join(__dirname, '..', 'packages', 'ui', 'tokens', 'figma.tokens.json');
    const tokensContent = readFileSync(tokensPath, 'utf-8');
    const tokens: FigmaTokens = JSON.parse(tokensContent);

    // Get top-level keys
    const keys = Object.keys(tokens);
    
    console.log(`Found keys: ${keys.join(',')}`);
    
    // Log the number of entries under each key
    keys.forEach((key, index) => {
      const entryCount = Object.keys(tokens[key]).length;
      console.log(`${key}: ${entryCount} vars`);
    });

    // Alternative approach: log each key individually to debug
    console.log('\nDebug - Individual key counts:');
    console.log(`color: ${Object.keys(tokens.color || {}).length} vars`);
    console.log(`radius: ${Object.keys(tokens.radius || {}).length} vars`);
    console.log(`space: ${Object.keys(tokens.space || {}).length} vars`);
    console.log(`font: ${Object.keys(tokens.font || {}).length} vars`);
    console.log(`shadow: ${Object.keys(tokens.shadow || {}).length} vars`);

  } catch (error) {
    console.error('Error reading tokens file:', error);
    process.exit(1);
  }
}

// Run the verification
verifyTokens();
