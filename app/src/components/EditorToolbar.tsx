import React, { useEffect, useRef, useState } from 'react';
import { observer } from 'mobx-react-lite';
import { Icon } from './Icon';
import { Undo2, Redo2, AlignLeft, AlignCenter, AlignRight, AlignJustify, ChevronDown, ArrowUpDown, AArrowUp, AArrowDown } from 'lucide-react';
import './EditorToolbar.css';

interface EditorToolbarProps {
  onFormat: (format: string) => void;
  className?: string;
  canUndo?: boolean;
  canRedo?: boolean;
  onDecreaseFontSize?: () => void;
  onIncreaseFontSize?: () => void;
  onToggleLineSpacing?: () => void;
}

export const EditorToolbar: React.FC<EditorToolbarProps> = observer(({ 
  onFormat, 
  className = '',
  canUndo = true,
  canRedo = false,
  onDecreaseFontSize,
  onIncreaseFontSize,
  onToggleLineSpacing
}) => {
  const handleFormat = (format: string) => {
    onFormat(format);
  };

  const preventFocusSteal = (e: React.MouseEvent) => {
    e.preventDefault();
  };

  const [headingMenuOpen, setHeadingMenuOpen] = useState(false);
  const headingMenuRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!headingMenuOpen) return;
    const onDocMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (headingMenuRef.current && !headingMenuRef.current.contains(target)) {
        setHeadingMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocMouseDown);
    return () => document.removeEventListener('mousedown', onDocMouseDown);
  }, [headingMenuOpen]);

  return (
    <div className={`editor-toolbar ${className}`}>
      {/* Undo/Redo */}
      <div className="toolbar-group">
        <button 
          className="toolbar-btn" 
          onMouseDown={preventFocusSteal}
          onClick={() => handleFormat('undo')} 
          title="Undo (Ctrl+Z)"
          disabled={!canUndo}
        >
          <Undo2 size={16} />
        </button>
        <button 
          className="toolbar-btn" 
          onMouseDown={preventFocusSteal}
          onClick={() => handleFormat('redo')} 
          title="Redo (Ctrl+Y)"
          disabled={!canRedo}
        >
          <Redo2 size={16} />
        </button>
      </div>

      {(onDecreaseFontSize || onIncreaseFontSize || onToggleLineSpacing) && (
        <div className="toolbar-group">
          <button
            className="toolbar-btn"
            onMouseDown={preventFocusSteal}
            onClick={() => onDecreaseFontSize?.()}
            title="Decrease font size"
            disabled={!onDecreaseFontSize}
          >
            <AArrowDown size={16} />
          </button>
          <button
            className="toolbar-btn"
            onMouseDown={preventFocusSteal}
            onClick={() => onIncreaseFontSize?.()}
            title="Increase font size"
            disabled={!onIncreaseFontSize}
          >
            <AArrowUp size={16} />
          </button>
        </div>
      )}

      {/* Text Formatting */}
      <div className="toolbar-group">
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('bold')} title="Bold (Ctrl+B)"><Icon name="bold" size={16} aria-hidden /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('italic')} title="Italic (Ctrl+I)"><Icon name="italic" size={16} aria-hidden /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('underline')} title="Underline (Ctrl+U)"><Icon name="underline" size={16} aria-hidden /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('strikethrough')} title="Strikethrough"><Icon name="strikethrough" size={16} aria-hidden /></button>
      </div>

      {/* Lists & Indent */}
      <div className="toolbar-group">
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('bullets')} title="Bulleted List"><Icon name="list" size={16} aria-hidden /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('numbered')} title="Numbered List"><Icon name="list-ordered" size={16} aria-hidden /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('indent')} title="Indent"><Icon name="indent-increase" size={16} aria-hidden /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('outdent')} title="Outdent"><Icon name="indent-decrease" size={16} aria-hidden /></button>
      </div>

      {/* Alignment */}
      <div className="toolbar-group">
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('align-left')} title="Align Left"><AlignLeft size={16} /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('align-center')} title="Align Center"><AlignCenter size={16} /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('align-right')} title="Align Right"><AlignRight size={16} /></button>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('align-justify')} title="Justify"><AlignJustify size={16} /></button>
        <button
          className="toolbar-btn"
          onMouseDown={preventFocusSteal}
          onClick={() => onToggleLineSpacing?.()}
          title="Toggle line spacing"
          disabled={!onToggleLineSpacing}
        >
          <ArrowUpDown size={16} />
        </button>
      </div>

      {/* Headings & Clear */}
      <div className="toolbar-group">
        <div ref={headingMenuRef} className="toolbar-dropdown">
          <button
            type="button"
            className={`toolbar-select ${headingMenuOpen ? 'open' : ''}`}
            onMouseDown={preventFocusSteal}
            onClick={() => setHeadingMenuOpen(v => !v)}
            title="Heading Level"
          >
            <span className="toolbar-select-label">Paragraph</span>
            <ChevronDown size={14} className="toolbar-select-caret" />
          </button>
          {headingMenuOpen && (
            <div className="toolbar-dropdown-menu" onMouseDown={preventFocusSteal} onMouseLeave={() => setHeadingMenuOpen(false)}>
              <button type="button" className="toolbar-dropdown-item" onMouseDown={preventFocusSteal} onClick={() => { handleFormat('paragraph'); setHeadingMenuOpen(false); }} title="Paragraph">Paragraph</button>
              <button type="button" className="toolbar-dropdown-item" onMouseDown={preventFocusSteal} onClick={() => { handleFormat('h1'); setHeadingMenuOpen(false); }} title="H1">H1</button>
              <button type="button" className="toolbar-dropdown-item" onMouseDown={preventFocusSteal} onClick={() => { handleFormat('h2'); setHeadingMenuOpen(false); }} title="H2">H2</button>
              <button type="button" className="toolbar-dropdown-item" onMouseDown={preventFocusSteal} onClick={() => { handleFormat('h3'); setHeadingMenuOpen(false); }} title="H3">H3</button>
            </div>
          )}
        </div>
        <button className="toolbar-btn" onMouseDown={preventFocusSteal} onClick={() => handleFormat('clear')} title="Clear Formatting"><Icon name="eraser" size={16} aria-hidden /></button>
      </div>

    </div>
  );
});
