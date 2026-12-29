"""
PDF Processing Strategy - Dual-Track

Separates measures from narrative and processes appropriately.
"""

import logging
from typing import Dict, List, Any, Optional

from ..page_classifier import classify_page_content, should_skip_for_rag
from ..narrative_extractor import extract_narrative_from_mixed
from ..indexer import maybe_embed_attachment

logger = logging.getLogger(__name__)


def process_pdf_for_rag(
    attachment_id: str,
    text_by_page: Dict[int, str],
    measures_pages: Optional[set] = None,
    force_rag: bool = False
) -> Dict[str, Any]:
    """
    Process PDF with dual-track approach:
    1. Skip pages that are measures-only (already extracted)
    2. Embed narrative-only pages fully
    3. Extract and embed narrative from mixed pages
    
    Args:
        attachment_id: Unique attachment ID
        text_by_page: Dict mapping page numbers to text
        measures_pages: Set of page numbers with extracted measures
        
    Returns:
        Dict with rag_ready, chunks, tokens, etc.
    """
    if not text_by_page:
        return {
            "rag_ready": False,
            "reason": "no_text",
            "chunks": 0,
            "tokens": 0
        }
    
    # Track which pages to include in RAG
    rag_text_by_page = {}
    skipped_pages = []
    mixed_pages = []
    
    for page_num in sorted(text_by_page.keys()):
        page_text = text_by_page[page_num]
        
        # Classify page
        classification = classify_page_content(page_text, page_num)
        
        logger.info(
            f"Page {page_num}: {classification.page_type} "
            f"(confidence: {classification.confidence:.2f})"
        )
        
        if classification.page_type == "measures_only":
            # Skip - already in measures extraction
            skipped_pages.append(page_num)
            continue
        
        elif classification.page_type == "narrative_only":
            # Include full page
            rag_text_by_page[page_num] = page_text
        
        elif classification.page_type == "mixed":
            # Extract narrative portions only
            mixed_pages.append(page_num)
            narrative_text = extract_narrative_from_mixed(page_text)
            
            if narrative_text and len(narrative_text.strip()) > 100:
                rag_text_by_page[page_num] = narrative_text
            else:
                logger.info(f"Page {page_num}: Insufficient narrative after extraction")
                skipped_pages.append(page_num)
        
        else:
            # Empty or unclear - include to be safe
            if page_text.strip():
                rag_text_by_page[page_num] = page_text
    
    logger.info(
        f"PDF processing: {len(rag_text_by_page)} pages for RAG, "
        f"{len(skipped_pages)} skipped (measures), "
        f"{len(mixed_pages)} mixed"
    )
    
    # Embed the narrative pages
    if not rag_text_by_page:
        return {
            "rag_ready": False,
            "reason": "all_measures",
            "chunks": 0,
            "tokens": 0,
            "skipped_pages": len(skipped_pages)
        }
    
    result = maybe_embed_attachment(
        attachment_id=attachment_id,
        text="",  # Not used when text_by_page provided
        file_type="pdf",
        text_by_page=rag_text_by_page,
        force_rag=force_rag
    )
    
    # Add processing stats
    result["skipped_pages"] = len(skipped_pages)
    result["mixed_pages"] = len(mixed_pages)
    result["narrative_pages"] = len(rag_text_by_page)
    
    return result
