import React from 'react';
import { Select, DropdownItem } from './Select';

interface DraftThinkingControlProps {
  value: boolean | undefined;
  templateDefault: boolean;
  onChange: (value: boolean | undefined) => void;
}

export function DraftThinkingControl({ value, templateDefault, onChange }: DraftThinkingControlProps) {
  const items: DropdownItem[] = [
    { id: 'template', value: 'template', label: `Template default (${templateDefault ? 'On' : 'Off'})` },
    { id: 'on', value: 'on', label: 'On', description: 'Slower. Reasons before writing.' },
    { id: 'off', value: 'off', label: 'Off', description: 'Faster. Writes the draft directly.' },
  ];

  return (
    <div className="compose-template-row">
      <span className="compose-row-label">Thinking:</span>
      <div className="template-selector-compact writing-style-selector-compact">
        <Select
          items={items}
          value={value === undefined ? 'template' : value ? 'on' : 'off'}
          onChange={(next) => onChange(next === 'template' ? undefined : next === 'on')}
          className="template-dropdown-compact"
          width="anchor"
          grouped={false}
        />
      </div>
    </div>
  );
}
