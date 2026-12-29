#!/usr/bin/env tsx

import { resolve } from 'path';
import { readFile, writeFile } from 'fs/promises';

interface TokenStructure {
  color?: Record<string, string>;
  radius?: Record<string, string>;
  space?: Record<string, string>;
  font?: Record<string, string>;
  shadow?: Record<string, string>;
  border?: Record<string, string>;
  dark?: {
    color?: Record<string, string>;
  };
}

async function buildTokens(): Promise<void> {
  try {
    console.log('Building CSS tokens...');
    
    const tokensPath = resolve(process.cwd(), 'figma.tokens.json');
    const outputPath = resolve(process.cwd(), 'build.css');
    
    // Read tokens file
    const tokensContent = await readFile(tokensPath, 'utf-8');
    const tokens: TokenStructure = JSON.parse(tokensContent);
    
    let css = '/* Auto-generated CSS tokens from Figma */\n\n';
    
    // Generate :root variables
    css += ':root {\n';
    
    // Add color variables
    if (tokens.color) {
      Object.entries(tokens.color).forEach(([name, value]) => {
        css += `  --color-${name}: ${value};\n`;
      });
      // Add overlay background variable
      css += '  --overlay-bg: rgba(0, 0, 0, 0.4);\n';
    }
    
    // Add radius variables
    if (tokens.radius) {
      Object.entries(tokens.radius).forEach(([name, value]) => {
        css += `  --radius-${name}: ${value};\n`;
      });
    }
    
    // Add space variables
    if (tokens.space) {
      Object.entries(tokens.space).forEach(([name, value]) => {
        css += `  --space-${name}: ${value};\n`;
      });
    }
    
    // Add font variables
    if (tokens.font) {
      Object.entries(tokens.font).forEach(([name, value]) => {
        css += `  --font-${name}: ${value};\n`;
      });
    }
    
    // Add shadow variables
    if (tokens.shadow) {
      Object.entries(tokens.shadow).forEach(([name, value]) => {
        css += `  --shadow-${name}: ${value};\n`;
      });
    }
    
    // Add border variables
    if (tokens.border) {
      Object.entries(tokens.border).forEach(([name, value]) => {
        css += `  --border-${name}: ${value};\n`;
      });
    }
    
    css += '}\n\n';
    
    // Generate dark theme if it exists
    if (tokens.dark && tokens.dark.color) {
      css += '[data-theme="dark"] {\n';
      
      Object.entries(tokens.dark.color).forEach(([name, value]) => {
        css += `  --color-${name}: ${value};\n`;
      });
      
      css += '}\n\n';
    }
    
    // Add utility classes for common patterns
    css += '/* Utility classes */\n';
    
    if (tokens.color) {
      css += '.bg-primary { background-color: var(--color-bg); }\n';
      css += '.text-primary { color: var(--color-text); }\n';
      css += '.bg-card { background-color: var(--color-card); }\n';
      css += '.text-accent { color: var(--color-accent); }\n';
    }
    
    if (tokens.radius) {
      css += '.rounded-sm { border-radius: var(--radius-sm); }\n';
      css += '.rounded-md { border-radius: var(--radius-md); }\n';
      css += '.rounded-lg { border-radius: var(--radius-lg); }\n';
    }
    
    if (tokens.space) {
      css += '.p-sm { padding: var(--space-sm); }\n';
      css += '.p-md { padding: var(--space-md); }\n';
      css += '.p-lg { padding: var(--space-lg); }\n';
      css += '.m-sm { margin: var(--space-sm); }\n';
      css += '.m-md { margin: var(--space-md); }\n';
      css += '.m-lg { margin: var(--space-lg); }\n';
    }
    
    if (tokens.shadow) {
      css += '.shadow-sm { box-shadow: var(--shadow-sm); }\n';
      css += '.shadow-md { box-shadow: var(--shadow-md); }\n';
      css += '.shadow-lg { box-shadow: var(--shadow-lg); }\n';
    }
    
    // Add new helper classes for radius, border, and text-state
    css += '\n/* Radius helper classes */\n';
    if (tokens.radius) {
      css += '.r-card { border-radius: var(--radius-card); }\n';
      css += '.r-panel { border-radius: var(--radius-panel); }\n';
      css += '.r-modal { border-radius: var(--radius-modal); }\n';
      css += '.r-input { border-radius: var(--radius-input); }\n';
      css += '.r-button { border-radius: var(--radius-button); }\n';
      css += '.r-pill { border-radius: var(--radius-pill); }\n';
    }
    
    css += '\n/* Text state helper classes */\n';
    if (tokens.color) {
      css += '.text-muted { color: var(--color-text-muted); }\n';
    }
    
    css += '\n/* Border helper classes */\n';
    if (tokens.border) {
      css += '.border-card { border: var(--border-card) solid rgba(0,0,0,.08); }\n';
      css += '.border-panel { border: var(--border-panel) solid rgba(0,0,0,.10); }\n';
      css += '.border-input { border: var(--border-input) solid rgba(0,0,0,.12); }\n';
    }
    
    // Write CSS file
    await writeFile(outputPath, css);
    
    console.log(`✅ CSS tokens written to ${outputPath}`);
    
    // Log available token families
    const families = Object.keys(tokens).filter(k => k !== 'dark');
    console.log('Available token families:', families.join(', '));
    
    if (tokens.dark) {
      console.log('✅ Dark theme CSS generated');
    } else {
      console.log('ℹ️  Single theme CSS generated (no dark mode)');
    }
    
  } catch (error) {
    console.error('❌ Error building tokens:', error);
    process.exit(1);
  }
}

// Run the script
buildTokens();
