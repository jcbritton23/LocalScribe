"""
Measures extraction API routes for LocalScribe attachments service.

Provides endpoints for extracting psychometric measures from PDF documents
using the comprehensive measures extractor.
"""

from fastapi import APIRouter, HTTPException, UploadFile, File, Form
import io
from typing import Dict, List, Optional, Any
import json
import os
from datetime import datetime
import pypdfium2 as pdfium

from services.data_extractor import extract_data_from_pdf, extract_data_from_pdf_parallel, extract_data_from_pdf_with_ocr, detect_image_based_pages

router = APIRouter(prefix="/api/extract", tags=["measures"])
ALLOW_SERVER_PATH_INPUT = os.getenv("LOCALSCRIBE_ALLOW_SERVER_PATH_INPUT", "").strip().lower() in {"1", "true", "yes", "on"}

class MeasuresResponse:
    """Response model for measures extraction"""
    def __init__(self, measures: List[Dict[str, Any]], count: int, total_pages: int):
        self.measures = measures
        self.count = count
        self.total_pages = total_pages
        self.extracted_at = datetime.utcnow().isoformat()
    
    def dict(self):
        return {
            "rows": self.measures,  # Frontend expects 'rows' not 'measures'
            "count": self.count,
            "total_pages": self.total_pages,
            "extracted_at": self.extracted_at
        }

@router.post("/measures")
async def extract_measures(
    file: Optional[UploadFile] = File(None),
    path: Optional[str] = Form(None),
    pages: Optional[str] = Form(None)
):
    """
    Extract measures from PDF file.
    
    Args:
        file: Uploaded PDF file (optional)
        path: Path to PDF file on server (optional)
        pages: Comma-separated list of page numbers to process (optional)
    
    Returns:
        {"measures": [...], "count": N, "extracted_at": "..."}
    """
    
    # Parse pages parameter
    page_numbers = None
    if pages:
        try:
            page_numbers = [int(p.strip()) for p in pages.split(",") if p.strip().isdigit()]
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid pages parameter")
    else:
        # Default to first 5 pages for initial load performance
        page_numbers = list(range(1, 6))
    
    measures = []
    total_pages = 0
    
    try:
        if file:
            # Extract from uploaded file using text-based approach (same as main app)
            if not file.filename.lower().endswith('.pdf'):
                raise HTTPException(status_code=400, detail="Only PDF files are supported")
            
            content = await file.read()
            # Save uploaded file temporarily
            import tempfile
            import os
            with tempfile.NamedTemporaryFile(delete=False, suffix='.pdf') as temp_file:
                temp_file.write(content)
                temp_file_path = temp_file.name
            
            try:
                # Extract data using parallel 3-stage pipeline
                measures = extract_data_from_pdf_parallel(temp_file_path)
                
                # Get total pages
                doc = pdfium.PdfDocument(temp_file_path)
                total_pages = len(doc)
                doc.close()
            finally:
                # Clean up temp file
                os.remove(temp_file_path)
            
        elif path:
            if not ALLOW_SERVER_PATH_INPUT:
                raise HTTPException(
                    status_code=400,
                    detail="Path-based extraction is disabled. Upload a file instead."
                )
            # Extract from file path using text-based approach
            if not path.lower().endswith('.pdf'):
                raise HTTPException(status_code=400, detail="Only PDF files are supported")
            
            # Extract data using parallel 3-stage pipeline
            measures = extract_data_from_pdf_parallel(path)
            
            # Get total pages
            doc = pdfium.PdfDocument(path)
            total_pages = len(doc)
            doc.close()
            
        else:
            raise HTTPException(status_code=400, detail="Either 'file' or 'path' parameter is required")
        
        response = MeasuresResponse(measures=measures, count=len(measures), total_pages=total_pages)
        return response.dict()
        
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="PDF file not found")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error extracting measures: {str(e)}")

@router.post("/measures/ocr")
async def extract_measures_with_ocr(
    file: Optional[UploadFile] = File(None),
    path: Optional[str] = Form(None),
    attachmentId: Optional[str] = Form(None),
    pages: Optional[str] = Form(None)
):
    """
    Extract measures from PDF file using OCR for image-based pages.
    
    This endpoint is specifically designed for PDFs with scanned/image-based pages
    that cannot be processed by normal text extraction methods.
    
    Args:
        file: Uploaded PDF file (optional)
        path: Path to PDF file on server (optional)
        attachmentId: Attachment ID to process (optional)
        pages: Comma-separated list of page numbers to process (optional)
    
    Returns:
        {"measures": [...], "count": N, "extracted_at": "...", "ocr_processed": true}
    """
    
    # Parse pages parameter
    page_numbers = None
    if pages:
        try:
            page_numbers = [int(p.strip()) for p in pages.split(",") if p.strip().isdigit()]
        except ValueError:
            raise HTTPException(status_code=400, detail="Invalid pages parameter")
    
    measures = []
    total_pages = 0
    
    try:
        if file:
            # Extract from uploaded file using OCR-enhanced approach
            if not file.filename.lower().endswith('.pdf'):
                raise HTTPException(status_code=400, detail="Only PDF files are supported")
            
            content = await file.read()
            # Save uploaded file temporarily
            import tempfile
            import os
            with tempfile.NamedTemporaryFile(delete=False, suffix='.pdf') as temp_file:
                temp_file.write(content)
                temp_file_path = temp_file.name
            
            try:
                # Extract data using OCR-enhanced pipeline
                measures = extract_data_from_pdf_with_ocr(temp_file_path, page_numbers)
                
                # Get total pages
                doc = pdfium.PdfDocument(temp_file_path)
                total_pages = len(doc)
                doc.close()
            finally:
                # Clean up temp file
                os.remove(temp_file_path)
            
        elif path:
            if not ALLOW_SERVER_PATH_INPUT:
                raise HTTPException(
                    status_code=400,
                    detail="Path-based extraction is disabled. Upload a file instead."
                )
            # Extract from file path using OCR-enhanced approach
            if not path.lower().endswith('.pdf'):
                raise HTTPException(status_code=400, detail="Only PDF files are supported")
            
            # Extract data using OCR-enhanced pipeline
            measures = extract_data_from_pdf_with_ocr(path, page_numbers)
            
            # Get total pages
            doc = pdfium.PdfDocument(path)
            total_pages = len(doc)
            doc.close()
                
        elif attachmentId:
            if not ALLOW_SERVER_PATH_INPUT:
                raise HTTPException(
                    status_code=400,
                    detail="AttachmentId path extraction is disabled. Upload a file instead."
                )
            # Extract from attachment ID using OCR-enhanced approach
            # For now, we'll use a simple path resolution - this should be improved
            # to work with the actual attachment system
            attachment_path = f"pdf-test/{attachmentId}"
            
            if not attachment_path.lower().endswith('.pdf'):
                raise HTTPException(status_code=400, detail="Only PDF files are supported")
            
            # Extract data using OCR-enhanced pipeline
            measures = extract_data_from_pdf_with_ocr(attachment_path, page_numbers)
            
            # Get total pages
            doc = pdfium.PdfDocument(attachment_path)
            total_pages = len(doc)
            doc.close()
            
        else:
            raise HTTPException(status_code=400, detail="Either 'file', 'path', or 'attachmentId' parameter is required")
        
        response = MeasuresResponse(measures=measures, count=len(measures), total_pages=total_pages)
        response_dict = response.dict()
        response_dict["ocr_processed"] = True  # Mark as OCR processed
        return response_dict
        
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="PDF file not found")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error extracting measures with OCR: {str(e)}")

@router.get("/measures/image-pages")
async def check_image_based_pages(
    path: str = None
):
    """
    Check which pages in a PDF are image-based (scanned) vs text-based.
    
    This endpoint helps the frontend determine when to show the OCR button.
    
    Args:
        path: Path to PDF file on server
    
    Returns:
        {"image_pages": [...], "text_pages": [...], "has_image_pages": true/false}
    """
    
    if not ALLOW_SERVER_PATH_INPUT:
        raise HTTPException(
            status_code=400,
            detail="Path-based extraction is disabled."
        )

    if not path:
        raise HTTPException(status_code=400, detail="Path parameter is required")
    
    if not path.lower().endswith('.pdf'):
        raise HTTPException(status_code=400, detail="Only PDF files are supported")
    
    try:
        # Detect image-based pages
        image_based_pages = detect_image_based_pages(path)
        
        image_pages = [page for page, is_image in image_based_pages.items() if is_image]
        text_pages = [page for page, is_image in image_based_pages.items() if not is_image]
        
        return {
            "image_pages": image_pages,
            "text_pages": text_pages,
            "has_image_pages": len(image_pages) > 0,
            "total_pages": len(image_based_pages)
        }
        
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="PDF file not found")
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Error checking image-based pages: {str(e)}")

@router.get("/measures/instruments")
async def get_supported_instruments():
    """
    Get list of supported instruments and their scales.
    
    Returns:
        Dict of instrument names and their supported scales/forms
    """
    # Return empty dict since we removed the complex instrument database
    INSTRUMENT_SCALES = {}
    
    return {
        "instruments": INSTRUMENT_SCALES,
        "count": len(INSTRUMENT_SCALES)
    }

@router.get("/measures/score-types")
async def get_supported_score_types():
    """
    Get list of supported score types and their keywords.
    
    Returns:
        Dict of score types and their detection keywords
    """
    # Return empty dict since we removed the complex score keywords database
    SCORE_KEYWORDS = {}
    
    return {
        "score_types": SCORE_KEYWORDS,
        "count": len(SCORE_KEYWORDS)
    }
