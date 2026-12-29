"""
RAG Retriever - Section-Aware Semantic Search

Handles section-specific retrieval and context formatting.
"""

import logging
from typing import List, Dict, Optional, Any
from dataclasses import dataclass

from .indexer import RAGIndexer, Chunk
from .config import get_retrieval_config, DEFAULT_TOP_K
from .utils import format_page_citation, truncate_text

logger = logging.getLogger(__name__)


@dataclass
class RetrievedChunk:
    """Represents a retrieved chunk with relevance score."""
    text: str
    page: Optional[int]
    score: float
    chunk_id: str
    heading: Optional[str] = None


def get_section_context(
    attachment_id: str,
    section_key: str,
    section_instruction: str,
    model_name: str = "default",
    top_k: Optional[int] = None
) -> Dict[str, Any]:
    """
    Retrieve section-specific context using semantic search.
    
    Args:
        attachment_id: Unique attachment ID
        section_key: Section key (e.g., "subjective", "objective")
        section_instruction: Full section instruction text
        model_name: LLM model name for config lookup
        top_k: Number of chunks to retrieve (overrides config)
        
    Returns:
        Dict with chunks, total_tokens, retrieval_time_s
    """
    import time
    start_time = time.time()
    
    indexer = RAGIndexer()
    
    # Load index
    index_data = indexer.load_index(attachment_id)
    if not index_data:
        logger.warning(f"No index found for attachment {attachment_id}")
        return {
            "chunks": [],
            "total_tokens": 0,
            "retrieval_time_s": 0,
            "error": "no_index"
        }
    
    index, chunks, metadata = index_data
    
    # Get retrieval config
    config = get_retrieval_config(model_name)
    k = top_k if top_k is not None else config["top_k"]
    max_tokens = config["max_tokens"]
    
    # Embed the section instruction as query
    query_embedding = indexer.embed_query(section_instruction)
    
    # Search FAISS index
    import numpy as np
    
    # Ensure float32
    if query_embedding.dtype != np.float32:
        query_embedding = query_embedding.astype(np.float32)
    
    # Search for top-k nearest neighbors
    k = min(k, len(chunks))  # Don't request more than available
    distances, indices = index.search(query_embedding, k)
    
    # Convert to retrieved chunks
    retrieved = []
    total_tokens = 0
    
    for i, (distance, idx) in enumerate(zip(distances[0], indices[0])):
        if idx < 0 or idx >= len(chunks):
            continue
        
        chunk = chunks[idx]
        
        # Convert L2 distance to similarity score (0-1)
        # Lower distance = higher similarity
        score = 1.0 / (1.0 + distance)
        
        retrieved_chunk = RetrievedChunk(
            text=chunk.text,
            page=chunk.page,
            score=float(score),
            chunk_id=chunk.id,
            heading=chunk.heading
        )
        
        retrieved.append(retrieved_chunk)
        total_tokens += chunk.tokens
        
        # Stop if we've exceeded max tokens
        if total_tokens >= max_tokens:
            logger.info(f"Reached max tokens ({max_tokens}), stopping at {i+1} chunks")
            break
    
    elapsed = time.time() - start_time
    
    logger.info(
        f"Retrieved {len(retrieved)} chunks for section '{section_key}' "
        f"({total_tokens} tokens) in {elapsed:.2f}s"
    )
    
    return {
        "chunks": retrieved,
        "total_tokens": total_tokens,
        "retrieval_time_s": elapsed,
        "section_key": section_key
    }


def format_rag_chunks(
    chunks: List[RetrievedChunk],
    include_citations: bool = True,
    include_headings: bool = True,
    max_tokens: Optional[int] = None
) -> str:
    """
    Format retrieved chunks as plain text for prompt.
    
    Args:
        chunks: List of RetrievedChunk objects
        include_citations: Include page citations
        include_headings: Include chunk headings
        max_tokens: Maximum tokens (truncate if needed)
        
    Returns:
        Formatted plain text
    """
    if not chunks:
        return ""
    
    lines = []
    current_tokens = 0
    
    for chunk in chunks:
        # Build chunk text
        parts = []
        
        # Add heading if available
        if include_headings and chunk.heading:
            parts.append(f"[{chunk.heading}]")
        
        # Add main text
        parts.append(chunk.text)
        
        # Add citation
        if include_citations:
            citation = format_page_citation(chunk.page)
            if citation:
                parts.append(citation)
        
        chunk_line = " ".join(parts)
        
        # Check token limit
        if max_tokens:
            from .utils import estimate_tokens
            chunk_tokens = estimate_tokens(chunk_line)
            
            if current_tokens + chunk_tokens > max_tokens:
                # Truncate this chunk to fit
                remaining = max_tokens - current_tokens
                if remaining > 50:  # Only add if meaningful
                    chunk_line = truncate_text(chunk_line, remaining)
                    lines.append(chunk_line)
                break
            
            current_tokens += chunk_tokens
        
        lines.append(chunk_line)
    
    return "\n\n".join(lines)


def retrieve_for_multiple_sections(
    attachment_id: str,
    sections: List[Dict[str, str]],
    model_name: str = "default"
) -> Dict[str, List[RetrievedChunk]]:
    """
    Retrieve context for multiple sections at once.
    
    Args:
        attachment_id: Unique attachment ID
        sections: List of dicts with 'key' and 'instruction'
        model_name: LLM model name
        
    Returns:
        Dict mapping section keys to retrieved chunks
    """
    results = {}
    
    for section in sections:
        section_key = section.get("key", "unknown")
        section_instruction = section.get("instruction", "")
        
        if not section_instruction:
            logger.warning(f"No instruction for section {section_key}")
            continue
        
        context = get_section_context(
            attachment_id,
            section_key,
            section_instruction,
            model_name
        )
        
        results[section_key] = context.get("chunks", [])
    
    return results


def get_fallback_chunks(
    attachment_id: str,
    top_k: int = 5
) -> List[RetrievedChunk]:
    """
    Get top chunks without section-specific query (fallback).
    
    Args:
        attachment_id: Unique attachment ID
        top_k: Number of chunks to return
        
    Returns:
        List of chunks (first N chunks)
    """
    indexer = RAGIndexer()
    
    index_data = indexer.load_index(attachment_id)
    if not index_data:
        return []
    
    _, chunks, _ = index_data
    
    # Return first N chunks as fallback
    retrieved = []
    for i, chunk in enumerate(chunks[:top_k]):
        retrieved.append(RetrievedChunk(
            text=chunk.text,
            page=chunk.page,
            score=1.0,  # No scoring for fallback
            chunk_id=chunk.id,
            heading=chunk.heading
        ))
    
    return retrieved
