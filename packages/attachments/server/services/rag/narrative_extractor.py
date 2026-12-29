"""
Narrative Extractor - Extract Narrative from Mixed Pages

Extracts narrative portions from pages with both tables and text.
"""

import re
from typing import List, Tuple


def extract_narrative_from_mixed(page_text: str) -> str:
    """
    Extract narrative portions from a mixed content page.
    
    Identifies table regions (high numeric density, aligned columns)
    and extracts the non-table text.
    
    Args:
        page_text: Full page text
        
    Returns:
        Narrative text only
    """
    if not page_text:
        return ""
    
    lines = page_text.split('\n')
    
    # Classify each line as table or narrative
    line_types = []
    for line in lines:
        is_table = _is_table_line(line)
        line_types.append(is_table)
    
    # Extract narrative regions
    narrative_lines = []
    for i, (line, is_table) in enumerate(zip(lines, line_types)):
        if not is_table and line.strip():
            narrative_lines.append(line)
    
    return '\n'.join(narrative_lines)


def _is_table_line(line: str) -> bool:
    """
    Determine if a line is part of a table.
    
    Args:
        line: Text line
        
    Returns:
        True if line appears to be part of a table
    """
    if not line.strip():
        return False
    
    # Check for multiple spaces (column alignment)
    if re.search(r'\s{3,}', line):
        return True
    
    # Check for pipe characters
    if '|' in line and line.count('|') >= 2:
        return True
    
    # Check for tab characters
    if '\t' in line:
        return True
    
    # Check if line is mostly numbers
    non_space = re.sub(r'\s', '', line)
    if non_space:
        digits = len(re.findall(r'\d', non_space))
        if digits / len(non_space) > 0.5:
            return True
    
    # Check for score patterns
    score_patterns = [
        r'^\s*\d+\s+\d+\s+\d+',  # Multiple aligned numbers
        r't\s*=\s*\d+',           # T=65
        r'ss\s*=\s*\d+',          # SS=115
        r'\d+\s*%ile',            # 95%ile
    ]
    
    for pattern in score_patterns:
        if re.search(pattern, line, re.IGNORECASE):
            return True
    
    return False


def extract_narrative_regions(page_text: str) -> List[Tuple[int, int, str]]:
    """
    Extract narrative regions with start/end positions.
    
    Args:
        page_text: Full page text
        
    Returns:
        List of (start_pos, end_pos, narrative_text) tuples
    """
    lines = page_text.split('\n')
    regions = []
    
    current_region = []
    start_line = None
    
    for i, line in enumerate(lines):
        is_table = _is_table_line(line)
        
        if not is_table and line.strip():
            # Start or continue narrative region
            if start_line is None:
                start_line = i
            current_region.append(line)
        
        else:
            # End narrative region
            if current_region:
                narrative_text = '\n'.join(current_region)
                regions.append((start_line, i - 1, narrative_text))
                current_region = []
                start_line = None
    
    # Add final region if exists
    if current_region:
        narrative_text = '\n'.join(current_region)
        regions.append((start_line, len(lines) - 1, narrative_text))
    
    return regions
