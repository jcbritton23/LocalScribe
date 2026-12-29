/**
 * MeasuresEditor Component
 * 
 * Displays and manages flexible table structures extracted from PDFs.
 * Features:
 * - Dynamic table rendering with flexible headers and data
 * - Support for column, row, and mixed orientations
 * - Table-level operations (show/hide, select)
 * - Page-based filtering
 * - Confidence-based styling
 * - Auto-save on changes
 */

import React, { useState, useCallback, useMemo, useEffect } from 'react';
import { observer } from 'mobx-react-lite';
import { Icon } from '../components/Icon';
import { type FlexibleTable } from '../types/measures';
import './MeasuresEditor.css';

// Editable Cell Component
// Editable Cell Component
interface EditableCellProps {
  value: string;
  onChange: (value: string) => void;
}

const EditableCell: React.FC<EditableCellProps> = ({ value, onChange }) => {
  const [isEditing, setIsEditing] = useState(false);
  const [editValue, setEditValue] = useState(value);

  const handleClick = () => {
    setIsEditing(true);
    setEditValue(value);
  };

  const handleSave = () => {
    onChange(editValue);
    setIsEditing(false);
  };

  const handleCancel = () => {
    setEditValue(value);
    setIsEditing(false);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      handleSave();
    } else if (e.key === 'Escape') {
      handleCancel();
    }
  };

  if (isEditing) {
    return (
      <textarea
        className="cell-input"
        value={editValue}
        onChange={(e) => setEditValue(e.target.value)}
        onKeyDown={handleKeyDown}
        onBlur={handleSave}
        autoFocus
        rows={1}
      />
    );
  }

  return (
    <span onClick={handleClick} style={{ cursor: 'text', minHeight: '20px', display: 'block' }}>
      {value || '(empty)'}
    </span>
  );
};

// Flexible table structure from backend
// UI-specific properties
interface DisplayTable extends FlexibleTable {
  id: string;
  hidden: boolean;
  excludeFromRAG?: boolean;
  isEditing?: boolean;
  originalData?: {
    data: any[][];
    headers?: string[];
  };
  editedData?: any[][];
  editedHeaders?: string[];
  rows?: any[][];
  caption?: string;
  sheet_name?: string;
}

interface MeasuresEditorProps {
  measures: FlexibleTable[];
  onMeasuresChange?: (measures: DisplayTable[]) => void;
  onUseAsFacts?: (measures: DisplayTable[]) => void;
  onDeleteTable?: (tableId: string) => void;
  readonly?: boolean;
  currentPage?: number;
  enableDelete?: boolean;
  enableHide?: boolean;
  pageFiltering?: boolean;
  emptyTitle?: string;
  emptyMessage?: string;
}

// Known instruments for dropdowns
const KNOWN_INSTRUMENTS = [
  'BASC-3', 'MMPI-2-RF', 'MMPI-3', 'ASEBA', 'Conners-3', 'CBRS', 
  'BRIEF-2', 'SRS-2', 'Vanderbilt', 'PHQ-9', 'GAD-7', 'Detected'
];

const KNOWN_FORMS = [
  'Parent', 'Teacher', 'Self', 'PRS', 'TRS', 'SRP', 
  'CBCL', 'YSR', 'TRF', 'Adult', 'Youth'
];

const INTERPRETATION_OPTIONS = [
  'Very High', 'High', 'Above Average', 'Average', 'Below Average', 
  'Low', 'Very Low', 'Clinically Significant', 'At-Risk', 'Significant',
  'Elevated', 'Within Normal Limits', 'Normal', 'Borderline', 'Mild', 
  'Moderate', 'Severe', 'Minimal', 'Slight', 'Marked'
];

// Scale family detection for grouping
const getScaleFamily = (scaleName: string): string => {
  if (!scaleName) return 'Other';
  
  const name = scaleName.toLowerCase();
  
  // Validity scales
  if (name.includes('validity') || name.includes('inconsistency') || 
      name.includes('response') || name.match(/^(f|l|k|vrin|trin|fp|s)$/)) {
    return 'Validity Scales';
  }
  
  // Clinical scales - group by base name
  if (name.includes('anxiety') || name.match(/anx/)) return 'Anxiety';
  if (name.includes('depression') || name.match(/dep/)) return 'Depression';
  if (name.includes('somatic') || name.match(/som/)) return 'Somatic';
  if (name.includes('attention') || name.match(/att|adhd/)) return 'Attention';
  if (name.includes('hyperactivity') || name.match(/hyp/)) return 'Hyperactivity';
  if (name.includes('conduct') || name.match(/con/)) return 'Conduct';
  if (name.includes('aggression') || name.match(/agg/)) return 'Aggression';
  if (name.includes('social') || name.match(/soc/)) return 'Social';
  if (name.includes('adaptive') || name.match(/ada/)) return 'Adaptive';
  if (name.includes('functional') || name.match(/fun/)) return 'Functional';
  
  // Extract base scale name (remove suffixes like -A, -C, etc.)
  const baseMatch = scaleName.match(/^([A-Z]+)/);
  if (baseMatch) {
    return baseMatch[1];
  }
  
  return scaleName.split(/[-_\s]/)[0] || 'Other';
};

// Check if a scale is a validity scale
const isValidityScale = (scaleName: string): boolean => {
  const name = scaleName.toLowerCase();
  return name.includes('validity') || name.includes('inconsistency') || 
         name.includes('response') || name === 'Validity Scales';
};

// Get full scale name from code if available
const getFullScaleName = (scaleCode: string): string => {
  const scaleMap: Record<string, string> = {
    'SOM': 'Somatic Complaints',
    'ANX': 'Anxiety',
    'DEP': 'Depression',
    'ATT': 'Attention Problems',
    'HYP': 'Hyperactivity',
    'CON': 'Conduct Problems',
    'AGG': 'Aggression',
    'SOC': 'Social Skills',
    'ADA': 'Adaptive Skills',
    'FUN': 'Functional Communication',
    'EXT': 'Externalizing Problems',
    'INT': 'Internalizing Problems',
    'BSI': 'Behavioral Symptoms Index'
  };
  
  const baseCode = scaleCode.split('-')[0];
  return scaleMap[baseCode] || scaleCode;
};

// Helper function to render a flexible table
const renderFlexibleTable = (
  table: DisplayTable, 
  displayIndex: number,
  readonly: boolean, 
  onToggleHidden: (id: string) => void,
  onToggleEdit: (id: string, editing: boolean) => void,
  onSaveEdit: (id: string) => void,
  onCancelEdit: (id: string) => void,
  onCellEdit: (tableId: string, rowIndex: number, cellIndex: number, value: string) => void,
  onHeaderEdit: (tableId: string, headerIndex: number, value: string) => void,
  onDeleteTable: (tableId: string) => void,
  enableDelete: boolean,
  enableHide: boolean
) => {
  const tableName = `Table ${displayIndex + 1}`;
  const baseTableData = table.data || table.rows || table.measures || [];
  const tableData = table.isEditing ? (table.editedData || baseTableData) : baseTableData;
  const { headers = {}, orientation, page, id, hidden } = table;
  const columnHeaders = Array.isArray(headers)
    ? headers
    : (table.isEditing ? (table.editedHeaders || headers.column || []) : (headers.column || []));
  const effectiveColumnHeaders = columnHeaders.filter((header) => String(header ?? '').trim().length > 0);
  
  return (
    <div key={id} className={`table-card ${hidden ? 'hidden' : ''}`}>
      <div className="table-header">
        <div className="table-info">
          <h3>{tableName}</h3>
          {typeof page === 'number' && <span className="page-indicator">Page {page}</span>}
        </div>
        <div className="table-controls">
          {!readonly && (
            <>
              {!table.isEditing ? (
                <>
                  <button
                    onClick={() => onToggleEdit(id, true)}
                    className={`edit-button ${hidden ? 'disabled' : ''}`}
                    title={hidden ? "Cannot edit hidden table" : "Edit table data"}
                    disabled={hidden}
                  >
                    <Icon name="pencil" />
                    Edit
                  </button>
                  {enableHide && (
                    <button
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onToggleHidden(id);
                      }}
                      className={`hide-button ${hidden ? 'hidden' : ''}`}
                      title={hidden ? "Show table" : "Hide table"}
                    >
                      <Icon name={hidden ? "eye" : "eye-off"} />
                      {hidden ? "Show" : "Hide"}
                    </button>
                  )}
                  {enableDelete && (
                    <button
                      onClick={(e) => {
                        e.preventDefault();
                        e.stopPropagation();
                        onDeleteTable(id);
                      }}
                      className="cancel-button"
                      title="Delete table"
                    >
                      <Icon name="trash-2" />
                      Delete
                    </button>
                  )}
                </>
              ) : (
                <>
                  <button
                    onClick={() => onSaveEdit(id)}
                    className="save-button"
                    title="Save changes"
                  >
                    <Icon name="check" />
                    Save
                  </button>
                  <button
                    onClick={() => onCancelEdit(id)}
                    className="cancel-button"
                    title="Cancel editing"
                  >
                    <Icon name="x" />
                    Cancel
                  </button>
                </>
              )}
            </>
          )}
        </div>
      </div>
      
      {!hidden && (
        <div className="table-content">
          <table className={`flexible-table ${table.isEditing ? 'editing-mode' : ''}`}>
            {effectiveColumnHeaders.length > 0 && (
              <thead>
                <tr>
                  {effectiveColumnHeaders.map((header, index) => (
                    <th key={index}>
                      {table.isEditing ? (
                        <EditableCell
                          value={String(header ?? '')}
                          onChange={(value: string) => onHeaderEdit(id, index, value)}
                        />
                      ) : (
                        header
                      )}
                    </th>
                  ))}
                </tr>
              </thead>
            )}
            
            <tbody>
              {tableData.map((row: any, rowIndex: number) => (
                <tr key={rowIndex}>
                  {/* Render data cells */}
                  {Array.isArray(row) ? (
                    row.map((cell: any, cellIndex: number) => (
                      <td key={cellIndex} className={table.isEditing ? 'editable-cell' : ''}>
                        {table.isEditing ? (
                          <EditableCell
                            value={String(cell)}
                            onChange={(value: string) => onCellEdit(id, rowIndex, cellIndex, value)}
                          />
                        ) : (
                          String(cell)
                        )}
                      </td>
                    ))
                  ) : (
                    Object.entries(row).map(([key, value], cellIndex) => (
                      <td 
                        key={cellIndex} 
                        className={table.isEditing ? 'editable-cell' : ''}
                      >
                        {table.isEditing ? (
                          <EditableCell
                            value={String(value)}
                            onChange={(value: string) => onCellEdit(id, rowIndex, cellIndex, value)}
                          />
                        ) : (
                          String(value)
                        )}
                      </td>
                    ))
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
};

const MeasuresEditor: React.FC<MeasuresEditorProps> = observer(({ 
  measures = [], 
  onMeasuresChange, 
  onUseAsFacts, 
  onDeleteTable,
  readonly = false,
  currentPage = 1,
  enableDelete = false,
  enableHide = true,
  pageFiltering = true,
  emptyTitle = 'No data displayed',
  emptyMessage = 'No structured data found on this page'
}) => {
  // Convert backend measures to display format with IDs
  const [displayTables, setDisplayTables] = useState<DisplayTable[]>(() => {
    return measures.map((table, index) => {
      const tableName = table.data_name || table.table_name || table.title || 'Unknown';
      const pageNum = Number((table as any).page) || 1;
      return {
        ...table,
        page: pageNum,
        id: `${tableName}-${pageNum}-${index}`,
        hidden: false,
        excludeFromRAG: table.excludeFromRAG
      };
    });
  });

  // Update display tables when backend measures change
  useEffect(() => {
    if (measures.length === 0) {
      setDisplayTables([]);
      return;
    }
    
    setDisplayTables(prevTables => {
      const hasChanges = measures.some((table, index) => {
        const tableName = table.data_name || table.table_name || table.title || 'Unknown';
        const pageNum = Number((table as any).page) || 1;
        const tableId = `${tableName}-${pageNum}-${index}`;
        const existingTable = prevTables.find(t => t.id === tableId);

        if (!existingTable) return true;

        const existingData = existingTable.data || existingTable.measures || [];
        const newData = table.data || table.measures || [];
        return JSON.stringify(existingData) !== JSON.stringify(newData);
      });
      
      if (!hasChanges) {
        return prevTables;
      }
      
      const newTables = measures.map((table, index) => {
        const tableName = table.data_name || table.table_name || table.title || 'Unknown';
        const pageNum = Number((table as any).page) || 1;
        const tableId = `${tableName}-${pageNum}-${index}`;
        
        const existingTable = prevTables.find(t => t.id === tableId);
        const hidden = existingTable ? existingTable.hidden : false;
        const excludeFromRAG = existingTable?.excludeFromRAG ?? table.excludeFromRAG;
        
        return {
          ...table,
          page: pageNum,
          id: tableId,
          hidden,
          excludeFromRAG,
          rows: (table as any).rows,
          caption: (table as any).caption,
          sheet_name: (table as any).sheet_name
        };
      });
      return newTables;
    });
  }, [measures]);

  // Notify parent of changes only when user actions occur
  const notifyParentOfChanges = useCallback((newTables: DisplayTable[]) => {
    onMeasuresChange?.(newTables);
  }, [onMeasuresChange]);

  // Toggle table visibility
  const toggleTableVisibility = useCallback((tableId: string) => {
    if (readonly) return;
    setDisplayTables(prev => {
      const newTables = prev.map(table => 
        table.id === tableId 
          ? { ...table, hidden: !table.hidden }
          : table
      );
      notifyParentOfChanges(newTables);
      return newTables;
    });
  }, [readonly, notifyParentOfChanges]);

  // Get tables for current page
  const currentPageTables = useMemo(() => {
    return pageFiltering ? displayTables.filter(table => table.page === currentPage) : displayTables;
  }, [displayTables, currentPage, pageFiltering]);

  const allCurrentPageHidden = useMemo(() => {
    const currentTables = displayTables.filter(t => t.page === currentPage);
    return currentTables.length > 0 && currentTables.every(t => t.hidden);
  }, [displayTables, currentPage]);

  const someCurrentPageHidden = useMemo(() => {
    const currentTables = displayTables.filter(t => t.page === currentPage);
    return currentTables.some(t => t.hidden);
  }, [displayTables, currentPage]);

  const pagesWithTables = useMemo(() => {
    return Array.from(new Set(displayTables.map((table) => table.page).filter((page) => Number.isFinite(page)))).sort((a, b) => a - b);
  }, [displayTables]);

  const showingAllPagesFallback = pageFiltering && currentPageTables.length === 0 && displayTables.length > 0;

  const tablesToRender = useMemo(() => {
    return showingAllPagesFallback ? displayTables : currentPageTables;
  }, [showingAllPagesFallback, displayTables, currentPageTables]);

  useEffect(() => {
    const debugEnabled = (globalThis as any).__LS_DEBUG_ATTACHMENTS === true || localStorage.getItem('lsDebugAttachments') === '1';
    if (!debugEnabled) return;
    if (!displayTables.length) return;
    console.debug('[ATTACHMENTS DEBUG] MeasuresEditor table visibility snapshot', {
      currentPage,
      totalTables: displayTables.length,
      currentPageTables: currentPageTables.length,
      pagesWithTables,
      showingAllPagesFallback
    });
  }, [currentPage, displayTables.length, currentPageTables.length, pagesWithTables, showingAllPagesFallback]);

  const toggleAllCurrentPage = useCallback((show: boolean) => {
    if (readonly) return;
    setDisplayTables(prev => {
      const newTables = prev.map(table => {
        const isCurrent = table.page === currentPage;
        if (isCurrent) {
          return {
            ...table,
            hidden: !show
          };
        }
        return table;
      });
      notifyParentOfChanges(newTables);
      return newTables;
    });
  }, [readonly, currentPage, notifyParentOfChanges]);

  // Edit mode handlers
  const handleToggleEdit = useCallback((tableId: string, editing: boolean) => {
    if (readonly) return;

    setDisplayTables(prev => {
      const newTables = prev.map(table => {
        if (table.id === tableId) {
          if (editing) {
            // Start editing - save original data
            const currentHeaders = Array.isArray(table.headers) ? table.headers : (table.headers?.column || []);
            return {
              ...table,
              isEditing: true,
              originalData: {
                data: JSON.parse(JSON.stringify(table.data || table.rows || table.measures || [])),
                headers: [...currentHeaders]
              },
              editedData: JSON.parse(JSON.stringify(table.data || table.rows || table.measures || [])),
              editedHeaders: [...currentHeaders]
            };
          } else {
            // Stop editing
            return {
              ...table,
              isEditing: false
            };
          }
        }
        return table;
      });
      notifyParentOfChanges(newTables);
      return newTables;
    });
  }, [readonly, notifyParentOfChanges]);

  const handleSaveEdit = useCallback((tableId: string) => {
    if (readonly) return;

    setDisplayTables(prev => {
      const newTables = prev.map(table => {
        if (table.id === tableId && table.isEditing) {
          // Save edited data as the new data
          const updatedTable = {
            ...table,
            data: table.editedData || table.data,
            rows: table.editedData || table.rows,
            measures: table.editedData || table.measures,
            headers: table.editedHeaders ? { ...(Array.isArray(table.headers) ? {} : (table.headers || {})), column: table.editedHeaders } : table.headers,
            isEditing: false,
            originalData: undefined,
            editedData: undefined,
            editedHeaders: undefined
          };
          return updatedTable;
        }
        return table;
      });
      notifyParentOfChanges(newTables);
      return newTables;
    });
  }, [readonly, notifyParentOfChanges]);

  const handleCancelEdit = useCallback((tableId: string) => {
    if (readonly) return;

    setDisplayTables(prev => {
      const newTables = prev.map(table => {
        if (table.id === tableId && table.isEditing) {
          // Revert to original data
          return {
            ...table,
            isEditing: false,
            editedData: undefined,
            editedHeaders: table.originalData?.headers ? [...table.originalData.headers] : undefined,
            originalData: undefined
          };
        }
        return table;
      });
      notifyParentOfChanges(newTables);
      return newTables;
    });
  }, [readonly, notifyParentOfChanges]);

  const handleCellEdit = useCallback((tableId: string, rowIndex: number, cellIndex: number, value: string) => {
    if (readonly) return;

    setDisplayTables(prev => {
      const newTables = prev.map(table => {
        if (table.id === tableId && table.isEditing && table.editedData) {
          const newEditedData = [...table.editedData];
          if (newEditedData[rowIndex]) {
            if (Array.isArray(newEditedData[rowIndex])) {
              (newEditedData[rowIndex] as any[])[cellIndex] = value;
            } else {
              // Handle object rows
              const keys = Object.keys(newEditedData[rowIndex]);
              if (keys[cellIndex]) {
                (newEditedData[rowIndex] as any)[keys[cellIndex]] = value;
              }
            }
          }
          return {
            ...table,
            editedData: newEditedData
          };
        }
        return table;
      });
      return newTables;
    });
  }, [readonly]);

  const handleHeaderEdit = useCallback((tableId: string, headerIndex: number, value: string) => {
    if (readonly) return;

    setDisplayTables(prev => {
      const newTables = prev.map(table => {
        if (table.id === tableId && table.isEditing) {
          const currentHeaders = [...(table.editedHeaders || [])];
          currentHeaders[headerIndex] = value;
          return {
            ...table,
            editedHeaders: currentHeaders
          };
        }
        return table;
      });
      return newTables;
    });
  }, [readonly]);

  const handleDeleteTable = useCallback((tableId: string) => {
    if (readonly) return;
    setDisplayTables(prev => {
      const newTables = prev.filter(table => table.id !== tableId);
      notifyParentOfChanges(newTables);
      onDeleteTable?.(tableId);
      return newTables;
    });
  }, [readonly, notifyParentOfChanges, onDeleteTable]);

  // Render the component
  return (
    <div className="measures-editor">
      <div className="measures-toolbar">
        <div className="toolbar-left">
          {tablesToRender.length > 0 && (
            <span className="measures-count">
              {tablesToRender.length} table{tablesToRender.length !== 1 ? 's' : ''} found
            </span>
          )}
        </div>

        <div className="toolbar-right">
          {!readonly && enableHide && currentPageTables.length > 0 && pageFiltering && (
            <button
              onClick={(e) => {
                e.preventDefault();
                e.stopPropagation();
                toggleAllCurrentPage(!allCurrentPageHidden);
              }}
              className={`btn btn-sm ${allCurrentPageHidden ? 'btn-success' : 'btn-warning'}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: '6px',
                marginLeft: '8px'
              }}
            >
              <Icon name={allCurrentPageHidden ? 'eye' : 'eye-off'} />
              {allCurrentPageHidden ? 'Show All' : 'Hide All'}
            </button>
          )}
        </div>
      </div>

      <div className="measures-content">
        {tablesToRender.length === 0 ? (
          <div className="measures-empty">
            <div className="empty-icon">📊</div>
            <h3>{emptyTitle}</h3>
            <p>{emptyMessage}</p>
          </div>
        ) : (
          <>
            {showingAllPagesFallback && (
              <div className="measures-empty" style={{ marginBottom: '12px', padding: '12px 16px', textAlign: 'left' }}>
                <h3 style={{ marginBottom: '6px' }}>No data found on page {currentPage}</h3>
                <p>
                  Showing extracted tables from all pages instead.
                  {pagesWithTables.length > 0 ? ` Data was found on page${pagesWithTables.length === 1 ? '' : 's'} ${pagesWithTables.join(', ')}.` : ''}
                </p>
              </div>
            )}
            {tablesToRender.map((table, index) => 
              renderFlexibleTable(
                table,
                index,
                readonly, 
                toggleTableVisibility,
                handleToggleEdit,
                handleSaveEdit,
                handleCancelEdit,
                handleCellEdit,
                handleHeaderEdit,
                handleDeleteTable,
                enableDelete,
                enableHide
              )
            )}
          </>
        )}
      </div>
    </div>
  );
});

export default MeasuresEditor;
export { MeasuresEditor };

