import React, { useState, useRef, useEffect } from 'react';
import { createPortal } from 'react-dom';
import './Select.css';

export interface DropdownItem {
  id: string;
  label: string;
  value: string;
  group?: string;
  description?: string;
  badge?: string;
  disabled?: boolean;
}

interface SelectProps {
  items: DropdownItem[];
  value?: string;
  onChange: (value: string) => void;
  placeholder?: string;
  className?: string;
  width?: string | number;
  disabled?: boolean;
  grouped?: boolean;
}

// Global counter for z-index management
let globalZIndex = 1000;

// Global reference to currently open dropdown
let currentOpenDropdown: React.RefObject<HTMLDivElement> | null = null;

export const Select: React.FC<SelectProps> = ({
  items,
  value,
  onChange,
  placeholder = 'Select...',
  className = '',
  width = '200px',
  disabled = false,
  grouped = true,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  // Ensure dropdown renders above modals/overlays
  const [dropdownZIndex, setDropdownZIndex] = useState(10001);
  const selectRef = useRef<HTMLDivElement>(null);
  const [anchorRect, setAnchorRect] = useState<DOMRect | null>(null);

  const selectedItem = items.find(item => item.value === value);

  useEffect(() => {
    const handleClickOutside = (event: MouseEvent) => {
      const target = event.target as HTMLElement | null;
      // If the click is inside the fixed dropdown portal, treat as inside
      if (target && target.closest && target.closest('.select-dropdown-fixed')) {
        return;
      }
      if (selectRef.current && !selectRef.current.contains(target as Node)) {
        setIsOpen(false);
        if (currentOpenDropdown === selectRef) {
          currentOpenDropdown = null;
        }
      }
    };

    const handleCloseOtherDropdowns = (event: CustomEvent) => {
      if (event.detail.excludeRef !== selectRef && isOpen) {
        setIsOpen(false);
        if (currentOpenDropdown === selectRef) {
          currentOpenDropdown = null;
        }
      }
    };

    if (isOpen) {
      // Close any previously open dropdown
      if (currentOpenDropdown && currentOpenDropdown !== selectRef) {
        // Find and close the other dropdown by dispatching a custom event
        const closeEvent = new CustomEvent('closeSelectDropdown', { 
          detail: { excludeRef: selectRef } 
        });
        document.dispatchEvent(closeEvent);
      }
      
      // Set this as the current open dropdown
      currentOpenDropdown = selectRef;
      
      // When opening, get the next z-index (ensure above overlays)
      globalZIndex += 1;
      setDropdownZIndex(Math.max(globalZIndex, 10001));
      
      document.addEventListener('mousedown', handleClickOutside);
      document.addEventListener('closeSelectDropdown', handleCloseOtherDropdowns as EventListener);
      const updateRect = () => {
        if (selectRef.current) {
          setAnchorRect(selectRef.current.getBoundingClientRect());
        }
      };
      updateRect();
      window.addEventListener('scroll', updateRect, true);
      window.addEventListener('resize', updateRect);
    } else {
      if (currentOpenDropdown === selectRef) {
        currentOpenDropdown = null;
      }
    }

    return () => {
      document.removeEventListener('mousedown', handleClickOutside);
      document.removeEventListener('closeSelectDropdown', handleCloseOtherDropdowns as EventListener);
      // Note: scroll/resize listeners are attached only when open; safe to remove defensively
      if (anchorRect) {
        const noop = () => {};
        window.removeEventListener('scroll', noop as any, true);
        window.removeEventListener('resize', noop as any);
      }
    };
  }, [isOpen]);

  const handleSelect = (item: DropdownItem) => {
    if (!item.disabled) {
      onChange(item.value);
      setIsOpen(false);
      if (currentOpenDropdown === selectRef) {
        currentOpenDropdown = null;
      }
    }
  };

  const getWidthStyle = () => {
    if (width === 'anchor') {
      return { width: 'auto', minWidth: 'fit-content' };
    }
    if (typeof width === 'number') {
      return { width: `${width}px` };
    }
    return { width };
  };

// Helper function to render grouped items
const renderGroupedItems = (
  items: DropdownItem[],
  selectedValue: string | undefined,
  onSelect: (item: DropdownItem) => void
) => {
  // Group items by their group property
  const groupedItems = items.reduce((groups, item) => {
    const group = item.group || 'Other';
    if (!groups[group]) {
      groups[group] = [];
    }
    groups[group].push(item);
    return groups;
  }, {} as Record<string, DropdownItem[]>);

  // Sort groups in a logical order
  const groupOrder = ['Notes', 'Reports', 'Letters', 'Misc', 'Other'];
  const sortedGroups = Object.keys(groupedItems).sort((a, b) => {
    const aIndex = groupOrder.indexOf(a);
    const bIndex = groupOrder.indexOf(b);
    if (aIndex === -1) return 1;
    if (bIndex === -1) return -1;
    return aIndex - bIndex;
  });

  return (
    <>
      {sortedGroups.map(group => (
        <div key={group} className="select-group">
          <div className="select-group-header">
            {group}
          </div>
          {groupedItems[group].map(item => (
            <div
              key={item.id}
              className={`select-item ${item.disabled ? 'disabled' : ''} ${item.value === selectedValue ? 'selected' : ''}`}
              onClick={() => onSelect(item)}
            >
              <span className="select-item-label">{item.label}</span>
              {item.badge && (
                <span className="select-item-badge">{item.badge}</span>
              )}
              {item.description && (
                <span className="select-item-description">{item.description}</span>
              )}
            </div>
          ))}
        </div>
      ))}
    </>
  );
};

// Helper to render a flat list (no group headers)
const renderFlatItems = (
  items: DropdownItem[],
  selectedValue: string | undefined,
  onSelect: (item: DropdownItem) => void
) => {
  return (
    <>
      {items.map(item => (
        <div
          key={item.id}
          className={`select-item ${item.disabled ? 'disabled' : ''} ${item.value === selectedValue ? 'selected' : ''}`}
          onClick={() => onSelect(item)}
        >
          <span className="select-item-label">{item.label}</span>
          {item.badge && (
            <span className="select-item-badge">{item.badge}</span>
          )}
          {item.description && (
            <span className="select-item-description">{item.description}</span>
          )}
        </div>
      ))}
    </>
  );
};

  return (
    <div
      ref={selectRef}
      className={`select-container ${className} ${isOpen ? 'open' : ''} ${disabled ? 'disabled' : ''}`}
      style={getWidthStyle()}
      onClick={() => !disabled && setIsOpen(!isOpen)}
    >
      <div className="select-trigger">
        <span className="select-value">
          {selectedItem ? selectedItem.label : placeholder}
        </span>
        <span className="select-arrow">▾</span>
      </div>

      {isOpen && anchorRect && createPortal(
        <div
          className={`select-dropdown-fixed ${className}`.trim()}
          style={{
            position: 'fixed',
            top: Math.round(anchorRect.bottom) + 1,
            left: Math.round(anchorRect.left),
            width: (width === 'anchor' ? Math.max(Math.round(anchorRect.width), 280) : undefined),
            minWidth: (width === 'anchor' ? 280 : undefined),
            maxWidth: (width === 'anchor' ? 400 : undefined),
            zIndex: dropdownZIndex
          }}
        >
          {items.length === 0 ? (
            <div className="select-no-items">No items available</div>
          ) : (
            grouped ? renderGroupedItems(items, value, handleSelect) : renderFlatItems(items, value, handleSelect)
          )}
        </div>,
        document.body
      )}
    </div>
  );
};
