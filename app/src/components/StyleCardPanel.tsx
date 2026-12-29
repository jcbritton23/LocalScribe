import React, { useState, useEffect, useMemo } from 'react';
import { observer } from 'mobx-react-lite';
import { useStyleCardsStore } from '../stores/styleCardsStore';
import type { StyleCard, StyleDimensions } from '../stores/styleCardsStore';
import { useTemplateStore } from '../stores/templateStore';
import { Select, DropdownItem } from '../components/Select';
import { styleDimensions, buildV2StyleBlock, getStyleDescriptor } from '../prompting/styleCompiler';
import { licenseStore } from '../stores/licenseStore';
import { modelSettingsStore, getModelTier } from '../stores/modelSettingsStore';
import './StyleCardPanel.css';

interface StyleCardPanelProps {
  className?: string;
  onStyleChange?: (styleCard: StyleCard) => void;
  noteId?: string; // for per-note overrides
  showTemplatePairingControls?: boolean;
  initialPairingTemplateKey?: string;
}

export const StyleCardPanel: React.FC<StyleCardPanelProps> = observer(({
  className = '',
  onStyleChange,
  noteId,
  showTemplatePairingControls = false,
  initialPairingTemplateKey = ''
}) => {
  const styleCardsStore = useStyleCardsStore();
  const templateStore = useTemplateStore();
  const canUseCustomStyleInstructions = licenseStore.canUseFeature('custom_style_instructions');
  
  // Check if user is Studio tier with Pro model (for model tip)
  const currentModelTier = getModelTier(modelSettingsStore.currentModel?.name || '');
  const isUsingStudioModel = currentModelTier?.tier === 'studio';
  const showModelTip = canUseCustomStyleInstructions && !isUsingStudioModel;

  const [showSaveDialog, setShowSaveDialog] = useState(false);
  const [newPresetName, setNewPresetName] = useState('');
  const [newPresetDescription, setNewPresetDescription] = useState('');
  const [isPerNoteOverride, setIsPerNoteOverride] = useState(false);
  const [phraseDraft, setPhraseDraft] = useState('');
  const [editingPhrase, setEditingPhrase] = useState<string | null>(null);
  const [pairingTemplateKey, setPairingTemplateKey] = useState(initialPairingTemplateKey);
  const [isPairingPanelOpen, setIsPairingPanelOpen] = useState(false);

  const availableTemplateItems = useMemo<DropdownItem[]>(() => (
    templateStore.templates
      .filter(template => !template.meta?.deprecated && licenseStore.canUseTemplate(template.key))
      .map(template => ({
        id: template.id,
        label: template.name,
        value: template.key,
        group: template.category || 'Misc',
        badge: template.isCustom ? 'Custom' : undefined
      }))
  ), [templateStore.templates, licenseStore.entitlementTier]);

  useEffect(() => {
    if (!showTemplatePairingControls) return;
    if (pairingTemplateKey && availableTemplateItems.some(item => item.value === pairingTemplateKey)) return;
    setPairingTemplateKey(
      availableTemplateItems.find(item => item.value === initialPairingTemplateKey)?.value ||
      availableTemplateItems[0]?.value ||
      ''
    );
  }, [availableTemplateItems, initialPairingTemplateKey, pairingTemplateKey, showTemplatePairingControls]);

  const selectedPairingTemplate = pairingTemplateKey
    ? templateStore.getTemplateByKey(pairingTemplateKey)
    : null;
  const templatesPairedWithCurrentStyle = styleCardsStore.currentStyleCard
    ? templateStore.templates
      .filter(template => template.pairedWritingStyleId === styleCardsStore.currentStyleCard?.id)
      .map(template => ({ key: template.key, name: template.name }))
    : [];

  const totalPhraseChars = useMemo(() => {
    return (styleCardsStore.customText || '').length;
  }, [styleCardsStore.customText]);

  const phraseBudgetMax = 1200;

  useEffect(() => {
    // When switching presets/cards, don't carry a partially typed phrase over.
    setPhraseDraft('');
    setEditingPhrase(null);
  }, [styleCardsStore.currentStyleCard?.id]);

  // Compute compiled style block for live preview - shows exact format that will be used in prompt
  // NOTE: customDimensions is a MobX observable object whose reference doesn't change as keys update.
  // Compute on render so the preview always reflects the latest selection (e.g., client vs patient).
  const compiledStyleBlock = buildV2StyleBlock({
    ...(styleCardsStore.customDimensions as unknown as Record<string, string>)
  }, styleCardsStore.customEnabled);

  // Format preview text to match what will be inserted into the prompt
  const previewText = useMemo(() => {
    let preview = compiledStyleBlock || '';

    const custom = canUseCustomStyleInstructions ? (styleCardsStore.customText || '').trim() : '';
    if (custom) {
      preview = preview ? `${preview}\n\nAdditional style guidance: ${custom}` : `Additional style guidance: ${custom}`;
    }

    return preview || 'No active style instructions';
  }, [compiledStyleBlock, styleCardsStore.customText, canUseCustomStyleInstructions]);

  // Check if dimensions differ from current preset
  // Since component is wrapped in observer, MobX will automatically track property access
  // and re-render when any of these observable properties change
  const hasChanges = (() => {
    if (!styleCardsStore.currentStyleCard) return false;
    const current = styleCardsStore.currentStyleCard.dimensions;
    const custom = styleCardsStore.customDimensions;
    const currentEnabled: Partial<Record<keyof StyleDimensions, boolean>> =
      styleCardsStore.currentStyleCard.enabled || {};
    const customEnabled: Partial<Record<keyof StyleDimensions, boolean>> =
      styleCardsStore.customEnabled || {};
    const enabledChanged = Object.keys(customEnabled).some(key => {
      return customEnabled[key as keyof StyleDimensions] !== (currentEnabled[key as keyof StyleDimensions] ?? true);
    });
    return (
      current.length !== custom.length ||
      current.language !== custom.language ||
      current.patientReference !== custom.patientReference ||
      enabledChanged ||
      (styleCardsStore.currentStyleCard.customText || '') !== styleCardsStore.customText ||
      JSON.stringify(styleCardsStore.currentStyleCard.customPhrases || styleCardsStore.currentStyleCard.snippets || []) !==
      JSON.stringify(styleCardsStore.customPhrases || [])
    );
  })();

  const canSaveChanges = !!styleCardsStore.currentStyleCard?.isCustom && !styleCardsStore.currentStyleCard?.isPreset;

  const presetItems = (): DropdownItem[] => {
    const items: DropdownItem[] = [];

    styleCardsStore.presetStyleCards.forEach((card: StyleCard) => {
      items.push({ id: card.id, label: card.name, value: card.id, description: card.description });
    });
    styleCardsStore.customStyleCards.forEach((card: StyleCard) => {
      items.push({ id: card.id, label: `${card.name} (Custom)`, value: card.id, description: card.description, badge: 'Custom' });
    });
    return items;
  };

  const handlePresetChange = (id: string) => {
    const selected = styleCardsStore.getStyleCardById(id);
    if (selected) {
      styleCardsStore.setCurrentStyleCard(selected);
      onStyleChange?.(selected);
    }
  };

  const pairCurrentStyleWithTemplate = () => {
    if (!selectedPairingTemplate || !styleCardsStore.currentStyleCard) return;
    templateStore.setTemplatePairedWritingStyle(selectedPairingTemplate.key, styleCardsStore.currentStyleCard.id);
  };

  const removeTemplatePairing = (templateKey?: string) => {
    const keyToClear = templateKey || selectedPairingTemplate?.key;
    if (!keyToClear) return;
    templateStore.clearTemplatePairedWritingStyle(keyToClear);
  };

  const currentStyleName = styleCardsStore.currentStyleCard?.name || 'current style';

  const updateDimension = <K extends keyof StyleDimensions>(key: K, value: StyleDimensions[K]) => {
    styleCardsStore.updateDimension(key, value);
  };

  const setDimensionEnabled = <K extends keyof StyleDimensions>(key: K, enabled: boolean) => {
    styleCardsStore.setDimensionEnabled(key, enabled);
  };

  const saveAsPreset = () => {
    if (!newPresetName.trim()) return;
    const preset = styleCardsStore.saveAsPreset(newPresetName.trim(), newPresetDescription.trim() || undefined);
    onStyleChange?.(preset);
    setShowSaveDialog(false);
    setNewPresetName('');
    setNewPresetDescription('');
    setIsPerNoteOverride(false);
  };

  const saveChangesToCurrent = () => {
    if (!canSaveChanges) return;
    styleCardsStore.updateCurrentCustomCard();
    if (styleCardsStore.currentStyleCard) {
      onStyleChange?.(styleCardsStore.currentStyleCard);
    }
  };

  const saveAsNoteOverride = () => {
    if (!noteId || !newPresetName.trim()) return;
    const override: StyleCard = {
      id: `note-${noteId}-${Date.now()}`,
      name: newPresetName.trim(),
      isCustom: true,
      isPreset: false,
      description: newPresetDescription.trim() || `Note-specific style: ${newPresetName.trim()}`,
      dimensions: { ...styleCardsStore.customDimensions },
      enabled: { ...styleCardsStore.customEnabled },
      customText: styleCardsStore.customText || undefined,
      customPhrases: styleCardsStore.customPhrases.length > 0 ? [...styleCardsStore.customPhrases] : undefined
    };
    styleCardsStore.styleCards.push(override);
    styleCardsStore.setCurrentStyleCard(override);
    onStyleChange?.(override);
    setShowSaveDialog(false);
    setNewPresetName('');
    setNewPresetDescription('');
    setIsPerNoteOverride(false);
  };

  // Render 3-state segmented button control for a dimension
  const renderDimensionControl = (dimension: typeof styleDimensions[0]) => {
    const currentValue = styleCardsStore.customDimensions[dimension.key as keyof StyleDimensions];
    const presetValue = styleCardsStore.currentStyleCard?.dimensions[dimension.key as keyof StyleDimensions];
    const isEnabled = styleCardsStore.customEnabled[dimension.key as keyof StyleDimensions] !== false;
    const presetEnabled = styleCardsStore.currentStyleCard?.enabled?.[dimension.key as keyof StyleDimensions] ?? true;
    const changed = currentValue !== presetValue || isEnabled !== presetEnabled;

    // Get the three option keys in order: Option A, Balanced, Option B
    // For each dimension, Balanced is always the middle option
    // Use deterministic order based on dimension definition
    const balanced = 'Balanced';
    let optionA: string;
    let optionB: string;

    // Determine order deterministically based on dimension key
    // Button order: [Option A] | [Balanced] | [Option B]
    if (dimension.key === 'patientReference') {
      // Patient Reference: Client | Patient
      optionA = 'Client';
      optionB = 'Patient';
    } else if (dimension.key === 'length') {
      // Length: Concise | Balanced | Detailed
      optionA = 'Concise';
      optionB = 'Detailed';
    } else if (dimension.key === 'language') {
      // Language: Simple | Balanced | Technical
      optionA = 'Simple';
      optionB = 'Technical';
    } else if (dimension.key === 'depth') {
      // Depth: Surface | Balanced | Interpretive
      optionA = 'Surface';
      optionB = 'Interpretive';
    } else if (dimension.key === 'format') {
      // Format: Narrative | Balanced | Lists
      optionA = 'Narrative';
      optionB = 'Lists';
    } else {
      // Fallback: use Object.keys() but ensure Balanced is in middle
      const allOptions = Object.keys(dimension.options);
      optionA = allOptions.find(k => k !== 'Balanced') || allOptions[0];
      optionB = allOptions.find(k => k !== 'Balanced' && k !== optionA) || allOptions[allOptions.length - 1];
    }

    // Helper function to format button label for display
    // Handles special cases like compact label text for button UI
    const formatButtonLabel = (option: string): string => {
      if (option === 'Balanced') return 'Balanced';
      // All other options display as-is
      return option;
    };

    // Get descriptor for current selection
    const currentDescriptor = dimension.options[currentValue] || '';

    const hasBalanced = Object.prototype.hasOwnProperty.call(dimension.options, balanced);

    return (
      <div
        key={dimension.key}
        className={`style-dimension ${changed ? 'modified' : ''} ${isEnabled ? '' : 'disabled'}`}
      >
        <div className="dimension-header">
          <label className="dimension-label" htmlFor={`style-dimension-enabled-${dimension.key}`}>
            {dimension.label}
          </label>
          <label className="dimension-toggle">
            <input
              id={`style-dimension-enabled-${dimension.key}`}
              type="checkbox"
              checked={isEnabled}
              onChange={(e) => setDimensionEnabled(dimension.key as keyof StyleDimensions, e.target.checked)}
            />
            <span className="dimension-toggle-label">Enabled</span>
          </label>
        </div>
        <div className={`segmented-control ${isEnabled ? '' : 'disabled'}`}>
          <button
            className={`segment-button ${currentValue === optionA ? 'active' : ''}`}
            onClick={() => updateDimension(dimension.key as keyof StyleDimensions, optionA as any)}
            title={dimension.options[optionA]}
            disabled={!isEnabled}
          >
            {formatButtonLabel(optionA)}
          </button>
          {hasBalanced && (
            <button
              className={`segment-button ${currentValue === balanced ? 'active' : ''}`}
              onClick={() => updateDimension(dimension.key as keyof StyleDimensions, balanced as any)}
              title={dimension.options[balanced]}
              disabled={!isEnabled}
            >
              Balanced
            </button>
          )}
          <button
            className={`segment-button ${currentValue === optionB ? 'active' : ''}`}
            onClick={() => updateDimension(dimension.key as keyof StyleDimensions, optionB as any)}
            title={dimension.options[optionB]}
            disabled={!isEnabled}
          >
            {formatButtonLabel(optionB)}
          </button>
        </div>
        {/* Always show descriptor text below the control */}
        {currentDescriptor && (
          <div className={`dimension-descriptor ${isEnabled ? '' : 'disabled-text'}`}>
            {currentDescriptor}
          </div>
        )}
      </div>
    );
  };

  // OLD SLIDER-BASED UI - COMMENTED OUT FOR REFERENCE
  // const renderSlider = (key: keyof StyleSliders, label: string, description: string) => {
  //   const value = styleCardsStore.customSliders[key];
  //   const presetValue = styleCardsStore.currentStyleCard?.sliders[key] ?? 50;
  //   const changed = value !== presetValue;
  //   return (
  //     <div key={key} className={`style-slider ${changed ? 'modified' : ''}`}>
  //       <label className="slider-label">{label}</label>
  //       <input
  //         type="range"
  //         min="0"
  //         max="100"
  //         key={`slider-${key}-${styleCardsStore.slidersVersion}`}
  //         value={value}
  //         onChange={(e) => updateSlider(key, parseInt(e.target.value))}
  //         className="slider-input"
  //       />
  //       <div className="slider-values">
  //         <span className="slider-value">{value}</span>
  //         {changed && <span className="preset-value">({presetValue})</span>}
  //       </div>
  //       <div className="slider-labels">
  //         <span className="slider-min">{minLabel(key)}</span>
  //         <span className="slider-max">{maxLabel(key)}</span>
  //       </div>
  //       <p className="slider-description">{description}</p>
  //     </div>
  //   );
  // };

  return (
    <div className={`style-card-panel ${className}`}>
      <div className="style-top-controls">
        <div className="style-top-group preset-section">
          <h3>Style Presets</h3>
          <div className="preset-controls-main">
            <div className="preset-dropdown">
              <Select
                items={presetItems()}
                value={styleCardsStore.currentStyleCard?.id || ''}
                onChange={handlePresetChange}
                placeholder="Select style preset..."
                className="compact"
                width="anchor"
              />
            </div>
            <button
              className="btn btn-secondary btn-sm"
              onClick={() => {
                styleCardsStore.resetToCurrent();
              }}
              disabled={!styleCardsStore.currentStyleCard || !hasChanges}
            >
              Reset to Preset
            </button>
            {canSaveChanges && (
              <button
                className="btn btn-primary btn-sm"
                onClick={saveChangesToCurrent}
                disabled={!hasChanges}
                title="Save changes to this custom style"
              >
                Save Style Changes
              </button>
            )}
            <button className="btn btn-primary btn-sm" onClick={() => setShowSaveDialog(true)}>Save Style as New</button>
          </div>
        </div>

        {showTemplatePairingControls && (
          <div className="style-top-group template-pairing-section">
            <h3>Template Pairing</h3>
            <div className="template-pairing-entry">
              <button
                type="button"
                className="btn btn-secondary btn-sm"
                onClick={() => setIsPairingPanelOpen((open) => !open)}
              >
                Pair this style with a template
              </button>
            </div>
          </div>
        )}
      </div>

      {showTemplatePairingControls && isPairingPanelOpen && (
        <div className="template-pairing-panel">
          <div className="template-pairing-panel-header">
            <div>
              <div className="template-pairing-title">Choose Template</div>
              <div className="template-pairing-subtitle">
                {`Pair "${currentStyleName}" with a template.`}
              </div>
            </div>
            <button
              type="button"
              className="template-pairing-close"
              onClick={() => setIsPairingPanelOpen(false)}
              aria-label="Close template pairing"
            >
              ×
            </button>
          </div>
          <div className="template-pairing-row">
            <span className="template-pairing-label">Template:</span>
            <div className="template-pairing-dropdown">
              <Select
                items={availableTemplateItems}
                value={pairingTemplateKey}
                onChange={setPairingTemplateKey}
                placeholder="Choose template"
                className="compact"
                width="anchor"
              />
            </div>
            <div className="template-pairing-status">
              <span className="template-pairing-status-label">Currently paired with:</span>
              {templatesPairedWithCurrentStyle.length > 0 ? (
                <div className="template-pairing-chips">
                  {templatesPairedWithCurrentStyle.map(template => (
                    <span key={template.key} className="template-pairing-chip">
                      {template.name}
                      <button
                        type="button"
                        className="template-pairing-chip-remove"
                        onClick={() => removeTemplatePairing(template.key)}
                        aria-label={`Remove ${template.name} pairing`}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                </div>
              ) : (
                <span>None</span>
              )}
            </div>
          </div>
          <div className="template-pairing-actions">
            <button
              type="button"
              className="btn btn-primary btn-sm"
              onClick={pairCurrentStyleWithTemplate}
              disabled={!selectedPairingTemplate || !styleCardsStore.currentStyleCard}
            >
              Pair
            </button>
          </div>
        </div>
      )}

      <div className="dimensions-section">
        <details className="style-advanced-controls">
          <summary>Advanced style adjustments</summary>
          <p className="style-advanced-help">Adjust individual dimensions or add reusable style instructions.</p>

        <div className="style-dimensions">
          {/* Left column: First 4 dimensions */}
          <div className="style-dimensions-left">
            {styleDimensions.slice(0, 4).map(dim => renderDimensionControl(dim))}
          </div>

          {/* Right column: Last 3 dimensions + Custom Instructions */}
          <div className="style-dimensions-right">
            {styleDimensions.slice(4).map(dim => renderDimensionControl(dim))}

            {/* Custom Writing Style Instructions */}
            {canUseCustomStyleInstructions ? (
              <div className="custom-text-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <h3 style={{ margin: 0 }}>Custom Writing Style Instructions</h3>
                  <span style={{ fontSize: 11, color: 'var(--color-text-muted)', whiteSpace: 'nowrap' }}>{totalPhraseChars}/{phraseBudgetMax}</span>
                </div>
                <div className="custom-text-container">
                  {/* Textarea + Add button inline row */}
                  <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                    <textarea
                      id="custom-style-text"
                      value={phraseDraft}
                      onChange={(e) => setPhraseDraft(e.target.value)}
                      placeholder="Type an instruction phrase..."
                      className="custom-text-textarea"
                      maxLength={phraseBudgetMax}
                      rows={2}
                      style={{ flex: 1, minHeight: 48, resize: 'none' }}
                    />
                    {editingPhrase ? (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                        <button
                          className="btn btn-primary btn-sm"
                          onClick={() => {
                            styleCardsStore.updatePhrase(editingPhrase, phraseDraft);
                            setPhraseDraft('');
                            setEditingPhrase(null);
                          }}
                          disabled={!phraseDraft.trim()}
                        >
                          Update
                        </button>
                        <button
                          className="btn btn-secondary btn-sm"
                          onClick={() => {
                            setPhraseDraft('');
                            setEditingPhrase(null);
                          }}
                        >
                          Cancel
                        </button>
                      </div>
                    ) : (
                      <button
                        className="btn btn-secondary btn-sm"
                        onClick={() => {
                          styleCardsStore.addPhrase(phraseDraft);
                          setPhraseDraft('');
                        }}
                        disabled={!phraseDraft.trim()}
                      >
                        Add
                      </button>
                    )}
                  </div>

                  {/* Warning + error inline */}
                  <div className="custom-style-warning" style={{ marginTop: 4 }}>
                    Custom style instructions can affect accuracy and hallucination risk. Prefer small changes.
                    {showModelTip && (
                      <span style={{ display: 'block', marginTop: 4 }}>
                        💡 <strong>For custom instructions</strong>: The Studio Model (4B) handles complex style guidance better than the current Pro Model (2B).
                      </span>
                    )}
                  </div>
                  {(styleCardsStore.phraseBudgetError || '').trim() && (
                    <div style={{ fontSize: 12, color: 'var(--danger, #b00020)', marginTop: 2 }}>
                      {styleCardsStore.phraseBudgetError}
                    </div>
                  )}

                  <div className="instruction-phrases" style={{ marginTop: 8 }}>
                    <div className="instruction-phrases-header">
                      <div className="instruction-phrases-title">Saved instruction phrases</div>
                    </div>

                    {(styleCardsStore.customPhrases || []).length > 0 && (
                      <div className="instruction-phrases-list">
                        {(styleCardsStore.customPhrases || []).map((phrase: string) => (
                          <div key={phrase} className="instruction-phrase-row" style={{ background: 'transparent', border: 'none', padding: '4px 0' }}>
                            <span className="instruction-phrase-text">
                              {phrase}
                            </span>
                            <div className="instruction-phrase-actions">
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => {
                                  setPhraseDraft(phrase);
                                  setEditingPhrase(phrase);
                                }}
                                title="Edit this phrase"
                              >
                                Edit
                              </button>
                              <button
                                className="btn btn-secondary btn-sm"
                                onClick={() => styleCardsStore.removePhrase(phrase)}
                                title="Remove this phrase"
                              >
                                Remove
                              </button>
                            </div>
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                </div>
              </div>
            ) : (
              <div className="custom-text-section">
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: 6 }}>
                  <h3 style={{ margin: 0 }}>Custom Writing Style Instructions</h3>
                </div>
                <div className="custom-text-container">
                  <div className="custom-style-warning" style={{ marginTop: 4 }}>
                    Custom writing instructions are unavailable in the current test plan override.
                  </div>
                </div>
              </div>
            )}
          </div>
        </div>

        </details>

        {/* Live Preview - Full width below */}
        <div className="style-preview">
          <h4>Style Preview</h4>
          <div className="preview-content">
            <div className="preview-text">{previewText}</div>
          </div>
        </div>
      </div>

      {showSaveDialog && (
        <div className="save-preset-dialog" onClick={() => setShowSaveDialog(false)}>
          <div className="stylecard-dialog-overlay" />
          <div className="stylecard-dialog-content" onClick={(e) => e.stopPropagation()}>
            <h4>Save Style Configuration</h4>
            {noteId && (
              <div className="save-options">
                <label><input type="radio" checked={!isPerNoteOverride} onChange={() => setIsPerNoteOverride(false)} />Save as Global Preset</label>
                <label><input type="radio" checked={isPerNoteOverride} onChange={() => setIsPerNoteOverride(true)} />Save as Note Override</label>
              </div>
            )}
            <div className="form-group">
              <label htmlFor="preset-name">Style Name:</label>
              <input id="preset-name" type="text" value={newPresetName} onChange={(e) => setNewPresetName(e.target.value)} placeholder="Enter style name" className="form-input" />
            </div>
            <div className="form-group">
              <label htmlFor="preset-description">Description (optional):</label>
              <textarea id="preset-description" value={newPresetDescription} onChange={(e) => setNewPresetDescription(e.target.value)} placeholder="Describe this style configuration" className="form-textarea" rows={3} />
            </div>
            <div className="dialog-actions">
              <button className="btn btn-secondary" onClick={() => setShowSaveDialog(false)}>Cancel</button>
              <button className="btn btn-primary" onClick={noteId && isPerNoteOverride ? saveAsNoteOverride : saveAsPreset} disabled={!newPresetName.trim()}>{noteId && isPerNoteOverride ? 'Save as Note Override' : 'Save as Preset'}</button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
});

