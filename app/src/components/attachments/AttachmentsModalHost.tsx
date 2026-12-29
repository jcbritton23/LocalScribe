import React, { useEffect, useState } from 'react';
import { AttachmentsModal } from '../../modals/AttachmentsModal';
import { subscribe, closeAttachmentsModal, type AttachmentsModalState } from '../../lib/attachmentsModalBus';

export default function AttachmentsModalHost() {
  const [state, setState] = useState<AttachmentsModalState>({
    isOpen: false,
    contextSectionKey: null,
    focusAttachmentId: null
  });

  useEffect(() => {
    const unsub = subscribe(setState);
    return () => { unsub(); };
  }, []);

  return (
    <AttachmentsModal
      isOpen={state.isOpen}
      onClose={closeAttachmentsModal}
      contextSectionKey={state.contextSectionKey}
      focusAttachmentId={state.focusAttachmentId}
    />
  );
}
