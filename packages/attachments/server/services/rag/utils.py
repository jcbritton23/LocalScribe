"""
RAG Utility Functions

Provides token counting, text cleaning, and helper functions.
"""

import re
import hashlib
from typing import Optional


def estimate_tokens(text: str) -> int:
    """
    Estimate token count for text.
    
    Uses character-based approximation: ~4.2 characters per token.
    This is faster than tiktoken and sufficient for RAG purposes.
    
    Args:
        text: Input text
        
    Returns:
        Estimated token count
    """
    if not text:
        return 0
    
    # Simple approximation: 4.2 chars per token
    # This is conservative and works well for clinical text
    return int(len(text) / 4.2)


def estimate_tokens_tiktoken(text: str) -> int:
    """
    Estimate tokens using tiktoken (more accurate but slower).
    
    Falls back to character-based estimation if tiktoken unavailable.
    
    Args:
        text: Input text
        
    Returns:
        Token count
    """
    try:
        import tiktoken
        enc = tiktoken.get_encoding("cl100k_base")
        return len(enc.encode(text))
    except ImportError:
        return estimate_tokens(text)


def clean_text(text: str) -> str:
    """
    Clean and normalize text for embedding.
    
    Args:
        text: Raw text
        
    Returns:
        Cleaned text
    """
    if not text:
        return ""
    
    # Normalize whitespace
    text = re.sub(r'\s+', ' ', text)
    
    # Remove excessive newlines
    text = re.sub(r'\n{3,}', '\n\n', text)
    
    # Normalize quotes
    text = text.replace('"', '"').replace('"', '"')
    text = text.replace(''', "'").replace(''', "'")
    
    # Normalize dashes
    text = text.replace('–', '-').replace('—', '-')
    
    # Strip leading/trailing whitespace
    text = text.strip()
    
    return text


def compute_text_hash(text: str) -> str:
    """
    Compute SHA256 hash of text for cache validation.
    
    Args:
        text: Input text
        
    Returns:
        Hex digest of hash
    """
    return hashlib.sha256(text.encode('utf-8')).hexdigest()


def split_into_sentences(text: str) -> list[str]:
    """
    Split text into sentences using simple regex.
    
    Args:
        text: Input text
        
    Returns:
        List of sentences
    """
    # Simple sentence splitter
    # Matches: . ! ? followed by space and capital letter
    sentences = re.split(r'(?<=[.!?])\s+(?=[A-Z])', text)
    return [s.strip() for s in sentences if s.strip()]


def split_into_paragraphs(text: str) -> list[str]:
    """
    Split text into paragraphs.
    
    Args:
        text: Input text
        
    Returns:
        List of paragraphs
    """
    # Split on double newlines
    paragraphs = re.split(r'\n\s*\n', text)
    return [p.strip() for p in paragraphs if p.strip()]


def detect_heading(line: str) -> Optional[str]:
    """
    Detect if a line is a heading.
    
    Args:
        line: Text line
        
    Returns:
        Heading text if detected, None otherwise
    """
    line = line.strip()
    
    # Markdown headings
    if line.startswith('#'):
        return line.lstrip('#').strip()
    
    # ALL CAPS headings (at least 3 words)
    if line.isupper() and len(line.split()) >= 3:
        return line
    
    # Short lines ending with colon
    if line.endswith(':') and len(line) < 60 and len(line.split()) >= 2:
        return line[:-1]
    
    return None


def truncate_text(text: str, max_tokens: int) -> str:
    """
    Truncate text to maximum token count.
    
    Args:
        text: Input text
        max_tokens: Maximum tokens
        
    Returns:
        Truncated text
    """
    current_tokens = estimate_tokens(text)
    
    if current_tokens <= max_tokens:
        return text
    
    # Estimate character limit
    char_limit = int(max_tokens * 4.2)
    
    # Truncate at sentence boundary if possible
    sentences = split_into_sentences(text[:char_limit + 200])
    
    truncated = ""
    for sentence in sentences:
        if estimate_tokens(truncated + sentence) > max_tokens:
            break
        truncated += sentence + " "
    
    return truncated.strip()


def format_page_citation(page: Optional[int], filename: str = "") -> str:
    """
    Format page citation for display.
    
    Args:
        page: Page number (1-indexed)
        filename: Optional filename
        
    Returns:
        Formatted citation
    """
    parts = []
    
    if page:
        parts.append(f"p.{page}")
    
    if filename:
        parts.append(filename)
    
    if parts:
        return f"[{', '.join(parts)}]"
    
    return ""


def is_likely_dialogue(text: str) -> bool:
    """
    Detect if text is likely dialogue/conversation.
    
    Args:
        text: Input text
        
    Returns:
        True if likely dialogue
    """
    # Check for common dialogue indicators
    indicators = [
        r'"[^"]{10,}"',  # Quoted speech
        r'\bI\b.*\bsaid\b',  # "I said"
        r'\bshe\b.*\bsaid\b',  # "she said"
        r'\bhe\b.*\bsaid\b',  # "he said"
        r'\?.*\.',  # Question followed by statement
    ]
    
    matches = sum(1 for pattern in indicators if re.search(pattern, text, re.IGNORECASE))
    
    return matches >= 2


def extract_first_n_words(text: str, n: int = 50) -> str:
    """
    Extract first N words from text.
    
    Args:
        text: Input text
        n: Number of words
        
    Returns:
        First N words
    """
    words = text.split()
    if len(words) <= n:
        return text
    
    return ' '.join(words[:n]) + '...'
