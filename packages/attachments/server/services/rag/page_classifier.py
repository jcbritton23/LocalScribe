"""
Page Classifier - Detect Measures vs Narrative Pages

Classifies PDF pages to separate structured measures from narrative text.
"""

import re
from typing import Dict, Any
from dataclasses import dataclass

from .config import MEASURES_PAGE_INDICATORS, NARRATIVE_PAGE_INDICATORS


@dataclass
class PageClassification:
    """Classification result for a page."""
    page_type: str  # "measures_only", "narrative_only", "mixed", "empty"
    confidence: float
    has_tables: bool
    has_scores: bool
    has_paragraphs: bool
    has_sentences: bool
    numeric_density: float


def classify_page_content(page_text: str, page_num: int) -> PageClassification:
    """
    Classify page content as measures, narrative, or mixed.
    
    Args:
        page_text: Text content of the page
        page_num: Page number (for logging)
        
    Returns:
        PageClassification object
    """
    if not page_text or len(page_text.strip()) < 50:
        return PageClassification(
            page_type="empty",
            confidence=1.0,
            has_tables=False,
            has_scores=False,
            has_paragraphs=False,
            has_sentences=False,
            numeric_density=0.0
        )
    
    # Detect tables
    has_tables = _detect_table_structure(page_text)
    
    # Detect score-related keywords
    has_scores = _detect_score_keywords(page_text)
    
    # Detect paragraphs
    has_paragraphs = _detect_paragraphs(page_text)
    
    # Detect sentences
    has_sentences = _detect_sentences(page_text)
    
    # Calculate numeric density
    numeric_density = _calculate_numeric_density(page_text)
    
    # Classification logic
    if has_tables and has_scores and not has_paragraphs:
        # Likely measures-only page
        return PageClassification(
            page_type="measures_only",
            confidence=0.9,
            has_tables=has_tables,
            has_scores=has_scores,
            has_paragraphs=has_paragraphs,
            has_sentences=has_sentences,
            numeric_density=numeric_density
        )
    
    elif has_paragraphs and has_sentences and not has_tables:
        # Likely narrative-only page
        return PageClassification(
            page_type="narrative_only",
            confidence=0.9,
            has_tables=has_tables,
            has_scores=has_scores,
            has_paragraphs=has_paragraphs,
            has_sentences=has_sentences,
            numeric_density=numeric_density
        )
    
    elif has_tables and has_paragraphs:
        # Mixed content page
        return PageClassification(
            page_type="mixed",
            confidence=0.7,
            has_tables=has_tables,
            has_scores=has_scores,
            has_paragraphs=has_paragraphs,
            has_sentences=has_sentences,
            numeric_density=numeric_density
        )
    
    else:
        # Unclear, default to narrative
        return PageClassification(
            page_type="narrative_only",
            confidence=0.5,
            has_tables=has_tables,
            has_scores=has_scores,
            has_paragraphs=has_paragraphs,
            has_sentences=has_sentences,
            numeric_density=numeric_density
        )


def _detect_table_structure(text: str) -> bool:
    """Detect if text contains table-like structure."""
    # Check for multiple spaces (column alignment)
    multi_space_lines = len(re.findall(r'\s{3,}', text))
    
    # Check for pipe characters (table separators)
    pipe_lines = len(re.findall(r'\|', text))
    
    # Check for tab characters
    tab_lines = len(re.findall(r'\t', text))
    
    # Check for aligned numbers
    number_lines = len(re.findall(r'^\s*\d+', text, re.MULTILINE))
    
    return (multi_space_lines > 5 or pipe_lines > 5 or 
            tab_lines > 5 or number_lines > 10)


def _detect_score_keywords(text: str) -> bool:
    """Detect score-related keywords."""
    keywords = [
        r't-?score',
        r'percentile',
        r'raw\s+score',
        r'scaled\s+score',
        r'standard\s+score',
        r'composite',
        r'index\s+score',
        r'ss\s*=',  # Standard Score
        r't\s*=',   # T-Score
    ]
    
    text_lower = text.lower()
    matches = sum(1 for kw in keywords if re.search(kw, text_lower))
    
    return matches >= 3


def _detect_paragraphs(text: str) -> bool:
    """Detect if text has paragraph structure."""
    # Split on double newlines
    paragraphs = re.split(r'\n\s*\n', text)
    paragraphs = [p.strip() for p in paragraphs if p.strip()]
    
    # Check if we have multiple substantial paragraphs
    substantial = [p for p in paragraphs if len(p) > 100]
    
    return len(substantial) >= 2


def _detect_sentences(text: str) -> bool:
    """Detect if text has sentence structure."""
    # Look for sentence-ending punctuation followed by capital letter
    sentences = re.findall(r'[.!?]\s+[A-Z]', text)
    
    return len(sentences) >= 5


def _calculate_numeric_density(text: str) -> float:
    """Calculate ratio of numeric characters to total."""
    if not text:
        return 0.0
    
    # Count digits
    digits = len(re.findall(r'\d', text))
    
    # Count total non-whitespace characters
    non_space = len(re.sub(r'\s', '', text))
    
    if non_space == 0:
        return 0.0
    
    return digits / non_space


def should_skip_for_rag(classification: PageClassification) -> bool:
    """
    Determine if page should be skipped for RAG (already in measures).
    
    Args:
        classification: PageClassification object
        
    Returns:
        True if page should be skipped for RAG
    """
    return classification.page_type == "measures_only"
