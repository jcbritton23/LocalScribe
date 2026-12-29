import React, { useEffect, useRef } from 'react';
import { observer } from 'mobx-react-lite';
import { useModal } from './ModalProvider';
import { ConfirmModal } from '../modals/ConfirmModal';
import { modelSettingsStore } from '../stores/modelSettingsStore';
import { settingsStore } from '../stores/settingsStore';
import { generationQueueStore } from '../stores/generationQueueStore';

export const ModelUpgradeCleanupReminder = observer(({ enabled }: { enabled: boolean }) => {
  const modal = useModal();
  const offered = useRef(false);
  const ready = modelSettingsStore.legacyModelCleanupReady;
  const count = modelSettingsStore.legacyModels.length;
  const totalMb = modelSettingsStore.legacyModels.reduce((sum, model) => sum + model.size_mb, 0);
  const dismissed = settingsStore.getSetting('dismissedLegacyModelCleanupReminder', false);
  const active = Boolean(generationQueueStore.activeJob);
  useEffect(() => {
    if (!enabled || !ready || !count || dismissed || offered.current || modal.hasOpenModal || active) return;
    offered.current = true;
    modal.open(({ close }) => <ConfirmModal isOpen title="New model ready — reclaim space?"
      message={`Your new LocalScribe model is ready. ${count} older model file(s) still use ${(totalMb / 1024).toFixed(2)} GiB. Review them in Settings to choose whether to remove them. Your notes and templates are kept.`}
      confirmText="Review older models" cancelText="Keep for now"
      onConfirm={() => window.dispatchEvent(new CustomEvent('open-settings-modal', { detail: { tab: 'models' } }))}
      onClose={() => {
        close();
        void settingsStore.updateLegacySettings({ dismissedLegacyModelCleanupReminder: true }).catch(() => undefined);
      }} />);
  }, [enabled, ready, count, totalMb, dismissed, active, modal]);
  return null;
});
