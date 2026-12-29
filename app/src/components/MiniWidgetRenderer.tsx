import React from 'react';
import { observer } from 'mobx-react-lite';
import { miniWidgetStore } from '../stores/miniWidgetStore';
import { DictationMiniWidget } from './DictationMiniWidget';
import { useModal } from './ModalProvider';
import { SettingsModal } from '../modals/SettingsModal';

export const MiniWidgetRenderer: React.FC = observer(() => {
  const modal = useModal();

  if (!miniWidgetStore.state.isVisible) {
    return null;
  }

  return (
    <DictationMiniWidget
      isMinimized={miniWidgetStore.state.isMinimized}
      onExpand={() => {
        miniWidgetStore.hideMiniWidget();
        modal.open(({ close }) => (
          <SettingsModal isOpen={true} onClose={close} initialTab="dictation" />
        ));
      }}
      onClose={() => {
        // hideMiniWidget is called by handleDisable after close animation completes
      }}
      onMinimize={() => {
        miniWidgetStore.minimizeMiniWidget();
      }}
    />
  );
});
