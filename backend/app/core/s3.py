from typing import Optional
import boto3
from botocore.config import Config
from botocore.exceptions import ClientError
from app.core.config import settings


def get_s3_client():
    return boto3.client(
        "s3",
        aws_access_key_id=settings.AWS_ACCESS_KEY_ID,
        aws_secret_access_key=settings.AWS_SECRET_ACCESS_KEY,
        region_name=settings.AWS_REGION,
        endpoint_url=f"https://s3.{settings.AWS_REGION}.amazonaws.com",
        config=Config(signature_version="s3v4"),
    )


def upload_to_s3(file_bytes: bytes, s3_key: str, content_type: str) -> str:
    """Upload a file to S3 and return the S3 key."""
    client = get_s3_client()
    try:
        client.put_object(
            Bucket=settings.S3_BUCKET_NAME,
            Key=s3_key,
            Body=file_bytes,
            ContentType=content_type,
        )
        return s3_key
    except ClientError as e:
        raise Exception(f"S3 upload failed: {e}")


def delete_from_s3(s3_key: str) -> bool:
    """Delete a file from S3."""
    client = get_s3_client()
    try:
        client.delete_object(Bucket=settings.S3_BUCKET_NAME, Key=s3_key)
        return True
    except ClientError:
        return False


def generate_presigned_url(s3_key: str, expires_in: int = 3600, filename: str = None) -> str:
    """Generate a temporary download/preview URL valid for `expires_in` seconds."""
    client = get_s3_client()
    params = {"Bucket": settings.S3_BUCKET_NAME, "Key": s3_key}
    if filename:
        params["ResponseContentDisposition"] = f'attachment; filename="{filename}"'

    return client.generate_presigned_url(
        "get_object",
        Params=params,
        ExpiresIn=expires_in,
    )


def generate_presigned_put_url(s3_key: str, content_type: str, expires_in: int = 600) -> str:
    """Generate a temporary presigned PUT URL so the browser uploads directly to S3."""
    client = get_s3_client()
    return client.generate_presigned_url(
        "put_object",
        Params={
            "Bucket": settings.S3_BUCKET_NAME,
            "Key": s3_key,
            "ContentType": content_type,
        },
        ExpiresIn=expires_in,
    )


def head_s3_object(s3_key: str) -> Optional[dict]:
    """Verify an object exists in S3 and return its metadata, or None if missing."""
    client = get_s3_client()
    try:
        return client.head_object(Bucket=settings.S3_BUCKET_NAME, Key=s3_key)
    except ClientError:
        return None


def create_multipart_upload(s3_key: str, content_type: str) -> str:
    """Initiate an S3 multipart upload and return the UploadId."""
    client = get_s3_client()
    resp = client.create_multipart_upload(
        Bucket=settings.S3_BUCKET_NAME,
        Key=s3_key,
        ContentType=content_type,
    )
    return resp["UploadId"]


def generate_presigned_part_urls(
    s3_key: str,
    upload_id: str,
    total_parts: int,
    expires_in: int = 3600,
) -> list[dict]:
    """Generate presigned upload_part URLs for parts 1..total_parts."""
    client = get_s3_client()
    urls = []
    for part_number in range(1, total_parts + 1):
        url = client.generate_presigned_url(
            "upload_part",
            Params={
                "Bucket": settings.S3_BUCKET_NAME,
                "Key": s3_key,
                "UploadId": upload_id,
                "PartNumber": part_number,
            },
            ExpiresIn=expires_in,
        )
        urls.append({"part_number": part_number, "url": url})
    return urls


def complete_multipart_upload(s3_key: str, upload_id: str, parts: list[dict]) -> dict:
    """Assemble uploaded parts into a single S3 object."""
    client = get_s3_client()
    sorted_parts = sorted(
        [{"PartNumber": p["part_number"], "ETag": p["etag"]} for p in parts],
        key=lambda x: x["PartNumber"],
    )
    return client.complete_multipart_upload(
        Bucket=settings.S3_BUCKET_NAME,
        Key=s3_key,
        UploadId=upload_id,
        MultipartUpload={"Parts": sorted_parts},
    )


def abort_multipart_upload(s3_key: str, upload_id: str) -> bool:
    """Abort an incomplete multipart upload to avoid orphaned S3 parts."""
    client = get_s3_client()
    try:
        client.abort_multipart_upload(
            Bucket=settings.S3_BUCKET_NAME,
            Key=s3_key,
            UploadId=upload_id,
        )
        return True
    except ClientError:
        return False
