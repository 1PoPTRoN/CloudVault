import { useState, useMemo, useRef, useEffect } from 'react';
import { useLocation, useOutletContext } from 'react-router-dom';
import { AnimatePresence, motion } from 'motion/react';
import UploadModal from './UploadModal';
import FileDetailPanel from './FileDetailPanel';
import ShareModal from './ShareModal';
import { FolderFormModal, MoveToFolderModal } from './FolderModals';

// Sub-components
import StatsOverview from './FilesPage/StatsOverview';
import RecentActivity from './FilesPage/RecentActivity';
import StorageStatus from './FilesPage/StorageStatus';
import FileToolbar from './FilesPage/FileToolbar';
import FileListView from './FilesPage/FileListView';
import FileGridView from './FilesPage/FileGridView';
import EmptyState from './FilesPage/EmptyState';
import {
  Plus,
  Grid3X3,
  List,
  SlidersHorizontal,
  ArrowUpDown,
  Download,
  Share2,
  Trash2,
  MoreHorizontal,
  File,
  FileText,
  FileImage,
  FileArchive,
  FileSpreadsheet,
  RotateCcw,
  Trash,
  CheckSquare,
  Square,
  AlertTriangle,
  HardDrive,
  Users,
  Activity,
  TrendingUp,
  Clock,
  Upload,
  FolderPlus,
  Link2,
  Star,
  FileCode,
  Shield,
  Folder,
  FolderInput,
  Home,
  ChevronRight,
  X,
  Check,
  ChevronDown,
} from 'lucide-react';
import {
  deleteFileApi,
  permanentDeleteFileApi,
  restoreFileApi,
  uploadFileApi,
  getDownloadUrlApi,
  fetchFilesApi,
  fetchTrashedFilesApi,
  fetchStorageStatsApi,
  fetchFoldersApi,
  createFolderApi,
  renameFolderApi,
  deleteFolderApi,
  moveFileApi,
  moveBulkFilesApi,
} from '../services/api';

const CATEGORY_MAP = {
  documents: new Set(['PDF', 'DOC', 'DOCX', 'TXT', 'MD', 'RTF', 'CSV', 'XLS', 'XLSX', 'PPT', 'PPTX']),
  images: new Set(['PNG', 'JPG', 'JPEG', 'GIF', 'SVG', 'WEBP', 'BMP', 'TIFF', 'ICO']),
  media: new Set(['MP4', 'WEBM', 'MOV', 'AVI', 'MKV', 'MP3', 'WAV', 'M4A', 'FLAC', 'OGG', 'AAC']),
  code: new Set(['JS', 'JSX', 'TS', 'TSX', 'PY', 'HTML', 'CSS', 'JSON', 'XML', 'YAML', 'YML', 'SQL', 'SH', 'JAVA', 'CPP', 'C', 'GO', 'RS']),
  archives: new Set(['ZIP', 'RAR', '7Z', 'TAR', 'GZ']),
};

const CATEGORIES = [
  { key: 'all', label: 'All' },
  { key: 'documents', label: 'Documents' },
  { key: 'images', label: 'Images' },
  { key: 'media', label: 'Media' },
  { key: 'code', label: 'Code' },
  { key: 'archives', label: 'Archives' },
];

function getFileIcon(type, size) {
  const s = size || 18;
  switch (type) {
    case 'PDF': return <FileText size={s} className="text-[#8b8fa8]" />;
    case 'PNG':
    case 'JPG':
    case 'JPEG':
    case 'GIF':
    case 'SVG':
    case 'WEBP':
    case 'FIG': return <FileImage size={s} className="text-[#8b8fa8]" />;
    case 'ZIP':
    case 'RAR':
    case '7Z':
    case 'TAR':
    case 'GZ': return <FileArchive size={s} className="text-[#8b8fa8]" />;
    case 'XLSX':
    case 'XLS':
    case 'CSV': return <FileSpreadsheet size={s} className="text-[#8b8fa8]" />;
    case 'MD':
    case 'JS':
    case 'JSX':
    case 'TS':
    case 'TSX':
    case 'JSON':
    case 'HTML':
    case 'CSS':
    case 'PY': return <FileCode size={s} className="text-[#8b8fa8]" />;
    case 'FOLDER': return <Folder size={s} className="text-[#8b8fa8]" />;
    default: return <File size={s} className="text-[#8b8fa8]" />;
  }
}

function getFileTypeBg(type) {
  switch (type) {
    case 'PDF': return 'bg-[#1e2235]';
    case 'PNG':
    case 'JPG':
    case 'JPEG':
    case 'FIG': return 'bg-[#1e2235]';
    case 'ZIP': return 'bg-[#1e2235]';
    case 'XLSX':
    case 'CSV': return 'bg-[#1e2235]';
    case 'FOLDER': return 'bg-[#1e2235]';
    default: return 'bg-[#1e2235]';
  }
}

function formatBytes(bytes) {
  if (!bytes || bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB', 'TB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)).toString().replace(/\.?0+$/, '') + ' ' + sizes[i];
}

function getPageConfig(pathname) {
  if (pathname.includes('shared')) return { key: 'shared', title: 'Shared with Me', subtitle: 'Files shared by your team members', isShared: true, isTrash: false, isDashboard: false };
  if (pathname.includes('recent')) return { key: 'recent', title: 'Recent Files', subtitle: 'Your recently accessed files', isShared: false, isTrash: false, isDashboard: false };
  if (pathname.includes('trash')) return { key: 'trash', title: 'Trash', subtitle: 'Items are permanently deleted after 30 days', isShared: false, isTrash: true, isDashboard: false };
  return { key: 'dashboard', title: 'My Files', subtitle: 'Manage and organize your documents', isShared: false, isTrash: false, isDashboard: true };
}

export default function FilesPage() {
  const location = useLocation();
  const { files: allFiles, setFiles, trashedFiles, setTrashedFiles, folders, setFolders, searchQuery, storage, setStorage } = useOutletContext();

  const [isUploadOpen, setIsUploadOpen] = useState(false);
  const [selectedFile, setSelectedFile] = useState(null);
  const [viewMode, setViewMode] = useState('list');
  const [currentFolderId, setCurrentFolderId] = useState(null);
  const [activeCategory, setActiveCategory] = useState('all');
  const [isNewFolderOpen, setIsNewFolderOpen] = useState(false);
  const [renamingFolder, setRenamingFolder] = useState(null);
  const [moveTarget, setMoveTarget] = useState(null);

  // Sort & Filter
  const [sortField, setSortField] = useState('name');
  const [sortDirection, setSortDirection] = useState('asc');
  const [filterType, setFilterType] = useState('all');
  const [showSortMenu, setShowSortMenu] = useState(false);
  const [showFilterMenu, setShowFilterMenu] = useState(false);
  const sortRef = useRef(null);
  const filterRef = useRef(null);

  // Selection
  const [selectedIds, setSelectedIds] = useState(new Set());

  // Share modal
  const [shareFile, setShareFile] = useState(null);
  const [shareBulk, setShareBulk] = useState(false);

  // Handle share created - update file with share_token
  const handleShareCreated = (updatedFile) => {
    setFiles(prev => prev.map(f => f.id === updatedFile.id ? { ...f, ...updatedFile } : f));
    if (selectedFile?.id === updatedFile.id) {
      setSelectedFile(prev => ({ ...prev, ...updatedFile }));
    }
    setShareFile(null);
  };

  const config = getPageConfig(location.pathname);
  const { title, subtitle, isShared, isTrash, isDashboard } = config;

  // Build breadcrumb path for currentFolderId
  const breadcrumbs = useMemo(() => {
    const map = new Map((folders || []).map((f) => [f.id, f]));
    const chain = [];
    let cursor = currentFolderId;
    const seen = new Set();
    while (cursor && map.has(cursor) && !seen.has(cursor)) {
      seen.add(cursor);
      const node = map.get(cursor);
      chain.unshift({ id: node.id, name: node.name });
      cursor = node.parent_id || null;
    }
    return [{ id: null, name: 'My Files' }, ...chain];
  }, [folders, currentFolderId]);

  const currentFolderName = useMemo(() => {
    if (!currentFolderId) return null;
    return (folders || []).find((f) => f.id === currentFolderId)?.name || null;
  }, [folders, currentFolderId]);

  // Item counts per folder (direct subfolders + direct files)
  const folderItemCounts = useMemo(() => {
    const counts = {};
    (folders || []).forEach((f) => {
      if (f.parent_id) counts[f.parent_id] = (counts[f.parent_id] || 0) + 1;
    });
    allFiles.forEach((file) => {
      if (file.folder_id) counts[file.folder_id] = (counts[file.folder_id] || 0) + 1;
    });
    return counts;
  }, [folders, allFiles]);

  // Folders visible in the current My Files view
  const visibleFolders = useMemo(() => {
    if (!isDashboard || activeCategory !== 'all' || filterType !== 'all') return [];
    const list = folders || [];
    if (searchQuery && searchQuery.trim() !== '') {
      const q = searchQuery.toLowerCase();
      return list.filter((f) => f.name.toLowerCase().includes(q));
    }
    return list.filter((f) => (f.parent_id || null) === currentFolderId);
  }, [isDashboard, folders, currentFolderId, searchQuery, activeCategory, filterType]);

  // Filter by search query from Layout header
  const searchFiltered = useMemo(() => {
    if (!searchQuery || searchQuery.trim() === '') return allFiles;
    const q = searchQuery.toLowerCase();
    return allFiles.filter((f) => f.name.toLowerCase().includes(q));
  }, [allFiles, searchQuery]);

  // Get base files for current page
  const baseFiles = useMemo(() => {
    if (isTrash) return trashedFiles;
    if (isDashboard) {
      if (searchQuery && searchQuery.trim() !== '') return searchFiltered;
      if (activeCategory !== 'all' && currentFolderId === null) return searchFiltered;
      return searchFiltered.filter((f) => (f.folder_id || null) === currentFolderId);
    }
    if (isShared) return searchFiltered.filter((f) => f.sharedBy && f.sharedBy !== 'Me');
    // recent — sort by date desc, take last 10
    return [...searchFiltered].sort((a, b) => new Date(b.rawDate) - new Date(a.rawDate)).slice(0, 10);
  }, [isShared, isTrash, isDashboard, searchFiltered, trashedFiles, currentFolderId, searchQuery, activeCategory]);

  // Apply smart category + extension filter
  const filteredFiles = useMemo(() => {
    let list = baseFiles;
    if (activeCategory !== 'all' && CATEGORY_MAP[activeCategory]) {
      const allowed = CATEGORY_MAP[activeCategory];
      list = list.filter((f) => allowed.has((f.type || '').toUpperCase()));
    }
    if (filterType !== 'all') {
      list = list.filter((f) => f.type === filterType);
    }
    return list;
  }, [baseFiles, activeCategory, filterType]);

  // Apply sort
  const files = useMemo(() => {
    const sorted = [...filteredFiles].sort((a, b) => {
      let cmp = 0;
      switch (sortField) {
        case 'name':
          cmp = a.name.localeCompare(b.name);
          break;
        case 'type':
          cmp = a.type.localeCompare(b.type);
          break;
        case 'size':
          cmp = (a.size || 0) - (b.size || 0);
          break;
        case 'date':
          cmp = new Date(a.rawDate || 0) - new Date(b.rawDate || 0);
          break;
      }
      return sortDirection === 'asc' ? cmp : -cmp;
    });
    return sorted;
  }, [filteredFiles, sortField, sortDirection]);

  // Available types for filter
  const availableTypes = useMemo(() => {
    const types = new Set(baseFiles.map((f) => f.type));
    return Array.from(types).sort();
  }, [baseFiles]);

  // Clear selection when page or folder changes
  const prevKey = useRef(config.key);
  if (prevKey.current !== config.key) {
    prevKey.current = config.key;
    setSelectedIds(new Set());
    setShowSortMenu(false);
    setShowFilterMenu(false);
    setActiveCategory('all');
  }


  // Close dropdowns on outside click
  useEffect(() => {
    const handler = (e) => {
      if (sortRef.current && !sortRef.current.contains(e.target)) setShowSortMenu(false);
      if (filterRef.current && !filterRef.current.contains(e.target)) setShowFilterMenu(false);
    };
    document.addEventListener('mousedown', handler);
    return () => document.removeEventListener('mousedown', handler);
  }, []);

  // Selection helpers
  const allSelected = files.length > 0 && selectedIds.size === files.length;
  const someSelected = selectedIds.size > 0;

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(files.map((f) => f.id)));
    }
  };

  const toggleSelect = (id) => {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };


  // Real API: Delete file (soft delete → moves to trash)
  const handleDeleteFile = async (fileId) => {
    try {
      await deleteFileApi(fileId);
      const file = allFiles.find((f) => f.id === fileId);
      setFiles((prev) => prev.filter((f) => f.id !== fileId));
      if (file) {
        setTrashedFiles((prev) => [{ ...file, date: 'Deleted just now' }, ...prev]);
      }
      setSelectedFile((prev) => (prev?.id === fileId ? null : prev));
      setSelectedIds((prev) => {
        if (!prev.has(fileId)) return prev;
        const next = new Set(prev);
        next.delete(fileId);
        return next;
      });
    } catch (err) {
      console.error('Delete failed', err);
    }
  };

  // Real API: Restore file from trash
  const handleRestoreFile = async (fileId) => {
    try {
      await restoreFileApi(fileId);
      const file = trashedFiles.find((f) => f.id === fileId);
      setTrashedFiles((prev) => prev.filter((f) => f.id !== fileId));
      if (file) {
        setFiles((prev) => [{ ...file, date: 'Restored just now' }, ...prev]);
      }
      setSelectedFile((prev) => (prev?.id === fileId ? null : prev));
    } catch (err) {
      console.error('Restore failed', err);
    }
  };

  const refreshStorage = async () => {
    try {
      const stats = await fetchStorageStatsApi();
      setStorage(stats);
    } catch (err) {
      console.error('Failed to refresh storage stats', err);
    }
  };

  // Real API: Permanent delete
  const handlePermanentDelete = async (fileId) => {
    try {
      await permanentDeleteFileApi(fileId);
      setTrashedFiles((prev) => prev.filter((f) => f.id !== fileId));
      setSelectedFile((prev) => (prev?.id === fileId ? null : prev));
      await refreshStorage();
    } catch (err) {
      console.error('Permanent delete failed', err);
    }
  };

  // Bulk actions with real API
  const handleBulkDelete = async () => {
    if (isTrash) {
      // Permanent delete from trash
      await Promise.allSettled(
        [...selectedIds].map((id) => permanentDeleteFileApi(id))
      );
      setTrashedFiles((prev) => prev.filter((f) => !selectedIds.has(f.id)));
      await refreshStorage();
    } else if (isDashboard) {
      // Soft delete → move to trash
      await Promise.allSettled(
        [...selectedIds].map((id) => deleteFileApi(id))
      );
      const toTrash = allFiles.filter((f) => selectedIds.has(f.id));
      setFiles((prev) => prev.filter((f) => !selectedIds.has(f.id)));
      setTrashedFiles((prev) => [...toTrash.map((f) => ({ ...f, date: 'Deleted just now' })), ...prev]);
    }
    setSelectedFile((prev) => (prev && selectedIds.has(prev.id) ? null : prev));
    setSelectedIds(new Set());
  };

  const handleBulkRestore = async () => {
    await Promise.allSettled(
      [...selectedIds].map((id) => restoreFileApi(id))
    );
    const toRestore = trashedFiles.filter((f) => selectedIds.has(f.id));
    setTrashedFiles((prev) => prev.filter((f) => !selectedIds.has(f.id)));
    setFiles((prev) => [...toRestore.map((f) => ({ ...f, date: 'Restored just now' })), ...prev]);
    setSelectedFile((prev) => (prev && selectedIds.has(prev.id) ? null : prev));
    setSelectedIds(new Set());
  };

  const handleEmptyTrash = async () => {
    await Promise.allSettled(
      trashedFiles.map((f) => permanentDeleteFileApi(f.id))
    );
    setTrashedFiles([]);
    setSelectedFile(null);
    setSelectedIds(new Set());
    await refreshStorage();
  };

  const refreshFilesAndStorage = async () => {
    try {
      const [active, stats] = await Promise.all([fetchFilesApi(), fetchStorageStatsApi()]);
      const formatFile = (f) => ({
        id: f.id,
        name: f.original_name || 'Untitled',
        type: (f.original_name || '').split('.').pop()?.toUpperCase() || 'FILE',
        size: f.file_size_bytes,
        sizeLabel: formatBytes(f.file_size_bytes),
        date: f.uploaded_at ? new Date(f.uploaded_at).toLocaleDateString() : 'Unknown',
        rawDate: f.uploaded_at || '',
        url: f.url,
        folder_id: f.folder_id || null,
        sharedBy: 'Me',
        share_token: f.share_token || null,
        share_expires_at: f.share_expires_at || null,
        share_password: f.share_password || null,
      });
      setFiles(active.map(formatFile));
      setStorage(stats);
    } catch (err) {
      console.error('Failed to refresh files', err);
    }
  };

  const handleCreateFolder = async (name) => {
    const created = await createFolderApi(name, currentFolderId);
    setFolders((prev) => [...prev, created].sort((a, b) => a.name.localeCompare(b.name)));
  };

  const handleRenameFolder = async (name) => {
    if (!renamingFolder) return;
    const updated = await renameFolderApi(renamingFolder.id, name);
    setFolders((prev) =>
      prev.map((f) => (f.id === updated.id ? updated : f)).sort((a, b) => a.name.localeCompare(b.name))
    );
  };

  const handleDeleteFolder = async (folder) => {
    if (!confirm(`Delete folder "${folder.name}"? Any files inside will be moved to Trash.`)) return;
    try {
      const res = await deleteFolderApi(folder.id);
      const deletedIds = new Set(res.deleted_folder_ids || [folder.id]);
      setFolders((prev) => prev.filter((f) => !deletedIds.has(f.id)));
      if (currentFolderId && deletedIds.has(currentFolderId)) {
        setCurrentFolderId(folder.parent_id || null);
      }
      const [active, trashed, stats] = await Promise.all([
        fetchFilesApi(),
        fetchTrashedFilesApi(),
        fetchStorageStatsApi(),
      ]);
      const format = (f) => ({
        id: f.id,
        name: f.original_name || 'Untitled',
        type: (f.original_name || '').split('.').pop()?.toUpperCase() || 'FILE',
        size: f.file_size_bytes,
        sizeLabel: formatBytes(f.file_size_bytes),
        date: f.uploaded_at ? new Date(f.uploaded_at).toLocaleDateString() : 'Unknown',
        rawDate: f.uploaded_at || '',
        url: f.url,
        folder_id: f.folder_id || null,
        sharedBy: 'Me',
        share_token: f.share_token || null,
        share_expires_at: f.share_expires_at || null,
        share_password: f.share_password || null,
      });
      setFiles(active.map(format));
      setTrashedFiles(trashed.map(format));
      setStorage(stats);
    } catch (err) {
      console.error('Failed to delete folder', err);
    }
  };

  const handleMoveFiles = async (targetFolderId) => {
    if (!moveTarget) return;
    if (moveTarget.type === 'single') {
      await moveFileApi(moveTarget.file.id, targetFolderId);
      setFiles((prev) =>
        prev.map((f) => (f.id === moveTarget.file.id ? { ...f, folder_id: targetFolderId } : f))
      );
      setSelectedFile((prev) =>
        prev?.id === moveTarget.file.id ? { ...prev, folder_id: targetFolderId } : prev
      );
    } else if (moveTarget.type === 'bulk') {
      const ids = moveTarget.fileIds;
      await moveBulkFilesApi(ids, targetFolderId);
      const idSet = new Set(ids);
      setFiles((prev) => prev.map((f) => (idSet.has(f.id) ? { ...f, folder_id: targetFolderId } : f)));
      setSelectedIds(new Set());
    }
  };

  // Upload callback — refresh file list and storage after closing modal
  const handleUploadComplete = async () => {
    setIsUploadOpen(false);
    await refreshFilesAndStorage();
  };

  // Download handler
  const handleDownload = async (file) => {
    try {
      const data = await getDownloadUrlApi(file.id);
      if (data.download_url) {
        const link = document.createElement('a');
        link.href = data.download_url;
        link.download = file.name || 'download';
        document.body.appendChild(link);
        link.click();
        document.body.removeChild(link);
      }
    } catch (error) {
      console.error('Download via API failed, falling back to direct URL:', error);
      if (file.url) {
        const link = document.createElement('a');
        if (file.url.startsWith('http')) {
          link.href = file.url;
        } else {
          const API_URL = import.meta.env.VITE_API_URL || 'http://localhost:8000/api';
          const baseUrl = API_URL.replace('/api', '');
          link.href = `${baseUrl}${file.url}`;
        }
        link.download = file.name;
        link.target = '_blank';
        link.click();
      }
    }
  };

  // Stats from real data
  const usedBytes = storage?.used_bytes || 0;
  const limitBytes = storage?.limit_bytes || 10 * 1024 * 1024 * 1024;
  const usedGB = usedBytes > 0 && usedBytes < 100 * 1024 * 1024
    ? (usedBytes / (1024 * 1024 * 1024)).toFixed(2)
    : (usedBytes / (1024 * 1024 * 1024)).toFixed(1);
  const limitGB = (limitBytes / (1024 * 1024 * 1024)).toFixed(0);
  const rawPct = storage?.percentage ?? (limitBytes > 0 ? (usedBytes / limitBytes) * 100 : 0);
  const usedPercent = usedBytes > 0 && rawPct < 1 ? Number(rawPct.toFixed(1)) : Math.round(rawPct);

  const stats = [
    { label: 'Total Files', value: String(allFiles.length), change: `${allFiles.length} active files`, icon: File, trend: 'up' },
    { label: 'Storage Used', value: `${usedGB} GB`, change: `${usedPercent}% of ${limitGB} GB`, icon: HardDrive, trend: 'neutral' },
    { label: 'Shared Files', value: String(allFiles.filter(f => f.share_token && !f.deleted).length || '0'), change: 'Active shared links', icon: Users, trend: 'up' },
    { label: 'In Trash', value: String(trashedFiles.length), change: 'Auto-deleted after 30 days', icon: Activity, trend: 'neutral' },
  ];

  const quickActions = [
    { label: 'New Folder', icon: FolderPlus, action: () => setIsNewFolderOpen(true) },
    { label: 'Upload File', icon: Upload, action: () => setIsUploadOpen(true) },
  ];

  const sortOptions = [
    { label: 'Name', field: 'name' },
    { label: 'Date', field: 'date' },
    { label: 'Size', field: 'size' },
    { label: 'Type', field: 'type' },
  ];

  return (
    <div className="p-4 md:p-6 lg:p-8 max-w-[1400px] mx-auto">
      {/* Page Header */}
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-4 mb-6">
        <div>
          <div className="flex items-center gap-2 mb-1">
            {isTrash && <Trash size={20} className="text-gray-500 dark:text-[#555870]" />}
            {isShared && <Users size={20} className="text-gray-500 dark:text-[#555870]" />}
            <h1 className="text-2xl md:text-3xl text-gray-900 dark:text-[#e8e9f0] tracking-tight">{title}</h1>
          </div>
          <p className="text-sm text-gray-500 dark:text-[#555870] mt-0.5">{subtitle}</p>
        </div>
        <div className="flex items-center gap-2">
          {isTrash ? (
            <button
              onClick={handleEmptyTrash}
              className="flex items-center gap-2 px-4 py-2.5 bg-gray-100 dark:bg-[#1e2235] text-gray-500 dark:text-[#8b8fa8] rounded-lg hover:bg-gray-200 dark:hover:bg-[#1a1c26] transition-colors text-sm border border-gray-200 dark:border-[#1f2130]"
            >
              <Trash size={16} />
              <span>Empty Trash</span>
            </button>
          ) : (
            <>
              {isDashboard && quickActions.map((qa) => {
                const Icon = qa.icon;
                return (
                  <button
                    key={qa.label}
                    onClick={qa.action}
                    className={`flex items-center gap-2 px-4 py-2.5 rounded-lg transition-all text-sm ${
                      qa.label === 'Upload File'
                        ? 'bg-[#4f6ef7] text-white hover:bg-[#3d5bd9] shadow-sm'
                        : 'bg-gray-100 dark:bg-[#1e2235] text-gray-500 dark:text-[#8b8fa8] hover:bg-gray-200 dark:hover:bg-[#1a1c26] border border-gray-200 dark:border-[#1f2130]'
                    }`}
                  >
                    <Icon size={16} />
                    <span className="hidden sm:inline">{qa.label}</span>
                  </button>
                );
              })}
              {!isDashboard && (
                <button
                  onClick={() => setIsUploadOpen(true)}
                  className="flex items-center gap-2 px-4 py-2.5 bg-[#4f6ef7] text-white rounded-lg hover:bg-[#3d5bd9] transition-all shadow-sm text-sm"
                >
                  <Plus size={16} />
                  <span>Upload</span>
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Dashboard Stats + Activity */}
      {isDashboard && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 md:gap-6 mb-6 md:mb-8">
          <StatsOverview stats={stats} />
          <RecentActivity files={allFiles} onSelectFile={setSelectedFile} />
        </div>
      )}


      {/* Breadcrumbs + Smart Category Filters */}
      {isDashboard && (
        <div className="mb-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          {/* Breadcrumbs */}
          <div className="flex items-center gap-1 text-xs overflow-x-auto py-1">
            {breadcrumbs.map((crumb, idx) => {
              const isLast = idx === breadcrumbs.length - 1;
              return (
                <div key={crumb.id || 'root'} className="flex items-center gap-1 flex-shrink-0">
                  {idx > 0 && <ChevronRight size={13} className="text-gray-400 dark:text-[#555870]" />}
                  <button
                    onClick={() => { setCurrentFolderId(crumb.id); setSelectedIds(new Set()); }}
                    className={`flex items-center gap-1.5 px-2.5 py-1 rounded-lg transition-colors ${
                      isLast
                        ? 'bg-gray-100 dark:bg-[#1e2235] text-gray-900 dark:text-[#e8e9f0] font-medium'
                        : 'text-gray-500 dark:text-[#8b8fa8] hover:bg-gray-100 dark:hover:bg-[#1e2235] hover:text-gray-900 dark:hover:text-[#e8e9f0]'
                    }`}
                  >
                    {idx === 0 && <Home size={12} />}
                    <span>{crumb.name}</span>
                  </button>
                </div>
              );
            })}
          </div>

          {/* Smart Category Filter Chips */}
          <div className="flex items-center gap-1.5 overflow-x-auto py-1">
            {CATEGORIES.map((cat) => {
              const active = activeCategory === cat.key;
              return (
                <button
                  key={cat.key}
                  onClick={() => setActiveCategory(cat.key)}
                  className={`px-3 py-1 rounded-full text-xs transition-colors flex-shrink-0 border ${
                    active
                      ? 'bg-[#4f6ef7] text-white border-[#4f6ef7]'
                      : 'bg-white dark:bg-[#13151c] text-gray-500 dark:text-[#8b8fa8] border-gray-200 dark:border-[#1f2130] hover:border-gray-300 dark:hover:border-[#2a2d3e]'
                  }`}
                >
                  {cat.label}
                </button>
              );
            })}
          </div>
        </div>
      )}

      {/* Bulk Action Bar */}
      {someSelected && (
        <div className="mb-4 flex items-center gap-3 bg-gray-100 dark:bg-[#1e2235] text-gray-900 dark:text-[#e8e9f0] rounded-xl px-5 py-3 shadow-lg border border-gray-200 dark:border-[#1f2130]">
          <span className="text-sm">{selectedIds.size} selected</span>
          <div className="flex-1" />
          {!isTrash && (
            <>
              <button className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#13151c] hover:bg-gray-50 dark:hover:bg-[#1a1c26] transition-colors text-xs border border-gray-200 dark:border-[#1f2130]">
                <Download size={13} />
                Download
              </button>
              <button
                onClick={() => setMoveTarget({ type: 'bulk', fileIds: [...selectedIds] })}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#13151c] hover:bg-gray-50 dark:hover:bg-[#1a1c26] transition-colors text-xs border border-gray-200 dark:border-[#1f2130]"
              >
                <FolderInput size={13} />
                Move
              </button>
              <button
                onClick={() => setShareBulk(true)}
                className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#13151c] hover:bg-gray-50 dark:hover:bg-[#1a1c26] transition-colors text-xs border border-gray-200 dark:border-[#1f2130]"
              >
                <Share2 size={13} />
                Share
              </button>
            </>
          )}
          {isTrash && (
            <button
              onClick={handleBulkRestore}
              className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white dark:bg-[#13151c] hover:bg-gray-50 dark:hover:bg-[#1a1c26] transition-colors text-xs border border-gray-200 dark:border-[#1f2130]"
            >
              <RotateCcw size={13} />
              Restore
            </button>
          )}
          <button
            onClick={handleBulkDelete}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-[#e05c5c]/20 hover:bg-[#e05c5c]/30 text-[#e05c5c] transition-colors text-xs"
          >
            <Trash2 size={13} />
            {isTrash ? 'Delete Forever' : 'Delete'}
          </button>
          <button
            onClick={() => setSelectedIds(new Set())}
            className="w-7 h-7 rounded-lg bg-white dark:bg-[#13151c] hover:bg-gray-50 dark:hover:bg-[#1a1c26] flex items-center justify-center transition-colors ml-1 border border-gray-200 dark:border-[#1f2130]"
          >
            <X size={14} />
          </button>
        </div>
      )}

      <FileToolbar
        allSelected={allSelected}
        toggleSelectAll={toggleSelectAll}
        sortRef={sortRef}
        showSortMenu={showSortMenu}
        setShowSortMenu={setShowSortMenu}
        setShowFilterMenu={setShowFilterMenu}
        sortOptions={sortOptions}
        sortField={sortField}
        setSortField={setSortField}
        sortDirection={sortDirection}
        setSortDirection={setSortDirection}
        filterRef={filterRef}
        showFilterMenu={showFilterMenu}
        filterType={filterType}
        setFilterType={setFilterType}
        availableTypes={availableTypes}
        getFileIcon={getFileIcon}
        filesCount={files.length}
        viewMode={viewMode}
        setViewMode={setViewMode}
      />
       {/* Files & Folders */}
      {files.length === 0 && visibleFolders.length === 0 ? (
        <EmptyState isTrash={isTrash} filterType={filterType} />
      ) : viewMode === 'list' ? (
        <FileListView
          files={files}
          folders={visibleFolders}
          folderItemCounts={folderItemCounts}
          onOpenFolder={(id) => { setCurrentFolderId(id); setSelectedIds(new Set()); }}
          onRenameFolder={(folder) => setRenamingFolder(folder)}
          onDeleteFolder={handleDeleteFolder}
          selectedIds={selectedIds}
          toggleSelect={toggleSelect}
          allSelected={allSelected}
          toggleSelectAll={toggleSelectAll}
          setSelectedFile={setSelectedFile}
          getFileIcon={getFileIcon}
          formatBytes={formatBytes}
          isShared={isShared}
          isTrash={isTrash}
          handleRestoreFile={handleRestoreFile}
        />
      ) : (
        <FileGridView
          files={files}
          folders={visibleFolders}
          folderItemCounts={folderItemCounts}
          onOpenFolder={(id) => { setCurrentFolderId(id); setSelectedIds(new Set()); }}
          onRenameFolder={(folder) => setRenamingFolder(folder)}
          onDeleteFolder={handleDeleteFolder}
          selectedIds={selectedIds}
          toggleSelect={toggleSelect}
          setSelectedFile={setSelectedFile}
          getFileIcon={getFileIcon}
          formatBytes={formatBytes}
          isTrash={isTrash}
        />
      )}

      {/* Trash Warning */}
      {isTrash && trashedFiles.length > 0 && (
        <div className="mt-6 flex items-start gap-3 p-4 bg-white dark:bg-[#13151c] border border-gray-200 dark:border-[#1f2130] rounded-xl">
          <AlertTriangle size={16} className="text-gray-400 dark:text-[#8b8fa8] mt-0.5 flex-shrink-0" />
          <div>
            <p className="text-sm text-gray-500 dark:text-[#8b8fa8]">Items in trash will be permanently deleted after 30 days.</p>
            <p className="text-xs text-gray-500 dark:text-[#555870] mt-1">You can restore files before they are permanently removed.</p>
          </div>
        </div>
      )}

      {/* File Detail Panel */}
      <AnimatePresence>
        {selectedFile && (
          <>
            <motion.div
              initial={{ opacity: 0 }}
              animate={{ opacity: 1 }}
              exit={{ opacity: 0 }}
              transition={{ duration: 0.2 }}
              className="fixed inset-0 z-30 bg-black/5 backdrop-blur-[1px]"
              onClick={() => setSelectedFile(null)}
            />
            <FileDetailPanel
              file={selectedFile}
              onClose={() => setSelectedFile(null)}
              onDelete={(id) => handleDeleteFile(id)}
              onDownload={handleDownload}
              onShare={(file) => setShareFile(file)}
              onShareCreated={handleShareCreated}
              onMove={(file) => setMoveTarget({ type: 'single', file })}
            />
          </>
        )}
      </AnimatePresence>

      {/* Upload Modal */}
      {isUploadOpen && (
        <UploadModal
          onClose={() => setIsUploadOpen(false)}
          onUpload={handleUploadComplete}
          onFileUploaded={refreshFilesAndStorage}
          folderId={isDashboard ? currentFolderId : null}
          folderName={isDashboard ? currentFolderName : null}
        />
      )}

      {/* Create Folder Modal */}
      {isNewFolderOpen && (
        <FolderFormModal
          mode="create"
          onClose={() => setIsNewFolderOpen(false)}
          onSubmit={handleCreateFolder}
        />
      )}

      {/* Rename Folder Modal */}
      {renamingFolder && (
        <FolderFormModal
          mode="rename"
          initialName={renamingFolder.name}
          onClose={() => setRenamingFolder(null)}
          onSubmit={handleRenameFolder}
        />
      )}

      {/* Move to Folder Modal */}
      {moveTarget && (
        <MoveToFolderModal
          folders={folders || []}
          itemLabel={
            moveTarget.type === 'single'
              ? moveTarget.file.name
              : `${moveTarget.fileIds.length} selected files`
          }
          currentFolderId={moveTarget.type === 'single' ? moveTarget.file.folder_id || null : currentFolderId}
          onClose={() => setMoveTarget(null)}
          onMove={handleMoveFiles}
        />
      )}

      {/* Share Modal — single file */}
      {shareFile && (
        <ShareModal
          file={shareFile}
          onClose={() => setShareFile(null)}
          onShareCreated={handleShareCreated}
        />
      )}

      {/* Share Modal — bulk */}
      {shareBulk && (
        <ShareModal
          file={files.find(f => selectedIds.has(f.id))}
          onClose={() => setShareBulk(false)}
          onShareCreated={handleShareCreated}
        />
      )}
    </div>
  );
}
