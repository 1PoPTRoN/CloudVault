import { useState, useMemo } from 'react';
import { X, Folder, FolderInput, Home, Check } from 'lucide-react';

export function FolderFormModal({ mode = 'create', initialName = '', onClose, onSubmit }) {
  const [name, setName] = useState(initialName);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');

  const handleSubmit = async (e) => {
    e.preventDefault();
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Folder name is required');
      return;
    }
    setLoading(true);
    setError('');
    try {
      await onSubmit(trimmed);
      onClose();
    } catch (err) {
      setError(err.message || 'Operation failed');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-white dark:bg-[#13151c] rounded-2xl shadow-2xl border border-gray-200 dark:border-[#1f2130] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-[#1e2030]">
          <div className="flex items-center gap-2.5">
            <div className="w-8 h-8 rounded-lg bg-[#4f6ef7]/15 text-[#4f6ef7] flex items-center justify-center">
              <Folder size={16} />
            </div>
            <h3 className="text-gray-900 dark:text-[#e8e9f0] font-medium">
              {mode === 'rename' ? 'Rename Folder' : 'New Folder'}
            </h3>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-gray-100 dark:hover:bg-[#1e2235] flex items-center justify-center text-gray-500 dark:text-[#555870]"
          >
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} className="p-6 space-y-4">
          <div>
            <label className="block text-xs text-gray-500 dark:text-[#8b8fa8] mb-1.5">Folder Name</label>
            <input
              type="text"
              autoFocus
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder="e.g. Semester 6, Invoices, Photos"
              className="w-full px-3.5 py-2.5 rounded-xl text-sm bg-gray-50 dark:bg-[#1e2235] border border-gray-200 dark:border-[#2a2d3e] text-gray-900 dark:text-[#e8e9f0] focus:outline-none focus:border-[#4f6ef7]"
            />
            {error && <p className="text-xs text-[#e05c5c] mt-1.5">{error}</p>}
          </div>

          <div className="flex items-center justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={onClose}
              className="px-4 py-2 text-sm text-gray-500 dark:text-[#8b8fa8] hover:bg-gray-100 dark:hover:bg-[#1e2235] rounded-lg transition-colors"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={loading}
              className="px-4 py-2 bg-[#4f6ef7] text-white rounded-lg text-sm hover:bg-[#3d5bd9] transition-colors disabled:opacity-50"
            >
              {loading ? 'Saving...' : mode === 'rename' ? 'Rename' : 'Create'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

export function MoveToFolderModal({ folders, itemLabel, currentFolderId = null, onClose, onMove }) {
  const [selectedId, setSelectedId] = useState(currentFolderId);
  const [loading, setLoading] = useState(false);

  // Build depth-sorted flat tree for clean indented rendering
  const treeItems = useMemo(() => {
    const byParent = {};
    folders.forEach((f) => {
      const p = f.parent_id || '__root__';
      if (!byParent[p]) byParent[p] = [];
      byParent[p].push(f);
    });
    const out = [];
    const walk = (parentKey, depth) => {
      const children = (byParent[parentKey] || []).sort((a, b) => a.name.localeCompare(b.name));
      for (const child of children) {
        out.push({ ...child, depth });
        walk(child.id, depth + 1);
      }
    };
    walk('__root__', 0);
    return out;
  }, [folders]);

  const handleConfirm = async () => {
    setLoading(true);
    try {
      await onMove(selectedId || null);
      onClose();
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 backdrop-blur-sm p-4">
      <div className="w-full max-w-md bg-white dark:bg-[#13151c] rounded-2xl shadow-2xl border border-gray-200 dark:border-[#1f2130] overflow-hidden">
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-[#1e2030]">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-[#4f6ef7]/15 text-[#4f6ef7] flex items-center justify-center flex-shrink-0">
              <FolderInput size={16} />
            </div>
            <div className="min-w-0">
              <h3 className="text-gray-900 dark:text-[#e8e9f0] font-medium truncate">Move to Folder</h3>
              <p className="text-xs text-gray-500 dark:text-[#555870] truncate">{itemLabel}</p>
            </div>
          </div>
          <button
            onClick={onClose}
            className="w-8 h-8 rounded-lg hover:bg-gray-100 dark:hover:bg-[#1e2235] flex items-center justify-center text-gray-500 dark:text-[#555870]"
          >
            <X size={16} />
          </button>
        </div>

        <div className="p-4 max-h-72 overflow-y-auto space-y-1">
          <button
            onClick={() => setSelectedId(null)}
            className={`w-full flex items-center justify-between px-3 py-2.5 rounded-xl text-sm transition-colors ${
              selectedId === null
                ? 'bg-[#4f6ef7]/15 text-[#4f6ef7] font-medium'
                : 'text-gray-700 dark:text-[#8b8fa8] hover:bg-gray-100 dark:hover:bg-[#1e2235]'
            }`}
          >
            <span className="flex items-center gap-2.5">
              <Home size={15} />
              My Files (Root)
            </span>
            {selectedId === null && <Check size={15} />}
          </button>

          {treeItems.map((folder) => (
            <button
              key={folder.id}
              onClick={() => setSelectedId(folder.id)}
              style={{ paddingLeft: `${12 + folder.depth * 18}px` }}
              className={`w-full flex items-center justify-between pr-3 py-2.5 rounded-xl text-sm transition-colors ${
                selectedId === folder.id
                  ? 'bg-[#4f6ef7]/15 text-[#4f6ef7] font-medium'
                  : 'text-gray-700 dark:text-[#8b8fa8] hover:bg-gray-100 dark:hover:bg-[#1e2235]'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Folder size={15} className="flex-shrink-0" />
                <span className="truncate">{folder.name}</span>
              </span>
              {selectedId === folder.id && <Check size={15} className="flex-shrink-0" />}
            </button>
          ))}
        </div>

        <div className="flex items-center justify-end gap-2 px-6 py-4 border-t border-gray-200 dark:border-[#1e2030] bg-gray-50 dark:bg-[#1e2235]/50">
          <button
            onClick={onClose}
            className="px-4 py-2 text-sm text-gray-500 dark:text-[#8b8fa8] hover:bg-gray-100 dark:hover:bg-[#1e2235] rounded-lg transition-colors"
          >
            Cancel
          </button>
          <button
            onClick={handleConfirm}
            disabled={loading}
            className="px-4 py-2 bg-[#4f6ef7] text-white rounded-lg text-sm hover:bg-[#3d5bd9] transition-colors disabled:opacity-50"
          >
            {loading ? 'Moving...' : 'Move Here'}
          </button>
        </div>
      </div>
    </div>
  );
}
