import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { BaseDropdownProps } from './types';
import './Dropdown.css';

export const Dropdown: React.FC<BaseDropdownProps> = ({
  isOpen,
  onClose,
  trigger,
  onTrigger,
  children,
  width = 'anchor',
  maxHeight = 320,
  position = 'bottom',
  portal = true,
  className = ''
}) => {
  const [triggerRect, setTriggerRect] = useState<DOMRect | null>(null);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const dropdownRef = useRef<HTMLDivElement>(null);
  const [focusedIndex, setFocusedIndex] = useState(-1);

  // Update trigger position when dropdown opens
  useEffect(() => {
    if (isOpen && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setTriggerRect(rect);
    }
  }, [isOpen]);

  // Handle escape key
  useEffect(() => {
    const handleEscape = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('keydown', handleEscape);
      return () => document.removeEventListener('keydown', handleEscape);
    }
  }, [isOpen, onClose]);

  // Focus trap
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (!dropdownRef.current) return;

      const focusableElements = dropdownRef.current.querySelectorAll(
        'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
      );
      const focusableArray = Array.from(focusableElements) as HTMLElement[];

      if (e.key === 'Tab') {
        if (e.shiftKey) {
          // Shift+Tab: move to previous
          e.preventDefault();
          const prevIndex = focusedIndex <= 0 ? focusableArray.length - 1 : focusedIndex - 1;
          focusableArray[prevIndex]?.focus();
          setFocusedIndex(prevIndex);
        } else {
          // Tab: move to next
          e.preventDefault();
          const nextIndex = focusedIndex >= focusableArray.length - 1 ? 0 : focusedIndex + 1;
          focusableArray[nextIndex]?.focus();
          setFocusedIndex(nextIndex);
        }
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => document.removeEventListener('keydown', handleKeyDown);
  }, [isOpen, focusedIndex]);

  // Handle click outside
  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        isOpen &&
        triggerRef.current &&
        dropdownRef.current &&
        !triggerRef.current.contains(e.target as Node) &&
        !dropdownRef.current.contains(e.target as Node)
      ) {
        onClose();
      }
    };

    if (isOpen) {
      document.addEventListener('mousedown', handleClickOutside);
      return () => document.removeEventListener('mousedown', handleClickOutside);
    }
  }, [isOpen, onClose]);

  // Calculate dropdown position
  const getDropdownStyle = (): React.CSSProperties => {
    if (!triggerRect) return {};

    const style: React.CSSProperties = {
      position: 'fixed',
      zIndex: 9999,
      maxHeight: `${maxHeight}px`,
    };

    if (width === 'anchor') {
      const baseWidth = triggerRect.width;
      // For select dropdowns, ensure minimum width to show full template names
      const isSelectDropdown = className.includes('select-dropdown');
      style.width = `${Math.max(baseWidth, isSelectDropdown ? 280 : baseWidth)}px`;
      if (isSelectDropdown) {
        style.maxWidth = '400px';
      }
    } else {
      style.width = `${width}px`;
    }

    switch (position) {
      case 'top':
        style.bottom = `${window.innerHeight - triggerRect.top}px`;
        style.left = `${triggerRect.left}px`;
        break;
      case 'bottom':
        style.top = `${triggerRect.bottom}px`;
        style.left = `${triggerRect.left}px`;
        break;
      case 'left':
        style.top = `${triggerRect.top}px`;
        style.right = `${window.innerWidth - triggerRect.left}px`;
        break;
      case 'right':
        style.top = `${triggerRect.top}px`;
        style.left = `${triggerRect.right}px`;
        break;
      case 'anchor':
      default:
        style.top = `${triggerRect.bottom}px`;
        style.left = `${triggerRect.left}px`;
        break;
    }

    return style;
  };

  const handleTriggerClick = () => {
    if (!isOpen && triggerRef.current) {
      const rect = triggerRef.current.getBoundingClientRect();
      setTriggerRect(rect);
    }
    onTrigger && onTrigger();
  };

  const dropdownContent = (
    <div
      ref={dropdownRef}
      className={`dropdown-content r-panel panel-3d interactive ${className}`}
      style={getDropdownStyle()}
      role="menu"
      aria-hidden={!isOpen}
    >
      {children}
    </div>
  );

  return (
    <>
      <button
        ref={triggerRef}
        className="dropdown-trigger btn interactive hover-lift press focus-ring"
        onClick={handleTriggerClick}
        aria-expanded={isOpen}
        aria-haspopup="true"
        type="button"
      >
        {trigger}
      </button>

      {isOpen && (
        portal
          ? createPortal(dropdownContent, document.body)
          : dropdownContent
      )}
    </>
  );
};
