import React, { useState, useRef, useEffect } from 'react';
import { GroupedSelectProps, DropdownItem } from './types';
import { Dropdown } from './Dropdown';
import { ChevronDown } from 'lucide-react';
import './GroupedSelect.css';

export const GroupedSelect: React.FC<GroupedSelectProps> = ({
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

  // Group items by their group property
  const groupedItems = items.reduce((groups, item) => {
    const groupName = item.group || 'Other';
    if (!groups[groupName]) {
      groups[groupName] = [];
    }
    groups[groupName].push(item);
    return groups;
  }, {} as Record<string, DropdownItem[]>);

  // Filter groups and items based on search
  const filteredGroups = Object.entries(groupedItems).reduce((filtered, [groupName, groupItems]) => {
    const filteredItems = groupItems.filter(item =>
      item.label.toLowerCase().includes(searchTerm.toLowerCase()) ||
      item.description?.toLowerCase().includes(searchTerm.toLowerCase())
    );

    if (filteredItems.length > 0) {
      filtered[groupName] = filteredItems;
    }

    return filtered;
  }, {} as Record<string, DropdownItem[]>);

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

        // Flatten all items for keyboard navigation
        const allItems = Object.values(filteredGroups).flat();
        const focusableItems = allItems.filter(item => !item.disabled);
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
        const currentItem = Object.values(filteredGroups)
          .flat()
          .find(item => item.value === value || item.id === value);
        if (currentItem) {
          handleItemSelect(currentItem);
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, filteredGroups, value, onChange]);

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

        // Find first matching item across all groups
        const allItems = Object.values(filteredGroups).flat();
        const matchingItem = allItems.find(item =>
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
  }, [isOpen, filteredGroups, searchTerm, onChange]);

  // Trigger content
  const triggerContent = (
    <>
      <span className="grouped-select-value">
        {selectedItem ? selectedItem.label : placeholder}
      </span>
      <ChevronDown size={16} className={`grouped-select-arrow ${isOpen ? 'rotated' : ''}`} />
    </>
  );

  // Dropdown content
  const dropdownContent = (
    <>
      {/* Search input */}
      <div className="grouped-select-search">
        <input
          ref={searchInputRef}
          type="text"
          placeholder="Search..."
          value={searchTerm}
          onChange={(e) => setSearchTerm(e.target.value)}
          className="grouped-select-search-input"
        />
      </div>

      {/* Grouped items list */}
      <div className="grouped-select-items" style={{ maxHeight: `${maxHeight - 60}px` }}>
        {Object.keys(filteredGroups).length > 0 ? (
          Object.entries(filteredGroups).map(([groupName, groupItems]) => (
            <div key={groupName} className="grouped-select-group">
              <div className="grouped-select-group-header text-muted">
                {groupName}
              </div>
              {groupItems.map((item) => (
                <button
                  key={item.id}
                  className={`grouped-select-item interactive hover-lift ${
                    (item.value === value || item.id === value) ? 'selected' : ''
                  } ${item.disabled ? 'disabled' : ''}`}
                  onClick={() => handleItemSelect(item)}
                  disabled={item.disabled}
                  role="option"
                  aria-selected={item.value === value || item.id === value}
                >
                  <div className="grouped-select-item-content">
                    {item.icon && (
                      <span className="grouped-select-item-icon">{item.icon}</span>
                    )}
                    <div className="grouped-select-item-text">
                      <span className="grouped-select-item-label">{item.label}</span>
                      {item.description && (
                        <span className="grouped-select-item-description text-muted">
                          {item.description}
                        </span>
                      )}
                    </div>
                    {item.badge && (
                      <span className="grouped-select-item-badge">{item.badge}</span>
                    )}
                    {(item.value === value || item.id === value) && (
                      <span className="grouped-select-item-check">✓</span>
                    )}
                  </div>
                </button>
              ))}
            </div>
          ))
        ) : (
          <div className="grouped-select-no-results text-muted">
            No results found
          </div>
        )}
      </div>
    </>
  );

  return (
    <div className={`grouped-select ${disabled ? 'disabled' : ''} ${className}`}>
      <Dropdown
        isOpen={isOpen}
        onClose={handleClose}
        trigger={triggerContent}
        width={width}
        maxHeight={maxHeight}
        className="grouped-select-dropdown"
      >
        {dropdownContent}
      </Dropdown>
    </div>
  );
};
