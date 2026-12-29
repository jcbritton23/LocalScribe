"""
Text normalization utilities for LocalScribe measures parsing.
Handles unicode characters, whitespace, linebreaks, and OCR quirks.
"""

import re
import unicodedata
from typing import List, Dict, Optional
from dataclasses import dataclass


@dataclass
class NormalizedBlock:
    """Represents a normalized block of text with metadata"""
    text: str
    page: int
    x0: float = 0.0
    y0: float = 0.0
    x1: float = 0.0
    y1: float = 1.0
    confidence: float = 1.0  # OCR confidence if available


class TextNormalizer:
    """Handles text normalization and cleaning"""

    # Common OCR character substitutions
    OCR_FIXES = {
        "\u2013": "-",  # en dash to hyphen
        "\u2014": "-",  # em dash to hyphen
        "\u2018": "'",  # left single quote
        "\u2019": "'",  # right single quote
        "\u201c": '"',  # left double quote
        "\u201d": '"',  # right double quote
        "\u2026": "...",
        "\u2022": "-",  # bullet to dash
        "\u2122": "",  # remove trademark
        "\u00ae": "",  # remove registered
        "\u00a9": "",  # remove copyright
        # Common mojibake seen when UTF-8 text is decoded as cp1252.
        "â€“": "-",
        "â€”": "-",
        "â€˜": "'",
        "â€™": "'",
        "â€œ": '"',
        "\u00e2\u20ac\u009d": '"',
        "â€¦": "...",
        "â€¢": "-",
        "â„¢": "",
        "Â®": "",
        "Â©": "",
    }

    # Common OCR number fixes
    NUMBER_FIXES = {
        "O": "0",  # Capital O to zero
        "I": "1",  # Capital I to one
        "l": "1",  # lowercase L to one
        "Z": "2",  # Z to two
        "S": "5",  # S to five
        "B": "8",  # B to eight
    }

    def __init__(self):
        self.roman_numerals = {
            "i": 1,
            "ii": 2,
            "iii": 3,
            "iv": 4,
            "v": 5,
            "vi": 6,
            "vii": 7,
            "viii": 8,
            "ix": 9,
            "x": 10,
            "xi": 11,
            "xii": 12,
            "xiii": 13,
            "xiv": 14,
            "xv": 15,
            "xvi": 16,
            "xvii": 17,
            "xviii": 18,
            "xix": 19,
            "xx": 20,
        }

    def normalize_unicode(self, text: str) -> str:
        """Normalize unicode characters and fix common OCR issues"""
        if not text:
            return ""

        # Normalize unicode characters to NFKC form
        text = unicodedata.normalize("NFKC", text)

        # Fix common OCR character substitutions
        for wrong, right in self.OCR_FIXES.items():
            text = text.replace(wrong, right)

        # Fix OCR number substitutions only when surrounded by digits.
        def _replace_numeric_char(match: re.Match[str]) -> str:
            char = match.group(0)
            return self.NUMBER_FIXES.get(char, char)

        text = re.sub(r"(?<=\d)[OIlZSB](?=\d)", _replace_numeric_char, text)
        return text

    def normalize_whitespace(self, text: str) -> str:
        """Normalize whitespace and line breaks"""
        if not text:
            return ""

        # Normalize line endings
        text = re.sub(r"\r\n|\r", "\n", text)

        # Fix hyphenated line breaks (common in PDFs)
        text = re.sub(r"-\s*\n\s*", "", text)

        # Normalize multiple spaces to single space
        text = re.sub(r" +", " ", text)

        # Normalize multiple newlines to double newline (paragraph breaks)
        text = re.sub(r"\n\s*\n\s*\n+", "\n\n", text)

        # Remove excessive whitespace at start/end
        text = text.strip()

        return text

    def fix_number_formatting(self, text: str) -> str:
        """Fix common number formatting issues from OCR"""
        if not text:
            return text

        # Fix spaced-out numbers (e.g., "1 2 3" -> "123")
        text = re.sub(r"(?<=\d)\s+(?=\d)", "", text)

        # Fix commas in numbers (e.g., "1,234" -> "1234" for scores)
        text = re.sub(r"(\d),(\d{1,3})(?!\d)", r"\1\2", text)

        # Fix decimal points (ensure single dot)
        text = re.sub(r"(\d)\.(\d)\.(\d)", r"\1.\2\3", text)

        return text

    def roman_to_int(self, roman: str) -> Optional[int]:
        """Convert Roman numeral to integer"""
        if not roman:
            return None

        roman = roman.lower().strip()
        return self.roman_numerals.get(roman)

    def header_similarity(self, text1: str, text2: str) -> float:
        """Calculate similarity between two header strings"""
        if not text1 or not text2:
            return 0.0

        # Normalize both strings
        norm1 = self.normalize_unicode(text1).lower()
        norm2 = self.normalize_unicode(text2).lower()

        # Preserve token boundaries around hyphens so "WAIS-IV" becomes "wais iv".
        norm1 = norm1.replace("-", " ")
        norm2 = norm2.replace("-", " ")

        # Remove punctuation and extra whitespace
        norm1 = re.sub(r"[^\w\s]", "", norm1)
        norm2 = re.sub(r"[^\w\s]", "", norm2)
        norm1 = re.sub(r"\s+", " ", norm1).strip()
        norm2 = re.sub(r"\s+", " ", norm2).strip()

        if not norm1 or not norm2:
            return 0.0

        # Simple Jaccard similarity
        words1 = set(norm1.split())
        words2 = set(norm2.split())

        intersection = len(words1 & words2)
        union = len(words1 | words2)

        return intersection / union if union > 0 else 0.0

    def near(self, pos1: tuple, pos2: tuple, threshold: float = 50.0) -> bool:
        """Check if two positions are near each other"""
        if not pos1 or not pos2:
            return False

        x1, y1 = pos1[:2]
        x2, y2 = pos2[:2]

        distance = ((x2 - x1) ** 2 + (y2 - y1) ** 2) ** 0.5
        return distance <= threshold

    def normalize(self, text: str) -> str:
        """Apply all normalization steps"""
        if not text:
            return ""

        text = self.normalize_unicode(text)
        text = self.normalize_whitespace(text)
        text = self.fix_number_formatting(text)

        return text

    def blocks(self, by_page: Dict[int, str]) -> List[NormalizedBlock]:
        """Convert page dictionary to normalized text blocks"""
        blocks = []

        for page_num, text in by_page.items():
            if not text or not text.strip():
                continue

            normalized_text = self.normalize(text)

            if normalized_text.strip():
                block = NormalizedBlock(
                    text=normalized_text,
                    page=page_num,
                    x0=0.0,
                    y0=0.0,
                    x1=1.0,
                    y1=1.0,  # Default coordinates
                )
                blocks.append(block)

        return blocks


# Global normalizer instance
normalizer = TextNormalizer()


# Convenience functions for external use

def normalize(text: str) -> str:
    """Convenience function for text normalization"""
    return normalizer.normalize(text)


def blocks(by_page: Dict[int, str]) -> List[NormalizedBlock]:
    """Convenience function for creating normalized blocks"""
    return normalizer.blocks(by_page)


def roman_to_int(roman: str) -> Optional[int]:
    """Convenience function for Roman numeral conversion"""
    return normalizer.roman_to_int(roman)


def header_sim(text1: str, text2: str) -> float:
    """Convenience function for header similarity"""
    return normalizer.header_similarity(text1, text2)


def near(pos1: tuple, pos2: tuple, threshold: float = 50.0) -> bool:
    """Convenience function for position proximity"""
    return normalizer.near(pos1, pos2, threshold)
