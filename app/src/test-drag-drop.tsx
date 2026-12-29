import React, { useState } from 'react';
import { openAttachmentsModal } from './lib/attachmentsModalBus';

export const TestDragDrop: React.FC = () => {
  const [isDragOver, setIsDragOver] = useState(false);
  const [droppedFiles, setDroppedFiles] = useState<File[]>([]);

  const handleDragOver = (e: React.DragEvent) => {
    console.log('Test: Drag over event triggered', e.dataTransfer.types);
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(true);
  };

  const handleDragLeave = (e: React.DragEvent) => {
    console.log('Test: Drag leave event triggered');
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
  };

  const handleDrop = (e: React.DragEvent) => {
    console.log('Test: Drop event triggered', e.dataTransfer.files);
    e.preventDefault();
    e.stopPropagation();
    setIsDragOver(false);
    const files = Array.from(e.dataTransfer.files);
    if (files.length > 0) {
      console.log('Test: Files dropped:', files.length, 'files');
      setDroppedFiles(prev => [...prev, ...files]);
    } else {
      console.log('Test: No files in drop event');
    }
  };

  const openAttachmentsModalTest = () => {
    console.log('Opening attachments modal...');
    openAttachmentsModal();
  };

  return (
    <div style={{ padding: '20px', border: '1px solid #ccc', margin: '20px' }}>
      <h3>Drag and Drop Test</h3>
      
      <div style={{ marginBottom: '20px' }}>
        <button 
          onClick={openAttachmentsModalTest}
          style={{
            padding: '10px 20px',
            backgroundColor: '#007bff',
            color: 'white',
            border: 'none',
            borderRadius: '4px',
            cursor: 'pointer',
            fontSize: '14px'
          }}
        >
          Open Attachments Modal
        </button>
        <p style={{ fontSize: '12px', color: '#666', marginTop: '8px' }}>
          Click this button to open the attachments modal, then try dragging files onto it.
        </p>
      </div>
      
      <div
        style={{
          border: isDragOver ? '3px dashed blue' : '2px dashed #ccc',
          padding: '20px',
          backgroundColor: isDragOver ? '#f0f8ff' : '#f9f9f9',
          minHeight: '100px',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flexDirection: 'column',
          gap: '10px'
        }}
        onDragOver={handleDragOver}
        onDragLeave={handleDragLeave}
        onDrop={handleDrop}
      >
        <div>Drag files here to test (this page)</div>
        <div style={{ fontSize: '12px', color: '#666' }}>
          {isDragOver ? 'Drop files now!' : 'Drag files over this area'}
        </div>
      </div>
      
      {droppedFiles.length > 0 && (
        <div style={{ marginTop: '20px' }}>
          <h4>Dropped Files:</h4>
          <ul>
            {droppedFiles.map((file, index) => (
              <li key={index}>{file.name} ({file.size} bytes)</li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
};
