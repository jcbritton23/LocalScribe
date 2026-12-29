export interface ThemeColors {
  bg: string;
  card: string;
  text: string;
  accent: string;
}

export type ThemeName =
  | 'notebook-sage'
  | 'midnight-dark'
  | 'forest-light'
  | 'forest-dark'
  | 'warm-neutral-light'
  | 'warm-neutral-dark'
  | 'cool-gray-light'
  | 'cool-gray-dark';

interface ThemeDefinition {
  label: string;
  mode: 'light' | 'dark';
  preview: ThemeColors;
}

const THEME_ORDER: ThemeName[] = [
  'midnight-dark',
  'forest-dark',
  'warm-neutral-dark',
  'cool-gray-dark',
  'notebook-sage',
  'forest-light',
  'warm-neutral-light',
  'cool-gray-light'
];

const THEME_DEFINITIONS: Record<ThemeName, ThemeDefinition> = {
  'notebook-sage': {
    label: 'Notebook Sage (Default)',
    mode: 'light',
    preview: {
      bg: '#FEFBF3',
      card: '#FFF7E6',
      text: '#0F172A',
      accent: '#6E8F7A'
    }
  },
  'midnight-dark': {
    label: 'Midnight (Dark Mode)',
    mode: 'dark',
    preview: {
      bg: '#0F1419',
      card: '#1A1F26',
      text: '#E8E6E3',
      accent: '#6B8E8D'
    }
  },
  'forest-light': {
    label: 'Forest Green (Light)',
    mode: 'light',
    preview: {
      bg: '#F8FAF9',
      card: '#FFFFFF',
      text: '#1C2826',
      accent: '#2D5F4E'
    }
  },
  'forest-dark': {
    label: 'Forest Green (Dark Mode)',
    mode: 'dark',
    preview: {
      bg: '#0E1513',
      card: '#1A2520',
      text: '#E8F0ED',
      accent: '#4A8B73'
    }
  },
  'warm-neutral-light': {
    label: 'Warm Neutral (Light)',
    mode: 'light',
    preview: {
      bg: '#FAF7F2',
      card: '#FFFFFF',
      text: '#2E2B27',
      accent: '#837564'
    }
  },
  'warm-neutral-dark': {
    label: 'Warm Neutral (Dark Mode)',
    mode: 'dark',
    preview: {
      bg: '#171513',
      card: '#22201C',
      text: '#EFEAE3',
      accent: '#A89073'
    }
  },
  'cool-gray-light': {
    label: 'Cool Gray (Light)',
    mode: 'light',
    preview: {
      bg: '#FAFBFC',
      card: '#FFFFFF',
      text: '#1C2128',
      accent: '#5B6B7A'
    }
  },
  'cool-gray-dark': {
    label: 'Cool Gray (Dark Mode)',
    mode: 'dark',
    preview: {
      bg: '#0D1117',
      card: '#161B22',
      text: '#E6EDF3',
      accent: '#768A9F'
    }
  }
};

const LEGACY_RUNTIME_TOKENS = [
  '--color-bg',
  '--color-card',
  '--color-text',
  '--color-accent',
  '--color-text-muted',
  '--color-hover',
  '--color-accent-hover',
  '--color-border',
  '--color-card-hover',
  '--overlay-bg',
  '--color-accent-rgb',
  '--color-primary-rgb'
];

const LEGACY_THEME_MIGRATIONS: Record<string, ThemeName> = {
  dark: 'midnight-dark',
  light: 'notebook-sage',
  ocean: 'cool-gray-light',
  plum: 'warm-neutral-light',
  'graphite-dark': 'midnight-dark',
  'midnight-blue': 'midnight-dark',
  'sand-teal': 'forest-light',
  'ocean-teal': 'cool-gray-light'
};

class ThemeManager {
  private currentTheme: ThemeName = 'notebook-sage';

  constructor() {
    this.initializeTheme();
  }

  private initializeTheme(): void {
    const savedTheme = localStorage.getItem('theme');
    const resolvedTheme = this.resolveThemeName(savedTheme);
    if (resolvedTheme) {
      if (savedTheme !== resolvedTheme) {
        localStorage.setItem('theme', resolvedTheme);
      }
      void this.setTheme(resolvedTheme);
      return;
    }
    void this.setTheme('notebook-sage');
  }

  private resolveThemeName(theme: string | null): ThemeName | null {
    if (!theme) return null;
    if (this.isValidTheme(theme)) return theme;
    return LEGACY_THEME_MIGRATIONS[theme] ?? null;
  }

  private isValidTheme(theme: string): theme is ThemeName {
    return THEME_ORDER.includes(theme as ThemeName);
  }

  public getAvailableThemes(): ThemeName[] {
    return [...THEME_ORDER];
  }

  public getCurrentTheme(): ThemeName {
    return this.currentTheme;
  }

  public getThemeLabel(themeName: ThemeName): string {
    return THEME_DEFINITIONS[themeName].label;
  }

  public isDarkTheme(themeName: ThemeName = this.currentTheme): boolean {
    return THEME_DEFINITIONS[themeName].mode === 'dark';
  }

  public async setTheme(themeName: ThemeName): Promise<void> {
    if (!this.isValidTheme(themeName)) {
      console.warn(`Invalid theme: ${themeName}`);
      return;
    }

    this.currentTheme = themeName;
    localStorage.setItem('theme', themeName);
    this.applyTheme(themeName);
  }

  private applyTheme(themeName: ThemeName): void {
    const root = document.documentElement;
    for (const token of LEGACY_RUNTIME_TOKENS) {
      root.style.removeProperty(token);
    }
    root.setAttribute('data-theme-mode', THEME_DEFINITIONS[themeName].mode);

    if (themeName === 'notebook-sage') {
      root.removeAttribute('data-theme');
      return;
    }

    root.setAttribute('data-theme', themeName);
  }

  public getThemePreview(themeName: ThemeName): ThemeColors | null {
    return THEME_DEFINITIONS[themeName]?.preview || null;
  }
}

export const themeManager = new ThemeManager();

export const setTheme = (themeName: ThemeName) => themeManager.setTheme(themeName);
export const getCurrentTheme = () => themeManager.getCurrentTheme();
export const getAvailableThemes = () => themeManager.getAvailableThemes();
export const getThemeLabel = (themeName: ThemeName) => themeManager.getThemeLabel(themeName);
export const isDarkTheme = (themeName?: ThemeName) => themeManager.isDarkTheme(themeName);
export const getThemePreview = (themeName: ThemeName) => themeManager.getThemePreview(themeName);
