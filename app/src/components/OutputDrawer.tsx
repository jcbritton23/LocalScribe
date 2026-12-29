import { GenerationThinkingButton } from './GenerationThinkingButton';
import React, { useState, useRef, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { ChevronDown, ChevronRight, FileText, Clock, Edit3, Check, X } from 'lucide-react';

export interface OutputVersion {
  id: string;
  type: string;        // e.g., 'SOAP', 'Tx Plan', 'Session Summary'
  version: number;     // 1, 2, 3... (versions within same type)
  content: string;
  createdAt: Date;
  label?: string;      // User-editable label (e.g., "Made shorter", "Added safety")
  thinkingEnabled?: boolean;
  sourceAction?: 'create' | 'refine' | 'transform'; // How this version was created
}

export interface OutputTypeGroup {
  type: string;
  versions: OutputVersion[];
  icon?: React.ReactNode;
  color?: string; // For color coding
}

interface OutputDrawerProps {
  noteId?: string;
  groups: OutputTypeGroup[];
  activeVersionId: string | null;
  viewedVersionId?: string | null;
  onVersionSelect: (versionId: string) => void;
  onVersionRename?: (versionId: string, newLabel: string) => void;
  expandedType?: string | null;
  onExpandedTypeChange?: (type: string | null) => void;
  disabled?: boolean;
}

export const OutputDrawer: React.FC<OutputDrawerProps> = observer(({
  groups,
  noteId,
  activeVersionId,
  viewedVersionId = null,
  onVersionSelect,
  onVersionRename,
  expandedType: controlledExpandedType,
  onExpandedTypeChange,
  disabled = false
}) => {
  // Auto-expand the type that contains the active version
  const activeVersion = groups.flatMap(g => g.versions).find(v => v.id === activeVersionId);
  const activeType = activeVersion?.type || null;
  const [uncontrolledExpandedType, setUncontrolledExpandedType] = useState<string | null>(activeType);
  const expandedType = controlledExpandedType !== undefined ? controlledExpandedType : uncontrolledExpandedType;
  const [editingVersionId, setEditingVersionId] = useState<string | null>(null);
  const [editLabel, setEditLabel] = useState('');
  const editInputRef = useRef<HTMLInputElement>(null);

  const setExpandedType = (type: string | null) => {
    if (onExpandedTypeChange) {
      onExpandedTypeChange(type);
      return;
    }
    setUncontrolledExpandedType(type);
  };

  // Auto-open the active version's group when the active version changes,
  // but do not override manual drawer expansion/collapse.
  React.useEffect(() => {
    if (activeType && activeType !== expandedType) {
      setExpandedType(activeType);
    }
  }, [activeVersionId, activeType]);

  // Focus input when editing starts
  useEffect(() => {
    if (editingVersionId && editInputRef.current) {
      editInputRef.current.focus();
      editInputRef.current.select();
    }
  }, [editingVersionId]);

  const handleToggleExpand = (type: string) => {
    setExpandedType(expandedType === type ? null : type);
  };

  const handleVersionClick = (version: OutputVersion, e: React.MouseEvent) => {
    e.stopPropagation();
    onVersionSelect(version.id);
  };

  const handleStartRename = (version: OutputVersion, e: React.MouseEvent) => {
    e.stopPropagation();
    setEditingVersionId(version.id);
    setEditLabel(version.label || `v${version.version}`);
  };

  const handleSaveRename = (versionId: string) => {
    if (onVersionRename && editLabel.trim()) {
      onVersionRename(versionId, editLabel.trim());
    }
    setEditingVersionId(null);
    setEditLabel('');
  };

  const handleCancelRename = () => {
    setEditingVersionId(null);
    setEditLabel('');
  };

  const getVersionChipClass = (version: OutputVersion): string => {
    const isActive = version.id === activeVersionId;
    const baseClass = 'output-version-chip';
    const activeClass = isActive ? 'active' : '';
    const sourceClass = version.sourceAction ? `source-${version.sourceAction}` : '';
    return `${baseClass} ${activeClass} ${sourceClass}`.trim();
  };

  const getTypeColorClass = (group: OutputTypeGroup): string => {
    // Color based on first version's source action, or default
    const firstVersion = group.versions[0];
    if (!firstVersion) return '';
    switch (firstVersion.sourceAction) {
      case 'create': return 'type-create';
      case 'refine': return 'type-refine';
      case 'transform': return 'type-transform';
      default: return 'type-create';
    }
  };

  const formatTime = (date: Date): string => {
    return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  };

  const getVersionDisplayName = (version: OutputVersion): string => {
    return version.label || `Version ${version.version}`;
  };

  // If no groups, show empty state
  if (groups.length === 0) {
    return (
      <div className="output-drawer-empty">
        <span className="output-drawer-empty-text">No drafts yet — click Create New Draft to generate</span>
      </div>
    );
  }

  // Get the selected version for display in collapsed state
  const getSelectedVersionLabel = (group: OutputTypeGroup): string => {
    const selectedId = viewedVersionId || activeVersionId;
    const selected = group.versions.find(v => v.id === selectedId);
    if (selected) {
      return selected.label || `Version ${selected.version}`;
    }
    // If no version selected in this group, show count
    return `${group.versions.length} version${group.versions.length !== 1 ? 's' : ''}`;
  };

  return (
    <div className="output-drawer">
      {/* Header row - shows type + selected version when collapsed */}
      {groups.map((group) => (
        <div key={group.type} className={`output-drawer-group ${expandedType === group.type ? 'expanded' : 'collapsed'}`}>
          {/* Collapsed header */}
          <div
            className="output-drawer-header"
            onClick={() => handleToggleExpand(group.type)}
            data-help="Expand this document type to see saved versions."
          >
            <div className="output-drawer-header-left">
              <button
                className="output-drawer-expand-btn"
                aria-label={expandedType === group.type ? 'Collapse' : 'Expand'}
              >
                {expandedType === group.type ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
              </button>
              <span className="output-drawer-type-icon">
                {group.icon || <FileText size={14} />}
              </span>
              <span className="output-drawer-type-label">{group.type}</span>
              {expandedType !== group.type && (
                <span className="output-drawer-selected-version">
                  — {getSelectedVersionLabel(group)}
                </span>
              )}
            </div>
            <div className="output-drawer-header-right">
              <span className="output-drawer-version-count">
                {group.versions.length} version{group.versions.length !== 1 ? 's' : ''}
              </span>
            </div>
          </div>

          {/* Expanded version list */}
          {expandedType === group.type && (
            <div className="output-drawer-version-list">
              {group.versions.map((version) => {
                const isCurrent = version.id === activeVersionId;
                const isViewing = (viewedVersionId || activeVersionId) === version.id;

                return (
                <div
                  key={version.id}
                  className={`output-drawer-version-row ${isViewing ? 'active' : ''} ${isCurrent ? 'current' : ''}`}
                  onClick={() => onVersionSelect(version.id)}
                  data-help="Open this saved draft version in the output editor. The current draft keeps receiving streaming output."
                  onDoubleClick={(e) => {
                    e.stopPropagation();
                    if (onVersionRename) {
                      setEditingVersionId(version.id);
                      setEditLabel(version.label || `Version ${version.version}`);
                    }
                  }}
                >
                  {editingVersionId === version.id ? (
                    <div className="output-drawer-rename-inline" onClick={(e) => e.stopPropagation()}>
                      <input
                        ref={editInputRef}
                        className="output-drawer-rename-input"
                        value={editLabel}
                        onChange={(e) => setEditLabel(e.target.value)}
                        onKeyDown={(e) => {
                          if (e.key === 'Enter') {
                            e.preventDefault();
                            handleSaveRename(version.id);
                          } else if (e.key === 'Escape') {
                            e.preventDefault();
                            handleCancelRename();
                          }
                        }}
                        onBlur={() => handleSaveRename(version.id)}
                      />
                      <button
                        type="button"
                        className="output-drawer-rename-action"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleSaveRename(version.id);
                        }}
                        aria-label="Save version name"
                      >
                        <Check size={12} />
                      </button>
                      <button
                        type="button"
                        className="output-drawer-rename-action"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={(e) => {
                          e.stopPropagation();
                          handleCancelRename();
                        }}
                        aria-label="Cancel rename"
                      >
                        <X size={12} />
                      </button>
                    </div>
                  ) : (
                    <div className="version-row-main">
                      <span className="version-label">
                        {version.label || `Version ${version.version}`}
                      </span>
                      {isCurrent && (
                        <span className={`output-drawer-version-badge ${disabled ? 'streaming' : 'current'}`}>
                          {disabled ? 'Current stream' : 'Current'}
                        </span>
                      )}
                      {!isCurrent && isViewing && (
                        <span className="output-drawer-version-badge viewing">Viewing</span>
                      )}
                    </div>
                  )}
                  {noteId && version.thinkingEnabled && <GenerationThinkingButton noteId={noteId} versionId={version.id} />}
                  <span className="version-separator">│</span>
                  <span className="version-time">
                    <Clock size={12} />
                    {formatTime(version.createdAt)}
                  </span>
                </div>
                );
              })}
            </div>
          )}
        </div>
      ))}
    </div>
  );
});

OutputDrawer.displayName = 'OutputDrawer';

export default OutputDrawer;
