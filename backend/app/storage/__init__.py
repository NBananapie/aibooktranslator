"""存储层依赖注入工厂（按 STORAGE_BACKEND 自动组装 GCP 或 Local 实例）。"""

from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from app.config import get_settings
from app.storage.base import BlobStore, LiteratureRepository
from app.storage.gcp_store import FirestoreLiteratureRepository, GcsBlobStore
from app.storage.local_store import LocalBlobStore, LocalLiteratureRepository


@lru_cache(maxsize=1)
def get_repository() -> LiteratureRepository:
    settings = get_settings()
    if settings.storage_backend == "local":
        return LocalLiteratureRepository(Path(settings.local_data_dir).resolve())
    return FirestoreLiteratureRepository(
        project_id=settings.gcp_project_id,
        database=settings.firestore_database,
    )


@lru_cache(maxsize=1)
def get_blob_store() -> BlobStore:
    settings = get_settings()
    if settings.storage_backend == "local":
        return LocalBlobStore(Path(settings.local_data_dir).resolve())
    return GcsBlobStore(
        project_id=settings.gcp_project_id,
        bucket_name=settings.gcs_bucket_name,
    )
