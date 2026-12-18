import re
from datetime import datetime
from typing import Optional
from bson import ObjectId
from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from app.api.deps import get_current_user
from app.core.database import files_col, folders_col
from app.schemas import UserOut

router = APIRouter()


class FolderCreate(BaseModel):
    name: str
    parent_id: Optional[str] = None


class FolderUpdate(BaseModel):
    name: Optional[str] = None
    parent_id: Optional[str] = None


def _serialize_folder(doc: dict) -> dict:
    return {
        "id": str(doc["_id"]),
        "name": doc["name"],
        "parent_id": doc.get("parent_id"),
        "created_at": doc["created_at"].isoformat() + "Z" if doc.get("created_at") else None,
    }


async def _validate_parent_folder(user_id: str, parent_id: Optional[str]) -> Optional[str]:
    if not parent_id:
        return None
    if not ObjectId.is_valid(parent_id):
        raise HTTPException(status_code=400, detail="Invalid parent folder ID")
    parent = await folders_col.find_one(
        {"_id": ObjectId(parent_id), "user_id": user_id, "is_trashed": {"$ne": True}}
    )
    if not parent:
        raise HTTPException(status_code=404, detail="Parent folder not found")
    return parent_id


@router.get("/")
async def list_folders(current_user: UserOut = Depends(get_current_user)):
    cursor = folders_col.find(
        {"user_id": current_user.id, "is_trashed": {"$ne": True}}
    ).sort("name", 1)
    docs = await cursor.to_list(length=500)
    return [_serialize_folder(d) for d in docs]


@router.post("/")
async def create_folder(
    body: FolderCreate,
    current_user: UserOut = Depends(get_current_user),
):
    clean_name = body.name.strip()
    if not clean_name or "/" in clean_name or "\\" in clean_name:
        raise HTTPException(status_code=400, detail="Invalid folder name")

    parent_id = await _validate_parent_folder(current_user.id, body.parent_id)

    existing = await folders_col.find_one({
        "user_id": current_user.id,
        "parent_id": parent_id,
        "name": {"$regex": f"^{re.escape(clean_name)}$", "$options": "i"},
        "is_trashed": {"$ne": True},
    })
    if existing:
        raise HTTPException(status_code=400, detail="A folder with this name already exists here")

    doc = {
        "user_id": current_user.id,
        "name": clean_name,
        "parent_id": parent_id,
        "is_trashed": False,
        "created_at": datetime.utcnow(),
    }
    res = await folders_col.insert_one(doc)
    doc["_id"] = res.inserted_id
    return _serialize_folder(doc)


@router.patch("/{folder_id}")
async def update_folder(
    folder_id: str,
    body: FolderUpdate,
    current_user: UserOut = Depends(get_current_user),
):
    if not ObjectId.is_valid(folder_id):
        raise HTTPException(status_code=400, detail="Invalid folder ID")

    folder = await folders_col.find_one(
        {"_id": ObjectId(folder_id), "user_id": current_user.id, "is_trashed": {"$ne": True}}
    )
    if not folder:
        raise HTTPException(status_code=404, detail="Folder not found")

    updates = {}
    target_parent = folder.get("parent_id")

    if body.parent_id is not None:
        if body.parent_id == folder_id:
            raise HTTPException(status_code=400, detail="Cannot move folder into itself")
        target_parent = await _validate_parent_folder(current_user.id, body.parent_id or None)
        # Prevent moving a folder inside one of its own descendants
        cursor = target_parent
        while cursor:
            if cursor == folder_id:
                raise HTTPException(status_code=400, detail="Cannot move folder into its subfolder")
            anc = await folders_col.find_one({"_id": ObjectId(cursor), "user_id": current_user.id})
            cursor = anc.get("parent_id") if anc else None
        updates["parent_id"] = target_parent

    if body.name is not None:
        clean_name = body.name.strip()
        if not clean_name or "/" in clean_name or "\\" in clean_name:
            raise HTTPException(status_code=400, detail="Invalid folder name")
        dup = await folders_col.find_one({
            "_id": {"$ne": ObjectId(folder_id)},
            "user_id": current_user.id,
            "parent_id": target_parent,
            "name": {"$regex": f"^{re.escape(clean_name)}$", "$options": "i"},
            "is_trashed": {"$ne": True},
        })
        if dup:
            raise HTTPException(status_code=400, detail="A folder with this name already exists here")
        updates["name"] = clean_name

    if updates:
        await folders_col.update_one({"_id": ObjectId(folder_id)}, {"$set": updates})
        folder.update(updates)

    return _serialize_folder(folder)


@router.delete("/{folder_id}")
async def delete_folder(
    folder_id: str,
    current_user: UserOut = Depends(get_current_user),
):
    """Delete a folder (and nested subfolders) while moving contained files safely to Trash."""
    if not ObjectId.is_valid(folder_id):
        raise HTTPException(status_code=400, detail="Invalid folder ID")

    root = await folders_col.find_one(
        {"_id": ObjectId(folder_id), "user_id": current_user.id, "is_trashed": {"$ne": True}}
    )
    if not root:
        raise HTTPException(status_code=404, detail="Folder not found")

    # Collect target folder + all nested descendant folder IDs
    all_user_folders = await folders_col.find(
        {"user_id": current_user.id, "is_trashed": {"$ne": True}}
    ).to_list(length=500)

    children_map = {}
    for f in all_user_folders:
        children_map.setdefault(f.get("parent_id"), []).append(str(f["_id"]))

    to_delete_ids = []
    queue = [folder_id]
    while queue:
        curr = queue.pop(0)
        to_delete_ids.append(curr)
        queue.extend(children_map.get(curr, []))

    # Move all active files inside these folders to Trash (clear folder_id so restore lands in root)
    await files_col.update_many(
        {"user_id": current_user.id, "folder_id": {"$in": to_delete_ids}, "is_trashed": {"$ne": True}},
        {"$set": {"is_trashed": True, "folder_id": None}},
    )

    obj_ids = [ObjectId(fid) for fid in to_delete_ids]
    await folders_col.delete_many({"_id": {"$in": obj_ids}, "user_id": current_user.id})

    return {"message": "Folder deleted and contained files moved to trash", "deleted_folder_ids": to_delete_ids}
