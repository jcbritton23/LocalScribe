import React, { useState, useRef, useEffect } from 'react';
import { SelectProps, DropdownItem } from './types';
import { Dropdown } from './Dropdown';
import { ChevronDown, Check } from 'lucide-react';
import './Select.css';

export const Select: React.FC<SelectProps> = ({
  items,
  value,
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

  // Find selected item
  const selectedItem = items.find(item => item.value === value || item.id === value);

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

  // Handle item selection
  const handleItemSelect = (item: DropdownItem) => {
    if (item.disabled) return;
    onChange(item.value || item.id);
    handleClose();
  };

  // Handle keyboard navigation
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();

        const focusableItems = filteredItems.filter(item => !item.disabled);
        const currentIndex = focusableItems.findIndex(item =>
          item.value === value || item.id === value
        );

        let newIndex;
        if (e.key === 'ArrowDown') {
          newIndex = currentIndex >= focusableItems.length - 1 ? 0 : currentIndex + 1;
        } else {
          newIndex = currentIndex <= 0 ? focusableItems.length - 1 : currentIndex - 1;
        }

        if (focusableItems[newIndex]) {
          onChange(focusableItems[newIndex].value || focusableItems[newIndex].id);
        }
      } else if (e.key === 'Enter') {
        e.preventDefault();
        const currentItem = filteredItems.find(item => item.value === value || item.id === value);
        if (currentItem) {
          handleItemSelect(currentItem);
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, filteredItems, value, onChange]);

  // Handle typeahead search
  useEffect(() => {
    if (!isOpen) return;

    let timeoutId: NodeJS.Timeout;

    const handleTypeahead = (e: KeyboardEvent) => {
      if (e.key.length === 1 && !e.ctrlKey && !e.altKey && !e.metaKey) {
        setSearchTerm(prev => prev + e.key);

        // Clear search term after 1 second
        clearTimeout(timeoutId);
        timeoutId = setTimeout(() => setSearchTerm(''), 1000);

        // Find first matching item
        const matchingItem = filteredItems.find(item =>
          item.label.toLowerCase().startsWith((searchTerm + e.key).toLowerCase()) &&
          !item.disabled
        );

        if (matchingItem) {
          onChange(matchingItem.value || matchingItem.id);
        }
      }
    };

    document.addEventListener('keydown', handleTypeahead);
    return () => {
      document.removeEventListener('keydown', handleTypeahead);
      clearTimeout(timeoutId);
    };
  }, [isOpen, filteredItems, searchTerm, onChange]);

  // Trigger content
  const triggerContent = (
    <>
      <span className="select-value">
        {selectedItem ? selectedItem.label : placeholder}
      </span>
      <ChevronDown size={16} className={`select-arrow ${isOpen ? 'rotated' : ''}`} />
    </>
  );

  // Dropdown content
  const dropdownContent = (
    <>
      {/* Search input */}
      <div className="select-search">
        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="select-search-input"
        />
      </div>

      {/* Items list */}
      <div className="select-items" style={{ maxHeight: `${maxHeight - 60}px` }}>
        {filteredItems.length > 0 ? (
          filteredItems.map((item) => (
            <button
              key={item.id}
              className={`select-item ${item.disabled ? 'disabled' : ''} ${
                (item.value === value || item.id === value) ? 'selected' : ''
              }`}
              onClick={() => handleItemSelect(item)}
              disabled={item.disabled}
              role="option"
              aria-selected={item.value === value || item.id === value}
            >
              <div className="select-item-content">
                {item.icon && (
                  <span className="select-item-icon">{item.icon}</span>
                )}
                <div className="select-item-text">
                  <span className="select-item-label">{item.label}</span>
                  {item.description && (
                    <span className="select-item-description">
                      {item.description}
                    </span>
                  )}
                </div>
                {item.badge && (
                  <span className="select-item-badge">{item.badge}</span>
                )}
                {(item.value === value || item.id === value) && (
                  <Check size={16} className="select-item-check" />
                )}
              </div>
            </button>
          ))
        ) : (
          <div className="select-no-results">
            No results found
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className={`select ${disabled ? 'disabled' : ''} ${className}`}>
      <Dropdown
        isOpen={isOpen}
        onClose={handleClose}
        trigger={triggerContent}
        onTrigger={() => setIsOpen(prev => !prev)}
        width={width}
        maxHeight={maxHeight}
        className="select-dropdown"
      >
        {dropdownContent}
      </Dropdown>
    </div>
  );
};
