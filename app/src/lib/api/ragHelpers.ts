/**
 * RAG Helper Functions
 * 
 * Implements two-query RAG strategy:
 * 1. Summary query for high-level overview
 * 2. Detailed query using combined template instructions
 */

import { retrieveRagContext, type RagChunk } from './rag';
import type { Template } from '../../stores/templateStore';

// RAG thresholds and chunk configuration based on processing capability
const CPU_FULL_TEXT_THRESHOLD = 5000;   // tokens - CPU has lower capacity
const GPU_FULL_TEXT_THRESHOLD = 10000;  // tokens - GPU can handle more

// Chunk strategy: Small chunks (250 tokens) for breadth coverage
// Optimized for session transcripts - captures beginning, middle, end
const CHUNK_SIZE_TOKENS = 250;          // Average tokens per chunk
const CPU_MAX_CHUNKS = 20;              // 20 × 250 = 5,000 tokens
const GPU_MAX_CHUNKS = 40;              // 40 × 250 = 10,000 tokens

// Split between summary and detailed queries
const CPU_SUMMARY_CHUNKS = 7;           // ~35% for overview
const CPU_DETAILED_CHUNKS = 13;         // ~65% for specific content
const GPU_SUMMARY_CHUNKS = 15;          // ~37.5% for overview
const GPU_DETAILED_CHUNKS = 25;         // ~62.5% for specific content

const SUMMARY_INSTRUCTION = `
Provide a comprehensive clinical summary of this document:
- Main diagnoses, presenting problems, and chief complaints
- Key findings, test results, and clinical observations
- Overall clinical picture, trajectory, and progress
- Critical recommendations, interventions, or safety concerns
- Most important information for clinical decision-making and documentation
Focus on the big picture and highest-priority clinical information.
`;

/**
 * Build combined instruction from all template sections.
 */
export function buildCombinedInstruction(template: Template): string {
  if (!template.sections || template.sections.length === 0) {
    return 'Extract all relevant clinical information from the document.';
  }
  
  const sectionInstructions = template.sections
    .map(section => {
      const title = section.title || section.key;
      return `${title.toUpperCase()}: ${section.instruction}`;
    })
    .join('\n\n');
  
  return `Extract detailed clinical information organized by the following sections:\n\n${sectionInstructions}`;
}

/**
 * Retrieve context using two-query strategy with token-aware chunk limits.
 * @param attachmentId - ID of the attachment
 * @param template - Template for detailed query
 * @param modelName - Model name for embeddings
 * @param gpuEnabled - Whether GPU is enabled (affects chunk limits)
 */
export async function retrieveTwoQueryRag(
  attachmentId: string,
  template: Template,
  modelName: string = 'default',
  gpuEnabled: boolean = false
): Promise<{
  summary: RagChunk[];
  detailed: RagChunk[];
  totalChunks: number;
}> {
  // Choose chunk limits based on processing capability
  const summaryChunks = gpuEnabled ? GPU_SUMMARY_CHUNKS : CPU_SUMMARY_CHUNKS;
  const detailedChunks = gpuEnabled ? GPU_DETAILED_CHUNKS : CPU_DETAILED_CHUNKS;
  
  console.log('[RAG] Two-query strategy limits:', {
    mode: gpuEnabled ? 'GPU' : 'CPU',
    summaryChunks,
    detailedChunks,
    totalChunks: summaryChunks + detailedChunks,
    estimatedTokens: (summaryChunks + detailedChunks) * CHUNK_SIZE_TOKENS
  });
  
  // Query 1: High-level summary
  const summaryResult = await retrieveRagContext(
    attachmentId,
    'summary',
    SUMMARY_INSTRUCTION,
    modelName,
    summaryChunks
  );
  
  // Query 2: Template-specific details
  const combinedInstruction = buildCombinedInstruction(template);
  const detailedResult = await retrieveRagContext(
    attachmentId,
    'detailed',
    combinedInstruction,
    modelName,
    detailedChunks
  );
  
  return {
    summary: summaryResult.chunks || [],
    detailed: detailedResult.chunks || [],
    totalChunks: (summaryResult.chunks?.length || 0) + (detailedResult.chunks?.length || 0)
  };
}

/**
 * Format two-query RAG results for prompt.
 */
export function formatTwoQueryRag(
  summary: RagChunk[],
  detailed: RagChunk[],
  includeCitations: boolean = true
): string {
  const parts: string[] = [];
  
  // Summary section
  if (summary.length > 0) {
    parts.push('# CLINICAL SUMMARY');
    for (const chunk of summary) {
      const citation = includeCitations && chunk.page ? ` [p.${chunk.page}]` : '';
      parts.push(`${chunk.text}${citation}`);
    }
  }
  
  // Detailed section
  if (detailed.length > 0) {
    parts.push('\n# DETAILED CONTEXT');
    for (const chunk of detailed) {
      const heading = chunk.heading ? `[${chunk.heading}] ` : '';
      const citation = includeCitations && chunk.page ? ` [p.${chunk.page}]` : '';
      parts.push(`${heading}${chunk.text}${citation}`);
    }
  }
  
  return parts.join('\n\n');
}

/**
 * Get attachment metadata for strategy selection.
 * @param attachmentSize - Size of attachment in bytes (pass from React component)
 * @param gpuEnabled - Whether GPU acceleration is enabled
 */
export function getAttachmentMetadata(attachmentSize: number, gpuEnabled: boolean = false): {
  tokens: number;
  useFullText: boolean;
  threshold: number;
  processingMode: 'CPU' | 'GPU';
} {
  // Estimate tokens: ~4 characters per token
  const estimatedTokens = Math.floor(attachmentSize / 4);
  
  // Choose threshold based on processing capability
  const threshold = gpuEnabled ? GPU_FULL_TEXT_THRESHOLD : CPU_FULL_TEXT_THRESHOLD;
  const processingMode = gpuEnabled ? 'GPU' : 'CPU';
  const useFullText = estimatedTokens < threshold;
  
  console.log('[RAG] Attachment metadata:', {
    size: attachmentSize,
    estimatedTokens,
    useFullText,
    threshold,
    processingMode,
    policy: gpuEnabled ? 'GPU-enabled (10k cap)' : 'CPU-only (5k cap)'
  });
  
  return {
    tokens: estimatedTokens,
    useFullText,
    threshold,
    processingMode
  };
}

/**
 * Adaptive RAG strategy selector.
 * Returns either full text or two-query RAG based on document size and processing capability.
 * @param attachmentId - ID of the attachment
 * @param attachmentSize - Size of attachment in bytes (from React component)
 * @param template - Template for RAG queries
 * @param modelName - Model name for embeddings
 * @param gpuEnabled - Whether GPU acceleration is enabled
 */
export async function getAdaptiveContext(
  attachmentId: string,
  attachmentSize: number,
  template: Template,
  modelName: string = 'default',
  gpuEnabled: boolean = false
): Promise<{
  strategy: 'full_text' | 'two_query_rag';
  content?: string;
  summary?: RagChunk[];
  detailed?: RagChunk[];
  totalChunks?: number;
  processingMode: 'CPU' | 'GPU';
  threshold: number;
}> {
  try {
    // Get attachment metadata to decide strategy
    const metadata = getAttachmentMetadata(attachmentSize, gpuEnabled);
    
    console.log('[RAG] Adaptive strategy decision:', {
      attachmentId,
      size: attachmentSize,
      estimatedTokens: metadata.tokens,
      strategy: metadata.useFullText ? 'full_text' : 'two_query_rag',
      processingMode: metadata.processingMode,
      threshold: metadata.threshold
    });
    
    if (metadata.useFullText) {
      // For small documents, retrieve all chunks from RAG and sort by page/position
      console.log('[RAG] Retrieving full text via RAG chunks');
      const result = await retrieveRagContext(attachmentId, 'full_text', 'Retrieve all content from this document', modelName, 1000);
      
      // Sort chunks by page and position to restore original order
      const sortedChunks = result.chunks.sort((a, b) => {
        // First sort by page number
        if (a.page !== undefined && b.page !== undefined) {
          if (a.page !== b.page) return a.page - b.page;
        }
        // For same page, try to sort by chunk_id (which often contains position info)
        return a.chunk_id.localeCompare(b.chunk_id);
      });
      
      const fullText = sortedChunks.map((c: RagChunk) => c.text).join('\n\n');
      
      console.log('[RAG] Using full text from sorted RAG chunks:', {
        originalChunks: result.chunks.length,
        sortedChunks: sortedChunks.length,
        textLength: fullText.length,
        firstChunkPreview: sortedChunks[0]?.text?.substring(0, 100) + '...'
      });
      
      return {
        strategy: 'full_text',
        content: fullText.trim(),
        processingMode: metadata.processingMode,
        threshold: metadata.threshold
      };
    } else {
      // For larger documents, use two-query RAG with token limits
      const result = await retrieveTwoQueryRag(attachmentId, template, modelName, gpuEnabled);
      
      console.log('[RAG] Using two-query RAG strategy:', {
        summaryChunks: result.summary.length,
        detailedChunks: result.detailed.length,
        totalChunks: result.totalChunks,
        estimatedTokens: result.totalChunks * CHUNK_SIZE_TOKENS,
        mode: gpuEnabled ? 'GPU' : 'CPU'
      });
      
      return {
        strategy: 'two_query_rag',
        summary: result.summary,
        detailed: result.detailed,
        totalChunks: result.totalChunks,
        processingMode: metadata.processingMode,
        threshold: metadata.threshold
      };
    }
  } catch (error) {
    console.error('[RAG] Failed to get adaptive context:', error);
    // Fallback to empty result
    return {
      strategy: 'two_query_rag',
      summary: [],
      detailed: [],
      totalChunks: 0,
      processingMode: gpuEnabled ? 'GPU' : 'CPU',
      threshold: gpuEnabled ? GPU_FULL_TEXT_THRESHOLD : CPU_FULL_TEXT_THRESHOLD
    };
  }
}
