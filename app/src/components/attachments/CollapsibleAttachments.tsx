import React, { useState, useImperativeHandle, forwardRef } from 'react';
import { observer } from 'mobx-react-lite';
import { ChevronDown, ChevronRight, Paperclip } from 'lucide-react';
import { AttachmentsList } from './AttachmentsList';
import { AttachmentsButton } from './AttachmentsButton';
import { useSessionAttachmentsStore } from '../../stores/sessionAttachmentsStore';
import { useSessionStore } from '../../stores/sessionStore';

interface CollapsibleAttachmentsProps {
  isCollapsed?: boolean;
  onCollapseChange?: (collapsed: boolean) => void;
  focusAttachmentId?: string | null;
}

export interface CollapsibleAttachmentsRef {
  collapse: () => void;
  expand: () => void;
}

export const CollapsibleAttachments = observer(forwardRef<CollapsibleAttachmentsRef, CollapsibleAttachmentsProps>(({
  isCollapsed: controlledCollapsed,
  onCollapseChange,
  focusAttachmentId = null,
}, ref) => {
  const sessionAttachmentsStore = useSessionAttachmentsStore();
  const sessionStore = useSessionStore();
  const [internalCollapsed, setInternalCollapsed] = useState(true); // Start collapsed by default
  
  // Use controlled state if provided, otherwise use internal state
  const isCollapsed = controlledCollapsed !== undefined ? controlledCollapsed : internalCollapsed;
  const setIsCollapsed = (collapsed: boolean) => {
    if (onCollapseChange) {
      onCollapseChange(collapsed);
    } else {
      setInternalCollapsed(collapsed);
    }
  };
  
  // Expose collapse/expand methods to parent
  useImperativeHandle(ref, () => ({
    collapse: () => setIsCollapsed(true),
    expand: () => setIsCollapsed(false)
  }));

  const handleToggle = () => {
    setIsCollapsed(!isCollapsed);
  };

  const attachmentCount = sessionAttachmentsStore.getAttachmentsByNoteId(sessionStore.activeNoteId || undefined).length;

  return (
    <div className={`file-drawer file-drawer-attachments ${isCollapsed ? 'collapsed' : 'expanded'}`}>
      <div className="file-drawer-header" onClick={handleToggle}>
        <div className="file-drawer-header-left">
          <button 
            className="file-drawer-toggle"
            type="button"
            aria-expanded={!isCollapsed}
            aria-label={isCollapsed ? 'Expand attachments' : 'Collapse attachments'}
            data-help="Expand or collapse attachment context for this session."
          >
            {isCollapsed ? <ChevronRight size={16} /> : <ChevronDown size={16} />}
          </button>
          <Paperclip size={16} className="file-drawer-icon" />
          <span className="file-drawer-label">Supporting Files & Recordings</span>
        </div>
        <div className="file-drawer-header-center" onClick={(e) => e.stopPropagation()}>
          <AttachmentsButton />
        </div>
        <div className="file-drawer-header-right">
          {attachmentCount > 0 && (
            <span className="file-drawer-meta">
              {attachmentCount} {attachmentCount === 1 ? 'file' : 'files'}
            </span>
          )}
        </div>
      </div>

      <div className="file-drawer-content-wrapper" aria-hidden={isCollapsed}>
        <div className="file-drawer-content file-drawer-attachments-content">
          {attachmentCount === 0 ? (
            <div className="file-drawer-empty-state">
              <span className="empty-state-text">No files attached</span>
            </div>
          ) : (
            <AttachmentsList focusAttachmentId={focusAttachmentId} />
          )}
        </div>
      </div>
    </div>
  );
}));

CollapsibleAttachments.displayName = 'CollapsibleAttachments';

export default CollapsibleAttachments;
