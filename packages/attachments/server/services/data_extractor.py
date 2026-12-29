"""Data extraction module for LocalScribe attachments service.

Provides 3-stage PDF data extraction pipeline:
1. Camelot lattice extraction for tables with clear gridlines
2. PDFplumber extraction for structured content without clear boundaries  
3. Simple regex extraction for remaining text patterns

All stages output consistent table format for frontend compatibility.
"""

import re
import os
import tempfile
from typing import Dict, List, Optional, Any, Tuple
from concurrent.futures import ThreadPoolExecutor, as_completed
import time
import pdfplumber
import threading
import uuid
from statistics import median


# ----------------------------------------------------------------------------
# Verbose debug logging control
# ----------------------------------------------------------------------------
VERBOSE_DEBUG = os.environ.get('LS_EXTRACTOR_VERBOSE', '0') == '1'


def _debug(msg: str) -> None:
    if not VERBOSE_DEBUG:
        return
    try:
        print(msg)
    except UnicodeEncodeError:
        import sys
        encoding = getattr(sys.stdout, "encoding", None) or "utf-8"
        buffer = getattr(sys.stdout, "buffer", None)
        try:
            if buffer is not None:
                buffer.write((msg + "\n").encode(encoding, errors="replace"))
                buffer.flush()
            else:
                sys.stdout.write((msg + "\n").encode(encoding, errors="replace").decode(encoding, errors="replace"))
        except Exception:
            pass
    except Exception:
        pass


def _get_extractor_fn():
    """Select extractor function based on env flag LS_EXTRACTOR_MODE.

    Modes:
        serial (default) - extract_data_from_pdf
        pooled           - extract_data_from_pdf_parallel_pooled
        batched          - extract_data_from_pdf_parallel
    """
    # Default to pooled for best performance; env can override if needed.
    mode = (os.environ.get('LS_EXTRACTOR_MODE', 'pooled') or 'pooled').lower()
    if mode == 'pooled':
        return extract_data_from_pdf_parallel_pooled
    if mode == 'batched':
        return extract_data_from_pdf_parallel
    return extract_data_from_pdf


def detect_image_based_pages(pdf_path: str, pages: Optional[List[int]] = None) -> Dict[int, bool]:
    """Detect which pages are image-based (scanned) vs text-based.
    
    Returns:
        Dict mapping page numbers to True if image-based, False if text-based
    """
    image_based_pages = {}
    
    try:
        import camelot
        import warnings
        from io import StringIO
        
        with pdfplumber.open(pdf_path) as pdf:
            for page_num, page in enumerate(pdf.pages, start=1):
                if pages and page_num not in pages:
                    continue
                
                # Test if Camelot can process this page by capturing warnings
                try:
                    # Capture warnings to detect image-based pages
                    with warnings.catch_warnings(record=True) as w:
                        warnings.simplefilter("always")
                        
                        # Also capture stderr to catch UserWarning messages
                        import sys
                        from io import StringIO
                        old_stderr = sys.stderr
                        sys.stderr = StringIO()
                        
                        try:
                            camelot.read_pdf(pdf_path, flavor='stream', pages=str(page_num))
                            stderr_output = sys.stderr.getvalue()
                        finally:
                            sys.stderr = old_stderr
                        
                        # Check if any warnings indicate image-based page
                        is_image_based = False
                        
                        # Check captured warnings
                        for warning in w:
                            if "image-based" in str(warning.message).lower():
                                is_image_based = True
                                break
                        
                        # Also check stderr output for the warning message
                        if not is_image_based and "image-based" in stderr_output.lower():
                            is_image_based = True
                        
                        image_based_pages[page_num] = is_image_based
                        
                except Exception as e:
                    # If there's an exception, check the error message
                    error_msg = str(e).lower()
                    if "image-based" in error_msg:
                        image_based_pages[page_num] = True
                    else:
                        image_based_pages[page_num] = False
                        
    except ImportError:
        _debug("[DEBUG] Camelot not available for image detection")
        # Fallback: assume all pages are text-based
        with pdfplumber.open(pdf_path) as pdf:
            for page_num, page in enumerate(pdf.pages, start=1):
                if pages and page_num not in pages:
                    continue
                image_based_pages[page_num] = False
    except Exception as e:
        _debug(f"[DEBUG] Error detecting image-based pages: {e}")
        # Fallback: assume all pages are text-based
        with pdfplumber.open(pdf_path) as pdf:
            for page_num, page in enumerate(pdf.pages, start=1):
                if pages and page_num not in pages:
                    continue
                image_based_pages[page_num] = False
    
    return image_based_pages



def extract_text_from_pdf_with_ocr(pdf_path: str, pages: Optional[List[int]] = None) -> Dict[str, Any]:
    """Extract per-page text using OCR for image-based pages."""
    _debug(f"[DEBUG] ===== OCR TEXT PIPELINE STARTING =====")
    _debug(f"[DEBUG] PDF path: {pdf_path}")
    by_page: Dict[int, str] = {}
    ocr_pages: List[int] = []
    try:
        image_based_pages = detect_image_based_pages(pdf_path, pages)
    except Exception as e:
        _debug(f"[DEBUG] Text OCR page detection failed: {e}")
        image_based_pages = {}

    if pages:
        page_indices = [p - 1 for p in pages if p >= 1]
    else:
        page_indices = [p - 1 for p in sorted(image_based_pages.keys()) if p >= 1]

    if not page_indices:
        try:
            import pypdfium2 as pdfium
            probe_doc = pdfium.PdfDocument(pdf_path)
            page_indices = list(range(len(probe_doc)))
            probe_doc.close()
        except Exception:
            page_indices = []

    try:
        import pypdfium2 as pdfium
        from services.ocr_pipe import run_tesseract
        from PIL import Image
        import io
        doc = pdfium.PdfDocument(pdf_path)
        if not page_indices:
            page_indices = list(range(len(doc)))
        for page_index in page_indices:
            if page_index < 0 or page_index >= len(doc):
                continue
            page = doc[page_index]
            page_num_1based = page_index + 1

            try:
                textpage = page.get_textpage()
                native_text = (textpage.get_text_bounded() or '').strip()
            except Exception:
                native_text = ''

            should_try_ocr = image_based_pages.get(page_num_1based, False) or len(native_text) < 20
            text_content = native_text

            if should_try_ocr:
                try:
                    bitmap = page.render(scale=2.0)
                    img = bitmap.to_pil()
                    ocr_text = run_tesseract(img, '--psm 6').strip()
                    if ocr_text:
                        text_content = ocr_text
                        ocr_pages.append(page_num_1based)
                    elif not native_text:
                        text_content = ''
                except Exception as e:
                    _debug(f"[DEBUG] OCR text failed for page {page_num_1based}: {e}")
                    if not native_text:
                        text_content = ''

            if not text_content:
                text_content = native_text

            by_page[page_num_1based] = text_content.strip()
        doc.close()
    except ImportError:
        _debug("[DEBUG] OCR dependencies missing for text extraction")
    except Exception as e:
        _debug(f"[DEBUG] Text OCR pipeline error: {e}")

    if by_page:
        missing_pages = [page for page, value in by_page.items() if not (value or '').strip()]
        if missing_pages:
            try:
                import pdfplumber
                with pdfplumber.open(pdf_path) as pdf_doc:
                    for page_num in missing_pages:
                        idx = page_num - 1
                        if 0 <= idx < len(pdf_doc.pages):
                            fallback_text = pdf_doc.pages[idx].extract_text() or ''
                            if fallback_text.strip():
                                by_page[page_num] = fallback_text.strip()
            except Exception as e:
                _debug(f"[DEBUG] pdfplumber fallback for missing pages failed: {e}")
    else:
        try:
            import pdfplumber
            with pdfplumber.open(pdf_path) as pdf_doc:
                if pages:
                    fallback_indices = [p - 1 for p in pages if 1 <= p <= len(pdf_doc.pages)]
                else:
                    fallback_indices = list(range(len(pdf_doc.pages)))
                for page_index in fallback_indices:
                    text_content = pdf_doc.pages[page_index].extract_text() or ''
                    by_page[page_index + 1] = text_content.strip()
        except Exception as e:
            _debug(f"[DEBUG] pdfplumber fallback failed: {e}")

    char_count = sum(len(text or '') for text in by_page.values())
    return {
        'byPage': by_page,
        'charCount': char_count,
        'ocr': bool(ocr_pages),
        'ocrEngine': 'tesseract' if ocr_pages else None,
        'ocrTried': bool(ocr_pages),
        'ocrPages': sorted(ocr_pages),
        'pagesProcessed': len(by_page)
    }
def _tables_from_tsv_image(img, page_num: int) -> List[Dict[str, Any]]:
    """Extract table data from OCR'd image using Tesseract TSV output for proper table structure."""
    try:
        from services.ocr_pipe import run_tesseract
        import re
        
        # Use Tesseract to get structured table data
        tsv_output = run_tesseract(img, '--psm 6')
        
        _debug(f"[DEBUG] Tesseract TSV output length: {len(tsv_output)} characters")
        
        tables = []
        
        # Parse TSV output to extract table structure
        if tsv_output.strip():
            lines = tsv_output.strip().split('\n')
            _debug(f"[DEBUG] Found {len(lines)} lines in TSV output")
            _debug(f"[DEBUG] First 5 line lengths: {[len(line) for line in lines[:5]]}")
            
            # Group lines that look like table rows with improved filtering
            table_rows = []
            header_rows = []
            data_rows = []
            
            for line in lines:
                line = line.strip()
                if not line or line.startswith('#'):
                    continue
                
                # Clean up common OCR artifacts
                line = re.sub(r'\s+', ' ', line)  # Normalize whitespace
                # Fix common OCR character substitutions
                line = line.replace('Ss', 'S').replace('w', 'W')  # Strength/Weakness
                line = line.replace('~', '-')  # Negative signs
                line = line.replace('|', 'I')  # Pipe to I
                line = line.replace('_', '-')  # Underscore to dash
                
                # Try different splitting methods with improved logic
                cells = []
                
                # Method 1: Split by tabs (most reliable)
                if '\t' in line:
                    cells = [cell.strip() for cell in line.split('\t') if cell.strip()]
                # Method 2: Split by multiple spaces (2 or more)
                elif '  ' in line:
                    # Use regex to split on 2+ spaces
                    cells = [cell.strip() for cell in re.split(r'\s{2,}', line) if cell.strip()]
                # Method 3: Smart space splitting for table data
                else:
                    parts = line.split()
                    # Check if line has multiple numbers (likely table data)
                    numbers = sum(1 for part in parts if any(c.isdigit() for c in part))
                    if len(parts) >= 3 and numbers >= 2:  # At least 3 parts and 2 numbers
                        cells = parts
                
                if len(cells) >= 2:  # At least 2 columns to be considered a table row
                    # Filter out metadata rows (page numbers, dates, etc.)
                    row_text = ' '.join(cells).lower()
                    is_metadata = any(pattern in row_text for pattern in [
                        'page', 'report', 'analysis', 'summary', 'continued',
                        '°', 'a'  # Common OCR artifacts
                    ]) and len(cells) <= 3  # Short metadata rows
                    
                    # Additional check for very short rows that are likely metadata
                    if len(cells) <= 2 and not any(c.isdigit() for c in row_text):
                        is_metadata = True
                    
                    if is_metadata:
                        _debug(f"[DEBUG] Skipped metadata row: {cells}")
                        continue
                    
                    # Classify as header or data row based on common table header keywords
                    is_header = any(keyword in row_text for keyword in [
                        'subtest', 'comparison', 'score', 'difference', 'critical', 'value', 
                        'strength', 'weakness', 'base', 'rate', 'index', 'composite',
                        'sum', 'percentile', 'confidence', 'interval', 'qualitative', 'sem',
                        'column', 'header', 'title', 'name', 'type', 'category', 'group'
                    ])
                    
                    if is_header:
                        header_rows.append(cells)
                    else:
                        data_rows.append(cells)
                    
                    _debug(f"[DEBUG] Added {'header' if is_header else 'data'} row: {cells}")
            
            # Separate tables by detecting different table types
            if not data_rows:
                all_rows = header_rows
            else:
                all_rows = data_rows
                if header_rows:
                    # Use the most recent header if we have both
                    all_rows = header_rows[-1:] + data_rows
            
            _debug(f"[DEBUG] Found {len(header_rows)} header rows and {len(data_rows)} data rows")
            
            if len(all_rows) >= 2:  # Need at least 2 rows total
                # Try to separate different table types based on content patterns
                table_groups = []
                current_group = []
                
                for i, row in enumerate(all_rows):
                    row_text = ' '.join(row).lower()
                    
                    # Check if this looks like a new table section
                    is_new_table = any(keyword in row_text for keyword in [
                        'subtest', 'comparison', 'index', 'score', 'difference', 'table',
                        'summary', 'analysis', 'results', 'data'
                    ]) and len(current_group) > 0
                    
                    if is_new_table and current_group:
                        # Start a new table group
                        table_groups.append(current_group)
                        current_group = [row]
                    else:
                        current_group.append(row)
                
                # Add the last group
                if current_group:
                    table_groups.append(current_group)
                
                _debug(f"[DEBUG] Separated into {len(table_groups)} table groups")
                
                # Process each table group
                for group_idx, group_rows in enumerate(table_groups):
                    if len(group_rows) < 2:  # Skip groups that are too small
                        continue
                    
                    # Normalize column counts - find the most common column count
                    col_counts = [len(row) for row in group_rows]
                    from collections import Counter
                    most_common_cols = Counter(col_counts).most_common(1)[0][0]
                    _debug(f"[DEBUG] Table {group_idx + 1}: Normalizing to {most_common_cols} columns")
                    
                    # Pad or truncate rows to match the most common column count
                    normalized_rows = []
                    for row in group_rows:
                        if len(row) < most_common_cols:
                            # Pad with empty strings
                            normalized_row = row + [''] * (most_common_cols - len(row))
                        elif len(row) > most_common_cols:
                            # Truncate to most common column count
                            normalized_row = row[:most_common_cols]
                        else:
                            normalized_row = row
                        normalized_rows.append(normalized_row)
                    
                    # Create table following existing pipeline format
                    table_title = f'OCR Table {group_idx + 1} - Page {page_num}' if len(table_groups) > 1 else f'OCR Table - Page {page_num}'
                    table = {
                        'title': table_title,
                        'data_name': table_title,
                        'data': normalized_rows,
                        'headers': {},  # No headers for cleaner display
                        'page': page_num,
                        'confidence': 0.8,  # OCR confidence
                        'orientation': 'horizontal',
                        'extraction_method': 'tesseract_tsv_ocr',
                        'ocr_processed': True
                    }
                    tables.append(table)
                    _debug(f"[DEBUG] TSV extracted table {group_idx + 1} with {len(normalized_rows)} rows from page {page_num}")
        
        return tables
        
    except Exception as e:
        _debug(f"[DEBUG] TSV table extraction failed for page {page_num}: {e}")
        return []


def extract_tables_from_pdf_with_ocr(pdf_path: str, pages: Optional[List[int]] = None) -> List[Dict[str, Any]]:
    """Extract table data from scanned pages using OCR - ONLY PROCESS REQUESTED PAGES."""
    _debug(f"[DEBUG] ===== OCR TABLE EXTRACTION STARTING =====")
    _debug(f"[DEBUG] PDF path: {pdf_path}, pages: {pages}")
    
    try:
        import pypdfium2 as pdfium
        from services.ocr_pipe import run_tesseract
        from PIL import Image
        import io
    except ImportError:
        _debug("[DEBUG] OCR dependencies missing, falling back to normal table pipeline")
        return extract_data_from_pdf(pdf_path, pages)

    try:
        doc = pdfium.PdfDocument(pdf_path)
    except Exception as e:
        _debug(f"[DEBUG] Unable to open PDF for OCR: {e}")
        return []

    # ONLY process the specific requested pages
    if pages:
        page_indices = [p - 1 for p in pages if 1 <= p <= len(doc)]
        _debug(f"[DEBUG] OCR: Processing ONLY requested pages: {pages}, indices: {page_indices}")
    else:
        _debug(f"[DEBUG] OCR: No pages specified, returning empty result")
        doc.close()
        return []

    if not page_indices:
        doc.close()
        return []

    all_tables: List[Dict[str, Any]] = []

    _debug(f"[DEBUG] Processing {len(page_indices)} pages with Tesseract OCR...")

    for page_index in page_indices:
        if page_index < 0 or page_index >= len(doc):
            continue
        page = doc[page_index]
        page_num_1based = page_index + 1

        _debug(f"[DEBUG] Processing page {page_num_1based} (index {page_index})")
        
        try:
            # Convert page to image via pypdfium2
            bitmap = page.render(scale=2.0)
            img = bitmap.to_pil()
            
            # Extract table data using Tesseract
            tsv_tables = _tables_from_tsv_image(img, page_num_1based)
            if tsv_tables:
                _debug(f"[DEBUG] Found {len(tsv_tables)} table(s) on page {page_num_1based}")
                for table in tsv_tables:
                    table['extraction_method'] = 'tesseract_tsv_ocr'
                    table['ocr_processed'] = True
                all_tables.extend(tsv_tables)
            else:
                _debug(f"[DEBUG] No tables found on page {page_num_1based}")
                
        except Exception as e:
            _debug(f"[DEBUG] OCR failed for page {page_num_1based}: {e}")

    doc.close()

    _debug(f"[DEBUG] ===== OCR TABLE EXTRACTION COMPLETE ===== (tables={len(all_tables)})")
    return all_tables


def extract_data_from_pdf(pdf_path: str, pages: Optional[List[int]] = None) -> List[Dict[str, Any]]:
    """3-Stage PDF Data Extraction Pipeline: Camelot → PDFplumber → Regex"""
    _debug(f"[DEBUG] ===== 3-STAGE PIPELINE STARTING =====")
    _debug(f"[DEBUG] PDF path: {pdf_path}")
    all_tables = []
    
    try:
        with pdfplumber.open(pdf_path) as pdf:
            _debug(f"[DEBUG] PDF opened successfully, {len(pdf.pages)} pages")
            for page_num, page in enumerate(pdf.pages, start=1):
                if pages and page_num not in pages:
                    continue
                
                _debug(f"[DEBUG] Processing page {page_num}")
                page_tables = _extract_page_data_pipeline(pdf_path, page, page_num)
                _debug(f"[DEBUG] Page {page_num} returned {len(page_tables)} tables")
                all_tables.extend(page_tables)
                
    except Exception as e:
        _debug(f"[DEBUG] PDF processing failed: {e}")
        import traceback
        traceback.print_exc()
    
    _debug(f"[DEBUG] ===== 3-STAGE PIPELINE COMPLETE =====")
    _debug(f"[DEBUG] Total tables extracted: {len(all_tables)}")
    return all_tables


def _extract_single_page_all_stages(pdf_path: str, page_num: int) -> List[Dict[str, Any]]:
    """Extract tables for a single page using the existing 3-stage pipeline.

    This function opens the PDF internally to be safe for threaded execution.
    """
    try:
        with pdfplumber.open(pdf_path) as pdf:
            if page_num < 1 or page_num > len(pdf.pages):
                return []
            page = pdf.pages[page_num - 1]
            return _extract_page_data_pipeline(pdf_path, page, page_num)
    except Exception as e:
        _debug(f"[DEBUG] Parallel single-page extraction failed on page {page_num}: {e}")
        return []


def extract_data_from_pdf_parallel(
    pdf_path: str,
    pages: Optional[List[int]] = None,
    batch_size: int = 5,
    max_workers: int = 5,
) -> List[Dict[str, Any]]:
    """Deprecated batched variant. Delegates to pooled executor to avoid overhead."""
    _debug("[DEBUG] extract_data_from_pdf_parallel delegated to pooled variant")
    # Respect max_workers loosely by passing through
    return extract_data_from_pdf_parallel_pooled(pdf_path, pages, max_workers=max_workers)


def extract_data_from_pdf_parallel_pooled(
    pdf_path: str,
    pages: Optional[List[int]] = None,
    max_workers: Optional[int] = None,
) -> List[Dict[str, Any]]:
    """SEQUENTIAL pipeline - no parallel processing to avoid file handle issues.
    
    Camelot creates temp files and leaks file handles on Windows when run in parallel.
    Sequential processing is slower but reliable.
    """
    _debug(f"[DEBUG] ===== SEQUENTIAL PIPELINE STARTING (Camelot file handle fix) =====")
    _debug(f"[DEBUG] PDF path: {pdf_path}")
    started_ts = time.time()

    try:
        with pdfplumber.open(pdf_path) as pdf:
            total_pages = len(pdf.pages)
    except Exception as e:
        _debug(f"[DEBUG] Failed to open PDF for page counting: {e}")
        return []

    if pages:
        page_list = [int(p) for p in pages if 1 <= int(p) <= total_pages]
    else:
        page_list = list(range(1, total_pages + 1))

    if not page_list:
        return []

    _debug(f"[DEBUG] Processing {len(page_list)} pages sequentially")

    all_tables: List[Dict[str, Any]] = []
    
    # Process pages SEQUENTIALLY to avoid Camelot file handle conflicts
    for page_num in page_list:
        try:
            page_tables = _extract_single_page_all_stages(pdf_path, page_num) or []
            all_tables.extend(page_tables)
            _debug(f"[DEBUG] Page {page_num} returned {len(page_tables)} tables")
        except Exception as e:
            _debug(f"[DEBUG] Exception on page {page_num}: {e}")

    total_s = time.time() - started_ts
    _debug(f"[DEBUG] ===== SEQUENTIAL PIPELINE COMPLETE ===== in {total_s:.4f}s")
    _debug(f"[DEBUG] Total tables extracted: {len(all_tables)}")
    return all_tables


def extract_data_and_text_regions(pdf_path: str, pages: Optional[List[int]] = None) -> Tuple[List[Dict[str, Any]], Dict[int, List[Dict[str, Any]]]]:
    """Extract structured data and return captured text regions for filtering.
    
    Returns:
        - List of extracted tables
        - Dict mapping page numbers to lists of captured text regions
    """
    _debug(f"[DEBUG] ===== 3-STAGE PIPELINE WITH TEXT REGIONS STARTING =====")
    _debug(f"[DEBUG] PDF path: {pdf_path}")
    all_tables = []
    captured_regions_by_page = {}
    
    try:
        with pdfplumber.open(pdf_path) as pdf:
            _debug(f"[DEBUG] PDF opened successfully, {len(pdf.pages)} pages")
            for page_num, page in enumerate(pdf.pages, start=1):
                if pages and page_num not in pages:
                    continue
                
                _debug(f"[DEBUG] Processing page {page_num}")
                page_tables, page_regions = _extract_page_data_pipeline_with_regions(pdf_path, page, page_num)
                _debug(f"[DEBUG] Page {page_num} returned {len(page_tables)} tables and {len(page_regions)} regions")
                all_tables.extend(page_tables)
                captured_regions_by_page[page_num] = page_regions
                
    except Exception as e:
        _debug(f"[DEBUG] PDF processing failed: {e}")
        import traceback
        traceback.print_exc()
    
    _debug(f"[DEBUG] ===== 3-STAGE PIPELINE WITH TEXT REGIONS COMPLETE =====")
    _debug(f"[DEBUG] Total tables extracted: {len(all_tables)}")
    _debug(f"[DEBUG] Total pages with regions: {len(captured_regions_by_page)}")
    return all_tables, captured_regions_by_page


def _extract_page_data_pipeline(pdf_path: str, page, page_num: int) -> List[Dict[str, Any]]:
    """3-stage extraction pipeline for a single page."""
    page_tables = []
    captured_areas = []  # Track bounding boxes of captured content

    # Lightweight page stats to decide routing (no instrument-specific keywords)
    page_text = page.extract_text() or ''
    lines = [line.strip() for line in page_text.splitlines() if line.strip()]
    num_tokens = sum(len(re.findall(r"\d", ln)) for ln in lines[:50])
    total_tokens = sum(len(ln) for ln in lines[:50]) or 1
    numeric_density = num_tokens / total_tokens
    multi_space_lines = sum(1 for ln in lines[:50] if re.search(r"\s{2,}|\t", ln))
    has_text = bool(lines)
    
    _debug(f"[DEBUG] Page {page_num} stats: has_text={has_text}, lines={len(lines)}, numeric_density={numeric_density:.3f}, multi_space_lines={multi_space_lines}")
    _debug(f"[DEBUG] Page {page_num} text preview: {page_text[:200]}...")
    
    # ============================================================================
    # STAGE 1: CAMELOT LATTICE - Extract tables with clear gridlines/boundaries
    # ============================================================================
    # Run Camelot on all pages with text - lattice then stream
    if has_text:
        _debug(f"[DEBUG] Stage 1: Camelot extraction for page {page_num}")
        camelot_tables = _stage1_camelot_extraction(pdf_path, page_num, captured_areas)
        page_tables.extend(camelot_tables)
        _debug(f"[DEBUG] After Stage 1: {len(captured_areas)} areas captured, {len(camelot_tables)} tables found")
        for i, table in enumerate(camelot_tables):
            _debug(f"[DEBUG] Stage 1 table {i}: {table.get('title', 'No title')} with {len(table.get('data', []))} rows")
    else:
        _debug(f"[DEBUG] Stage 1: Skipping Camelot for page {page_num} (no text)")
    
    # ============================================================================
    # STAGE 2: PDFPLUMBER - Extract structured content not captured by Camelot
    # ============================================================================
    _debug(f"[DEBUG] Stage 2: PDFplumber extraction for page {page_num}")
    pdfplumber_tables = _stage2_pdfplumber_extraction(page, page_num, captured_areas)
    page_tables.extend(pdfplumber_tables)
    _debug(f"[DEBUG] After Stage 2: {len(captured_areas)} areas captured, {len(pdfplumber_tables)} tables found")
    
    # ============================================================================
    # STAGE 3: CUSTOM REGEX - Extract remaining structured text patterns
    # ============================================================================
    _debug(f"[DEBUG] Stage 3: Regex extraction for page {page_num}")
    regex_tables = _stage3_regex_extraction(page, page_num, captured_areas)
    page_tables.extend(regex_tables)
    _debug(f"[DEBUG] After Stage 3: {len(captured_areas)} areas captured, {len(regex_tables)} tables found")
    
    return page_tables


def _extract_page_data_pipeline_with_regions(pdf_path: str, page, page_num: int) -> Tuple[List[Dict[str, Any]], List[Dict[str, Any]]]:
    """3-stage extraction pipeline for a single page, returning both tables and captured regions."""
    page_tables = []
    captured_areas = []  # Track bounding boxes of captured content
    
    # ============================================================================
    # STAGE 1: CAMELOT LATTICE - Extract tables with clear gridlines/boundaries
    # ============================================================================
    _debug(f"[DEBUG] Stage 1: Camelot lattice extraction for page {page_num}")
    camelot_tables = _stage1_camelot_extraction(pdf_path, page_num, captured_areas)
    page_tables.extend(camelot_tables)
    _debug(f"[DEBUG] After Stage 1: {len(captured_areas)} areas captured, {len(camelot_tables)} tables found")
    
    # ============================================================================
    # STAGE 2: PDFPLUMBER - Extract structured content not captured by Camelot
    # ============================================================================
    _debug(f"[DEBUG] Stage 2: PDFplumber extraction for page {page_num}")
    pdfplumber_tables = _stage2_pdfplumber_extraction(page, page_num, captured_areas)
    page_tables.extend(pdfplumber_tables)
    _debug(f"[DEBUG] After Stage 2: {len(captured_areas)} areas captured, {len(pdfplumber_tables)} tables found")
    
    # ============================================================================
    # STAGE 3: CUSTOM REGEX - Extract remaining structured text patterns
    # ============================================================================
    _debug(f"[DEBUG] Stage 3: Regex extraction for page {page_num}")
    regex_tables = _stage3_regex_extraction(page, page_num, captured_areas)
    page_tables.extend(regex_tables)
    _debug(f"[DEBUG] After Stage 3: {len(captured_areas)} areas captured, {len(regex_tables)} tables found")
    
    return page_tables, captured_areas



def _stage1_camelot_extraction(pdf_path: str, page_num: int, captured_areas: List) -> List[Dict[str, Any]]:
    """Stage 1: Camelot lattice + stream table extraction with bounding boxes."""
    tables = []

    try:
        import camelot
        _debug(f"[DEBUG] Camelot extracting from {pdf_path}, page {page_num}")

        def _split_collapsed_row(cell_text: str) -> Optional[List[str]]:
            """Split a one-cell row that actually contains multiple columns.

            Example:
            "Inhibit 58 Within Normal Limits" -> ["Inhibit", "58", "Within Normal Limits"]
            """
            text = re.sub(r"\s+", " ", str(cell_text or "").strip())
            if not text:
                return None

            # Common header collapse seen in score tables.
            lower = text.lower()
            if (
                "scale" in lower
                and ("t-score" in lower or "t score" in lower or "raw score" in lower or "scaled score" in lower)
                and ("range" in lower or "classification" in lower)
            ):
                if "clinical range" in lower:
                    return ["Scale", "T-Score", "Clinical Range"]
                if "classification" in lower:
                    return ["Scale", "Score", "Classification"]
                return ["Scale", "Score", "Range"]

            tokens = text.split(" ")
            if len(tokens) < 3:
                return None

            # Find first numeric-like token and split around it.
            # Accept "58", "58.5", "58th", "58%", "-2.0"
            num_idx = -1
            for i, tok in enumerate(tokens):
                if re.fullmatch(r"[-+]?\d+(?:\.\d+)?(?:st|nd|rd|th|%)?", tok, flags=re.IGNORECASE):
                    num_idx = i
                    break
            if num_idx <= 0 or num_idx >= len(tokens) - 1:
                return None

            left = " ".join(tokens[:num_idx]).strip()
            mid = tokens[num_idx].strip()
            right = " ".join(tokens[num_idx + 1:]).strip()
            if not left or not mid or not right:
                return None
            return [left, mid, right]

        def _recover_collapsed_columns(row_matrix: List[List[str]]) -> List[List[str]]:
            """Recover columns when table extraction collapsed row content into one cell."""
            rows = [list(r) for r in (row_matrix or [])]
            if len(rows) < 2:
                return rows

            single_col_rows = [r for r in rows if len(r) == 1 and str(r[0] or "").strip()]
            if len(single_col_rows) < 2:
                return rows

            split_success = 0
            transformed: List[List[str]] = []
            for row in rows:
                if len(row) != 1:
                    transformed.append([str(c).strip() if c is not None else "" for c in row])
                    continue
                split_row = _split_collapsed_row(str(row[0] or ""))
                if split_row:
                    transformed.append(split_row)
                    split_success += 1
                else:
                    transformed.append([str(row[0]).strip()])

            # Only apply when we actually recovered a meaningful portion
            # of one-cell rows (avoid damaging true single-column tables).
            if split_success < 2 or split_success < int(0.4 * len(single_col_rows)):
                return rows

            target_cols = max((len(r) for r in transformed), default=1)
            if target_cols <= 1:
                return rows

            normalized: List[List[str]] = []
            for row in transformed:
                if len(row) < target_cols:
                    normalized.append(row + [""] * (target_cols - len(row)))
                elif len(row) > target_cols:
                    normalized.append(row[:target_cols])
                else:
                    normalized.append(row)
            _debug(
                f"[DEBUG] Recovered collapsed columns on page {page_num}: "
                f"rows={len(rows)} recovered_rows={split_success} target_cols={target_cols}"
            )
            return normalized

        def _is_numeric_table(row_matrix: List[List[str]]) -> bool:
            """Keep only if the table plausibly contains numeric data.
            Heuristics:
            - At least 3 non-empty rows
            - At least 40% of rows contain a numeric token
            - At least one column has numeric tokens in >= 2 rows
            """
            rows = [r for r in (row_matrix or []) if any((str(c or '').strip() for c in r))]
            if len(rows) < 3:
                return False
            max_cols = max((len(r) for r in rows), default=0)
            # One-column numeric series (e.g., chart axes) are usually not useful tables.
            if max_cols < 2:
                return False
            import re as _re

            # Reject paragraph-like extractions that Camelot occasionally emits as 2-column "tables".
            sentence_like_rows = 0
            non_empty_cells = 0
            numeric_cells = 0
            for r in rows:
                row_sentence_like = False
                for c in r:
                    txt = str(c or '').strip()
                    if not txt:
                        continue
                    non_empty_cells += 1
                    if _re.search(r"\d", txt):
                        numeric_cells += 1
                    if len(txt.split()) >= 8:
                        row_sentence_like = True
                if row_sentence_like:
                    sentence_like_rows += 1
            if len(rows) >= 8 and (sentence_like_rows / len(rows)) >= 0.45:
                return False

            def has_num(seq: List[str]) -> bool:
                return any(_re.search(r"\d", str(x or '')) for x in seq)
            numeric_rows = sum(1 for r in rows if has_num(r))
            if numeric_rows < max(1, int(0.4 * len(rows))):
                return False
            numeric_ratio = (numeric_cells / non_empty_cells) if non_empty_cells else 0.0
            if numeric_ratio < 0.12 and numeric_rows < int(0.55 * len(rows)):
                return False
            # Column-wise check
            for ci in range(max_cols):
                col_vals = [str(r[ci]) for r in rows if ci < len(r)]
                if sum(1 for v in col_vals if _re.search(r"\d", v)) >= 2:
                    return True
            return False

        # STAGE 1: Try lattice method first (for clear gridlines)
        lattice_success = False
        try:
            lattice_tables = camelot.read_pdf(pdf_path, flavor='lattice', pages=str(page_num))
            _debug(f"[DEBUG] Camelot lattice found {len(lattice_tables)} potential tables")
            
            # CRITICAL: Process tables immediately and release Camelot's file handles
            # Camelot creates temp files and doesn't always clean them up properly on Windows

            for i, table in enumerate(lattice_tables):
                accuracy = float(getattr(table, 'accuracy', 0) or 0)
                if table.df.empty or accuracy <= 0.8:
                    continue

                # Convert DataFrame to our standard format
                data_rows = table.df.values.tolist()

                # Clean up data - remove empty rows/columns
                clean_data = []
                for row in data_rows:
                    clean_row = [str(cell).strip() if cell is not None else '' for cell in row]
                    if any(clean_row):  # Only keep rows with some content
                        clean_data.append(clean_row)
                clean_data = _recover_collapsed_columns(clean_data)

                if not clean_data or not _is_numeric_table(clean_data):
                    _debug(f"[DEBUG] Camelot lattice table {i} skipped as non-numeric or empty (acc={accuracy:.2f})")
                    continue

                lattice_success = True
                # Get bounding box from Camelot table
                bbox = getattr(table, '_bbox', None)
                captured_areas.append({
                    'bbox': bbox,
                    'source': 'camelot_lattice',
                    'page': page_num,
                    'table_index': i,
                    'confidence': accuracy
                })

                tables.append({
                    'title': f'Camelot Lattice {i+1} - Page {page_num}',
                    'data_name': f'Camelot Lattice {i+1} - Page {page_num}',
                    'data': clean_data,
                    'headers': {},  # No headers for cleaner display
                    'page': page_num,
                    'confidence': accuracy,
                    'orientation': 'horizontal',
                    'extraction_method': 'camelot_lattice'
                })
                _debug(f"[DEBUG] Camelot lattice found table with {len(clean_data)} rows (accuracy: {accuracy:.2f})")
        except Exception as e:
            _debug(f"[DEBUG] Camelot lattice failed: {e}")

        # STAGE 2: Only try stream method if lattice failed or found no high-confidence tables with usable content
        if not lattice_success:
            try:
                stream_tables = camelot.read_pdf(pdf_path, flavor='stream', pages=str(page_num))
                _debug(f"[DEBUG] Camelot stream found {len(stream_tables)} potential tables")

                for i, table in enumerate(stream_tables):
                    accuracy = float(getattr(table, 'accuracy', 0) or 0)
                    if table.df.empty or accuracy <= 0.5:  # Lower threshold for stream
                        continue

                    # Convert DataFrame to our standard format
                    data_rows = table.df.values.tolist()

                    # Clean up data - remove empty rows/columns
                    clean_data = []
                    for row in data_rows:
                        clean_row = [str(cell).strip() if cell is not None else '' for cell in row]
                        if any(clean_row):  # Only keep rows with some content
                            clean_data.append(clean_row)
                    clean_data = _recover_collapsed_columns(clean_data)

                    if not clean_data or not _is_numeric_table(clean_data):
                        _debug(f"[DEBUG] Camelot stream table {i} filtered out as non-numeric/paragraphed content (acc={accuracy:.2f})")
                        continue

                    # Get bounding box from Camelot table
                    bbox = getattr(table, '_bbox', None)
                    captured_areas.append({
                        'bbox': bbox,
                        'source': 'camelot_stream',
                        'page': page_num,
                        'table_index': i,
                        'confidence': accuracy
                    })

                    tables.append({
                        'title': f'Camelot Stream {i+1} - Page {page_num}',
                        'data_name': f'Camelot Stream {i+1} - Page {page_num}',
                        'data': clean_data,
                        'headers': {},  # No headers for cleaner display
                        'page': page_num,
                        'confidence': accuracy,
                        'orientation': 'horizontal',
                        'extraction_method': 'camelot_stream'
                    })
                    _debug(f"[DEBUG] Camelot stream found table with {len(clean_data)} rows (accuracy: {accuracy:.2f})")
            except Exception as e:
                _debug(f"[DEBUG] Camelot stream failed: {e}")
        else:
            _debug(f"[DEBUG] Camelot stream skipped - Lattice found high-confidence tables")

    except ImportError:
        _debug("[DEBUG] Camelot not available")

    return tables


def _stage2_pdfplumber_extraction(page, page_num: int, captured_areas: List) -> List[Dict[str, Any]]:
    """Stage 2: PDFplumber table extraction on uncaptured areas."""
    tables = []
    
    # Skip PDFplumber if Camelot (lattice or stream) already found high-confidence tables on this page
    camelot_tables = [area for area in captured_areas if area['source'] in ['camelot_lattice', 'camelot_stream'] and area['page'] == page_num]
    high_confidence_camelot = any(area.get('confidence', 0) > 0.8 for area in camelot_tables)
    
    if high_confidence_camelot:
        _debug(f"[DEBUG] PDFplumber skipping page {page_num} - Camelot found high-confidence tables")
        return tables
    
    try:
        def _split_collapsed_row(cell_text: str) -> Optional[List[str]]:
            text = re.sub(r"\s+", " ", str(cell_text or "").strip())
            if not text:
                return None
            lower = text.lower()
            if (
                "scale" in lower
                and ("t-score" in lower or "t score" in lower or "raw score" in lower or "scaled score" in lower)
                and ("range" in lower or "classification" in lower)
            ):
                if "clinical range" in lower:
                    return ["Scale", "T-Score", "Clinical Range"]
                if "classification" in lower:
                    return ["Scale", "Score", "Classification"]
                return ["Scale", "Score", "Range"]
            tokens = text.split(" ")
            if len(tokens) < 3:
                return None
            num_idx = -1
            for i, tok in enumerate(tokens):
                if re.fullmatch(r"[-+]?\d+(?:\.\d+)?(?:st|nd|rd|th|%)?", tok, flags=re.IGNORECASE):
                    num_idx = i
                    break
            if num_idx <= 0 or num_idx >= len(tokens) - 1:
                return None
            left = " ".join(tokens[:num_idx]).strip()
            mid = tokens[num_idx].strip()
            right = " ".join(tokens[num_idx + 1:]).strip()
            if not left or not right:
                return None
            return [left, mid, right]

        def _recover_collapsed_columns(rows_in: List[List[str]]) -> List[List[str]]:
            rows = [list(r) for r in (rows_in or [])]
            if len(rows) < 2:
                return rows
            single_col_rows = [r for r in rows if len(r) == 1 and str(r[0] or "").strip()]
            if len(single_col_rows) < 2:
                return rows
            split_success = 0
            transformed: List[List[str]] = []
            for row in rows:
                if len(row) != 1:
                    transformed.append([str(c).strip() if c is not None else "" for c in row])
                    continue
                split_row = _split_collapsed_row(str(row[0] or ""))
                if split_row:
                    transformed.append(split_row)
                    split_success += 1
                else:
                    transformed.append([str(row[0]).strip()])
            if split_success < 2 or split_success < int(0.4 * len(single_col_rows)):
                return rows
            target_cols = max((len(r) for r in transformed), default=1)
            if target_cols <= 1:
                return rows
            normalized: List[List[str]] = []
            for row in transformed:
                if len(row) < target_cols:
                    normalized.append(row + [""] * (target_cols - len(row)))
                elif len(row) > target_cols:
                    normalized.append(row[:target_cols])
                else:
                    normalized.append(row)
            _debug(
                f"[DEBUG] PDFplumber recovered collapsed columns on page {page_num}: "
                f"rows={len(rows)} recovered_rows={split_success} target_cols={target_cols}"
            )
            return normalized

        # Extract tables using PDFplumber
        pdfplumber_tables = page.extract_tables()
        
        for i, table in enumerate(pdfplumber_tables):
            if table and len(table) > 1:  # Must have header + data rows
                # Clean up the table data
                clean_data = []
                for row in table:
                    clean_row = [str(cell).strip() if cell is not None else '' for cell in row]
                    if any(clean_row):  # Only keep rows with some content
                        clean_data.append(clean_row)
                clean_data = _recover_collapsed_columns(clean_data)
                
                # Numeric-content heuristic similar to Camelot stage
                def _is_numeric_table(rows_: List[List[str]]) -> bool:
                    rows = [r for r in (rows_ or []) if any((str(c or '').strip() for c in r))]
                    if len(rows) < 3:
                        return False
                    max_cols = max((len(r) for r in rows), default=0)
                    if max_cols < 2:
                        return False
                    import re as _re

                    sentence_like_rows = 0
                    non_empty_cells = 0
                    numeric_cells = 0
                    for r in rows:
                        row_sentence_like = False
                        for c in r:
                            txt = str(c or '').strip()
                            if not txt:
                                continue
                            non_empty_cells += 1
                            if _re.search(r"\d", txt):
                                numeric_cells += 1
                            if len(txt.split()) >= 8:
                                row_sentence_like = True
                        if row_sentence_like:
                            sentence_like_rows += 1
                    if len(rows) >= 8 and (sentence_like_rows / len(rows)) >= 0.45:
                        return False

                    def has_num(seq: List[str]) -> bool:
                        return any(_re.search(r"\d", str(x or '')) for x in seq)
                    numeric_rows = sum(1 for r in rows if has_num(r))
                    if numeric_rows < max(1, int(0.4 * len(rows))):
                        return False
                    numeric_ratio = (numeric_cells / non_empty_cells) if non_empty_cells else 0.0
                    if numeric_ratio < 0.12 and numeric_rows < int(0.55 * len(rows)):
                        return False
                    for ci in range(max_cols):
                        col_vals = [str(r[ci]) for r in rows if ci < len(r)]
                        if sum(1 for v in col_vals if _re.search(r"\d", v)) >= 2:
                            return True
                    return False

                if clean_data and _is_numeric_table(clean_data):
                    # Use first row as headers if it looks like headers
                    headers = clean_data[0] if clean_data else []
                    data_rows = clean_data[1:] if len(clean_data) > 1 else []
                    
                    # Mark this area as captured
                    captured_areas.append({
                        'source': 'pdfplumber',
                        'page': page_num,
                        'table_index': i
                    })
                    
                    tables.append({
                        'title': f'PDFplumber Table {i+1} - Page {page_num}',
                        'data_name': f'PDFplumber Table {i+1} - Page {page_num}',
                        'data': data_rows,
                        'headers': {},  # No headers for cleaner display
                        'page': page_num,
                        'confidence': 0.7,
                        'orientation': 'horizontal',
                        'extraction_method': 'pdfplumber'
                    })
                    _debug(f"[DEBUG] PDFplumber found numeric table with {len(data_rows)} rows")
                else:
                    _debug(f"[DEBUG] PDFplumber table {i} filtered out as non-numeric/paragraphed content")
                
    except Exception as e:
        _debug(f"[DEBUG] PDFplumber extraction failed: {e}")
    
    return tables


def _stage3_regex_extraction(page, page_num: int, captured_areas: List) -> List[Dict[str, Any]]:
    """Stage 3: Simple regex-based extraction for remaining structured text."""
    
    # Skip regex if previous stages already found high-confidence tables on this page
    high_confidence_found = any(
        area['page'] == page_num and area.get('confidence', 0) > 0.7 
        for area in captured_areas
    )
    if high_confidence_found:
        _debug(f"[DEBUG] Regex skipping page {page_num} - Previous stages found high-confidence tables")
        return []
    
    page_text = page.extract_text() or ''
    if not page_text.strip():
        return []
    
    lines = [line.strip() for line in page_text.splitlines() if line.strip()]
    if len(lines) < 2:
        return []

    # Heuristics: only treat as table-like if there is clear structure.
    # Avoid generating tables for mostly narrative paragraphs (e.g., 4.pdf).
    total_lines = len(lines)
    avg_len = sum(len(l) for l in lines) / max(1, total_lines)
    numeric_lines = sum(1 for l in lines if re.search(r'\d', l))
    columnish_lines = 0
    for l in lines:
        parts = re.split(r'\s{2,}|\t', l)
        if len([p for p in parts if p.strip()]) >= 3:
            columnish_lines += 1

    numeric_ratio = numeric_lines / max(1, total_lines)
    columnish_ratio = columnish_lines / max(1, total_lines)

    # Strong skip conditions for paragraphs
    # - very long average line length with low numeric/column signals
    # - very low presence of column-like lines
    if (avg_len > 80 and numeric_ratio < 0.15 and columnish_ratio < 0.10) or columnish_ratio < 0.06:
        _debug(f"[DEBUG] Regex skipping page {page_num} - paragraph-like text (avg_len={avg_len:.1f}, num_ratio={numeric_ratio:.2f}, col_ratio={columnish_ratio:.2f})")
        return []

    # Collect candidate rows using stronger criteria and column consistency
    candidate_rows: List[List[str]] = []
    for line in lines[:80]:  # Scan more lines but keep bounded
        # Prefer splitting on multi-space/tab columns
        parts = [p.strip() for p in re.split(r'\s{2,}|\t', line) if p.strip()]
        if len(parts) >= 3:
            # Require at least one number outside the first token or at least two numeric tokens
            nums = sum(1 for p in parts if re.search(r'\d', p))
            if nums >= 2:
                candidate_rows.append(parts[:8])  # cap columns
                continue

        tokens = line.split()
        if len(tokens) >= 3 and len(tokens) <= 10:
            nums = sum(1 for t in tokens if re.search(r'\d', t))
            if nums >= 2 and nums / len(tokens) >= 0.5:
                candidate_rows.append(tokens[:8])

    if len(candidate_rows) < 3:
        return []

    # Enforce column consistency across rows
    from collections import Counter
    length_counts = Counter(len(r) for r in candidate_rows)
    target_cols, freq = (0, 0)
    if length_counts:
        target_cols, freq = max(length_counts.items(), key=lambda kv: (kv[1], kv[0]))
    if target_cols < 3 or freq < 3:
        return []

    # Keep only rows matching the dominant column count
    data_rows = [r[:target_cols] for r in candidate_rows if len(r) >= target_cols]
    if len(data_rows) < 3:
        return []

    # Build headers and pad if needed (already trimmed to target_cols)
    column_headers = [f'Col{i+1}' for i in range(target_cols)]

    return [{
        'title': f'Regex Data - Page {page_num}',
        'data_name': f'Regex Data - Page {page_num}', 
        'data': data_rows,
        'headers': {},  # No headers for cleaner display
        'page': page_num,
        'confidence': 0.5,
        'orientation': 'horizontal',
        'extraction_method': 'regex'
    }]


def filter_text_excluding_structured_data(page_text: str, captured_regions: List[Dict[str, Any]], page_num: int) -> str:
    """DEPRECATED: This function is never called. Table-text deduplication is now handled
    in the frontend via app/src/lib/text/deduplicateTableText.ts, which is used by both
    AttachmentDetailModal (Notes tab) and attachmentsContextBuilder (SLM prompt).
    
    Filter out text regions that contain structured data to prevent duplication.
    
    Args:
        page_text: Raw text from the page
        captured_regions: List of regions that were captured as structured data
        page_num: Page number for debugging
    
    Returns:
        Filtered text with structured data regions removed
    """
    if not captured_regions:
        return page_text
    
    # For now, we'll use a simple approach: remove lines that contain structured data patterns
    # This is a heuristic approach since we don't have precise bounding boxes for all extraction methods
    
    lines = page_text.split('\n')
    filtered_lines = []
    
    for line in lines:
        line_stripped = line.strip()
        if not line_stripped:
            filtered_lines.append(line)
            continue
            
        # Check if this line looks like structured data
        is_structured = False
        
        # Pattern 1: Lines with multiple numbers (common in tables)
        numbers = re.findall(r'\d+', line_stripped)
        if len(numbers) >= 2:
            # Check if it's not just a date or simple number sequence
            if len(numbers) >= 3 or (len(numbers) == 2 and len(line_stripped.split()) >= 3):
                is_structured = True
        
        # Pattern 2: Lines with tabular structure (multiple columns)
        if '\t' in line_stripped or '  ' in line_stripped:
            parts = re.split(r'\s{2,}|\t', line_stripped)
            if len(parts) >= 3:  # At least 3 columns
                is_structured = True
        
        # Pattern 3: Lines that are mostly numbers and short words (table rows)
        words = line_stripped.split()
        if len(words) >= 2:
            numeric_words = sum(1 for word in words if re.search(r'\d', word))
            if numeric_words >= len(words) * 0.5:  # At least 50% numeric
                is_structured = True
        
        # Pattern 4: Very short lines with numbers (likely table data)
        if len(line_stripped) <= 50 and re.search(r'\d', line_stripped) and len(words) <= 5:
            is_structured = True
        
        if not is_structured:
            filtered_lines.append(line)
    
    filtered_text = '\n'.join(filtered_lines)
    
    # Debug logging
    original_lines = len(lines)
    filtered_lines_count = len(filtered_lines)
    removed_lines = original_lines - filtered_lines_count
    
    if removed_lines > 0:
        _debug(f"[DEBUG] Page {page_num}: Removed {removed_lines} lines of structured data from text")
        _debug(f"[DEBUG] Original: {original_lines} lines, Filtered: {filtered_lines_count} lines")
    
    return filtered_text


# Compatibility functions for existing code that expects these names
def extract_measures_from_upload_file(file_content: bytes, filename: str, pages: Optional[List[int]] = None):
    """Compatibility wrapper for upload file extraction."""
    import tempfile
    import os
    
    with tempfile.NamedTemporaryFile(suffix='.pdf', delete=False) as tmp_file:
        tmp_file.write(file_content)
        tmp_file_path = tmp_file.name
    
    try:
        extractor = _get_extractor_fn()
        return extractor(tmp_file_path, pages), {}
    finally:
        os.unlink(tmp_file_path)


def extract_measures_from_text_blocks(text_blocks: List[Dict[str, Any]]):
    """Compatibility wrapper for text block extraction."""
    tables = []
    remaining = {}
    
    for block in text_blocks:
        page_num = block.get('page', 1)
        text = block.get('text', '')
        remaining[page_num] = text
        
        # Simple extraction from text
        if text.strip():
            lines = [line.strip() for line in text.splitlines() if line.strip()]
            data_rows = []
            
            for line in lines[:20]:  # Limit lines
                tokens = line.split()
                if len(tokens) >= 2 and any(re.search(r'\d', token) for token in tokens):
                    data_rows.append(tokens[:4])  # Limit columns
            
            if data_rows:
                tables.append({
                    'title': f'Text Block Data - Page {page_num}',
                    'data_name': f'Text Block Data - Page {page_num}',
                    'data': data_rows,
                    'headers': {'column': [f'Col{i+1}' for i in range(len(data_rows[0]) if data_rows else 0)]},
                    'page': page_num,
                    'confidence': 0.4,
                    'orientation': 'horizontal',
                    'extraction_method': 'text_block'
                })
    
    return tables, remaining


def extract_measure_rows_from_upload_file(file_content: bytes, filename: str, pages: Optional[List[int]] = None):
    """Compatibility wrapper that returns empty measure rows."""
    return [], {}


def extract_words_from_pdf(pdf_path: str, pages: Optional[List[int]] = None):
    """Compatibility wrapper for word extraction."""
    return {}


# ----------------------------------------------------------------------------
# Incremental extraction job manager (in-memory)
# ----------------------------------------------------------------------------

class ExtractionJobManager:
    """Manage background per-page extraction with incremental progress.

    In-memory only. Intended for short-lived attachment uploads.
    """

    def __init__(self) -> None:
        self._jobs: Dict[str, Dict[str, Any]] = {}
        self._lock = threading.Lock()

    def _determine_pages(self, pdf_path: str, pages: Optional[List[int]]) -> List[int]:
        try:
            with pdfplumber.open(pdf_path) as pdf:
                total_pages = len(pdf.pages)
        except Exception:
            return []
        if pages:
            return [int(p) for p in pages if 1 <= int(p) <= total_pages]
        return list(range(1, total_pages + 1))

    def start_job(self, pdf_path: str, pages: Optional[List[int]] = None, max_workers: Optional[int] = None) -> Dict[str, Any]:
        page_list = self._determine_pages(pdf_path, pages)
        _debug(f"[DEBUG] Job starting with pages: {page_list}")
        if not page_list:
            return {"error": "No pages"}

        job_id = str(uuid.uuid4())
        cpu_count = os.cpu_count() or 4
        worker_limit = max(1, min(cpu_count, len(page_list)))
        if max_workers is not None:
            worker_limit = max(1, min(worker_limit, int(max_workers)))

        job_state: Dict[str, Any] = {
            "pdf_path": pdf_path,
            "pages": page_list,
            "results": {},  # page -> tables
            "failed_pages": {},  # page -> error message
            "started": time.time(),
            "done": False,
            "error": None,
        }

        with self._lock:
            self._jobs[job_id] = job_state

        def _worker(page_num: int) -> None:
            """Extract a single page and store results incrementally."""
            try:
                _debug(f"[DEBUG] Worker starting for page {page_num}")
                tables = _extract_single_page_all_stages(pdf_path, page_num) or []
                _debug(f"[DEBUG] Worker finished page {page_num}: {len(tables)} tables")
                
                with self._lock:
                    job_state = self._jobs.get(job_id)
                    if job_state:
                        job_state["results"][page_num] = tables
            except Exception as e:
                error_msg = f"Page {page_num} error: {str(e)}"
                _debug(f"[DEBUG] Worker error on page {page_num}: {e}")
                with self._lock:
                    job_state = self._jobs.get(job_id)
                    if job_state:
                        job_state["failed_pages"][page_num] = error_msg

        def _runner() -> None:
            """Process pages SEQUENTIALLY to avoid file handle conflicts."""
            try:
                # Process one page at a time (no parallel workers)
                for page_num in page_list:
                    _worker(page_num)
            finally:
                with self._lock:
                    st = self._jobs.get(job_id)
                    if st is not None:
                        st["done"] = True

        threading.Thread(target=_runner, daemon=True).start()

        return {"job_id": job_id, "total_pages": len(page_list)}

    def get_progress(self, job_id: str) -> Dict[str, Any]:
        with self._lock:
            st = self._jobs.get(job_id)
            if not st:
                return {"error": "unknown_job"}
            results = st["results"].copy()
            failed_pages = st.get("failed_pages", {}).copy()
            done = st["done"]
            err = st["error"]
            pages = st["pages"]
        completed_pages = sorted(results.keys())
        completed = [{"page": p, "tables": results[p]} for p in completed_pages]
        
        # Calculate progress including failed pages
        processed_count = len(completed_pages) + len(failed_pages)
        
        return {
            "done": done,
            "error": err,
            "completed_pages": completed_pages,
            "completed_count": len(completed_pages),
            "failed_pages": list(failed_pages.keys()),
            "failed_count": len(failed_pages),
            "failed_details": failed_pages,
            "processed_count": processed_count,  # Total attempted (success + failed)
            "total_pages": len(pages),
            "results": completed,
        }


# Singleton manager for convenience
JOB_MANAGER = ExtractionJobManager()


def start_extraction_job(pdf_path: str, pages: Optional[List[int]] = None, max_workers: Optional[int] = None) -> Dict[str, Any]:
    """Start background extraction and return a job descriptor."""
    return JOB_MANAGER.start_job(pdf_path, pages, max_workers)


def get_extraction_progress(job_id: str) -> Dict[str, Any]:
    """Get incremental progress for a job."""
    return JOB_MANAGER.get_progress(job_id)
