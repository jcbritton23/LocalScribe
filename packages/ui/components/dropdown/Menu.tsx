import React from 'react';
import { MenuProps, DropdownItem } from './types';
import { Dropdown } from './Dropdown';
import { MoreVertical } from 'lucide-react';
import './Menu.css';

export const Menu: React.FC<MenuProps> = ({
  items,
  onAction,
  width = 'anchor',
  maxHeight = 320,
  disabled = false,
  className = ''
}) => {
  // Handle item selection
  const handleItemSelect = (item: DropdownItem) => {
    if (item.disabled) return;
    onAction(item.id);
  };

  // Trigger content
  const triggerContent = (
    <MoreVertical size={16} className="menu-trigger-icon" />
  );

  // Dropdown content
  const dropdownContent = (
    <div className="menu-items" style={{ maxHeight }}>
      {items.map((item) => (
        <button
          key={item.id}
          className={`menu-item ${item.disabled ? 'disabled' : ''}`}
          onClick={() => handleItemSelect(item)}
          disabled={item.disabled}
          role="menuitem"
        >
          <div className="menu-item-content">
            {item.icon && (
              <span className="menu-item-icon">{item.icon}</span>
            )}
            <div className="menu-item-text">
              <span className="menu-item-label">{item.label}</span>
              {item.description && (
                <span className="menu-item-description">
                  {item.description}
                </span>
              )}
            </div>
            {item.badge && (
              <span className="menu-item-badge">{item.badge}</span>
            )}
          </div>
        </button>
      ))}
    </div>
  );

  return (
    <div className={`menu ${disabled ? 'disabled' : ''} ${className}`}>
      <Dropdown
        isOpen={false}
        onClose={() => {}}
        trigger={triggerContent}
        width={width}
        maxHeight={maxHeight}
        className="menu-dropdown"
      >
        {dropdownContent}
      </Dropdown>
    </div>
  );
};
