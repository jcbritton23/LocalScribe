import React, { useState, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { useSessionAttachmentsStore } from '../../stores/sessionAttachmentsStore';
import { useMeasuresStore } from '../../stores/measuresStore';
import { useTemplateStore } from '../../stores/templateStore';
import { useNotesStore } from '../../stores/notesStore';
import { useSessionStore } from '../../stores/sessionStore';
import { AttachmentScope } from '../../types/attachment';
import { Icon } from '../Icon';
import { fetchText, fetchMeasures, fetchStatus } from '../../lib/api/attachments';
import PinScopeDropdown from './PinScopeDropdown';
import { openAttachmentDetail } from '../../lib/attachmentDetailBus';
import { getShortFileName } from '../../utils/fileUtils';
import './AttachmentsList.css';

// Helper to get a readable status from the attachment object
function getAttachmentStatus(attachment: any): { text: string; icon: string | null; spin: boolean; tooltip: string | null } {
  // Check for audio transcription progress first
  const audioProgress = attachment.audioProgress;
  if (audioProgress?.isTranscribing) {
    const progress = Math.round(audioProgress.progress || 0);
    return {
      text: `Transcribing ${progress}%`,
      icon: 'loader',
      spin: true,
      tooltip: `Transcribing audio: ${progress}% complete${audioProgress.estimatedTimeRemaining ? ` (${Math.round(audioProgress.estimatedTimeRemaining)}s remaining)` : ''}`
    };
  }

  // Check for generalized processing state first (used by non-audio attachments too)
  const processingStatus = attachment.processingStatus;
  if (processingStatus?.isProcessing) {
    return {
      text: processingStatus.statusText || 'Processing...',
      icon: 'loader',
      spin: true,
      tooltip: 'Processing attachment...'
    };
  }
  if (processingStatus?.status === 'failed') {
    return {
      text: 'Failed',
      icon: 'alert-triangle',
      spin: false,
      tooltip: processingStatus.error || 'Processing failed'
    };
  }
  if (processingStatus?.status === 'completed' && processingStatus?.statusText) {
    return {
      text: processingStatus.statusText,
      icon: 'check-circle',
      spin: false,
      tooltip: 'Processed and ready'
    };
  }

  const st = attachment.status as {
    textStatus?: 'pending' | 'processing' | 'completed' | 'failed';
    textError?: string;
    codes?: string[];
    measures_status?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
    measuresStatus?: 'pending' | 'queued' | 'processing' | 'completed' | 'failed';
  } | undefined;
  if (!st) return { text: 'New', icon: null, spin: false, tooltip: null };

  switch (st.textStatus) {
    case 'pending':
      return { text: 'Queued', icon: 'clock', spin: false, tooltip: 'Queued for processing' };
    case 'processing':
      return { text: 'Processing...', icon: 'loader', spin: true, tooltip: 'Processing text content...' };
    case 'failed':
      return { text: 'Failed', icon: 'alert-triangle', spin: false, tooltip: st.textError || 'Processing failed' };
    case 'completed':
      if (st.codes?.includes('no_content')) return { text: 'Empty', icon: 'file', spin: false, tooltip: 'Attachment is empty' };
      if (st.codes?.includes('unsupported')) return { text: 'Unsupported', icon: 'file-x', spin: false, tooltip: 'Unsupported file type' };
      {
        const measuresStatus = st.measures_status || st.measuresStatus;
        if (measuresStatus === 'processing' || measuresStatus === 'queued' || measuresStatus === 'pending') {
          return { text: 'Extracting data...', icon: 'loader', spin: true, tooltip: 'Extracting tables and measures...' };
        }
      }
      return { text: 'Ready', icon: 'check-circle', spin: false, tooltip: 'Processed and ready' };
    default:
      return { text: 'New', icon: null, spin: false, tooltip: null };
  }
}

type TabType = 'preview' | 'insights' | 'raw-text';

interface AttachmentsListProps {
  className?: string;
  focusAttachmentId?: string | null;
}

export const AttachmentsList: React.FC<AttachmentsListProps> = observer(({
  className = '',
  focusAttachmentId = null,
}) => {
  const sessionAttachmentsStore = useSessionAttachmentsStore();
  const measuresStore = useMeasuresStore();
  const templateStore = useTemplateStore();
  const notesStore = useNotesStore();
  const sessionStore = useSessionStore();
  const activeNote = React.useMemo(() => {
    const id = sessionStore.activeNoteId;
    if (!id) return null as any;
    return notesStore.notes.find(n => n.id === id) || null;
  }, [sessionStore.activeNoteId, notesStore.notes]);
  const noteAttachments = React.useMemo(
    () => sessionAttachmentsStore.getAttachmentsByNoteId(activeNote?.id),
    [sessionAttachmentsStore, activeNote?.id, sessionAttachmentsStore.attachments.length]
  );

  // State for selected attachment and active tab
  const [selectedAttachmentId, setSelectedAttachmentId] = useState<string | null>(null);
  const [activeTab, setActiveTab] = useState<TabType>('preview');
  const [highlightedAttachmentId, setHighlightedAttachmentId] = useState<string | null>(null);

  // Get sections from the active template (normalized to { key, name })
  const sections = (() => {
    if (!activeNote) return [] as { key: string; name: string }[];
    const tplKey = (activeNote as any).templateKey as string | undefined;
    let fromTemplate: { key: string; name: string }[] = [];
    if (tplKey) {
      const tpl = templateStore.getTemplateByKey(tplKey) as any;
      const raw = (tpl?.sections || []) as any[];
      fromTemplate = raw.map(s => ({
        key: (s as any).key || (s as any).name,
        name: (s as any).name || (s as any).title || (s as any).key
      }));
    }
    if (fromTemplate.length) return fromTemplate;
    const noteSecs = (activeNote as any).sections as any[] | undefined;
    if (Array.isArray(noteSecs) && noteSecs.length) {
      return noteSecs.map((s: any) => ({ key: s.key || s.name, name: s.title || s.name || s.key }));
    }
    return [];
  })();

  // Get selected attachment
  const selectedAttachment = selectedAttachmentId
    ? sessionAttachmentsStore.getAttachmentById(selectedAttachmentId)
    : undefined;
  const selectedAttachmentMeasures = selectedAttachmentId
    ? measuresStore.getMeasures(selectedAttachmentId)
    : null;

  // Load sidecar data when attachment is selected
  useEffect(() => {
    if (!selectedAttachment) return;

    const loadSidecarData = async () => {
      try {
        // Load text if not already loaded
        if (!selectedAttachment.text) {
          const textData = await fetchText(selectedAttachment.id);
          if (textData) {
            sessionAttachmentsStore.setAttachmentText(selectedAttachment.id, textData);
          }
        }

        // Load measures if not already loaded
        if (!selectedAttachment.measures) {
          const measuresData = await fetchMeasures(selectedAttachment.id);
          if (measuresData) {
            sessionAttachmentsStore.setAttachmentMeasures(selectedAttachment.id, measuresData);
            measuresStore.setMeasures(selectedAttachment.id, measuresData.rows || [], activeNote?.id || undefined);
          }
        }

        // Load status diagnostics (best-effort)
        try {
          const status = await fetchStatus(selectedAttachment.id);
          if (status) {
            (selectedAttachment as any).status = status;
          }
        } catch { }
      } catch (error) {
        console.warn('Failed to load sidecar data for attachment:', selectedAttachment.id, error);
      }
    };

    loadSidecarData();
  }, [selectedAttachmentId, selectedAttachment, sessionAttachmentsStore]);

  // Polling for status updates of pending/processing attachments
  useEffect(() => {
    const poll = async () => {
      const processingAttachments = noteAttachments.filter(att => {
        const status = (att as any).status?.textStatus;
        return status === 'pending' || status === 'processing';
      });

      if (processingAttachments.length > 0) {
        for (const att of processingAttachments) {
          try {
            const newStatus = await fetchStatus(att.id);
            if (newStatus) {
              sessionAttachmentsStore.setAttachmentStatus(att.id, newStatus);
            }
          } catch (error) {
            console.warn(`Failed to fetch status for ${att.id}`, error);
          }
        }
      }
    };

    const intervalId = setInterval(poll, 2500); // Poll every 2.5 seconds
    return () => clearInterval(intervalId);
  }, [sessionAttachmentsStore, noteAttachments]);

  useEffect(() => {
    if (!focusAttachmentId) return;
    const existsInList = noteAttachments.some((attachment) => attachment.id === focusAttachmentId);
    if (!existsInList) return;

    setHighlightedAttachmentId(focusAttachmentId);
    const timer = window.setTimeout(() => {
      setHighlightedAttachmentId((current) => (current === focusAttachmentId ? null : current));
    }, 1100);
    return () => window.clearTimeout(timer);
  }, [focusAttachmentId, noteAttachments]);


  const handleRemoveAttachment = (attachmentId: string) => {
    sessionAttachmentsStore.removeAttachment(attachmentId);
  };



  const handleAttachmentClick = (e: React.MouseEvent, attachmentId: string) => {
    // Ignore clicks originating from controls/dropdowns inside the row
    const target = e.target as HTMLElement;
    if (target && target.closest('.pin-scope-dropdown, .select-container, .select-trigger, button, .remove-attachment-btn')) {
      return;
    }
    openAttachmentDetail(attachmentId);
  };

  const renderPreviewContent = () => {
    if (!selectedAttachment) return null;

    if (selectedAttachment.type.startsWith('image/') && selectedAttachment.file) {
      return (
        <img
          src={URL.createObjectURL(selectedAttachment.file)}
          alt={selectedAttachment.name}
          style={{ maxWidth: '100%' }}
        />
      );
    }

    if (selectedAttachment.type === 'application/pdf' ||
      selectedAttachment.type.includes('word') ||
      selectedAttachment.type.startsWith('text/')) {
      const firstText = selectedAttachment.text?.byPage
        ? selectedAttachment.text.byPage[1] || Object.values(selectedAttachment.text.byPage)[0]
        : null;
      return (
        <div style={{ whiteSpace: 'pre-wrap', fontFamily: 'var(--font-mono)', fontSize: 12 }}>
          {firstText ? (
            firstText
          ) : (
            <span className="loading-inline"><span className="loading-spinner" /> Parsing text…</span>
          )}
        </div>
      );
    }

    return <div>Preview not available for this file type.</div>;
  };

  function statusLabel(code: string): { label: string; tooltip: string } {
    switch (code) {
      case 'no_ocr': return { label: 'No OCR', tooltip: 'Install Tesseract for image/PDF OCR' };
      case 'lib_missing:pypdfium2': return { label: 'PDF Lib', tooltip: 'Install pypdfium2 for PDF processing' };
      case 'lib_missing:docx': return { label: 'DOCX Lib', tooltip: 'Install python-docx for DOCX parsing' };
      case 'unsupported': return { label: 'Unsupported', tooltip: 'This file type may not be supported' };
      case 'partial': return { label: 'Partial', tooltip: 'Results are partial due to caps/limits' };
      default: return { label: code, tooltip: code };
    }
  }

  const renderInsightsContent = () => {
    if (!selectedAttachment) return null;

    return (
      <div style={{ display: 'grid', gap: 16 }}>
        {/* Measures */}
        <div>
          <div style={{ fontWeight: 600, marginBottom: 6 }}>Measures</div>
          {!selectedAttachmentMeasures && !selectedAttachment.measures && (() => {
            const measuresStatus = selectedAttachment.status?.measures_status || selectedAttachment.status?.measuresStatus;
            if (measuresStatus === 'processing' || measuresStatus === 'queued') {
              return (
                <div style={{ color: 'var(--color-text-muted)' }}>
                  <span className="loading-inline">
                    <span className="loading-spinner" /> Extracting measures...
                  </span>
                </div>
              );
            }
            return <div style={{ color: 'var(--color-text-muted)' }}>No measures detected yet.</div>;
          })()}
          {(selectedAttachmentMeasures || selectedAttachment.measures) && (
            <div>
              <div style={{ fontSize: 12, color: 'var(--color-text-muted)', marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
                <span>Computed at {selectedAttachment.measures?.computedAt || selectedAttachmentMeasures?.lastUpdated?.toISOString?.() || 'Current session'}</span>
                {selectedAttachment.status?.measures_error && (
                  <span
                    style={{
                      display: 'inline-flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: '2px 6px',
                      background: 'var(--color-warning-bg, #fff3cd)',
                      color: 'var(--color-warning-text, #856404)',
                      borderRadius: 4,
                      fontSize: 11,
                      cursor: 'help'
                    }}
                    title={selectedAttachment.status.measures_error}
                  >
                    <Icon name="alert-triangle" size={12} />
                    {selectedAttachment.status.measures_error.includes('pages failed') ? 'Partial' : 'Warning'}
                  </span>
                )}
              </div>
              <div style={{ border: '1px solid var(--color-border)', borderRadius: 6, overflow: 'hidden' }}>
                <div style={{
                  display: 'grid',
                  gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr',
                  fontWeight: 600,
                  fontSize: 12,
                  background: 'var(--color-bg)',
                  padding: '6px 8px'
                }}>
                  <div>Instrument</div><div>Subscale</div><div>Type</div><div>Value</div><div>Band</div>
                </div>
                {((selectedAttachmentMeasures?.editedRows.length ? selectedAttachmentMeasures.editedRows : selectedAttachmentMeasures?.rows) || selectedAttachment.measures?.rows || []).map((r: any, i: number) => (
                  <div key={i} style={{
                    display: 'grid',
                    gridTemplateColumns: '1fr 1fr 1fr 1fr 1fr',
                    fontSize: 12,
                    padding: '6px 8px',
                    borderTop: '1px solid var(--color-border)'
                  }}>
                    <div>{r.instrument || '—'}</div>
                    <div>{r.subscale || '—'}</div>
                    <div>{r.scoreType}</div>
                    <div>{r.value}{r.unit || ''}</div>
                    <div>{r.genericBand || ''}</div>
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>

        {/* Tables */}
        <div>
          <div style={{ fontWeight: 600, marginBottom: 6, display: 'flex', alignItems: 'center', gap: 8 }}>
            <span>Data Tables</span>
            {(() => {
              const measuresStatus = selectedAttachment.status?.measures_status || selectedAttachment.status?.measuresStatus;
              if (measuresStatus === 'processing' || measuresStatus === 'queued') {
                return (
                  <span className="loading-inline" style={{ fontSize: 11 }}>
                    <span className="loading-spinner" style={{ width: 12, height: 12 }} />
                  </span>
                );
              }
              return null;
            })()}
          </div>
          {(() => {
            const tablesData = (selectedAttachmentMeasures?.editedRows.length ? selectedAttachmentMeasures.editedRows : selectedAttachmentMeasures?.rows) || selectedAttachment.measures?.rows || [];

            if (!tablesData || tablesData.length === 0) {
              // Check if still processing
              const measuresStatus = selectedAttachment.status?.measures_status || selectedAttachment.status?.measuresStatus;
              if (measuresStatus === 'processing' || measuresStatus === 'queued') {
                return (
                  <div style={{ color: 'var(--color-text-muted)' }}>
                    <span className="loading-inline">
                      <span className="loading-spinner" /> Extracting tables...
                    </span>
                  </div>
                );
              }

              // Show message with error info if extraction failed on some pages
              const measuresError = selectedAttachment.status?.measures_error;
              if (measuresError && measuresStatus === 'completed') {
                return (
                  <div style={{ color: 'var(--color-text-muted)' }}>
                    No data tables detected.
                    <div style={{
                      marginTop: 4,
                      fontSize: 11,
                      color: 'var(--color-warning-text, #856404)',
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4
                    }}>
                      <Icon name="alert-triangle" size={12} />
                      {measuresError}
                    </div>
                  </div>
                );
              }

              return <div style={{ color: 'var(--color-text-muted)' }}>No data tables detected.</div>;
            }

            return tablesData.map((tbl: any, ti: number) => {
              // Flexible field access for table name
              const tableName = tbl.data_name || tbl.table_name || tbl.title || tbl.caption || `${tbl.data_type || tbl.structure_type || 'Data'} ${ti + 1}`;

              // Flexible data access - try multiple possible data formats in order of preference
              let tableData: any[] = [];
              let headers: string[] = [];

              // Handle different data structures - check all possible fields
              if (tbl.data && Array.isArray(tbl.data)) {
                tableData = tbl.data;
              } else if (tbl.measures && Array.isArray(tbl.measures)) {
                tableData = tbl.measures;
              } else if (tbl.rows && Array.isArray(tbl.rows)) {
                tableData = tbl.rows;
              } else if (Array.isArray(tbl)) {
                // Handle case where the table itself is an array
                tableData = tbl;
              }

              // Handle headers for different orientations
              if (tbl.headers && Array.isArray(tbl.headers)) {
                headers = tbl.headers;
              } else if (tbl.headers && tbl.headers.column && Array.isArray(tbl.headers.column)) {
                headers = tbl.headers.column;
              } else if (tbl.headers && tbl.headers.row && Array.isArray(tbl.headers.row)) {
                headers = tbl.headers.row;
              }

              let normalizedRows: string[][] = [];
              let effectiveHeaders: string[] = headers.filter((header) => String(header ?? '').trim().length > 0);

              // Handle different data formats more robustly
              if (tableData.length > 0 && tableData.every((row: any) => Array.isArray(row))) {
                // Array of arrays (2D array format)
                normalizedRows = tableData.map((row: any[]) => row.map((v: any) => String(v ?? '')));
              } else if (tableData.length > 0 && tableData.some((row: any) => row && typeof row === 'object' && !Array.isArray(row))) {
                // Array of objects (record format)
                const keySet = new Set<string>(effectiveHeaders);
                tableData.forEach((row: any) => {
                  if (row && typeof row === 'object' && !Array.isArray(row)) {
                    Object.keys(row).forEach((k) => keySet.add(k));
                  }
                });
                effectiveHeaders = Array.from(keySet);
                normalizedRows = tableData.map((row: any) => effectiveHeaders.map((k) => String((row && row[k]) ?? '')));
              } else if (tableData.length > 0) {
                // Array of primitives (single column)
                normalizedRows = tableData.map((row: any) => [String(row ?? '')]);
              } else {
                // Empty table - try to extract from other possible structures
                if (tbl.data && typeof tbl.data === 'object' && !Array.isArray(tbl.data)) {
                  // Single object as a table
                  const keys = Object.keys(tbl.data);
                  effectiveHeaders = keys;
                  normalizedRows = [keys.map(k => String(tbl.data[k] ?? ''))];
                } else if (tbl.measures && Array.isArray(tbl.measures) && tbl.measures.length > 0) {
                  // Fallback to measures if not already handled
                  const firstMeasure = tbl.measures[0];
                  if (typeof firstMeasure === 'object' && !Array.isArray(firstMeasure)) {
                    const keys = Object.keys(firstMeasure);
                    effectiveHeaders = keys;
                    normalizedRows = tbl.measures.map((m: any) => keys.map(k => String(m[k] ?? '')));
                  }
                }
              }

              return (
                <div key={ti} className="mini-table-item">
                  <div className="mini-table-item-header">
                    <div className="mini-table-title">
                      {`${tableName}${typeof tbl.page === 'number' ? ` (p${tbl.page})` : ''}`}
                    </div>
                  </div>

                  <div className="mini-table-preview">
                    {normalizedRows.length === 0 ? (
                      <div className="mini-table-empty">No data rows found</div>
                    ) : (
                      <table className="mini-preview-table">
                        {effectiveHeaders.length > 0 && (
                          <thead>
                            <tr>
                              {effectiveHeaders.map((header: string, i: number) => (
                                <th key={i}>{header}</th>
                              ))}
                            </tr>
                          </thead>
                        )}
                        <tbody>
                          {normalizedRows.map((row: string[], ri: number) => (
                            <tr key={ri}>
                              {(effectiveHeaders.length > 0 ? effectiveHeaders : row).map((_, ci: number) => (
                                <td key={ci}>{row[ci] ?? ''}</td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    )}
                  </div>
                </div>
              );
            });
          })()}
        </div>
      </div>
    );
  };

  const renderRawTextContent = () => {
    if (!selectedAttachment) return null;

    return (
      <div style={{
        whiteSpace: 'pre-wrap',
        fontFamily: 'var(--font-mono)',
        fontSize: 12,
        border: '1px solid var(--color-border)',
        borderRadius: 6,
        padding: 8,
        minHeight: 300
      }}>
        {selectedAttachment.text?.byPage
          ? Object.values(selectedAttachment.text.byPage).join('\n\n')
          : 'No text available.'}
      </div>
    );
  };

  if (noteAttachments.length === 0) {
    return null;
  }

  return (
    <div className={`attachments-list ${className}`}>
      <div className="attachments-grid">
        {noteAttachments.length > 0 ? (
          <>
            <div className="attachments-grid-header">
              <div className="grid-header-include">Use</div>
              <div className="grid-header-name">File</div>
              <div className="grid-header-actions">Remove</div>
            </div>
            {noteAttachments.map((attachment) => {
              const status = getAttachmentStatus(attachment as any);
              const isIncluded = (attachment as any).includeInContext !== false;
              return (
                <div
                  key={attachment.id}
                  className={`attachment-row ${selectedAttachmentId === attachment.id ? 'selected' : ''} ${!isIncluded ? 'attachment-excluded' : ''} ${highlightedAttachmentId === attachment.id ? 'attachment-row-flash' : ''}`}
                  onClick={(e) => handleAttachmentClick(e, attachment.id)}
                  data-help="Open attachment detail view."
                >
                  <div className="attachment-include" onClick={(e) => e.stopPropagation()}>
                    <input
                      type="checkbox"
                      checked={isIncluded}
                      onChange={() => sessionAttachmentsStore.toggleIncludeInContext(attachment.id)}
                      title={isIncluded ? 'Using this file - click to skip' : 'Skipped - click to use'}
                      data-help="Include or skip this file during generation."
                      style={{ cursor: 'pointer', width: 14, height: 14 }}
                    />
                  </div>
                  <div className="attachment-name">
                    <div className="row-icon-view" aria-hidden>
                      <Icon name="eye" size={14} />
                    </div>
                    <div className="attachment-name-content">
                      <div style={{ fontWeight: 400, fontSize: 13, opacity: isIncluded ? 1 : 0.5 }}>{getShortFileName(attachment.name)}</div>
                      <div className="attachment-row-status" title={status.tooltip || undefined}>
                        {status.icon && <Icon name={status.icon as any} size={12} className={status.spin ? 'spin' : ''} />}
                        <span>{status.text}</span>
                      </div>
                    </div>
                  </div>
                  <div className="attachment-actions">
                    <button
                      type="button"
                      className="remove-attachment-btn"
                      onClick={(e) => {
                        e.stopPropagation();
                        handleRemoveAttachment(attachment.id);
                      }}
                      title="Remove attachment"
                      data-help="Remove this attachment from the session."
                    >
                      <Icon name="trash-2" size={16} />
                    </button>
                  </div>
                </div>
              );
            })}
          </>
        ) : (
          <div className="attachments-grid attachments-grid-empty">
            <div className="attachments-grid-header">
              <div className="grid-header-include">Use</div>
              <div className="grid-header-name">File</div>
              <div className="grid-header-actions">Remove</div>
            </div>
            <div className="empty-attachment-row">
              <div className="attachment-include">
                <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>-</span>
              </div>
              <div className="attachment-name">
                <div style={{ fontWeight: 400, fontSize: 11, color: 'var(--color-text-muted)' }}>No attachments yet</div>
              </div>
              <div className="attachment-actions">
                <span style={{ fontSize: 11, color: 'var(--color-text-muted)' }}>-</span>
              </div>
            </div>
          </div>
        )}
      </div>
    </div>
  );
});

export default AttachmentsList;
