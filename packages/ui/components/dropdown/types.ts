import { ReactNode } from 'react';

export type DropdownItem = {
  id: string;
  label: string;
  value?: string;
  group?: string;
  icon?: ReactNode;
  badge?: string;
  description?: string;
  disabled?: boolean;
};

export type DropdownPosition = 'anchor' | 'top' | 'bottom' | 'left' | 'right';

export interface BaseDropdownProps {
  isOpen: boolean;
  onClose: () => void;
  trigger: ReactNode;
  onTrigger?: () => void; // called when trigger is clicked
  children: ReactNode;
  width?: 'anchor' | number;
  maxHeight?: number;
  position?: DropdownPosition;
  portal?: boolean;
  className?: string;
}

export interface SelectProps {
  items: DropdownItem[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  width?: 'anchor' | number;
  maxHeight?: number;
  disabled?: boolean;
  className?: string;
}

export interface MultiSelectProps {
  items: DropdownItem[];
  values: string[];
  onChange: (values: string[]) => void;
  placeholder?: string;
  width?: 'anchor' | number;
  maxHeight?: number;
  disabled?: boolean;
  className?: string;
}

export interface GroupedSelectProps {
  items: DropdownItem[];
  value: string | null;
  onChange: (value: string) => void;
  placeholder?: string;
  width?: 'anchor' | number;
  maxHeight?: number;
  disabled?: boolean;
  className?: string;
}

export interface MenuProps {
  items: DropdownItem[];
  onAction: (id: string) => void;
  width?: 'anchor' | number;
  maxHeight?: number;
  disabled?: boolean;
  className?: string;
}
