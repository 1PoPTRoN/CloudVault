const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/api';

// Access token lives ONLY in JS memory (never localStorage) to prevent XSS theft.
let memoryAccessToken = null;
let refreshPromise = null;
let onSessionInvalidated = null;

export const setAccessToken = (token) => {
  memoryAccessToken = token || null;
};

export const getAccessToken = () => memoryAccessToken;

export const clearAccessToken = () => {
  memoryAccessToken = null;
};

export const registerSessionInvalidatedHandler = (handler) => {
  onSessionInvalidated = handler;
};

const getHeaders = () => {
  const headers = { 'Content-Type': 'application/json' };
  if (memoryAccessToken) headers['Authorization'] = `Bearer ${memoryAccessToken}`;
  return headers;
};

/** Force logout — clear in-memory token, notify AuthContext, and redirect if on protected route */
const forceLogout = () => {
  memoryAccessToken = null;
  // Clean up any legacy keys from older sessions
  localStorage.removeItem('token');
  localStorage.removeItem('user_name');
  localStorage.removeItem('user_email');
  localStorage.removeItem('auth_provider');
  localStorage.removeItem('login_time');
  if (onSessionInvalidated) onSessionInvalidated();
  if (window.location.pathname.startsWith('/dashboard') || window.location.pathname.startsWith('/api')) {
    window.location.href = '/login';
  }
};

/**
 * Exchange the HttpOnly refresh cookie for a fresh access token (and rotated cookie).
 * Uses a single-flight lock so concurrent requests trigger only one /refresh call.
 */
export const refreshSessionApi = async () => {
  if (refreshPromise) return refreshPromise;

  refreshPromise = (async () => {
    try {
      const response = await fetch(`${API_URL}/auth/refresh`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'X-Requested-With': 'CloudVault' },
      });
      if (!response.ok) {
        memoryAccessToken = null;
        return null;
      }
      const data = await response.json();
      memoryAccessToken = data.access_token;
      return data;
    } catch {
      return null;
    } finally {
      refreshPromise = null;
    }
  })();

  return refreshPromise;
};

/**
 * Wrapper around fetch for authenticated requests.
 * - Ensures an in-memory access token is available (refreshing via HttpOnly cookie if needed)
 * - On 401, silently rotates the token once and retries the request before logging out
 */
const authFetch = async (url, options = {}) => {
  if (!memoryAccessToken) {
    await refreshSessionApi();
  }

  const buildOptions = () => {
    const headers = new Headers(options.headers || {});
    if (memoryAccessToken) {
      headers.set('Authorization', `Bearer ${memoryAccessToken}`);
    }
    return { ...options, headers };
  };

  let response = await fetch(url, buildOptions());
  if (response.status === 401) {
    const refreshed = await refreshSessionApi();
    if (!refreshed?.access_token) {
      forceLogout();
      throw new Error('Session expired');
    }
    response = await fetch(url, buildOptions());
    if (response.status === 401) {
      forceLogout();
      throw new Error('Session expired');
    }
  }
  return response;
};

export const healthCheckApi = async () => {
    const response = await fetch(`${API_URL.replace('/api', '')}/health`, {
        headers: { 'Content-Type': 'application/json' }
    });
    if (!response.ok) throw new Error('Backend unreachable');
    return response.json();
};

export const loginApi = async (email, password) => {
    const formData = new URLSearchParams();
    formData.append('username', email);
    formData.append('password', password);
    
    const response = await fetch(`${API_URL}/auth/login`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: formData.toString()
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.detail || 'Login failed');
    }
    const data = await response.json();
    memoryAccessToken = data.access_token;
    return data;
};

export const registerApi = async (name, email, password) => {
    const response = await fetch(`${API_URL}/auth/register`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email, password, full_name: name })
    });
    if (!response.ok) {
        const err = await response.json();
        throw new Error(err.detail || 'Registration failed');
    }
    return response.json();
};

export const googleAuthApi = async (credential) => {
    const response = await fetch(`${API_URL}/auth/google`, {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ credential })
    });
    if (!response.ok) {
        const err = await response.json();
        throw new Error(err.detail || 'Google Login failed');
    }
    const data = await response.json();
    memoryAccessToken = data.access_token;
    return data;
};

export const logoutApi = async () => {
    try {
        await fetch(`${API_URL}/auth/logout`, {
            method: 'POST',
            credentials: 'include',
            headers: { 'X-Requested-With': 'CloudVault' },
        });
    } finally {
        memoryAccessToken = null;
        localStorage.removeItem('token');
        localStorage.removeItem('user_name');
        localStorage.removeItem('user_email');
        localStorage.removeItem('auth_provider');
        localStorage.removeItem('login_time');
    }
};

export const fetchFilesApi = async () => {
    const response = await authFetch(`${API_URL}/files/`, { headers: getHeaders() });
    if (!response.ok) throw new Error('Failed to fetch files');
    return response.json();
};

export const fetchTrashedFilesApi = async () => {
    const response = await authFetch(`${API_URL}/files/trash`, { headers: getHeaders() });
    if (!response.ok) throw new Error('Failed to fetch trash');
    return response.json();
};

const MAX_CLIENT_HASH_BYTES = 25 * 1024 * 1024; // 25 MB (skip pre-hash on larger files for instant start)
const MULTIPART_THRESHOLD_BYTES = 20 * 1024 * 1024; // 20 MB
const MULTIPART_CONCURRENCY = 4;
const CHUNK_MAX_RETRIES = 3;

async function computeFileSha256(file) {
    if (!window.crypto?.subtle || file.size > MAX_CLIENT_HASH_BYTES) {
        return null;
    }
    const buffer = await file.arrayBuffer();
    const hashBuffer = await window.crypto.subtle.digest('SHA-256', buffer);
    return Array.from(new Uint8Array(hashBuffer))
        .map((b) => b.toString(16).padStart(2, '0'))
        .join('');
}

function putFileToS3(uploadUrl, file, contentType, onProgress) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', uploadUrl);
        xhr.setRequestHeader('Content-Type', contentType);

        xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && onProgress) {
                const percent = Math.min(98, Math.round((e.loaded / e.total) * 98));
                onProgress(percent);
            }
        };

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                resolve();
            } else {
                reject(new Error(`S3 upload failed (${xhr.status})`));
            }
        };

        xhr.onerror = () => reject(new Error('Network/CORS error while uploading to S3'));
        xhr.send(file);
    });
}

function putChunkOnce(url, chunkBlob, onChunkLoaded) {
    return new Promise((resolve, reject) => {
        const xhr = new XMLHttpRequest();
        xhr.open('PUT', url);

        xhr.upload.onprogress = (e) => {
            if (e.lengthComputable && onChunkLoaded) {
                onChunkLoaded(e.loaded);
            }
        };

        xhr.onload = () => {
            if (xhr.status >= 200 && xhr.status < 300) {
                const etag = xhr.getResponseHeader('ETag');
                if (!etag) {
                    reject(new Error('Missing ETag header from S3 (check bucket CORS ExposeHeaders)'));
                    return;
                }
                if (onChunkLoaded) onChunkLoaded(chunkBlob.size);
                resolve(etag);
            } else {
                reject(new Error(`S3 chunk upload failed (${xhr.status})`));
            }
        };

        xhr.onerror = () => reject(new Error('Network error during chunk upload'));
        xhr.send(chunkBlob);
    });
}

async function putChunkWithRetry(url, chunkBlob, onChunkLoaded) {
    let lastError;
    for (let attempt = 1; attempt <= CHUNK_MAX_RETRIES; attempt++) {
        try {
            return await putChunkOnce(url, chunkBlob, onChunkLoaded);
        } catch (err) {
            lastError = err;
            if (onChunkLoaded) onChunkLoaded(0);
            if (attempt < CHUNK_MAX_RETRIES) {
                await new Promise((r) => setTimeout(r, attempt * 500));
            }
        }
    }
    throw lastError;
}

async function uploadMultipartToS3(file, contentType, folderId, onProgress) {
    const initRes = await authFetch(`${API_URL}/files/multipart/initiate`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            filename: file.name,
            content_type: contentType,
            file_size_bytes: file.size,
            folder_id: folderId || null,
        }),
    });
    if (!initRes.ok) {
        const err = await initRes.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to initiate multipart upload');
    }

    const { upload_id, s3_key, part_size, parts } = await initRes.json();
    const partLoaded = new Array(parts.length).fill(0);
    const results = new Array(parts.length);
    let nextIdx = 0;

    const emitTotalProgress = () => {
        if (!onProgress) return;
        const uploaded = partLoaded.reduce((acc, v) => acc + v, 0);
        const pct = Math.min(98, Math.round((uploaded / file.size) * 98));
        onProgress(pct);
    };

    try {
        const worker = async () => {
            while (nextIdx < parts.length) {
                const idx = nextIdx++;
                const { part_number, url } = parts[idx];
                const start = (part_number - 1) * part_size;
                const end = Math.min(file.size, start + part_size);
                const chunk = file.slice(start, end);

                const etag = await putChunkWithRetry(url, chunk, (loadedBytes) => {
                    partLoaded[idx] = loadedBytes;
                    emitTotalProgress();
                });
                results[idx] = { part_number, etag };
            }
        };

        const workerCount = Math.min(MULTIPART_CONCURRENCY, parts.length);
        await Promise.all(Array.from({ length: workerCount }, () => worker()));

        const completeRes = await authFetch(`${API_URL}/files/multipart/complete`, {
            method: 'POST',
            headers: { ...getHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({
                filename: file.name,
                s3_key,
                upload_id,
                content_type: contentType,
                file_size_bytes: file.size,
                folder_id: folderId || null,
                parts: results,
            }),
        });
        if (!completeRes.ok) {
            const err = await completeRes.json().catch(() => ({}));
            throw new Error(err.detail || 'Failed to assemble file in S3');
        }

        if (onProgress) onProgress(100);
        const completed = await completeRes.json();
        return { ...completed, deduplicated: false, multipart: true };
    } catch (err) {
        // Abort incomplete multipart upload so orphaned parts don't linger in S3
        await authFetch(`${API_URL}/files/multipart/abort`, {
            method: 'POST',
            headers: { ...getHeaders(), 'Content-Type': 'application/json' },
            body: JSON.stringify({ s3_key, upload_id }),
        }).catch(() => {});
        throw err;
    }
}

export const uploadFileApi = async (file, onProgress, folderId = null) => {
    const contentType = file.type || 'application/octet-stream';

    // Use parallel S3 Multipart Upload for files >= 20 MB (4 concurrent connections, up to 10 GB)
    if (file.size >= MULTIPART_THRESHOLD_BYTES) {
        return uploadMultipartToS3(file, contentType, folderId, onProgress);
    }

    const sha256 = await computeFileSha256(file);

    const presignRes = await authFetch(`${API_URL}/files/presigned-upload`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            filename: file.name,
            content_type: contentType,
            file_size_bytes: file.size,
            sha256,
            folder_id: folderId || null,
        }),
    });
    if (!presignRes.ok) {
        const err = await presignRes.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to prepare upload');
    }

    const presign = await presignRes.json();

    // Instant deduplicated upload — already stored in S3 for this user
    if (presign.deduplicated) {
        if (onProgress) onProgress(100);
        return presign;
    }

    // Upload directly from browser to S3 (0 bytes buffered in backend RAM)
    await putFileToS3(presign.upload_url, file, presign.content_type || contentType, onProgress);

    const confirmRes = await authFetch(`${API_URL}/files/confirm`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({
            filename: file.name,
            s3_key: presign.s3_key,
            content_type: presign.content_type || contentType,
            file_size_bytes: file.size,
            sha256,
            folder_id: folderId || null,
        }),
    });
    if (!confirmRes.ok) {
        const err = await confirmRes.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to confirm upload');
    }

    if (onProgress) onProgress(100);
    const confirmed = await confirmRes.json();
    return { ...confirmed, deduplicated: false };
};

export const deleteFileApi = async (fileId) => {
    const response = await authFetch(`${API_URL}/files/${fileId}`, {
        method: 'DELETE',
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Delete failed');
    return response.json();
};

export const permanentDeleteFileApi = async (fileId) => {
    const response = await authFetch(`${API_URL}/files/${fileId}/permanent`, {
        method: 'DELETE',
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Permanent delete failed');
    return response.json();
};

export const restoreFileApi = async (fileId) => {
    const response = await authFetch(`${API_URL}/files/${fileId}/restore`, {
        method: 'POST',
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Restore failed');
    return response.json();
};

export const searchFilesApi = async (query) => {
    const response = await authFetch(`${API_URL}/files/search?q=${encodeURIComponent(query)}`, {
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Search failed');
    return response.json();
};

export const fetchStorageStatsApi = async () => {
    const response = await authFetch(`${API_URL}/files/storage-stats`, {
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Failed to fetch storage stats');
    return response.json();
};

export const shareFileApi = async (fileId, expiresHours = 24, password = null) => {
    const options = {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getHeaders() },
    };
    if (password) {
        options.body = JSON.stringify({ password });
    }
    const response = await authFetch(`${API_URL}/files/${fileId}/share?expires_hours=${expiresHours}`, options);
    if (!response.ok) throw new Error('Failed to generate share link');
    return response.json();
};

export const revokeShareApi = async (fileId) => {
    const response = await authFetch(`${API_URL}/files/${fileId}/share`, {
        method: 'DELETE',
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Failed to revoke share link');
    return response.json();
};

export const changePasswordApi = async (currentPassword, newPassword) => {
    const response = await authFetch(`${API_URL}/auth/change-password`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...getHeaders() },
        body: JSON.stringify({ current_password: currentPassword, new_password: newPassword })
    });
    if (!response.ok) {
        const err = await response.json();
        throw new Error(err.detail || 'Failed to change password');
    }
    return response.json();
};

export const fetchMeApi = async () => {
    const response = await authFetch(`${API_URL}/auth/me`, {
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Failed to fetch user profile');
    return response.json();
};

export const getDownloadUrlApi = async (fileId) => {
    const response = await authFetch(`${API_URL}/files/${fileId}/download`, {
        headers: getHeaders()
    });
    if (!response.ok) throw new Error('Download request failed');
    return response.json();
};

export const fetchFoldersApi = async () => {
    const response = await authFetch(`${API_URL}/folders/`, { headers: getHeaders() });
    if (!response.ok) throw new Error('Failed to fetch folders');
    return response.json();
};

export const createFolderApi = async (name, parentId = null) => {
    const response = await authFetch(`${API_URL}/folders/`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, parent_id: parentId || null }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to create folder');
    }
    return response.json();
};

export const renameFolderApi = async (folderId, name) => {
    const response = await authFetch(`${API_URL}/folders/${folderId}`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ name }),
    });
    if (!response.ok) {
        const err = await response.json().catch(() => ({}));
        throw new Error(err.detail || 'Failed to rename folder');
    }
    return response.json();
};

export const deleteFolderApi = async (folderId) => {
    const response = await authFetch(`${API_URL}/folders/${folderId}`, {
        method: 'DELETE',
        headers: getHeaders(),
    });
    if (!response.ok) throw new Error('Failed to delete folder');
    return response.json();
};

export const moveFileApi = async (fileId, folderId = null) => {
    const response = await authFetch(`${API_URL}/files/${fileId}/move`, {
        method: 'PATCH',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ folder_id: folderId || null }),
    });
    if (!response.ok) throw new Error('Failed to move file');
    return response.json();
};

export const moveBulkFilesApi = async (fileIds, folderId = null) => {
    const response = await authFetch(`${API_URL}/files/move-bulk`, {
        method: 'POST',
        headers: { ...getHeaders(), 'Content-Type': 'application/json' },
        body: JSON.stringify({ file_ids: fileIds, folder_id: folderId || null }),
    });
    if (!response.ok) throw new Error('Failed to move files');
    return response.json();
};
