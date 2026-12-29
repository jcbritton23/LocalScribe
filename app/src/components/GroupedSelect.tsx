import React, { useState, useRef, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { useTemplateStore, Template } from '../stores/templateStore';
import { licenseStore } from '../stores/licenseStore';
import { Select, DropdownItem } from './Select';
import './GroupedSelect.css';

interface GroupedSelectProps {
  value?: string;
  onChange: (templateKey: string) => void;
  placeholder?: string;
  className?: string;
}

export const GroupedSelect: React.FC<GroupedSelectProps> = observer(({
  value,
  onChange,
  placeholder = 'Choose Template',
  className = ''
}) => {
  const templateStore = useTemplateStore();

  // Convert templates to DropdownItem format with groups, filtering out deprecated ones
  const allTemplates = templateStore.templates;
  const availableTemplates = allTemplates.filter(
    (template) => !template.meta?.deprecated && licenseStore.canUseTemplate(template.key)
  );

  // If the current value doesn't match any available template, we need to include it
  const currentTemplate = allTemplates.find(template => template.key === value);
  const needsCurrentTemplate = currentTemplate && !availableTemplates.find(t => t.key === value);

  const templatesToShow = needsCurrentTemplate
    ? [...availableTemplates, currentTemplate]
    : availableTemplates;

  const items: DropdownItem[] = templatesToShow
    .map(template => ({
      id: template.id,
      label: template.name,
      value: template.key,
      group: getTemplateGroup(template),
      badge: template.isCustom ? 'Custom' : undefined,
      disabled: false
    }));

  return (
    <Select
      items={items}
      value={value}
      onChange={onChange}
      placeholder={placeholder}
      className={`grouped-select ${className}`}
      width="anchor"
    />
  );
});

// Helper function to determine template group
function getTemplateGroup(template: Template): string {
  // Use category field if available (from new templates)
  if (template.category) {
    return template.category;
  }

  // Fallback to string matching for legacy templates
  const templateKey = template.key;
  if (templateKey === 'SOAP Note' || templateKey === 'Free Text') {
    return 'Notes';
  }
  if (templateKey.includes('Report') || templateKey.includes('Summary')) {
    return 'Reports';
  }
  if (templateKey.includes('Letter') || templateKey.includes('Correspondence')) {
    return 'Letters';
  }
  return 'Misc';
}
