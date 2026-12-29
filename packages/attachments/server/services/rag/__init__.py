"""
Section-Scoped RAG Service for LocalScribe

Provides template-driven semantic retrieval for clinical documentation.
Embeds attachment text chunks and retrieves section-specific context.

Core modules:
- indexer: Text chunking, embedding, and index persistence
- retriever: Template-driven section retrieval and formatting
- page_classifier: Classify measures vs narrative pages
- narrative_extractor: Extract narrative from mixed pages
- strategies: File-type specific processing

Integration:
- Called from attachments API when text >1500 tokens
- Returns plain text context for prompt assembly
- No JSON in final AI prompts - only internal data structures
"""

__version__ = "1.0.0"
__author__ = "LocalScribe Team"

# Core API exports
from .indexer import maybe_embed_attachment, embed_chunks
from .retriever import get_section_context, format_rag_chunks
from .utils import estimate_tokens, clean_text

__all__ = [
    "maybe_embed_attachment",
    "embed_chunks",
    "get_section_context",
    "format_rag_chunks",
    "estimate_tokens",
    "clean_text"
]
