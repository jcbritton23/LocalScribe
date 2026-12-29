import React from 'react';
import { observer } from 'mobx-react-lite';
import { ThemeSwitcher } from './ThemeSwitcher';
import { getAvailableThemes, getCurrentTheme, getThemeLabel, setTheme } from '../utils/themeManager';
import './ThemeDemo.css';

export const ThemeDemo: React.FC = observer(() => {
  const currentTheme = getCurrentTheme();

  return (
    <div className="theme-demo">
      <div className="demo-header">
        <h1>Theme Demo</h1>
        <p>Current theme: <strong>{currentTheme}</strong></p>
        <ThemeSwitcher showPreview={true} />
      </div>

      <div className="demo-content">
        <div className="demo-section">
          <h2>Color Tokens</h2>
          <div className="color-tokens">
            <div className="color-token">
              <div className="color-preview bg-token"></div>
              <span className="token-name">Background</span>
              <span className="token-value">var(--color-bg)</span>
            </div>
            <div className="color-token">
              <div className="color-preview card-token"></div>
              <span className="token-name">Card</span>
              <span className="token-value">var(--color-card)</span>
            </div>
            <div className="color-token">
              <div className="color-preview text-token"></div>
              <span className="token-name">Text</span>
              <span className="token-value">var(--color-text)</span>
            </div>
            <div className="color-token">
              <div className="color-preview accent-token"></div>
              <span className="token-name">Accent</span>
              <span className="token-value">var(--color-accent)</span>
            </div>
          </div>
        </div>

        <div className="demo-section">
          <h2>UI Components</h2>
          <div className="ui-components">
            <button className="btn btn-primary">Primary Button</button>
            <button className="btn btn-secondary">Secondary Button</button>
            <button className="btn btn-danger">Danger Button</button>
            
            <div className="form-group">
              <label htmlFor="demo-input">Input Field</label>
              <input 
                type="text" 
                id="demo-input" 
                className="form-input" 
                placeholder="Generate something..."
              />
            </div>

            <div className="card">
              <h3>Sample Card</h3>
              <p>This is a sample card component that demonstrates the current theme's card styling.</p>
              <div className="card-actions">
                <button className="btn btn-sm btn-primary">Action</button>
                <button className="btn btn-sm btn-secondary">Cancel</button>
              </div>
            </div>
          </div>
        </div>

        <div className="demo-section">
          <h2>Theme Testing</h2>
          <div className="theme-testing">
            <p>You can test theme switching by:</p>
            <ol>
              <li>Using the theme switcher above</li>
              <li>Using the quick buttons below to preview each palette</li>
              <li>Refreshing to verify the selected theme persists from settings storage</li>
            </ol>
            
            <div className="console-demo">
              <h4>Quick Theme Buttons:</h4>
              <div className="console-commands">
                {getAvailableThemes().map((themeName) => (
                  <button
                    key={themeName}
                    className="console-btn"
                    onClick={() => void setTheme(themeName)}
                  >
                    {getThemeLabel(themeName)}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
});
