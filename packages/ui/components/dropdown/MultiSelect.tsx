import React, { useState, useRef, useEffect } from 'react';
import { MultiSelectProps, DropdownItem } from './types';
import { Dropdown } from './Dropdown';
import { ChevronDown, X, Check } from 'lucide-react';
import './MultiSelect.css';

export const MultiSelect: React.FC<MultiSelectProps> = ({
  items,
  values,
  onChange,
  placeholder = 'Select...',
  width = 'anchor',
  maxHeight = 320,
  disabled = false,
  className = ''
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const searchInputRef = useRef<HTMLInputElement>(null);

  // Filter items based on search
  const filteredItems = items.filter(item =>
    item.label.toLowerCase().includes(searchTerm.toLowerCase()) ||
    item.description?.toLowerCase().includes(searchTerm.toLowerCase())
  );

  // Check if item is selected
  const isSelected = (item: DropdownItem) => {
    return values.includes(item.value || item.id);
  };

  // Handle opening dropdown
  const handleOpen = () => {
    if (disabled) return;
    setIsOpen(true);
    setSearchTerm('');

    // Focus search input after dropdown opens
    setTimeout(() => {
      searchInputRef.current?.focus();
    }, 100);
  };

  // Handle closing dropdown
  const handleClose = () => {
    setIsOpen(false);
    setSearchTerm('');
  };

  // Handle item selection/deselection
  const handleItemSelect = (item: DropdownItem) => {
    if (item.disabled) return;

    const itemValue = item.value || item.id;
    const newValues = isSelected(item)
      ? values.filter(v => v !== itemValue)
      : [...values, itemValue];

    onChange(newValues);
  };

  // Handle removing a selected item
  const handleRemoveItem = (itemValue: string, e: React.MouseEvent) => {
    e.stopPropagation();
    onChange(values.filter(v => v !== itemValue));
  };

  // Get selected items for display
  const selectedItems = items.filter(item => isSelected(item));

  // Handle keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();

        const focusableItems = filteredItems.filter(item => !item.disabled);
        const currentIndex = focusableItems.findIndex(item => isSelected(item));

        let newIndex;
        if (e.key === 'ArrowDown') {
          newIndex = currentIndex >= focusableItems.length - 1 ? 0 : currentIndex + 1;
        } else {
          newIndex = currentIndex <= 0 ? focusableItems.length - 1 : currentIndex - 1;
        }

        if (focusableItems[newIndex]) {
          handleItemSelect(focusableItems[newIndex]);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        handleClose();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, filteredItems, values]);

  // Trigger content
  const triggerContent = (
    <>
      <div className="multi-select-values">
        {selectedItems.length > 0 ? (
          <div className="multi-select-selected">
            {selectedItems.slice(0, 3).map((item) => (
              <span key={item.id} className="multi-select-tag">
                {item.label}
                <button
                  onClick={(e) => handleRemoveItem(item.value || item.id, e)}
                  className="multi-select-tag-remove"
                  type="button"
                >
                  <X size={12} />
                </button>
              </span>
            ))}
            {selectedItems.length > 3 && (
              <span className="multi-select-more">+{selectedItems.length - 3} more</span>
            )}
          </div>
        ) : (
          <span className="multi-select-placeholder">{placeholder}</span>
        )}
      </div>
      <ChevronDown size={16} className={`multi-select-arrow ${isOpen ? 'rotated' : ''}`} />
    </>
  );

  // Dropdown content
  const dropdownContent = (
    <>
      {/* Search input */}
      <div className="multi-select-search">
        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="multi-select-search-input"
        />
      </div>

      {/* Items list */}
      <div className="multi-select-items" style={{ maxHeight: `${maxHeight - 60}px` }}>
        {filteredItems.length > 0 ? (
          filteredItems.map((item) => (
            <button
              key={item.id}
              className={`multi-select-item ${item.disabled ? 'disabled' : ''} ${
                isSelected(item) ? 'selected' : ''
              }`}
              onClick={() => handleItemSelect(item)}
              disabled={item.disabled}
              role="option"
              aria-selected={isSelected(item)}
            >
              <div className="multi-select-item-content">
                {item.icon && (
                  <span className="multi-select-item-icon">{item.icon}</span>
                )}
                <div className="multi-select-item-text">
                  <span className="multi-select-item-label">{item.label}</span>
                  {item.description && (
                    <span className="multi-select-item-description">
                      {item.description}
                    </span>
                  )}
                </div>
                {item.badge && (
                  <span className="multi-select-item-badge">{item.badge}</span>
                )}
                {isSelected(item) && (
                  <Check size={16} className="multi-select-item-check" />
                )}
              </div>
            </button>
          ))
        ) : (
          <div className="multi-select-no-results">
            No results found
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className={`multi-select ${disabled ? 'disabled' : ''} ${className}`}>
      <Dropdown
        isOpen={isOpen}
        onClose={handleClose}
        trigger={triggerContent}
        width={width}
        maxHeight={maxHeight}
        className="multi-select-dropdown"
      >
        {dropdownContent}
      </Dropdown>
    </div>
  );
};
