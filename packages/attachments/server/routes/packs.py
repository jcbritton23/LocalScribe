from fastapi import APIRouter, UploadFile, File, HTTPException
from typing import List, Dict, Any
import logging

from services.terminology_packs import (
    list_packs,
    read_settings,
    write_settings,
    set_enabled_packs,
    merge_user_boost_terms,
    get_active_terms,
)


logger = logging.getLogger(__name__)
router = APIRouter()


@router.get('/packs')
async def get_packs() -> List[Dict[str, str]]:
    try:
        return list_packs()
    except Exception as e:
        logger.exception('Failed to list packs')
        raise HTTPException(status_code=500, detail=str(e))


@router.get('/settings')
async def get_pack_settings() -> Dict[str, List[str]]:
    try:
        return read_settings()
    except Exception as e:
        logger.exception('Failed to read pack settings')
        raise HTTPException(status_code=500, detail=str(e))


@router.post('/settings')
async def set_pack_settings(payload: Dict[str, List[str]]) -> Dict[str, List[str]]:
    try:
        enabled = payload.get('enabledPacks') or []
        if not isinstance(enabled, list):
            raise ValueError('enabledPacks must be a list')
        return set_enabled_packs(enabled)
    except Exception as e:
        logger.exception('Failed to update pack settings')
        raise HTTPException(status_code=400, detail=str(e))


@router.post('/user-boost-terms')
async def upload_user_boost_terms(file: UploadFile = File(...)) -> Dict[str, int]:
    try:
        if not file.filename.lower().endswith('.txt'):
            raise ValueError('Only .txt files are supported')
        content = await file.read()
        text = content.decode('utf-8', errors='ignore')
        lines = [line.strip() for line in text.splitlines()]
        settings = merge_user_boost_terms(lines)
        return {
            'total_user_terms': len(settings.get('user_boost_terms') or []),
            'total_enabled_packs': len(settings.get('enabledPacks') or []),
        }
    except Exception as e:
        logger.exception('Failed to upload user boost terms')
        raise HTTPException(status_code=400, detail=str(e))


@router.get('/active-terms')
async def get_active_boost_terms() -> Dict[str, Any]:
    try:
        result = get_active_terms()
        return result
    except Exception as e:
        logger.exception('Failed to compute active terms')
        raise HTTPException(status_code=500, detail=str(e))


