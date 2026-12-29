"""
File Type Processing Strategies

Different strategies for different file types.
"""

from .pdf_strategy import process_pdf_for_rag
from .text_strategy import process_text_for_rag

__all__ = [
    "process_pdf_for_rag",
    "process_text_for_rag"
]
