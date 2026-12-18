import math
import os
from fastapi import APIRouter, Depends, HTTPException, File, UploadFile, Request, Body
from typing import List, Optional
import secrets
from datetime import datetime, timedelta
from bson import ObjectId
from pydantic import BaseModel
from app.schemas import UserOut
from app.api.deps import get_current_user
from app.core.database import files_col, folders_col
from app.core.s3 import (
    upload_to_s3,
    delete_from_s3,
    generate_presigned_url,
    generate_presigned_put_url,
    head_s3_object,
    create_multipart_upload,
    generate_presigned_part_urls,
    complete_multipart_upload,
    abort_multipart_upload,
)
from app.core.security import hash_password

router = APIRouter()

MAX_SIZE_BYTES = 10 * 1024 * 1024 * 1024  # 10 GB
VALID_EXPIRY_HOURS = {1, 24, 72, 168}  # 1h, 24h, 3d, 7d


class ShareRequest(BaseModel):
    password: Optional[str] = None


class PresignedUploadRequest(BaseModel):
    filename: str
    content_type: str = "application/octet-stream"
    file_size_bytes: int
    sha256: Optional[str] = None
    folder_id: Optional[str] = None


class ConfirmUploadRequest(BaseModel):
    filename: str
    s3_key: str
    content_type: str = "application/octet-stream"
    file_size_bytes: int
    sha256: Optional[str] = None
    folder_id: Optional[str] = None


class MoveFileRequest(BaseModel):
    folder_id: Optional[str] = None


class MoveBulkRequest(BaseModel):
    file_ids: List[str]
    folder_id: Optional[str] = None


class MultipartInitiateRequest(BaseModel):
    filename: str
    content_type: str = "application/octet-stream"
    file_size_bytes: int
    folder_id: Optional[str] = None


class MultipartPartItem(BaseModel):
    part_number: int
    etag: str


class MultipartCompleteRequest(BaseModel):
    filename: str
    s3_key: str
    upload_id: str
    content_type: str = "application/octet-stream"
    file_size_bytes: int
    folder_id: Optional[str] = None
    parts: List[MultipartPartItem]


class MultipartAbortRequest(BaseModel):
    s3_key: str
    upload_id: str


async def _validate_folder_id(user_id: str, folder_id: Optional[str]) -> Optional[str]:
    if not folder_id:
        return None
    if not ObjectId.is_valid(folder_id):
        raise HTTPException(status_code=400, detail="Invalid folder ID")
    folder = await folders_col.find_one(
        {"_id": ObjectId(folder_id), "user_id": user_id, "is_trashed": {"$ne": True}}
    )
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")
    return folder_id


async def _get_user_used_bytes(user_id: str) -> int:
    pipeline = [
        {"$match": {"user_id": user_id}},
        {"$group": {"_id": None, "total_size": {"$sum": "$file_size_bytes"}}},
    ]
    result = await files_col.aggregate(pipeline).to_list(length=1)
    return result[0]["total_size"] if result else 0


@router.post("/presigned-upload")
async def create_presigned_upload(
    body: PresignedUploadRequest,
    current_user: UserOut = Depends(get_current_user),
):
    """Issue a direct-to-S3 presigned PUT URL, or deduplicate instantly via SHA-256."""
    safe_name = os.path.basename(body.filename).strip()
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid filename")
    if body.file_size_bytes < 0 or body.file_size_bytes > MAX_SIZE_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 10 GB limit")

    used_bytes = await _get_user_used_bytes(current_user.id)
    if used_bytes + body.file_size_bytes > MAX_SIZE_BYTES:
        raise HTTPException(status_code=400, detail="Storage quota exceeded")

    content_type = body.content_type or "application/octet-stream"
    folder_id = await _validate_folder_id(current_user.id, body.folder_id)

    # Per-user SHA-256 deduplication: reuse existing S3 object if content matches
    if body.sha256:
        existing = await files_col.find_one(
            {
                "user_id": current_user.id,
                "sha256": body.sha256,
                "is_trashed": {"$ne": True},
            }
        )
        if existing and head_s3_object(existing["s3_key"]):
            file_doc = {
                "user_id": current_user.id,
                "original_name": safe_name,
                "s3_key": existing["s3_key"],
                "file_type": content_type,
                "file_size_bytes": existing.get("file_size_bytes", body.file_size_bytes),
                "sha256": body.sha256,
                "folder_id": folder_id,
                "uploaded_at": datetime.utcnow(),
                "is_trashed": False,
            }
            result = await files_col.insert_one(file_doc)
            return {
                "deduplicated": True,
                "file_id": str(result.inserted_id),
                "s3_key": existing["s3_key"],
                "url": generate_presigned_url(existing["s3_key"]),
            }

    unique_key = f"{current_user.id}/{secrets.token_hex(4)}_{safe_name}"
    upload_url = generate_presigned_put_url(unique_key, content_type)
    return {
        "deduplicated": False,
        "upload_url": upload_url,
        "s3_key": unique_key,
        "content_type": content_type,
    }


@router.post("/confirm")
async def confirm_presigned_upload(
    body: ConfirmUploadRequest,
    current_user: UserOut = Depends(get_current_user),
):
    """Verify the direct S3 upload succeeded and record file metadata in MongoDB."""
    if not body.s3_key.startswith(f"{current_user.id}/"):
        raise HTTPException(status_code=403, detail="Invalid S3 key for user")

    head = head_s3_object(body.s3_key)
    if not head:
        raise HTTPException(status_code=400, detail="File not found in S3. Upload may have failed.")

    actual_size = head.get("ContentLength", body.file_size_bytes)
    safe_name = os.path.basename(body.filename).strip() or "Untitled"
    folder_id = await _validate_folder_id(current_user.id, body.folder_id)

    file_doc = {
        "user_id": current_user.id,
        "original_name": safe_name,
        "s3_key": body.s3_key,
        "file_type": body.content_type or "application/octet-stream",
        "file_size_bytes": actual_size,
        "sha256": body.sha256,
        "folder_id": folder_id,
        "uploaded_at": datetime.utcnow(),
        "is_trashed": False,
    }

    try:
        result = await files_col.insert_one(file_doc)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database insertion error: {str(e)}")

    return {
        "file_id": str(result.inserted_id),
        "s3_key": body.s3_key,
        "url": generate_presigned_url(body.s3_key),
    }


MIN_PART_SIZE_BYTES = 10 * 1024 * 1024  # 10 MB per part (S3 minimum is 5 MB)


@router.post("/multipart/initiate")
async def initiate_multipart_upload(
    body: MultipartInitiateRequest,
    current_user: UserOut = Depends(get_current_user),
):
    """Start an S3 multipart upload and return presigned upload_part URLs for parallel upload."""
    safe_name = os.path.basename(body.filename).strip()
    if not safe_name:
        raise HTTPException(status_code=400, detail="Invalid filename")
    if body.file_size_bytes <= 0 or body.file_size_bytes > MAX_SIZE_BYTES:
        raise HTTPException(status_code=400, detail="File size must be between 1 byte and 10 GB")

    used_bytes = await _get_user_used_bytes(current_user.id)
    if used_bytes + body.file_size_bytes > MAX_SIZE_BYTES:
        raise HTTPException(status_code=400, detail="Storage quota exceeded")

    folder_id = await _validate_folder_id(current_user.id, body.folder_id)
    content_type = body.content_type or "application/octet-stream"
    part_size = max(MIN_PART_SIZE_BYTES, math.ceil(body.file_size_bytes / 1000))
    total_parts = max(1, math.ceil(body.file_size_bytes / part_size))

    unique_key = f"{current_user.id}/{secrets.token_hex(4)}_{safe_name}"
    upload_id = create_multipart_upload(unique_key, content_type)
    parts = generate_presigned_part_urls(unique_key, upload_id, total_parts)

    return {
        "upload_id": upload_id,
        "s3_key": unique_key,
        "part_size": part_size,
        "total_parts": total_parts,
        "parts": parts,
        "folder_id": folder_id,
    }


@router.post("/multipart/complete")
async def finish_multipart_upload(
    body: MultipartCompleteRequest,
    current_user: UserOut = Depends(get_current_user),
):
    """Merge uploaded parts in S3 and save file metadata in MongoDB."""
    if not body.s3_key.startswith(f"{current_user.id}/"):
        raise HTTPException(status_code=403, detail="Invalid S3 key for user")
    if not body.parts:
        raise HTTPException(status_code=400, detail="No uploaded parts provided")

    folder_id = await _validate_folder_id(current_user.id, body.folder_id)
    parts_payload = [{"part_number": p.part_number, "etag": p.etag} for p in body.parts]

    try:
        complete_multipart_upload(body.s3_key, body.upload_id, parts_payload)
    except Exception as e:
        raise HTTPException(status_code=400, detail=f"Failed to complete multipart upload: {str(e)}")

    head = head_s3_object(body.s3_key)
    actual_size = head.get("ContentLength", body.file_size_bytes) if head else body.file_size_bytes
    safe_name = os.path.basename(body.filename).strip() or "Untitled"

    file_doc = {
        "user_id": current_user.id,
        "original_name": safe_name,
        "s3_key": body.s3_key,
        "file_type": body.content_type or "application/octet-stream",
        "file_size_bytes": actual_size,
        "folder_id": folder_id,
        "uploaded_at": datetime.utcnow(),
        "is_trashed": False,
    }

    try:
        result = await files_col.insert_one(file_doc)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database insertion error: {str(e)}")

    return {
        "file_id": str(result.inserted_id),
        "s3_key": body.s3_key,
        "url": generate_presigned_url(body.s3_key),
    }


@router.post("/multipart/abort")
async def cancel_multipart_upload(
    body: MultipartAbortRequest,
    current_user: UserOut = Depends(get_current_user),
):
    """Abort an incomplete S3 multipart upload."""
    if not body.s3_key.startswith(f"{current_user.id}/"):
        raise HTTPException(status_code=403, detail="Invalid S3 key for user")
    abort_multipart_upload(body.s3_key, body.upload_id)
    return {"message": "Multipart upload aborted"}


@router.post("/upload")
async def upload_file(
    file: UploadFile = File(...),
    current_user: UserOut = Depends(get_current_user)
):
    file_bytes = await file.read()
    if len(file_bytes) > MAX_SIZE_BYTES:
        raise HTTPException(status_code=400, detail="File exceeds 10 GB limit")

    unique_name = f"{secrets.token_hex(4)}_{file.filename}"

    # Upload to S3
    upload_to_s3(file_bytes, unique_name, file.content_type or "application/octet-stream")

    file_doc = {
        "user_id": current_user.id,
        "original_name": file.filename,
        "s3_key": unique_name,
        "file_type": file.content_type,
        "file_size_bytes": len(file_bytes),
        "uploaded_at": datetime.utcnow(),
        "is_trashed": False
    }

    try:
        result = await files_col.insert_one(file_doc)
    except Exception as e:
        raise HTTPException(status_code=500, detail=f"Database insertion error: {str(e)}")

    return {"file_id": str(result.inserted_id), "url": unique_name}


@router.get("/")
async def list_files(current_user: UserOut = Depends(get_current_user)):
    cursor = files_col.find({"user_id": current_user.id, "is_trashed": {"$ne": True}}).sort("uploaded_at", -1)
    files = await cursor.to_list(length=100)

    now = datetime.utcnow()
    for f in files:
        f["id"] = str(f["_id"])
        del f["_id"]
        f["url"] = generate_presigned_url(f["s3_key"])
        if f.get("share_token"):
            expires_at = f.get("share_expires_at")
            # Auto-revoke expired share links
            if expires_at and expires_at < now:
                await files_col.update_one(
                    {"_id": ObjectId(f["id"])},
                    {"$unset": {"share_token": "", "share_expires_at": "", "share_password_hash": "", "share_created_at": ""}}
                )
                f["share_token"] = None
                f["share_expires_at"] = None
                f["share_password"] = None
            else:
                f["share_token"] = f["share_token"]
                f["share_expires_at"] = expires_at.isoformat() + "Z" if expires_at else None
                f["share_password"] = bool(f.get("share_password_hash"))
        else:
            f["share_token"] = None
            f["share_expires_at"] = None
            f["share_password"] = None

    return files


@router.get("/trash")
async def list_trashed_files(current_user: UserOut = Depends(get_current_user)):
    cursor = files_col.find({"user_id": current_user.id, "is_trashed": True}).sort("uploaded_at", -1)
    files = await cursor.to_list(length=100)

    for f in files:
        f["id"] = str(f["_id"])
        del f["_id"]
        f["url"] = generate_presigned_url(f["s3_key"])
        if f.get("share_token"):
            expires_at = f.get("share_expires_at")
            f["share_token"] = f["share_token"]
            f["share_expires_at"] = expires_at.isoformat() + "Z" if expires_at else None
            f["share_password"] = bool(f.get("share_password_hash"))
        else:
            f["share_token"] = None
            f["share_expires_at"] = None
            f["share_password"] = None

    return files


@router.get("/search")
async def search_files(q: str, current_user: UserOut = Depends(get_current_user)):
    cursor = files_col.find({
        "user_id": current_user.id,
        "is_trashed": {"$ne": True},
        "original_name": {"$regex": q, "$options": "i"}
    }).sort("uploaded_at", -1)

    files = await cursor.to_list(length=100)
    for f in files:
        f["id"] = str(f["_id"])
        del f["_id"]
        f["url"] = generate_presigned_url(f["s3_key"])

    return files


@router.get("/storage-stats")
async def get_storage_stats(current_user: UserOut = Depends(get_current_user)):
    total_size = await _get_user_used_bytes(current_user.id)
    limit = 10 * 1024 * 1024 * 1024

    return {
        "used_bytes": total_size,
        "limit_bytes": limit,
        "percentage": (total_size / limit * 100) if limit > 0 else 0
    }


@router.get("/{file_id}/download")
async def get_download_url(file_id: str, current_user: UserOut = Depends(get_current_user)):
    file = await files_col.find_one({"_id": ObjectId(file_id), "user_id": current_user.id})
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    # Presigned URL valid for 1 hour, forcing download via Content-Disposition
    filename = file.get("original_name", "download")
    download_url = generate_presigned_url(file["s3_key"], expires_in=3600, filename=filename)
    return {"download_url": download_url}


@router.delete("/{file_id}")
async def delete_file(file_id: str, current_user: UserOut = Depends(get_current_user)):
    file = await files_col.find_one({"_id": ObjectId(file_id), "user_id": current_user.id})
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    # Soft delete
    await files_col.update_one({"_id": ObjectId(file_id)}, {"$set": {"is_trashed": True}})
    return {"message": "Moved to trash successfully"}


@router.delete("/{file_id}/permanent")
async def permanent_delete_file(file_id: str, current_user: UserOut = Depends(get_current_user)):
    file = await files_col.find_one({"_id": ObjectId(file_id), "user_id": current_user.id})
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    # Only delete the S3 object if no other file document references it (safe for deduplication)
    other_refs = await files_col.count_documents(
        {"s3_key": file["s3_key"], "_id": {"$ne": ObjectId(file_id)}}
    )
    if other_refs == 0:
        delete_from_s3(file["s3_key"])

    await files_col.delete_one({"_id": ObjectId(file_id)})
    return {"message": "Permanently deleted"}


@router.post("/{file_id}/restore")
async def restore_file(file_id: str, current_user: UserOut = Depends(get_current_user)):
    file = await files_col.find_one({"_id": ObjectId(file_id), "user_id": current_user.id})
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    await files_col.update_one({"_id": ObjectId(file_id)}, {"$set": {"is_trashed": False}})
    return {"message": "Restored successfully"}


@router.patch("/{file_id}/move")
async def move_file(
    file_id: str,
    body: MoveFileRequest,
    current_user: UserOut = Depends(get_current_user),
):
    if not ObjectId.is_valid(file_id):
        raise HTTPException(status_code=400, detail="Invalid file ID")
    file = await files_col.find_one(
        {"_id": ObjectId(file_id), "user_id": current_user.id, "is_trashed": {"$ne": True}}
    )
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    target_folder_id = await _validate_folder_id(current_user.id, body.folder_id)
    await files_col.update_one(
        {"_id": ObjectId(file_id)},
        {"$set": {"folder_id": target_folder_id}},
    )
    return {"message": "File moved successfully", "folder_id": target_folder_id}


@router.post("/move-bulk")
async def move_bulk_files(
    body: MoveBulkRequest,
    current_user: UserOut = Depends(get_current_user),
):
    target_folder_id = await _validate_folder_id(current_user.id, body.folder_id)
    obj_ids = [ObjectId(fid) for fid in body.file_ids if ObjectId.is_valid(fid)]
    if not obj_ids:
        raise HTTPException(status_code=400, detail="No valid file IDs provided")

    await files_col.update_many(
        {"_id": {"$in": obj_ids}, "user_id": current_user.id, "is_trashed": {"$ne": True}},
        {"$set": {"folder_id": target_folder_id}},
    )
    return {"message": "Files moved successfully", "folder_id": target_folder_id}


@router.post("/{file_id}/share")
async def generate_share_link(
    file_id: str,
    expires_hours: int = 24,
    current_user: UserOut = Depends(get_current_user),
    body: Optional[ShareRequest] = Body(None)
):
    if expires_hours not in VALID_EXPIRY_HOURS:
        raise HTTPException(status_code=400, detail=f"Invalid expiry. Must be one of: {sorted(VALID_EXPIRY_HOURS)}")

    file = await files_col.find_one({"_id": ObjectId(file_id), "user_id": current_user.id})
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    password = body.password if body else None
    share_token = secrets.token_urlsafe(32)
    expiry = datetime.utcnow() + timedelta(hours=expires_hours)
    share_password_hash = hash_password(password) if password else None

    update = {
        "share_token": share_token,
        "share_expires_at": expiry,
        "share_created_at": datetime.utcnow(),
    }
    if share_password_hash:
        update["share_password_hash"] = share_password_hash
    else:
        update["share_password_hash"] = None

    await files_col.update_one({"_id": ObjectId(file_id)}, {"$set": update})

    return {"share_url": f"/share/{share_token}", "expires_at": expiry.isoformat() + "Z"}


@router.delete("/{file_id}/share")
async def revoke_share_link(
    file_id: str,
    current_user: UserOut = Depends(get_current_user)
):
    file = await files_col.find_one({"_id": ObjectId(file_id), "user_id": current_user.id})
    if not file:
        raise HTTPException(status_code=404, detail="File not found")

    await files_col.update_one(
        {"_id": ObjectId(file_id)},
        {"$unset": {"share_token": "", "share_expires_at": "", "share_password_hash": "", "share_created_at": ""}}
    )
    return {"message": "Share link revoked successfully"}
