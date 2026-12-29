"""
Simple ASCII/text table parser for DOCX and TXT files.
Detects tables made with spaces, tabs, pipe characters, or HTML.
"""
import re
from typing import List, Dict, Any, Optional
from bs4 import BeautifulSoup


def extract_text_tables(text: str) -> List[Dict[str, Any]]:
    """
    Extract ASCII/text tables from plain text.
    
    Detects:
    - HTML tables (<table>)
    - Pipe-separated tables (markdown style)
    - Space-aligned columns
    
    Returns list of tables in format:
    {
        'table_name': str,
        'headers': List[str],
        'data': List[List[str]],
        'page': int
    }
    """
    tables = []
    
    # Try HTML tables first (if text contains HTML)
    if '<table' in text.lower():
        html_tables = _extract_html_tables(text)
        tables.extend(html_tables)
    
    lines = text.split('\n')
    
    # Try pipe tables (markdown style)
    pipe_tables = _extract_pipe_tables(lines)
    tables.extend(pipe_tables)
    
    # Try space-aligned tables
    space_tables = _extract_space_aligned_tables(lines)
    tables.extend(space_tables)
    
    return tables


def _extract_html_tables(text: str) -> List[Dict[str, Any]]:
    """Extract HTML tables using BeautifulSoup"""
    tables = []
    
    try:
        soup = BeautifulSoup(text, 'html.parser')
        html_tables = soup.find_all('table')
        
        for idx, table in enumerate(html_tables, 1):
            rows = []
            
            # Extract all rows
            for tr in table.find_all('tr'):
                cells = []
                # Get both th and td cells
                for cell in tr.find_all(['th', 'td']):
                    cells.append(cell.get_text(strip=True))
                if cells:
                    rows.append(cells)
            
            if len(rows) >= 2:  # Need header + at least 1 data row
                # First row is usually headers
                headers = rows[0]
                data = rows[1:]
                
                tables.append({
                    'table_name': f'HTML Table {idx}',
                    'headers': headers,
                    'data': data,
                    'page': 1
                })
    except Exception as e:
        print(f"[DEBUG] HTML table extraction error: {e}")
    
    return tables


def _extract_pipe_tables(lines: List[str]) -> List[Dict[str, Any]]:
    """Extract markdown-style pipe tables: | col1 | col2 |"""
    tables = []
    i = 0
    
    while i < len(lines):
        line = lines[i].strip()
        
        # Check if line looks like a pipe table
        if '|' in line and line.count('|') >= 2:
            table_lines = [line]
            j = i + 1
            
            # Collect consecutive pipe lines
            while j < len(lines) and '|' in lines[j]:
                table_lines.append(lines[j].strip())
                j += 1
            
            if len(table_lines) >= 2:  # Need at least header + 1 row
                # Parse the table
                rows = []
                for tline in table_lines:
                    # Skip separator lines (|---|---|)
                    if re.match(r'^\|[\s\-:]+\|$', tline):
                        continue
                    
                    # Split by pipe and clean
                    cells = [c.strip() for c in tline.split('|')]
                    # Remove empty first/last if present
                    if cells and not cells[0]:
                        cells = cells[1:]
                    if cells and not cells[-1]:
                        cells = cells[:-1]
                    
                    if cells:
                        rows.append(cells)
                
                if len(rows) >= 2:
                    tables.append({
                        'table_name': f'Table {len(tables) + 1}',
                        'headers': rows[0],
                        'data': rows[1:],
                        'page': 1
                    })
            
            i = j
        else:
            i += 1
    
    return tables


def _extract_space_aligned_tables(lines: List[str]) -> List[Dict[str, Any]]:
    """Extract space-aligned tables with consistent column positions"""
    tables = []
    i = 0
    
    while i < len(lines):
        # Look for lines with multiple spaces (potential columns)
        if re.search(r'\s{2,}', lines[i]):
            table_lines = []
            j = i
            
            # Collect lines that look table-like
            while j < len(lines):
                line = lines[j]
                # Stop at empty line or line without multi-spaces
                if not line.strip() or not re.search(r'\s{2,}', line):
                    break
                table_lines.append(line)
                j += 1
            
            # Need at least 3 lines (header, maybe separator, data)
            if len(table_lines) >= 3:
                # Try to parse as table
                parsed = _parse_space_table(table_lines)
                if parsed:
                    tables.append({
                        'table_name': f'Table {len(tables) + 1}',
                        'headers': parsed['headers'],
                        'data': parsed['data'],
                        'page': 1
                    })
            
            i = j
        else:
            i += 1
    
    return tables


def _parse_space_table(lines: List[str]) -> Optional[Dict[str, Any]]:
    """Parse space-aligned table by detecting column positions"""
    if len(lines) < 2:
        return None
    
    # Find column positions from first line
    first_line = lines[0]
    
    # Split by 2+ spaces
    parts = re.split(r'\s{2,}', first_line.strip())
    if len(parts) < 2:
        return None
    
    headers = [p.strip() for p in parts if p.strip()]
    
    # Try to parse remaining lines with same column count
    data = []
    for line in lines[1:]:
        # Skip separator lines (----)
        if re.match(r'^[\s\-=]+$', line):
            continue
        
        parts = re.split(r'\s{2,}', line.strip())
        cells = [p.strip() for p in parts if p.strip()]
        
        # Only add if similar column count
        if len(cells) >= len(headers) - 1:  # Allow 1 column difference
            # Pad to match header count
            while len(cells) < len(headers):
                cells.append('')
            data.append(cells[:len(headers)])
    
    if len(data) >= 1:
        return {'headers': headers, 'data': data}
    
    return None


