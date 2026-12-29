import { makeAutoObservable, runInAction } from "mobx";
import { Attachment, AttachmentScope, AttachmentPurpose, AttachmentUseAs } from "../types/attachment";
import { logger } from "../lib/logger";
import { usageStore } from "./usageStore";
import { deleteAttachment, releaseAttachmentSource, rehydrateAttachmentFromFile, uploadContent } from "../lib/api/attachments";
import { licenseStore } from "./licenseStore";
import { measuresStore } from "./measuresStore";

export interface SessionAttachment extends Attachment {
  // Owning editor session/tab (note) id
  noteId?: string;
  // Store the actual file content in memory
  fileContent: ArrayBuffer;
  // Store the file object for potential re-use
  file: File | null;
  sourceState?: {
    hasRawSource: boolean;
    releasedAt?: string;
    hasThumbnailCache?: boolean;
  };
  // Track if this attachment has been processed/rendered
  processed: boolean;
  // Store rendered output if processed
  renderedOutput?: string;
  // Optional derived data kept in-session only
  text?: { byPage: Record<number, string>; charCount: number };
  measures?: import('../types/measures').MeasuresResult;
  tables?: any[]; // Flexible tables data from backend
  facts?: import('../lib/api/attachments').ExtractedFact[];
  status?: any; // Status information from backend
  // UI-only: pages excluded from seeding
  excludedPages?: number[];
  // Whether to include this attachment in the model context (default true)
  includeInContext?: boolean;
  // Audio transcription progress tracking
  audioProgress?: {
    isTranscribing: boolean;
    progress: number; // 0-100
    estimatedTimeRemaining?: number; // seconds
    startTime?: number; // timestamp when transcription started
    fileName?: string;
    status?: string; // Current status message
  };
  // General processing status for all file types
  processingStatus?: {
    isProcessing: boolean;
    status: 'pending' | 'processing' | 'completed' | 'failed';
    statusText: string;
    startTime?: number;
    error?: string;
  };
}

class SessionAttachmentsStore {
  attachments: SessionAttachment[] = [];
  currentScope: AttachmentScope = 'note';
  private beforeUnloadHandler: (() => void) | null = null;

  constructor() {
    makeAutoObservable(this);
    this.setupBeforeUnload();
    logger.info('SessionAttachments', 'Session attachments store initialized');
  }

  private setupBeforeUnload() {
    if (typeof window === 'undefined') {
      return;
    }

    // Create the beforeunload handler
    this.beforeUnloadHandler = () => {
      this.purgeAllAttachments();
    };

    // Register the beforeunload event listener
    window.addEventListener('beforeunload', this.beforeUnloadHandler);
    
    // Also handle pagehide for mobile browsers
    window.addEventListener('pagehide', this.beforeUnloadHandler);
    
    logger.info('SessionAttachments', 'Beforeunload hook registered for automatic purging');
  }

  private async purgeAllAttachments() {
    const count = this.attachments.length;
    const totalSize = this.totalSize;
    
    // Clear all attachments from memory
    this.attachments = [];
    this.updateUsageSessionFiles();
    
    // Log the purge operation
    logger.info('SessionAttachments', 'All session attachments purged', {
      attachmentCount: count,
      totalSizeBytes: totalSize,
      timestamp: new Date().toISOString()
    });
    
    // Force garbage collection if available (this is just a hint)
    if (typeof window !== 'undefined' && (window as any).gc) {
      try {
        (window as any).gc();
      } catch (e) {
        // GC not available or failed
      }
    }
  }

  private bucketType(mime: string, name: string): 'image' | 'pdf' | 'doc' | 'other' {
    const lower = (mime || '').toLowerCase();
    const ext = (name || '').toLowerCase();
    if (lower.startsWith('image/')) return 'image';
    if (lower === 'application/pdf' || ext.endsWith('.pdf')) return 'pdf';
    if (lower.includes('word') || ext.endsWith('.doc') || ext.endsWith('.docx')) return 'doc';
    return 'other';
  }

  private recordAttachmentUsage(source: 'dragdrop' | 'filepicker' | 'paste' | 'unknown') {
    try {
      const types = { image: 0, pdf: 0, doc: 0, other: 0 };
      let totalBytes = 0;
      let maxBytesItem = 0;
      for (const att of this.attachments) {
        const bucket = this.bucketType(att.type, att.name);
        types[bucket] += 1;
        totalBytes += att.size || 0;
        if ((att.size || 0) > maxBytesItem) maxBytesItem = att.size || 0;
      }
      usageStore.recordAttachmentDetail({
        at: Date.now(),
        attachmentCount: this.attachments.length,
        types,
        totalBytes,
        maxBytesItem,
        source,
        conversionSteps: [],
        conversionErrors: 0
      });
    } catch (e) {
      console.warn('[Usage] Failed to record attachment usage', e);
    }
  }

  private updateUsageSessionFiles() {
    try {
      let transcripts = 0;
      let pdfs = 0;
      for (const att of this.attachments) {
        const lower = (att.type || '').toLowerCase();
        const name = (att.name || '').toLowerCase();
        if (lower === 'application/pdf' || name.endsWith('.pdf')) pdfs += 1;
        if (lower.startsWith('text/') || name.endsWith('.txt')) transcripts += 1;
      }
      usageStore.setSessionFiles({ transcripts, pdfs });
    } catch (e) {
      console.warn('[Usage] Failed to update session file counts', e);
    }
  }

  // Add new attachment with file content stored in memory
  async addAttachment(
    file: File, 
    scope: AttachmentScope = 'note', 
    purpose: AttachmentPurpose = 'Evidence/RAG',
    useAs: AttachmentUseAs = 'Facts',
    useWith: 'All Templates' | string[] = 'All Templates',
    sectionName?: string,
    source: 'dragdrop' | 'filepicker' | 'paste' | 'unknown' = 'filepicker',
    noteId?: string
  ): Promise<SessionAttachment> {
    if (!licenseStore.canUseFeature('attachments')) {
      throw new Error('Attachments are unavailable in the current test plan override.');
    }
    try {
      // Read the file content into memory
      const fileContent = await file.arrayBuffer();
      
      const attachment: SessionAttachment = {
        id: `session-attachment-${Date.now()}-${Math.random().toString(36).slice(2)}`,
        name: file.name,
        type: file.type || 'application/octet-stream',
        scope,
        purpose,
        useAs,
        useWith,
        sectionName,
        noteId,
        size: file.size,
        uploadedAt: new Date(),
        fileContent,
        file,
        sourceState: {
          hasRawSource: true,
          hasThumbnailCache: false,
        },
        processed: false,
        includeInContext: true // Auto-include on upload
      };

      runInAction(() => {
        this.attachments.push(attachment);
      });

      this.updateUsageSessionFiles();
      this.recordAttachmentUsage(source);
      
      logger.info('SessionAttachments', 'Attachment added to session memory', {
        id: attachment.id,
        size: attachment.size,
        scope,
        purpose,
        useAs
      });
      
      return attachment;
    } catch (error) {
      logger.error('SessionAttachments', 'Failed to add attachment to session memory', {
        fileName: file.name,
        error: error instanceof Error ? error.message : String(error)
      });
      throw error;
    }
  }

  // Remove attachment and free its memory
  removeAttachment(id: string) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      // Remove from array
      this.attachments = this.attachments.filter(att => att.id !== id);

      // Clear any extracted measures/tables tied to this attachment to prevent stale prompt context.
      measuresStore.clearAttachmentMeasures(id);
      attachment.text = undefined;
      attachment.measures = undefined;
      attachment.tables = undefined;
      attachment.facts = undefined;
      attachment.status = undefined;
      attachment.renderedOutput = undefined;
      attachment.audioProgress = undefined;
      attachment.processingStatus = undefined;
      
      // Clear the file content to free memory
      attachment.fileContent = new ArrayBuffer(0);
      attachment.file = null;
      attachment.sourceState = {
        hasRawSource: false,
        releasedAt: attachment.sourceState?.releasedAt || new Date().toISOString(),
        hasThumbnailCache: attachment.sourceState?.hasThumbnailCache || false,
      };
      
      logger.info('SessionAttachments', 'Attachment removed and memory freed', {
        id,
      });
      this.updateUsageSessionFiles();
    }
  }

  // Remove all attachments (for note switching/closing - PHI compliance)
  removeAllAttachments() {
    const count = this.attachments.length;
    const totalSize = this.totalSize;
    
    // Clear file content to free memory
    this.attachments.forEach(att => {
      measuresStore.clearAttachmentMeasures(att.id);
      att.text = undefined;
      att.measures = undefined;
      att.tables = undefined;
      att.facts = undefined;
      att.status = undefined;
      att.renderedOutput = undefined;
      att.audioProgress = undefined;
      att.processingStatus = undefined;
      att.fileContent = new ArrayBuffer(0);
      att.file = null;
      att.sourceState = {
        hasRawSource: false,
        releasedAt: att.sourceState?.releasedAt || new Date().toISOString(),
        hasThumbnailCache: att.sourceState?.hasThumbnailCache || false,
      };
    });
    
    // Clear all attachments
    this.attachments = [];
    
    logger.info('SessionAttachments', 'All attachments removed for PHI compliance', {
      attachmentCount: count,
      totalSizeBytes: totalSize
    });
    this.updateUsageSessionFiles();
  }

  // Update attachment scope
  updateAttachmentScope(id: string, scope: AttachmentScope) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.scope = scope;
      // Clear section name if switching to note scope
      if (scope === 'note') {
        attachment.sectionName = undefined;
      }
      
      logger.info('SessionAttachments', 'Attachment scope updated', {
        id,
        newScope: scope
      });
    }
  }

  // Update attachment purpose
  updateAttachmentPurpose(id: string, purpose: AttachmentPurpose) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.purpose = purpose;
      
      logger.info('SessionAttachments', 'Attachment purpose updated', {
        id,
        newPurpose: purpose
      });
    }
  }

  // Update attachment useAs
  updateAttachmentUseAs(id: string, useAs: AttachmentUseAs) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.useAs = useAs;
      
      logger.info('SessionAttachments', 'Attachment useAs updated', {
        id,
        newUseAs: useAs
      });
    }
  }

  // Update attachment useWith (template binding)
  updateAttachmentUseWith(id: string, useWith: 'All Templates' | string[]) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.useWith = useWith;
      
      logger.info('SessionAttachments', 'Attachment useWith updated', {
        id,
        newUseWith: useWith
      });
    }
  }

  // Add an attachment using a prepared sidecar meta (keeps RAM-only file content)
  async addPreparedAttachment(
    meta: { id: string; filename: string; mimetype: string; size_bytes: number },
    file: File,
    scope: AttachmentScope = 'note',
    purpose: AttachmentPurpose = 'Evidence/RAG',
    useAs: AttachmentUseAs = 'Facts',
    useWith: 'All Templates' | string[] = 'All Templates',
    sectionName?: string,
    source: 'dragdrop' | 'filepicker' | 'paste' | 'unknown' = 'filepicker',
    noteId?: string
  ): Promise<SessionAttachment> {
    if (!licenseStore.canUseFeature('attachments')) {
      throw new Error('Attachments are unavailable in the current test plan override.');
    }
    const fileContent = await file.arrayBuffer();
    const attachment: SessionAttachment = {
      id: meta.id,
      name: meta.filename,
      type: meta.mimetype || file.type || 'application/octet-stream',
      scope,
      purpose,
      useAs,
      useWith,
      sectionName,
      noteId,
      size: meta.size_bytes || file.size,
      uploadedAt: new Date(),
      fileContent,
      file,
      sourceState: {
        hasRawSource: true,
        hasThumbnailCache: false,
      },
      processed: false
    };
    runInAction(() => {
      this.attachments.push(attachment);
    });
    this.updateUsageSessionFiles();
    this.recordAttachmentUsage(source);
    return attachment;
  }

  // FACTS: update full set
  setAttachmentFacts(id: string, facts: import('../lib/api/attachments').ExtractedFact[]) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      runInAction(() => {
        attachment.facts = facts.slice();
      });
    }
  }

  // FACTS: add one
  addAttachmentFact(id: string, fact: import('../lib/api/attachments').ExtractedFact) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      if (!attachment.facts) attachment.facts = [];
      attachment.facts.push(fact);
    }
  }

  // FACTS: update by fact id
  updateAttachmentFact(id: string, factId: string, patch: Partial<import('../lib/api/attachments').ExtractedFact>) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment && attachment.facts) {
      const idx = attachment.facts.findIndex(f => f.id === factId);
      if (idx >= 0) {
        attachment.facts[idx] = { ...attachment.facts[idx], ...patch };
      }
    }
  }

  // FACTS: remove by id
  removeAttachmentFact(id: string, factId: string) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment && attachment.facts) {
      attachment.facts = attachment.facts.filter(f => f.id !== factId);
    }
  }

  // FACTS: reorder within same group
  moveAttachmentFact(id: string, factId: string, direction: 'up'|'down') {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment || !attachment.facts) return;
    const arr = attachment.facts;
    const idx = arr.findIndex(f => f.id === factId);
    if (idx < 0) return;
    const swapWith = direction === 'up' ? idx - 1 : idx + 1;
    if (swapWith < 0 || swapWith >= arr.length) return;
    const a = arr[idx];
    const b = arr[swapWith];
    if (a.group !== b.group) return; // only reorder inside same group for now
    arr[idx] = b; arr[swapWith] = a;
  }

  // TEXT: set extracted text
  setAttachmentText(id: string, text: import('../lib/api/attachments').ExtractedText) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      const existingText = attachment.text;
      const existingSerialized = existingText ? JSON.stringify(existingText) : '';
      const nextSerialized = text ? JSON.stringify(text) : '';
      if (existingSerialized === nextSerialized) {
        return;
      }
      runInAction(() => {
        attachment.text = text;
        logger.info('SessionAttachments', 'setAttachmentText', {
          id,
          charCount: text?.charCount,
        });
      });
    }
  }

  // TEXT: merge a single page's text into existing byPage without dropping other pages
  updateAttachmentPageText(id: string, page: number, pageText: string) {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return;
    
    runInAction(() => {
      // Initialize text object if it doesn't exist
      if (!attachment.text) {
        attachment.text = { byPage: {}, charCount: 0 };
      }
      
      // Initialize byPage if it doesn't exist
      if (!attachment.text.byPage) {
        attachment.text.byPage = {};
      }
      
      // Update the specific page
      attachment.text.byPage[page] = pageText;
      
      // Update character count
      attachment.text.charCount = Object.values(attachment.text.byPage).join('').length;
    });
  }

  // TEXT: upload current text to backend (attachments sidecar) so other views/prompting stay consistent
  async uploadAttachmentTextToBackend(id: string) {
    return;
  }

  // TEXT: append text to existing single-page document (for live session recording updates)
  async appendAttachmentText(id: string, additionalText: string, page: number = 1) {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return;
    
    runInAction(() => {
      // Initialize text object if it doesn't exist
      if (!attachment.text) {
        attachment.text = { byPage: {}, charCount: 0 };
      }
      
      // Initialize byPage if it doesn't exist
      if (!attachment.text.byPage) {
        attachment.text.byPage = {};
      }
      
      // Append text to the page
      const currentPageText = attachment.text.byPage[page] || '';
      let newPageText = '';
      if (!currentPageText) {
        newPageText = additionalText;
      } else if (!additionalText) {
        newPageText = currentPageText;
      } else if (/\n\s*$/.test(currentPageText) || /^\s*\n/.test(additionalText)) {
        newPageText = `${currentPageText}${additionalText}`.replace(/[ \t]+\n/g, '\n');
      } else {
        newPageText = `${currentPageText} ${additionalText}`;
      }
      attachment.text.byPage[page] = newPageText;
      
      // Update character count
      attachment.text.charCount = Object.values(attachment.text.byPage).join('').length;
      
      logger.info('SessionAttachments', 'Appended text to attachment', {
        id,
        addedLength: additionalText.length,
        totalLength: attachment.text.charCount
      });
    });
  }

  // MEASURES: set measures data
  setAttachmentMeasures(id: string, measures: import('../lib/api/attachments').MeasuresPayload) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.measures = measures;
    }
  }

  // TABLES: set tables data
  setAttachmentTables(id: string, tables: any) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.tables = tables.tables || tables;
    }
  }

  // STATUS: set status data
  setAttachmentStatus(id: string, status: any) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.status = status;
    }
  }

  private hasTerminalProcessingStatus(attachment: SessionAttachment): boolean {
    const processingState = String(attachment.processingStatus?.status || '').toLowerCase();
    if (processingState === 'completed' || processingState === 'failed') {
      return true;
    }

    const textStatus = String((attachment.status as any)?.textStatus || '').toLowerCase();
    const measuresStatus = String(
      (attachment.status as any)?.measures_status
      || (attachment.status as any)?.measuresStatus
      || ''
    ).toLowerCase();
    const isAudio = String(attachment.type || '').toLowerCase().startsWith('audio/');

    if (textStatus === 'completed' || textStatus === 'failed') {
      if (isAudio) return true;
      if (!measuresStatus || measuresStatus === 'completed' || measuresStatus === 'failed') {
        return true;
      }
    }

    return measuresStatus === 'completed' || measuresStatus === 'failed';
  }

  hasRawSource(id: string): boolean {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return false;
    if (attachment.sourceState) {
      return attachment.sourceState.hasRawSource;
    }
    return attachment.fileContent.byteLength > 0 || !!attachment.file;
  }

  hasDerivedContent(id: string): boolean {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return false;
    return Boolean(
      attachment.text?.charCount
      || (Array.isArray(attachment.facts) && attachment.facts.length > 0)
      || (Array.isArray(attachment.tables) && attachment.tables.length > 0)
      || (Array.isArray((attachment.measures as any)?.rows) && (attachment.measures as any).rows.length > 0)
      || attachment.status
    );
  }

  hasThumbnailCache(id: string): boolean {
    const attachment = this.attachments.find(att => att.id === id);
    return Boolean(attachment?.sourceState?.hasThumbnailCache);
  }

  canRenderFullPreview(id: string): boolean {
    return this.hasRawSource(id);
  }

  isAttachmentSourceReleasable(id: string): boolean {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return false;
    if (!this.hasRawSource(id)) return false;
    return this.hasTerminalProcessingStatus(attachment);
  }

  async releaseRawAttachmentData(id: string): Promise<boolean> {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return false;
    if (!this.isAttachmentSourceReleasable(id)) return false;

    try {
      const releaseResult = await releaseAttachmentSource(id);
      if (!releaseResult.ok) {
        return false;
      }

      runInAction(() => {
        attachment.fileContent = new ArrayBuffer(0);
        attachment.file = null;
        attachment.sourceState = {
          hasRawSource: false,
          releasedAt: new Date().toISOString(),
          hasThumbnailCache: releaseResult.hasThumbnailCache,
        };
      });

      logger.info('SessionAttachments', 'Attachment raw source released', {
        id,
        hasThumbnailCache: releaseResult.hasThumbnailCache,
      });
      return true;
    } catch (error) {
      logger.warn('SessionAttachments', 'Failed to release attachment raw source', {
        id,
        error: error instanceof Error ? error.message : String(error),
      });
      return false;
    }
  }

  async releaseEligibleRawAttachmentData(noteId?: string): Promise<void> {
    const releasableIds = this.attachments
      .filter(att => (noteId ? att.noteId === noteId : true))
      .filter(att => this.isAttachmentSourceReleasable(att.id))
      .map(att => att.id);
    if (releasableIds.length === 0) return;
    await Promise.all(releasableIds.map(id => this.releaseRawAttachmentData(id)));
  }


  // EXCLUSIONS: toggle excluded page for an attachment (in-session only)
  toggleExcludePage(id: string, page: number) {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return;
    
    runInAction(() => {
      if (!attachment.excludedPages) {
        attachment.excludedPages = [];
      }
      const pos = attachment.excludedPages.indexOf(page);
      if (pos >= 0) {
        attachment.excludedPages.splice(pos, 1);
      } else {
        attachment.excludedPages.push(page);
      }
    });
  }

  // EXCLUSIONS: check if page is excluded
  isPageExcluded(id: string, page: number): boolean {
    const attachment = this.attachments.find(att => att.id === id);
    return !!attachment?.excludedPages?.includes(page);
  }

  // CONTEXT INCLUSION: toggle whether attachment is included in model context
  toggleIncludeInContext(id: string) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      runInAction(() => {
        attachment.includeInContext = !(attachment.includeInContext ?? true);
      });
      logger.info('SessionAttachments', 'Attachment includeInContext toggled', {
        id,
        includeInContext: attachment.includeInContext
      });
    }
  }

  // CONTEXT INCLUSION: set explicitly
  setIncludeInContext(id: string, include: boolean) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      runInAction(() => {
        attachment.includeInContext = include;
      });
    }
  }

  // CACHE: set arbitrary cache value on attachment (for processing flags, etc)
  setAttachmentCacheValue(id: string, key: string, value: any) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      runInAction(() => {
        (attachment as any)[key] = value;
      });
    }
  }

  // CACHE: get arbitrary cache value from attachment
  getAttachmentCacheValue(id: string, key: string): any {
    const attachment = this.attachments.find(att => att.id === id);
    return attachment ? (attachment as any)[key] : undefined;
  }



  // Update attachment section name
  updateAttachmentSectionName(id: string, sectionName: string) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment && attachment.scope === 'section') {
      attachment.sectionName = sectionName;

      logger.info('SessionAttachments', 'Attachment section name updated', {
        id,
        newSectionName: sectionName
      });
    }
  }

  // Update attachment template and section keys for style attachments
  updateAttachmentTemplateKey(id: string, templateKey: string | undefined) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      if (templateKey) {
        attachment.useWithTemplateKey = templateKey;
      } else {
        delete attachment.useWithTemplateKey;
      }
      logger.info('SessionAttachments', 'Attachment template key updated', {
        id,
        templateKey
      });
    }
  }

  updateAttachmentSectionKey(id: string, sectionKey: string | undefined) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      if (sectionKey) {
        attachment.useWithSectionKey = sectionKey;
      } else {
        delete attachment.useWithSectionKey;
      }
      logger.info('SessionAttachments', 'Attachment section key updated', {
        id,
        sectionKey
      });
    }
  }

  // Mark attachment as processed and store rendered output
  markAsProcessed(id: string, renderedOutput: string) {
    const attachment = this.attachments.find(att => att.id === id);
    if (attachment) {
      attachment.processed = true;
      attachment.renderedOutput = renderedOutput;
      
      logger.info('SessionAttachments', 'Attachment marked as processed', {
        id,
        outputLength: renderedOutput.length
      });
    }
  }

  // Get attachments by scope
  getAttachmentsByScope(scope: AttachmentScope): SessionAttachment[] {
    return this.attachments.filter(att => att.scope === scope);
  }

  // Get attachments for a specific note/session tab
  getAttachmentsByNoteId(noteId?: string): SessionAttachment[] {
    if (!noteId) return [];
    return this.attachments.filter(att => att.noteId === noteId);
  }

  // Get attachments by purpose
  getAttachmentsByPurpose(purpose: AttachmentPurpose): SessionAttachment[] {
    return this.attachments.filter(att => att.purpose === purpose);
  }

  // Get attachments by useAs
  getAttachmentsByUseAs(useAs: AttachmentUseAs): SessionAttachment[] {
    return this.attachments.filter(att => att.useAs === useAs);
  }

  // Get attachments for a specific template
  getAttachmentsForTemplate(templateKey: string): SessionAttachment[] {
    return this.attachments.filter(att => {
      if (att.useWith === 'All Templates') return true;
      if (Array.isArray(att.useWith)) {
        return att.useWith.includes(templateKey);
      }
      return false;
    });
  }

  // Get attachments for a specific section
  getAttachmentsForSection(sectionName: string): SessionAttachment[] {
    return this.attachments.filter(att => 
      att.scope === 'section' && att.sectionName === sectionName
    );
  }

  // Set current scope
  setCurrentScope(scope: AttachmentScope) {
    this.currentScope = scope;
  }

  // Get current scope
  get currentScopeValue() {
    return this.currentScope;
  }

  // Get attachments for current scope
  get currentScopeAttachments() {
    return this.getAttachmentsByScope(this.currentScope);
  }

  // Get total attachment count
  get totalCount() {
    return this.attachments.length;
  }

  // Get total size of all attachments
  get totalSize() {
    return this.attachments.reduce((total, att) => total + att.size, 0);
  }

  // Get total memory usage (including file content)
  get totalMemoryUsage() {
    return this.attachments.reduce((total, att) => total + att.fileContent.byteLength, 0);
  }

  // Clear all facts data for HIPAA compliance
  clearAllFacts() {
    let factsCleared = 0;
    this.attachments.forEach(att => {
      if (att.facts && att.facts.length > 0) {
        factsCleared += att.facts.length;
        att.facts = [];
      }
    });
    
    logger.info('SessionAttachments', 'All facts data cleared for HIPAA compliance', {
      factsCleared,
      attachmentCount: this.attachments.length
    });
  }

  // Clear all attachments (for manual cleanup)
  clearAll() {
    const count = this.attachments.length;
    const totalSize = this.totalSize;
    
    // Clear all facts data for HIPAA compliance before clearing
    this.clearAllFacts();
    
    // Clear all attachments from memory
    this.attachments = [];
    this.updateUsageSessionFiles();
    
    logger.info('SessionAttachments', 'All session attachments manually cleared', {
      attachmentCount: count,
      totalSizeBytes: totalSize
    });
  }

  // Get attachment by ID
  getAttachmentById(id: string): SessionAttachment | undefined {
    return this.attachments.find(att => att.id === id);
  }

  // Check if attachment exists
  hasAttachment(id: string): boolean {
    return this.attachments.some(att => att.id === id);
  }

  // Get attachments for a specific note (if scope is note)
  getNoteAttachments(noteId: string): SessionAttachment[] {
    return this.attachments.filter(att => att.noteId === noteId && att.scope === 'note');
  }

  // Remove all attachments belonging to a specific note/session tab
  removeAttachmentsForNote(noteId: string) {
    const toRemove = this.attachments.filter(att => att.noteId === noteId).map(att => att.id);
    for (const id of toRemove) {
      this.removeAttachment(id);
    }
  }

  // Clear facts only for a specific note/session tab
  clearFactsForNote(noteId: string) {
    this.attachments.forEach(att => {
      if (att.noteId === noteId && att.facts && att.facts.length > 0) {
        att.facts = [];
      }
    });
  }

  // Get attachments for a specific section (if scope is section)
  getSectionAttachments(sectionName: string): SessionAttachment[] {
    return this.attachments.filter(att => 
      att.scope === 'section' && att.sectionName === sectionName
    );
  }

  // Get processed attachments (those with rendered output)
  getProcessedAttachments(): SessionAttachment[] {
    return this.attachments.filter(att => att.processed);
  }

  // Get unprocessed attachments
  getUnprocessedAttachments(): SessionAttachment[] {
    return this.attachments.filter(att => !att.processed);
  }

  // Export attachment metadata (without file content) for logging/debugging
  exportMetadata(): Omit<SessionAttachment, 'fileContent' | 'file'>[] {
    return this.attachments.map(att => ({
      id: att.id,
      name: att.name,
      type: att.type,
      scope: att.scope,
      purpose: att.purpose,
      useAs: att.useAs,
      useWith: att.useWith,
      sectionName: att.sectionName,
      size: att.size,
      uploadedAt: att.uploadedAt,
      reassigned: att.reassigned,
      processed: att.processed,
      renderedOutput: att.renderedOutput
    }));
  }

  // Audio transcription progress management
  setAudioProgress(attachmentId: string, progress: Partial<SessionAttachment['audioProgress']>) {
    const attachment = this.attachments.find(att => att.id === attachmentId);
    if (attachment) {
      runInAction(() => {
        attachment.audioProgress = {
          isTranscribing: false, // Default values
          progress: 0,           // Default values
          ...attachment.audioProgress, // Preserve existing values
          ...progress            // Apply new values (this can override isTranscribing)
        };
      });
    }
  }

  startAudioTranscription(attachmentId: string, fileName: string) {
    this.setAudioProgress(attachmentId, {
      isTranscribing: true,
      progress: 0,
      startTime: Date.now(),
      fileName
    });
  }

  updateAudioProgress(attachmentId: string, progress: number, estimatedTimeRemaining?: number, status?: string) {
    const nextProgress: Partial<SessionAttachment['audioProgress']> = {
      isTranscribing: true, // Keep transcribing state during updates
      progress: Math.min(100, Math.max(0, progress)),
    };
    if (typeof estimatedTimeRemaining === 'number' && Number.isFinite(estimatedTimeRemaining)) {
      nextProgress.estimatedTimeRemaining = estimatedTimeRemaining;
    }
    if (typeof status === 'string' && status.trim().length > 0) {
      nextProgress.status = status;
    }
    this.setAudioProgress(attachmentId, nextProgress);
  }

  completeAudioTranscription(attachmentId: string) {
    this.setAudioProgress(attachmentId, {
      isTranscribing: false,
      progress: 100,
      estimatedTimeRemaining: 0
    });
  }

  // General processing status management
  setProcessingStatus(attachmentId: string, status: Partial<SessionAttachment['processingStatus']>) {
    const attachment = this.attachments.find(att => att.id === attachmentId);
    if (attachment) {
      runInAction(() => {
        attachment.processingStatus = {
          isProcessing: false,
          status: 'pending',
          statusText: 'New',
          ...attachment.processingStatus,
          ...status
        };
      });
    }
  }

  startProcessing(attachmentId: string, statusText: string = 'Processing...') {
    this.setProcessingStatus(attachmentId, {
      isProcessing: true,
      status: 'processing',
      statusText,
      startTime: Date.now()
    });
  }

  completeProcessing(attachmentId: string) {
    this.setProcessingStatus(attachmentId, {
      isProcessing: false,
      status: 'completed',
      statusText: 'Attached'
    });
  }

  failProcessing(attachmentId: string, error: string) {
    this.setProcessingStatus(attachmentId, {
      isProcessing: false,
      status: 'failed',
      statusText: 'Failed',
      error
    });
    const attachment = this.attachments.find(att => att.id === attachmentId);
    if (attachment) {
      const prev = (attachment.status || {}) as Record<string, any>;
      attachment.status = {
        ...prev,
        textStatus: 'failed',
        textError: error || prev.textError || 'Processing failed',
        measures_status:
          prev.measures_status && ['completed', 'failed'].includes(String(prev.measures_status).toLowerCase())
            ? prev.measures_status
            : 'failed',
        measuresStatus:
          prev.measuresStatus && ['completed', 'failed'].includes(String(prev.measuresStatus).toLowerCase())
            ? prev.measuresStatus
            : 'failed',
      };
    }
  }

  // Cleanup method to be called when the store is destroyed
  cleanup() {
    if (this.beforeUnloadHandler) {
      window.removeEventListener('beforeunload', this.beforeUnloadHandler);
      window.removeEventListener('pagehide', this.beforeUnloadHandler);
      this.beforeUnloadHandler = null;
    }
    
    // Purge all attachments
    this.purgeAllAttachments();
    
    logger.info('SessionAttachments', 'Session attachments store cleaned up');
  }

  async purgeSidecarForNote(noteId: string): Promise<void> {
    const ids = this.attachments.filter(att => att.noteId === noteId).map(att => att.id);
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => deleteAttachment(id)));
  }

  async purgeAllSidecar(): Promise<void> {
    const ids = this.attachments.map(att => att.id);
    if (ids.length === 0) return;
    await Promise.all(ids.map((id) => deleteAttachment(id)));
  }

  async rehydrateAttachmentInSidecar(id: string): Promise<boolean> {
    const attachment = this.attachments.find(att => att.id === id);
    if (!attachment) return false;
    if (!attachment.file) {
      logger.info('SessionAttachments', 'Attachment rehydrate skipped because raw source is unavailable', {
        id,
      });
      return false;
    }
    try {
      await rehydrateAttachmentFromFile(id, attachment.file);
      return true;
    } catch (error) {
      logger.warn('SessionAttachments', 'Attachment rehydrate failed', {
        id,
        error: error instanceof Error ? error.message : String(error)
      });
      return false;
    }
  }
}

export const sessionAttachmentsStore = new SessionAttachmentsStore();

// Hook for React components
export const useSessionAttachmentsStore = () => sessionAttachmentsStore;

// Ensure cleanup on page unload
if (typeof window !== 'undefined') {
  window.addEventListener('beforeunload', () => {
    sessionAttachmentsStore.cleanup();
  });
}
