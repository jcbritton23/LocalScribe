import React from 'react';
import { observer } from 'mobx-react-lite';
import {
  setTheme,
  getCurrentTheme,
  getAvailableThemes,
  getThemeLabel,
  getThemePreview,
  ThemeName
} from '../utils/themeManager';
import { getIconComponent } from '../utils/iconMapping';
import { Select, DropdownItem } from '../components/Select';

interface ThemeSwitcherProps {
  className?: string;
  showPreview?: boolean;
}

export const ThemeSwitcher: React.FC<ThemeSwitcherProps> = observer(({
  className = '',
  showPreview = true
}) => {
  const currentTheme = getCurrentTheme();
  const availableThemes = getAvailableThemes();

  // Helper function for Menu component
  const getThemeItems = (): DropdownItem[] => {
    return availableThemes.map(themeName => ({
      id: themeName,
      label: getThemeLabel(themeName),
      value: themeName,
      icon: React.createElement(getThemeIcon(themeName)),
      disabled: false
    }));
  };

  const handleThemeChange = async (themeName: ThemeName) => {
    await setTheme(themeName);
  };

  const getThemeIcon = (themeName: ThemeName) => {
    switch (themeName) {
      case 'notebook-sage':
        return getIconComponent('sun');
      case 'midnight-dark':
        return getIconComponent('moon');
      case 'cool-gray-light':
      case 'cool-gray-dark':
        return getIconComponent('droplets');
      case 'forest-light':
      case 'forest-dark':
        return getIconComponent('flower');
      case 'warm-neutral-light':
      case 'warm-neutral-dark':
        return getIconComponent('palette');
      default:
        return getIconComponent('palette');
    }
  };

  const ThemePreview: React.FC<{ themeName: ThemeName }> = ({ themeName }) => {
    const preview = getThemePreview(themeName);
    if (!preview) return null;

    return (
      <div className="theme-preview">
        <div 
          className="preview-bg" 
          style={{ '--preview-bg': preview.bg } as React.CSSProperties}
        />
        <div 
          className="preview-card" 
          style={{ '--preview-card': preview.card } as React.CSSProperties}
        />
        <div 
          className="preview-text" 
          style={{ '--preview-text': preview.text } as React.CSSProperties}
        />
        <div 
          className="preview-accent" 
          style={{ '--preview-accent': preview.accent } as React.CSSProperties}
        />
      </div>
    );
  };

  return (
    <div className={`theme-switcher ${className}`}>
      <Select
        items={getThemeItems()}
        value={currentTheme}
        onChange={(themeName) => handleThemeChange(themeName as ThemeName)}
        placeholder="Select theme..."
        width={160}
        className="template-select"
      />
    </div>
  );
});
