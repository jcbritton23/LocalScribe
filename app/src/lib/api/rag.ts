/**
 * RAG API Integration
 * 
 * Handles communication with RAG backend endpoints.
 */

import { buildAttachmentsUrl, sidecarFetch } from './attachments';

function url(path: string) { return buildAttachmentsUrl(path); }

export interface RagChunk {
  text: string;
  page?: number;
  score: number;
  chunk_id: string;
  heading?: string;
  source_attachment_id?: string;
}

export interface RagRetrievalResult {
  chunks: RagChunk[];
  total_tokens: number;
  retrieval_time_s: number;
  section_key: string;
}

export interface RagIndexResult {
  rag_ready: boolean;
  chunks: number;
  tokens: number;
  cached?: boolean;
  /** Identifies the exact text this index was built from; retrieval must present it. */
  text_hash?: string;
  reason?: string;
  skipped_pages?: number;
  mixed_pages?: number;
  narrative_pages?: number;
}

export interface RagStatus {
  rag_ready: boolean;
  chunks: number;
  tokens: number;
  status: string;
  error?: string;
  reason?: string;
  scope?: string;
}

/** The optional Document search model is not installed. Nothing is downloaded automatically. */
export class RagEmbeddingModelMissingError extends Error {
  constructor() {
    super('embedding_model_missing');
    this.name = 'RagEmbeddingModelMissingError';
  }
}

/**
 * Index an attachment for RAG from the text the app would put in the prompt
 * (edits applied, excluded pages removed). The server never indexes its own original text.
 */
export async function indexAttachmentForRag(
  attachmentId: string,
  options: { pages: Record<number, string>; force?: boolean; scope?: 'attachment' | 'note' | 'session' }
): Promise<RagIndexResult> {
  try {
    const params = new URLSearchParams();
    if (options?.force) params.set('force', 'true');
    if (options?.scope) params.set('scope', options.scope);
    const suffix = params.toString() ? `?${params.toString()}` : '';
    const res = await sidecarFetch(url(`/attachments/${attachmentId}/rag/index${suffix}`), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pages: options.pages })
    });
    
    if (!res.ok) {
      const error = await res.text();
      if (res.status === 409 && error.includes('embedding_model_missing')) {
        throw new RagEmbeddingModelMissingError();
      }
      throw new Error(`RAG indexing failed: ${res.status}`);
    }
    
    return await res.json();
  } catch (error) {
    if (!(error instanceof RagEmbeddingModelMissingError)) console.error('[RAG] Indexing failed:', error);
    throw error;
  }
}

/**
 * Retrieve section-specific context using RAG.
 */
export async function retrieveRagContext(
  attachmentId: string,
  sectionKey: string,
  sectionInstruction: string,
  modelName: string = 'default',
  topK?: number,
  textHash: string = ''
): Promise<RagRetrievalResult> {
  try {
    const params = new URLSearchParams({
      section_key: sectionKey,
      section_instruction: sectionInstruction,
      model_name: modelName,
      text_hash: textHash
    });
    
    if (topK !== undefined) {
      params.append('top_k', topK.toString());
    }
    
    const res = await sidecarFetch(url(`/attachments/${attachmentId}/rag/retrieve?${params}`));
    
    if (!res.ok) {
      const error = await res.text();
      throw new Error(`RAG retrieval failed: ${error}`);
    }
    
    return await res.json();
  } catch (error) {
    console.error('[RAG] Retrieval failed:', error);
    throw error;
  }
}

/**
 * Get RAG status for an attachment.
 */
export async function getRagStatus(attachmentId: string): Promise<RagStatus> {
  try {
    const res = await sidecarFetch(url(`/attachments/${attachmentId}/rag/status`));
    
    if (!res.ok) {
      const error = await res.text();
      throw new Error(`RAG status check failed: ${error}`);
    }
    
    return await res.json();
  } catch (error) {
    console.error('[RAG] Status check failed:', error);
    throw error;
  }
}

/**
 * Retrieve RAG context for multiple attachments.
 */
export async function retrieveRagContextMultiple(
  attachmentIds: string[],
  sectionKey: string,
  sectionInstruction: string,
  modelName: string = 'default'
): Promise<RagChunk[]> {
  const allChunks: RagChunk[] = [];
  
  for (const attachmentId of attachmentIds) {
    try {
      // Check if RAG is ready
      const status = await getRagStatus(attachmentId);
      
      if (!status.rag_ready) {
        console.log(`[RAG] Attachment ${attachmentId} not RAG-ready, skipping`);
        continue;
      }
      
      // Retrieve chunks
      const result = await retrieveRagContext(
        attachmentId,
        sectionKey,
        sectionInstruction,
        modelName
      );
      
      allChunks.push(...result.chunks);
      
    } catch (error) {
      console.error(`[RAG] Failed to retrieve from ${attachmentId}:`, error);
      // Continue with other attachments
    }
  }
  
  return allChunks;
}
