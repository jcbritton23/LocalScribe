import React from 'react';
import { openAttachmentsModal } from '../../lib/attachmentsModalBus';
import { Icon } from '../Icon';
import { licenseStore } from '../../stores/licenseStore';

type Props = {
  contextSectionKey?: string | null;
  size?: 'sm' | 'md';
  variant?: 'default' | 'ghost';
  className?: string;
};

export const AttachmentsButton: React.FC<Props> = ({
  contextSectionKey = null,
  size = 'md',
  variant = 'default',
  className = ''
}) => {
  if (!licenseStore.canUseFeature('attachments')) {
    return null;
  }
  const sizeClass = size === 'sm' ? 'btn btn-sm' : 'btn';
  const variantClass = variant === 'ghost' ? 'btn-ghost' : 'btn-primary';
  return (
    <button
      type="button"
      className={`${sizeClass} ${variantClass} attachments-button ${className}`}
      onClick={() => openAttachmentsModal(contextSectionKey)}
      title="Add attachments"
      data-help="Attach files/audio to use as drafting context."
    >
      <Icon name="paperclip" size={16} aria-hidden />
      <span style={{ marginLeft: '0.5rem' }}>Add attachments</span>
    </button>
  );
};

export default AttachmentsButton;
