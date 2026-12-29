import React from 'react';
import { Observer } from 'mobx-react-lite';
import { Icon } from '../Icon';
import type { RepoModel, RepoModelDownloadState } from '../../stores/modelSettingsStore';

export interface ModelLibraryCardItem {
  model: RepoModel;
  downloaded: boolean;
  onDownload: (id: string) => void;
  onPause?: (id: string) => void;
  onRemove?: (id: string) => void;
  removalDisabled?: boolean;
  onSelect?: (model: RepoModel) => void;
  isCurrent?: boolean;
  disabled?: boolean;
  disabledReason?: string;
  advisoryMessage?: string;
  advisoryTone?: 'neutral' | 'warning' | 'danger';
}

interface ModelLibraryCardsProps {
  items: ModelLibraryCardItem[];
  getDownloadState: (id: string) => RepoModelDownloadState | null;
}

function getDisplaySizeMb(model: RepoModel, downloadState: RepoModelDownloadState | null): number {
  const message = String(downloadState?.message || '');
  const match = message.match(/\/\s*(\d+(?:\.\d+)?)\s*MB\b/i);
  if (match) {
    const parsed = Number.parseFloat(match[1]);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return model.size_mb;
}

export const ModelLibraryCards: React.FC<ModelLibraryCardsProps> = ({ items, getDownloadState }) => {
  return (
    <Observer>
      {() => (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(280px, 1fr))', gap: '1rem' }}>
          {items.map(({ model, downloaded, onDownload, onPause, onRemove, removalDisabled, onSelect, isCurrent, disabled, disabledReason, advisoryMessage, advisoryTone }) => {
            const downloadState = getDownloadState(model.id);
            const displaySizeMb = getDisplaySizeMb(model, downloadState);
            const isDownloadIncomplete = !downloaded;
            const isPreparingThis = isDownloadIncomplete && downloadState?.status === 'queued';
            const isDownloadingThis = !!(isDownloadIncomplete && downloadState && ['queued', 'downloading', 'verifying'].includes(downloadState.status));
            const downloadFailed = isDownloadIncomplete && downloadState?.status === 'error';
            const downloadPaused = isDownloadIncomplete && (downloadState?.status === 'paused' || downloadState?.status === 'cancelled');
            const canResume = downloadPaused || downloadFailed;
            const actionLabel = disabled
              ? 'Unavailable'
              : isPreparingThis
                ? 'Starting...'
                : downloadState?.status === 'downloading'
                  ? 'Pause'
                  : downloadState?.status === 'verifying'
                    ? 'Finalizing...'
                    : downloadPaused
                      ? 'Resume'
                      : downloadFailed
                        ? 'Retry'
                        : 'Download';
            const isActionBlocked = Boolean(
              disabled ||
              downloadState?.status === 'queued' ||
              downloadState?.status === 'verifying' ||
              (downloadState?.status === 'downloading' && !onPause)
            );
            const downloadNotice = downloadFailed
              ? (downloadState?.error || downloadState?.message || 'Download failed.')
              : downloadPaused
                ? (downloadState?.message || 'Download paused.')
                : null;
            return (
              <div
                key={model.id}
                onClick={() => {
                  if (!disabled && downloaded && onSelect) onSelect(model);
                }}
                style={{
                  padding: '1.25rem',
                  background: isCurrent ? 'var(--color-accent-bg)' : 'var(--color-bg-secondary)',
                  border: isCurrent ? '2px solid var(--color-accent)' : '1px solid var(--color-border)',
                  borderRadius: 'var(--radius-lg)',
                  display: 'flex',
                  flexDirection: 'column',
                  cursor: !disabled && downloaded && onSelect ? 'pointer' : 'default',
                  opacity: disabled ? 0.55 : (isDownloadingThis ? 0.85 : 1)
                }}
              >
                <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '8px' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '10px' }}>
                    <Icon name={model.type === 'stt' ? 'mic' : 'cpu'} size={18} />
                    <span style={{ fontWeight: 600, fontSize: '0.95rem' }}>{model.name}</span>
                  </div>
                </div>

                <div style={{ fontSize: '0.825rem', color: 'var(--color-text-muted)', marginBottom: '12px', flex: 1 }}>
                  {model.description}
                  {disabledReason && (
                    <div style={{ marginTop: '8px', color: 'var(--color-text-muted)', fontSize: '0.75rem', fontWeight: 600 }}>
                      {disabledReason}
                    </div>
                  )}
                  {advisoryMessage && (
                    <div
                      style={{
                        marginTop: '8px',
                        padding: '0.55rem 0.65rem',
                        borderRadius: 'var(--radius-md)',
                        border: `1px solid ${advisoryTone === 'danger'
                          ? 'var(--color-warning-border)'
                          : advisoryTone === 'warning'
                            ? 'var(--color-border-hover)'
                            : 'var(--color-card-border)'}`,
                        background: advisoryTone === 'danger'
                          ? 'var(--color-warning-bg)'
                          : advisoryTone === 'warning'
                            ? 'var(--color-accent-subtle)'
                            : 'var(--color-card)',
                        color: advisoryTone === 'danger'
                          ? 'var(--color-warning)'
                          : advisoryTone === 'warning'
                            ? 'var(--color-text)'
                            : 'var(--color-text-muted)',
                        fontSize: '0.74rem',
                        lineHeight: 1.45,
                        fontWeight: advisoryTone === 'danger' ? 600 : 500
                      }}
                    >
                      {advisoryMessage}
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginTop: 'auto' }}>
                  <span style={{ fontSize: '0.75rem', fontFamily: 'var(--font-mono)', opacity: 0.7 }}>
                    {displaySizeMb >= 1024 ? `~${(displaySizeMb / 1024).toFixed(2)} GB` : `~${displaySizeMb} MB`}
                  </span>

                  {!downloaded ? (
                    <button
                      className="r-button btn-sm"
                      style={{ fontSize: '0.75rem', padding: '4px 8px' }}
                      onClick={(e) => {
                        e.stopPropagation();
                        if (isActionBlocked) {
                          return;
                        }
                        if (downloadState?.status === 'downloading' && onPause) {
                          onPause(model.id);
                          return;
                        }
                        if (!disabled && (canResume || !isDownloadingThis)) {
                          onDownload(model.id);
                        }
                      }}
                      disabled={isActionBlocked}
                    >
                      {actionLabel}
                    </button>
                  ) : (
                    <div style={{ display: 'flex', gap: '8px', alignItems: 'center' }}>
                      {onSelect && (
                        <button
                          className="r-button btn-sm"
                          style={{
                            fontSize: '0.75rem',
                            padding: '4px 8px',
                            borderColor: isCurrent ? 'var(--color-accent)' : 'var(--color-border)',
                            background: isCurrent ? 'var(--color-accent-bg)' : 'transparent',
                            color: isCurrent ? 'var(--color-accent)' : 'var(--color-text)'
                          }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onSelect(model);
                          }}
                          disabled={Boolean(disabled || isCurrent)}
                        >
                          {disabled ? 'Unavailable' : (isCurrent ? 'Active' : 'Select')}
                        </button>
                      )}
                      {onRemove ? (
                        <button
                          className="r-button btn-sm"
                          disabled={removalDisabled}
                          style={{ fontSize: '0.75rem', padding: '4px 8px', color: 'var(--color-error)', borderColor: 'var(--color-border)' }}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRemove(model.id);
                          }}
                        >
                          Remove
                        </button>
                      ) : !onSelect ? (
                        <button
                          className="r-button btn-sm"
                          style={{ fontSize: '0.75rem', padding: '4px 8px', borderColor: 'var(--color-border)', opacity: 0.6, cursor: 'default' }}
                          disabled
                        >
                          Ready
                        </button>
                      ) : null}
                    </div>
                  )}
                </div>

                {(isDownloadingThis || downloadNotice) && (
                  <div style={{ marginTop: '12px' }}>
                    <div style={{ fontSize: '0.72rem', color: 'var(--color-text-muted)', marginBottom: '6px' }}>
                      {downloadNotice
                        || downloadState?.message
                        || (isPreparingThis ? 'Preparing download connection...' : 'Downloading...')}
                    </div>
                    {isDownloadingThis ? (
                      <div style={{ height: '6px', background: 'var(--color-bg-muted)', borderRadius: '3px', overflow: 'hidden' }}>
                        <div style={{ height: '100%', width: `${Math.max(2, downloadState?.progress || 0)}%`, background: 'var(--color-accent)', transition: 'width 0.4s ease' }}></div>
                      </div>
                    ) : (
                      <div
                        style={{
                          fontSize: '0.72rem',
                          color: downloadFailed ? 'var(--color-error)' : 'var(--color-text-muted)',
                          fontWeight: 600
                        }}
                      >
                        {downloadFailed ? 'Download failed' : 'Download paused'}
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </Observer>
  );
};
