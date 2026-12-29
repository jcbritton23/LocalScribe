"""
Layout-aware text processing for LocalScribe measures parsing.
Extracts and organizes text blocks with spatial awareness and semantic structure.
"""

import re
from typing import List, Dict, Tuple, Optional, Any
from dataclasses import dataclass
from .normalize import normalizer, NormalizedBlock

@dataclass
class LayoutBlock:
    """Represents a text block with layout information"""
    text: str
    page: int
    bbox: Tuple[float, float, float, float]  # x0, y0, x1, y1
    font_size: Optional[float] = None
    font_family: Optional[str] = None
    is_bold: bool = False
    is_italic: bool = False
    confidence: float = 1.0

@dataclass
class Section:
    """Represents a document section with header and content"""
    header: str
    content: List[LayoutBlock]
    page: int
    level: int  # 1 = main section, 2 = subsection, etc.

@dataclass
class TextAnalysis:
    """Analysis results for text processing"""
    blocks: List[LayoutBlock]
    sections: List[Section]
    headers: List[LayoutBlock]
    tables: List[Dict[str, Any]]  # Placeholder for table detection

class LayoutAwareTextProcessor:
    """Processes text with layout awareness"""

    # Header detection patterns
    HEADER_PATTERNS = [
        # Assessment/Test headers
        re.compile(r'^\s*(?:assessment|test|scale|inventory|battery|measure)\s*:?\s*(.+)$', re.IGNORECASE),
        re.compile(r'^\s*(.+?)\s*(?:assessment|test|scale|inventory|battery|measure)\s*$', re.IGNORECASE),

        # Instrument names
        re.compile(r'^\s*(PHQ-9|GAD-7|BDI-II|BAS.?C-3|WAIS|WISC|MMPI|BASC|BRIEF|CPT|TOVA)\s*$', re.IGNORECASE),
        re.compile(r'^\s*(.+?)\s*(?:scale|inventory|test|assessment)\s*$', re.IGNORECASE),

        # Score/Results sections
        re.compile(r'^\s*(?:scores?|results?|findings?|summary)\s*$', re.IGNORECASE),

        # Numbered sections
        re.compile(r'^\s*\d+\.?\s+(.+)$'),
        re.compile(r'^\s*[A-Z]\.?\s+(.+)$'),

        # Bold/capitalized headers (placeholder - would need font info)
        re.compile(r'^\s*[A-Z\s]{5,}$'),
    ]

    # Score-related keywords for context detection
    SCORE_KEYWORDS = {
        'score', 't-score', 'standard', 'scaled', 'percentile', 'index',
        'composite', 'quotient', 'raw', 'age', 'grade', 'stanine'
    }

    def __init__(self):
        self.normalizer = normalizer

    def extract_layout_blocks(self, by_page: Dict[int, str]) -> List[LayoutBlock]:
        """
        Extract layout-aware text blocks from page content.
        This is a basic implementation - in production would use PDF parsing libraries.
        """
        blocks = []

        for page_num, text in by_page.items():
            if not text or not text.strip():
                continue

            # Normalize the text first
            normalized_text = self.normalizer.normalize(text)

            # Split into logical blocks (paragraphs, lines)
            # For now, treat each page as a single block with default layout
            if normalized_text.strip():
                block = LayoutBlock(
                    text=normalized_text,
                    page=page_num,
                    bbox=(0.0, 0.0, 1.0, 1.0),  # Normalized coordinates
                    font_size=12.0,  # Default
                    confidence=1.0
                )
                blocks.append(block)

        return blocks

    def detect_headers(self, blocks: List[LayoutBlock]) -> List[LayoutBlock]:
        """Detect header blocks based on content and formatting"""
        headers = []

        for block in blocks:
            text = block.text.strip()

            # Skip very short or very long blocks
            if len(text) < 3 or len(text) > 200:
                continue

            # Check against header patterns
            is_header = False
            for pattern in self.HEADER_PATTERNS:
                if pattern.match(text):
                    is_header = True
                    break

            # Check for score-related context
            if not is_header:
                words = set(text.lower().split())
                if self.SCORE_KEYWORDS.intersection(words):
                    # If block contains score keywords and is reasonably short
                    if len(text.split()) <= 10:
                        is_header = True

            # Check for ALL CAPS (common in headers)
            if not is_header and text.isupper() and len(text) > 5:
                is_header = True

            if is_header:
                headers.append(block)

        return headers

    def extract_sections(self, blocks: List[LayoutBlock], headers: List[LayoutBlock]) -> List[Section]:
        """Extract document sections based on headers"""
        sections = []

        # Sort headers by page and position
        sorted_headers = sorted(headers, key=lambda h: (h.page, h.bbox[1] if h.bbox else 0))

        # Sort all blocks by page and position
        sorted_blocks = sorted(blocks, key=lambda b: (b.page, b.bbox[1] if b.bbox else 0))

        current_section = None
        current_content = []

        for block in sorted_blocks:
            # Check if this block is a header
            if block in headers:
                # Save previous section if exists
                if current_section and current_content:
                    current_section.content = current_content
                    sections.append(current_section)

                # Start new section
                header_level = self._determine_header_level(block.text)
                current_section = Section(
                    header=block.text,
                    content=[],
                    page=block.page,
                    level=header_level
                )
                current_content = []
            else:
                # Add to current section content
                if current_section:
                    current_content.append(block)

        # Add final section
        if current_section and current_content:
            current_section.content = current_content
            sections.append(current_section)

        return sections

    def _determine_header_level(self, header_text: str) -> int:
        """Determine header level based on formatting and content"""
        text = header_text.strip()

        # Level 1: Main assessment headers
        if re.match(r'^\s*(?:assessment|test|scale|inventory|battery)', text, re.IGNORECASE):
            return 1

        # Level 1: Instrument names
        if re.match(r'^\s*(PHQ-9|GAD-7|BDI-II|BAS.?C-3|WAIS|WISC|MMPI)', text, re.IGNORECASE):
            return 1

        # Level 2: Subsection headers
        if re.match(r'^\s*(?:scores?|results?|findings?|summary)', text, re.IGNORECASE):
            return 2

        # Level 3: Score type headers
        score_types = ['t-score', 'standard', 'scaled', 'percentile', 'raw']
        if any(st in text.lower() for st in score_types):
            return 3

        # Default to level 2
        return 2

    def find_context_for_block(self, target_block: LayoutBlock, all_blocks: List[LayoutBlock],
                             context_window: int = 3) -> str:
        """Find contextual text around a target block"""
        if not target_block or not all_blocks:
            return ""

        # Sort blocks by page and position
        sorted_blocks = sorted(all_blocks, key=lambda b: (b.page, b.bbox[1] if b.bbox else 0))

        try:
            target_idx = sorted_blocks.index(target_block)
        except ValueError:
            return target_block.text[:200]  # Fallback to block text

        # Get surrounding blocks
        start_idx = max(0, target_idx - context_window)
        end_idx = min(len(sorted_blocks), target_idx + context_window + 1)

        context_blocks = sorted_blocks[start_idx:end_idx]
        context_text = ' '.join(block.text for block in context_blocks)

        # Limit context length
        if len(context_text) > 500:
            # Try to center on target block
            target_start = context_text.find(target_block.text)
            if target_start >= 0:
                start = max(0, target_start - 200)
                end = min(len(context_text), target_start + len(target_block.text) + 200)
                context_text = context_text[start:end]

        return context_text

    def analyze_text(self, by_page: Dict[int, str]) -> TextAnalysis:
        """Main analysis function"""
        # Extract layout blocks
        blocks = self.extract_layout_blocks(by_page)

        # Detect headers
        headers = self.detect_headers(blocks)

        # Extract sections
        sections = self.extract_sections(blocks, headers)

        # Placeholder for table detection (would integrate with tables.py)
        tables = []

        return TextAnalysis(
            blocks=blocks,
            sections=sections,
            headers=headers,
            tables=tables
        )

# Global processor instance
text_processor = LayoutAwareTextProcessor()

# Convenience functions for external use
def get_text_by_page(by_page: Dict[int, str]) -> List[LayoutBlock]:
    """Convenience function to get layout-aware text blocks"""
    return text_processor.extract_layout_blocks(by_page)

def analyze_text(by_page: Dict[int, str]) -> TextAnalysis:
    """Convenience function for full text analysis"""
    return text_processor.analyze_text(by_page)
