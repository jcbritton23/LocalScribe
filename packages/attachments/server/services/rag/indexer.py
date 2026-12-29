"""
RAG Indexer - Embedding and FAISS Index Creation

Handles text chunking, embedding generation, and index persistence.
"""

import os
import json
import logging
from typing import Dict, List, Optional, Any
from datetime import datetime
from dataclasses import dataclass, asdict

from .config import (
    EMBEDDING_MODEL,
    EMBEDDING_DIMENSIONS,
    EMBEDDING_BATCH_SIZE,
    INDICES_DIR,
    get_chunk_config,
    should_use_rag
)
from .utils import (
    estimate_tokens,
    clean_text,
    compute_text_hash,
    split_into_sentences,
    split_into_paragraphs,
    detect_heading
)

logger = logging.getLogger(__name__)

RETRIEVAL_MODEL_ID = "retrieval-bge-small"


class EmbeddingModelMissing(RuntimeError):
    """The search model is not on this computer. The sidecar never downloads it by itself."""


def _hf_cache_snapshot(cache_dir: str, repo: str) -> Optional[str]:
    """Return a Hugging Face cache snapshot folder that holds a usable copy of `repo`, or None."""
    import glob
    snaps = glob.glob(os.path.join(cache_dir, "models--" + repo.replace("/", "--"), "snapshots", "*"))
    for snap in snaps:
        if os.path.exists(os.path.join(snap, "model_optimized.onnx")):
            return snap
    return None


def find_embedding_source() -> Optional[Dict[str, Any]]:
    """Where to load the search model from, without touching the network. None if it is not installed.

    Order: an explicit LOCALSCRIBE_RAG_EMBEDDING_CACHE_DIR, then the copy LocalScribe downloaded into
    its own models folder (Settings > Models), then a copy fastembed cached earlier.
    """
    import tempfile
    from routes.models import MODEL_MANIFEST, _resolve_existing_path

    info = MODEL_MANIFEST[RETRIEVAL_MODEL_ID]
    explicit = os.getenv("LOCALSCRIBE_RAG_EMBEDDING_CACHE_DIR", "").strip()
    if explicit and _hf_cache_snapshot(explicit, info["repo"]):
        return {"cache_dir": explicit}
    own = _resolve_existing_path(info, RETRIEVAL_MODEL_ID)
    if own is not None:
        return {"specific_model_path": str(own)}
    default_cache = os.getenv("FASTEMBED_CACHE_PATH", "").strip() or os.path.join(tempfile.gettempdir(), "fastembed_cache")
    if _hf_cache_snapshot(default_cache, info["repo"]):
        return {"cache_dir": default_cache}
    return None


def embedding_model_available() -> bool:
    try:
        return find_embedding_source() is not None
    except Exception:
        return False


PERSIST_INDICES = os.getenv("LOCALSCRIBE_RAG_PERSIST_INDICES", "").strip().lower() in {"1", "true", "yes", "on"}
# In-memory cache for indices/chunks/metadata (default). Avoids persisting extracted text to disk.
MEM_INDEX_CACHE: Dict[str, Any] = {}


def drop_cached_index(attachment_id: str) -> None:
    """Remove any in-memory cached index for an attachment (best-effort)."""
    try:
        MEM_INDEX_CACHE.pop(str(attachment_id), None)
    except Exception:
        pass


def clear_all_cached_indices() -> None:
    """Clear all in-memory cached indices (best-effort)."""
    try:
        MEM_INDEX_CACHE.clear()
    except Exception:
        pass


@dataclass
class Chunk:
    """Represents a text chunk with metadata."""
    id: str
    text: str
    tokens: int
    page: Optional[int] = None
    heading: Optional[str] = None
    start_char: int = 0
    end_char: int = 0


@dataclass
class IndexMetadata:
    """Metadata for a FAISS index."""
    attachment_id: str
    text_hash: str
    created_at: str
    chunk_count: int
    total_tokens: int
    model: str
    chunk_config: Dict[str, Any]
    file_type: str


class RAGIndexer:
    """Handles embedding and indexing for RAG."""
    
    def __init__(self):
        """Initialize the indexer."""
        self.model = None
        self.model_loaded = False
        self.embedding_backend = os.getenv("LOCALSCRIBE_RAG_EMBEDDING_BACKEND", "fastembed").strip().lower()
        
        # Ensure indices directory exists only if persistence is explicitly enabled.
        if PERSIST_INDICES:
            os.makedirs(INDICES_DIR, exist_ok=True)
    
    def _load_model(self):
        """Lazy load the embedding model."""
        if self.model_loaded:
            return
        
        try:
            if self.embedding_backend != "fastembed":
                raise ValueError(
                    f"Unsupported embedding backend '{self.embedding_backend}'. "
                    "Set LOCALSCRIBE_RAG_EMBEDDING_BACKEND=fastembed."
                )

            from fastembed import TextEmbedding

            source = find_embedding_source()
            if source is None:
                raise EmbeddingModelMissing("embedding_model_missing")
            logger.info("Loading embedding model: backend=%s model=%s", self.embedding_backend, EMBEDDING_MODEL)
            # local_files_only=True: fastembed makes no network call; a missing model raises instead of downloading.
            kwargs: Dict[str, Any] = {
                "model_name": EMBEDDING_MODEL,
                "providers": ["CPUExecutionProvider"],
                "local_files_only": True,
                **source,
            }
            self.model = TextEmbedding(**kwargs)
            self.model_loaded = True
            logger.info("Embedding model loaded successfully")
        except EmbeddingModelMissing:
            raise
        except Exception as e:
            logger.error(f"Failed to load embedding model: {e}")
            raise

    def _encode_texts(self, texts: List[str]) -> Any:
        """Encode input texts to float32 embeddings."""
        self._load_model()
        if not texts:
            return None

        import numpy as np

        if self.embedding_backend == "fastembed":
            vectors = list(self.model.embed(texts, batch_size=EMBEDDING_BATCH_SIZE))
            embeddings = np.asarray(vectors, dtype=np.float32)
        else:
            raise RuntimeError(f"Unsupported embedding backend: {self.embedding_backend}")

        if embeddings.ndim != 2:
            raise RuntimeError(f"Invalid embedding rank: shape={getattr(embeddings, 'shape', None)}")
        if embeddings.shape[1] != EMBEDDING_DIMENSIONS:
            raise RuntimeError(
                f"Embedding dimension mismatch: expected={EMBEDDING_DIMENSIONS} actual={embeddings.shape[1]}"
            )
        return embeddings

    def embed_query(self, text: str) -> Any:
        """Generate embedding for a query string."""
        return self._encode_texts([text])
    
    def chunk_text(
        self,
        text: str,
        file_type: str = "txt",
        page_number: Optional[int] = None
    ) -> List[Chunk]:
        """
        Chunk text into smaller pieces for embedding.
        
        Args:
            text: Input text
            file_type: Type of file (pdf, docx, txt, etc.)
            page_number: Page number if applicable
            
        Returns:
            List of Chunk objects
        """
        config = get_chunk_config(file_type)
        chunk_size = config["chunk_size"]
        overlap = config["chunk_overlap"]
        
        # Clean text
        text = clean_text(text)
        
        if not text:
            return []
        
        # Split into sentences for better boundaries
        sentences = split_into_sentences(text)
        
        chunks = []
        current_chunk = []
        current_tokens = 0
        current_heading = None
        char_offset = 0
        
        for sentence in sentences:
            sentence_tokens = estimate_tokens(sentence)
            
            # Check if this sentence is a heading
            heading = detect_heading(sentence)
            if heading:
                current_heading = heading
            
            # If adding this sentence would exceed chunk size
            if current_tokens + sentence_tokens > chunk_size and current_chunk:
                # Save current chunk
                chunk_text = ' '.join(current_chunk)
                chunks.append(Chunk(
                    id=str(len(chunks)),
                    text=chunk_text,
                    tokens=current_tokens,
                    page=page_number,
                    heading=current_heading,
                    start_char=char_offset,
                    end_char=char_offset + len(chunk_text)
                ))
                
                # Start new chunk with overlap
                # Keep last few sentences for context
                overlap_tokens = 0
                overlap_sentences = []
                for s in reversed(current_chunk):
                    s_tokens = estimate_tokens(s)
                    if overlap_tokens + s_tokens > overlap:
                        break
                    overlap_sentences.insert(0, s)
                    overlap_tokens += s_tokens
                
                current_chunk = overlap_sentences
                current_tokens = overlap_tokens
                char_offset += len(chunk_text) - len(' '.join(overlap_sentences))
            
            current_chunk.append(sentence)
            current_tokens += sentence_tokens
        
        # Add final chunk
        if current_chunk:
            chunk_text = ' '.join(current_chunk)
            chunks.append(Chunk(
                id=str(len(chunks)),
                text=chunk_text,
                tokens=current_tokens,
                page=page_number,
                heading=current_heading,
                start_char=char_offset,
                end_char=char_offset + len(chunk_text)
            ))
        
        logger.info(f"Created {len(chunks)} chunks from {estimate_tokens(text)} tokens")
        return chunks
    
    def chunk_by_page(
        self,
        text_by_page: Dict[int, str],
        file_type: str = "pdf"
    ) -> List[Chunk]:
        """
        Chunk text that's already split by page.
        
        Args:
            text_by_page: Dict mapping page numbers to text
            file_type: Type of file
            
        Returns:
            List of Chunk objects with page numbers
        """
        all_chunks = []
        
        for page_num in sorted(text_by_page.keys()):
            page_text = text_by_page[page_num]
            page_chunks = self.chunk_text(page_text, file_type, page_num)
            all_chunks.extend(page_chunks)
        
        # Re-index chunk IDs
        for i, chunk in enumerate(all_chunks):
            chunk.id = str(i)
        
        return all_chunks
    
    def embed_chunks(self, chunks: List[Chunk]) -> Any:
        """
        Generate embeddings for chunks.
        
        Args:
            chunks: List of Chunk objects
            
        Returns:
            numpy array of embeddings
        """
        if not chunks:
            return None
        
        # Extract text from chunks
        texts = [chunk.text for chunk in chunks]
        
        logger.info(f"Embedding {len(texts)} chunks...")
        
        embeddings = self._encode_texts(texts)
        
        logger.info(f"Generated {len(embeddings)} embeddings")
        return embeddings
    
    def create_faiss_index(self, embeddings: Any) -> Any:
        """
        Create FAISS index from embeddings.
        
        Args:
            embeddings: numpy array of embeddings
            
        Returns:
            FAISS index
        """
        try:
            import faiss
            import numpy as np
            
            # Convert to float32 if needed
            if embeddings.dtype != np.float32:
                embeddings = embeddings.astype(np.float32)
            
            # Create index
            dimension = embeddings.shape[1]
            index = faiss.IndexFlatL2(dimension)
            
            # Add vectors
            index.add(embeddings)
            
            logger.info(f"Created FAISS index with {index.ntotal} vectors")
            return index
            
        except Exception as e:
            logger.error(f"Failed to create FAISS index: {e}")
            raise
    
    def save_index(
        self,
        attachment_id: str,
        index: Any,
        chunks: List[Chunk],
        metadata: IndexMetadata
    ):
        """
        Save FAISS index and metadata to disk.
        
        Args:
            attachment_id: Unique attachment ID
            index: FAISS index
            chunks: List of chunks
            metadata: Index metadata
        """
        # Default: store in memory only to avoid persisting extracted text to disk.
        if not PERSIST_INDICES:
            MEM_INDEX_CACHE[str(attachment_id)] = (index, chunks, metadata)
            logger.info(f"Cached index in memory for attachment {attachment_id}")
            return

        try:
            import faiss

            # Create directory for this attachment
            index_dir = os.path.join(INDICES_DIR, attachment_id)
            os.makedirs(index_dir, exist_ok=True)

            # Save FAISS index
            index_path = os.path.join(index_dir, "index.faiss")
            faiss.write_index(index, index_path)

            # Save chunks (contains extracted text; persistence must be explicitly enabled)
            chunks_path = os.path.join(index_dir, "chunks.json")
            chunks_data = [asdict(chunk) for chunk in chunks]
            with open(chunks_path, 'w', encoding='utf-8') as f:
                json.dump(chunks_data, f, indent=2)

            # Save metadata
            metadata_path = os.path.join(index_dir, "metadata.json")
            with open(metadata_path, 'w', encoding='utf-8') as f:
                json.dump(asdict(metadata), f, indent=2)

            logger.info(f"Saved index for attachment {attachment_id}")

        except Exception as e:
            logger.error(f"Failed to save index: {e}")
            raise
    
    def load_index(self, attachment_id: str) -> Optional[tuple]:
        """
        Load FAISS index and chunks from disk.
        
        Args:
            attachment_id: Unique attachment ID
            
        Returns:
            Tuple of (index, chunks, metadata) or None if not found
        """
        # First, check in-memory cache (default behavior).
        cached = MEM_INDEX_CACHE.get(str(attachment_id))
        if cached:
            return cached

        if not PERSIST_INDICES:
            return None

        try:
            import faiss

            index_dir = os.path.join(INDICES_DIR, attachment_id)

            if not os.path.exists(index_dir):
                return None

            # Load FAISS index
            index_path = os.path.join(index_dir, "index.faiss")
            if not os.path.exists(index_path):
                return None

            index = faiss.read_index(index_path)

            # Load chunks
            chunks_path = os.path.join(index_dir, "chunks.json")
            with open(chunks_path, 'r', encoding='utf-8') as f:
                chunks_data = json.load(f)
            chunks = [Chunk(**chunk_dict) for chunk_dict in chunks_data]

            # Load metadata
            metadata_path = os.path.join(index_dir, "metadata.json")
            with open(metadata_path, 'r', encoding='utf-8') as f:
                metadata_dict = json.load(f)
            metadata = IndexMetadata(**metadata_dict)

            logger.info(f"Loaded index for attachment {attachment_id}")
            return (index, chunks, metadata)

        except Exception as e:
            logger.error(f"Failed to load index: {e}")
            return None


def maybe_embed_attachment(
    attachment_id: str,
    text: str,
    file_type: str = "txt",
    text_by_page: Optional[Dict[int, str]] = None,
    force_rebuild: bool = False,
    force_rag: bool = False
) -> Dict[str, Any]:
    """
    Embed attachment if it meets RAG criteria.
    
    Args:
        attachment_id: Unique attachment ID
        text: Full text content (if not using text_by_page)
        file_type: Type of file
        text_by_page: Optional dict of page number -> text
        force_rebuild: Force rebuild even if index exists
        
    Returns:
        Dict with rag_ready, chunks, tokens, etc.
    """
    indexer = RAGIndexer()
    
    # Check if already indexed
    if not force_rebuild:
        existing = indexer.load_index(attachment_id)
        if existing:
            _, chunks, metadata = existing
            logger.info(f"Using existing index for {attachment_id}")
            return {
                "rag_ready": True,
                "chunks": len(chunks),
                "tokens": metadata.total_tokens,
                "cached": True
            }
    
    # Estimate tokens
    if text_by_page:
        full_text = '\n\n'.join(text_by_page.values())
    else:
        full_text = text
    
    token_count = estimate_tokens(full_text)
    
    # Check if RAG should be used
    if not force_rag and not should_use_rag(token_count):
        logger.info(f"Attachment {attachment_id} too small for RAG ({token_count} tokens)")
        return {
            "rag_ready": False,
            "reason": "too_small",
            "tokens": token_count
        }
    
    # Chunk text
    if text_by_page:
        chunks = indexer.chunk_by_page(text_by_page, file_type)
    else:
        chunks = indexer.chunk_text(full_text, file_type)
    
    if not chunks:
        return {
            "rag_ready": False,
            "reason": "no_chunks",
            "tokens": token_count
        }
    
    # Generate embeddings
    embeddings = indexer.embed_chunks(chunks)
    
    # Create FAISS index
    index = indexer.create_faiss_index(embeddings)
    
    # Create metadata
    metadata = IndexMetadata(
        attachment_id=attachment_id,
        text_hash=compute_text_hash(full_text),
        created_at=datetime.utcnow().isoformat(),
        chunk_count=len(chunks),
        total_tokens=sum(chunk.tokens for chunk in chunks),
        model=EMBEDDING_MODEL,
        chunk_config=get_chunk_config(file_type),
        file_type=file_type
    )
    
    # Save to disk
    indexer.save_index(attachment_id, index, chunks, metadata)
    
    return {
        "rag_ready": True,
        "chunks": len(chunks),
        "tokens": metadata.total_tokens,
        "cached": False
    }


# Convenience function for direct chunk embedding
def embed_chunks(chunks: List[Chunk]) -> Any:
    """
    Embed a list of chunks.
    
    Args:
        chunks: List of Chunk objects
        
    Returns:
        numpy array of embeddings
    """
    indexer = RAGIndexer()
    return indexer.embed_chunks(chunks)
