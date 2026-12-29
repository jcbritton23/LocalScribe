"""
RAG Configuration Settings

Defines chunk sizes, model settings, thresholds, and performance parameters.
"""

import os
import platform
from typing import Dict, Any, Optional

# ============================================================================
# Embedding Model Configuration
# ============================================================================

# ONNX-based embedding model (fastembed backend; no torch dependency).
EMBEDDING_MODEL = "BAAI/bge-small-en-v1.5"
EMBEDDING_DIMENSIONS = 384
EMBEDDING_DEVICE = "cpu"  # Always CPU for offline operation

# ============================================================================
# Chunking Configuration
# ============================================================================

DEFAULT_CHUNK_CONFIG = {
    "chunk_size": 250,           # 250 tokens per chunk (optimized for breadth coverage)
    "chunk_overlap": 50,         # Preserve context across boundaries
    "min_chunk_size": 50,        # Don't create tiny chunks
    "split_method": "sentence"   # Split at sentence boundaries
}

# File-type specific chunk configs
PDF_CHUNK_CONFIG = {
    **DEFAULT_CHUNK_CONFIG,
    "preserve_page_numbers": True,
    "detect_headings": True
}

DOCX_CHUNK_CONFIG = {
    **DEFAULT_CHUNK_CONFIG,
    "preserve_headings": True,
    "split_by_paragraphs": True
}

TEXT_CHUNK_CONFIG = {
    **DEFAULT_CHUNK_CONFIG,
    "chunk_size": 250,   # 250 tokens, optimized for session transcript coverage
}

AUDIO_CHUNK_CONFIG = {
    **DEFAULT_CHUNK_CONFIG,
    "chunk_size": 250,           # 250 tokens for session coverage
    "chunk_overlap": 50,
    "preserve_temporal": False   # No timestamps needed
}

# ============================================================================
# RAG Trigger Thresholds
# ============================================================================

# Default thresholds tuned for attachment indexing latency vs generation speed.
# CPU users should trigger RAG sooner to avoid slow prompt generation.
# GPU users can tolerate more prompt tokens before needing RAG.
RAG_TOKEN_THRESHOLD_CPU = int(os.getenv("RAG_TOKEN_THRESHOLD_CPU", "5000"))
RAG_TOKEN_THRESHOLD_GPU = int(os.getenv("RAG_TOKEN_THRESHOLD_GPU", "8000"))
MIN_CHUNKS_FOR_RAG = 3      # Minimum chunks needed for RAG to be useful

# ============================================================================
# Retrieval Configuration
# ============================================================================

# Default number of chunks to retrieve per section
DEFAULT_TOP_K = 10

# Model-specific retrieval configs
RETRIEVAL_CONFIG = {
    "qwen35-2b": {
        "top_k": 8,              # Conservative for CPU
        "max_tokens": 8000,      # Total RAG context limit
        "context_window": 32000
    },
    "phi-4": {
        "top_k": 15,             # Aggressive for GPU + large context
        "max_tokens": 90000,     # Can fit entire documents!
        "context_window": 128000
    },
    "default": {
        "top_k": 10,
        "max_tokens": 10000,
        "context_window": 16000
    }
}

# ============================================================================
# Index Storage Configuration
# ============================================================================

def _resolve_indices_dir() -> str:
    override = os.getenv("LOCALSCRIBE_RAG_INDICES_DIR", "").strip()
    if override:
        return os.path.abspath(os.path.expandvars(os.path.expanduser(override)))

    app_data_override = os.getenv("LOCALSCRIBE_APP_DATA_DIR", "").strip()
    if app_data_override:
        app_data_dir = os.path.abspath(os.path.expandvars(os.path.expanduser(app_data_override)))
        return os.path.join(app_data_dir, "indices")

    localappdata = os.getenv("LOCALAPPDATA", "").strip()
    if localappdata:
        return os.path.join(localappdata, "com.localscribe.desktop", "indices")

    home = os.path.expanduser("~")
    if os.name == "nt":
        return os.path.join(home, "AppData", "Local", "com.localscribe.desktop", "indices")
    if platform.system().lower() == "darwin":
        return os.path.join(home, "Library", "Application Support", "com.localscribe.desktop", "indices")

    xdg_data_home = os.getenv("XDG_DATA_HOME", "").strip()
    if xdg_data_home:
        return os.path.join(os.path.abspath(os.path.expanduser(xdg_data_home)), "com.localscribe.desktop", "indices")

    return os.path.join(home, ".local", "share", "com.localscribe.desktop", "indices")


# Base directory for FAISS indices
INDICES_DIR = _resolve_indices_dir()

# Index metadata format
INDEX_METADATA_FIELDS = [
    "attachment_id",
    "text_hash",
    "created_at",
    "chunk_count",
    "total_tokens",
    "model",
    "chunk_config"
]

# ============================================================================
# Performance Settings
# ============================================================================

# Batch size for embedding (CPU-friendly)
EMBEDDING_BATCH_SIZE = 8

# Maximum concurrent embeddings
MAX_CONCURRENT_EMBEDDINGS = 2

# Cache settings
CACHE_EMBEDDINGS = True
CACHE_RETRIEVAL_RESULTS = True
CACHE_TTL_SECONDS = 3600  # 1 hour

# ============================================================================
# Page Classification Thresholds
# ============================================================================

# For detecting measures vs narrative pages
MEASURES_PAGE_INDICATORS = {
    "min_table_score": 0.7,      # Confidence threshold for table detection
    "min_score_keywords": 3,     # Minimum score-related keywords
    "max_paragraph_ratio": 0.3   # Max ratio of paragraphs to classify as measures
}

NARRATIVE_PAGE_INDICATORS = {
    "min_paragraph_count": 3,
    "min_sentence_count": 5,
    "max_table_ratio": 0.2
}

# ============================================================================
# Helper Functions
# ============================================================================

def get_retrieval_config(model_name: str) -> Dict[str, Any]:
    """
    Get retrieval configuration for a specific model.
    
    Args:
        model_name: Name of the LLM model
        
    Returns:
        Dict with top_k, max_tokens, context_window
    """
    model_lower = model_name.lower()
    
    if "qwen" in model_lower and ("2b" in model_lower or "2.0b" in model_lower or "1.7" in model_lower):
        return RETRIEVAL_CONFIG["qwen35-2b"]
    elif "phi-4" in model_lower or "phi4" in model_lower:
        return RETRIEVAL_CONFIG["phi-4"]
    else:
        return RETRIEVAL_CONFIG["default"]


def get_chunk_config(file_type: str) -> Dict[str, Any]:
    """
    Get chunking configuration for a specific file type.
    
    Args:
        file_type: Type of file (pdf, docx, txt, audio, etc.)
        
    Returns:
        Dict with chunk_size, overlap, etc.
    """
    if file_type == "pdf":
        return PDF_CHUNK_CONFIG.copy()
    elif file_type == "docx":
        return DOCX_CHUNK_CONFIG.copy()
    elif file_type in ["txt", "md", "html"]:
        return TEXT_CHUNK_CONFIG.copy()
    elif file_type == "audio":
        return AUDIO_CHUNK_CONFIG.copy()
    else:
        return DEFAULT_CHUNK_CONFIG.copy()


def _is_gpu_enabled() -> bool:
    """Best-effort GPU flag for attachments server (env-driven)."""
    flag = os.getenv("RAG_GPU_ENABLED", "").strip().lower()
    if flag in {"1", "true", "yes", "on"}:
        return True
    if flag in {"0", "false", "no", "off"}:
        return False
    return False


def should_use_rag(token_count: int, chunk_count: int = 0, gpu_enabled: Optional[bool] = None) -> bool:
    """
    Determine if RAG should be used based on content size.
    
    Args:
        token_count: Estimated token count
        chunk_count: Number of chunks (if already chunked)
        
    Returns:
        True if RAG should be used
    """
    use_gpu = _is_gpu_enabled() if gpu_enabled is None else gpu_enabled
    threshold = RAG_TOKEN_THRESHOLD_GPU if use_gpu else RAG_TOKEN_THRESHOLD_CPU

    if token_count < threshold:
        return False
    
    if chunk_count > 0 and chunk_count < MIN_CHUNKS_FOR_RAG:
        return False
    
    return True
