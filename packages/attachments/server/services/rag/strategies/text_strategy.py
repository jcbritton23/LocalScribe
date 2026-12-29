"""
Text Processing Strategy

Handles .txt, .md, .html, and audio transcripts.
"""

import logging
from typing import Dict, Any

from ..indexer import maybe_embed_attachment
from ..config import should_use_rag
from ..utils import estimate_tokens

logger = logging.getLogger(__name__)


def process_text_for_rag(
    attachment_id: str,
    text: str,
    file_type: str = "txt",
    force_rag: bool = False
) -> Dict[str, Any]:
    """
    Process text files for RAG.
    
    Simple strategy: chunk and embed if >1500 tokens.
    
    Args:
        attachment_id: Unique attachment ID
        text: Full text content
        file_type: Type (txt, md, html, audio)
        
    Returns:
        Dict with rag_ready, chunks, tokens, etc.
    """
    if not text or not text.strip():
        return {
            "rag_ready": False,
            "reason": "empty",
            "chunks": 0,
            "tokens": 0
        }
    
    # Check if RAG should be used
    token_count = estimate_tokens(text)
    
    if not force_rag and not should_use_rag(token_count):
        logger.info(f"Text too small for RAG: {token_count} tokens")
        return {
            "rag_ready": False,
            "reason": "too_small",
            "chunks": 0,
            "tokens": token_count
        }
    
    # Embed the text
    result = maybe_embed_attachment(
        attachment_id=attachment_id,
        text=text,
        file_type=file_type,
        force_rag=force_rag
    )
    
    return result
