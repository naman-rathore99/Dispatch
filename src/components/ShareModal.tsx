import React, { useEffect, useState } from 'react';
import {
  Check,
  Copy,
  Eye,
  Link2,
  Power,
  RefreshCw,
  Trash2,
  X,
} from 'lucide-react';
import {
  buildShareUrl,
  createShareLink,
  deleteShareLink,
  refreshShareLink,
  setShareLinkActive,
  subscribeOwnerShareLinks,
  type SharedSnapshotDoc,
} from '../lib/shareService';
import { ItemCategory, type ProductionSheet, type WorkspaceData } from '../types/ledger';

interface Props {
  open: boolean;
  uid: string;
  data: WorkspaceData;
  productionSheets?: ProductionSheet[];
  onClose: () => void;
  onPreviewShare: (shareId: string) => void;
  onToast: (msg: string) => void;
}

export const ShareModal: React.FC<Props> = ({
  open,
  uid,
  data,
  productionSheets = [],
  onClose,
  onPreviewShare,
  onToast,
}) => {
  const [title, setTitle] = useState('Operations View');
  const [includeFactory, setIncludeFactory] = useState(true);
  const [includeOnline, setIncludeOnline] = useState(true);
  const [includeProduction, setIncludeProduction] = useState(true);
  const [links, setLinks] = useState<SharedSnapshotDoc[]>([]);
  const [loading, setLoading] = useState(true);
  const [creating, setCreating] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !uid) return;
    setLoading(true);
    const unsub = subscribeOwnerShareLinks(
      uid,
      (list) => {
        setLinks(list);
        setLoading(false);
      },
      (err) => {
        setError(err.message);
        setLoading(false);
      },
    );
    return unsub;
  }, [open, uid]);

  if (!open) return null;

  const canCreate = includeFactory || includeOnline || includeProduction;

  const handleCopy = async (shareId: string) => {
    const url = buildShareUrl(shareId);
    try {
      await navigator.clipboard.writeText(url);
      setCopiedId(shareId);
      onToast('View-only link copied to clipboard.');
      window.setTimeout(() => {
        setCopiedId((cur) => (cur === shareId ? null : cur));
      }, 2000);
    } catch {
      onToast('Could not copy automatically — select the URL and copy it.');
    }
  };

  const handleCreate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!canCreate) {
      setError('Select at least one section to share.');
      return;
    }
    setError(null);
    setCreating(true);
    try {
      const { shareId } = await createShareLink(
        data,
        {
          title: title.trim() || 'Operations View',
          includeFactory,
          includeOnline,
          includeProduction,
        },
        productionSheets,
      );
      setTitle('Operations View');
      await handleCopy(shareId);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to create share link.');
    } finally {
      setCreating(false);
    }
  };

  const handleRefresh = async (share: SharedSnapshotDoc) => {
    setBusyId(share.id);
    setError(null);
    try {
      await refreshShareLink(share, data, productionSheets);
      onToast(`Synced latest data to "${share.title}".`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to refresh link.');
    } finally {
      setBusyId(null);
    }
  };

  const handleToggleActive = async (share: SharedSnapshotDoc) => {
    setBusyId(share.id);
    setError(null);
    try {
      await setShareLinkActive(share.id, share.title, !share.active);
      onToast(share.active ? 'Link revoked — viewers can no longer open it.' : 'Link re-enabled.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update link.');
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (share: SharedSnapshotDoc) => {
    setBusyId(share.id);
    setError(null);
    try {
      await deleteShareLink(share.id);
      onToast('Share link deleted.');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to delete link.');
    } finally {
      setBusyId(null);
    }
  };

  const formatUpdated = (share: SharedSnapshotDoc) => {
    const dt = share.updatedAt?.toDate();
    if (!dt) return 'Just now';
    return dt.toLocaleString('en-US', {
      month: 'short',
      day: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    });
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-2xl max-h-[90vh] flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div>
            <h2 className="font-display text-base font-semibold text-slate-900">
              Share View-Only Access
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Anyone with the link can view the flow, timeline, and export PDF or Excel sheets. They cannot edit anything.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
            aria-label="Close share dialog"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-6">
          {error && (
            <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">
              {error}
            </div>
          )}

          {/* Create Link Form */}
          <form onSubmit={handleCreate} className="bg-slate-50 border border-slate-200 rounded-lg p-4 space-y-4">
            <div className="text-xs font-semibold text-slate-900">Create New View-Only Link</div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Label for Viewers
              </label>
              <input
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                maxLength={100}
                placeholder="e.g. Northstar PO & Dispatch Flow"
                className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]"
                required
              />
            </div>

            <div className="space-y-2">
              <div className="text-xs font-medium text-slate-700">Sections Visible to Viewers</div>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                <label className="flex items-center gap-2 text-xs text-slate-700 bg-white border border-slate-200 rounded-md px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeFactory}
                    onChange={(e) => setIncludeFactory(e.target.checked)}
                    className="rounded border-slate-300 text-[#1D4ED8]"
                  />
                  POs & Factory Stock
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 bg-white border border-slate-200 rounded-md px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeOnline}
                    onChange={(e) => setIncludeOnline(e.target.checked)}
                    className="rounded border-slate-300 text-[#0F766E]"
                  />
                  Online Items
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 bg-white border border-slate-200 rounded-md px-3 py-2 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={includeProduction}
                    onChange={(e) => setIncludeProduction(e.target.checked)}
                    className="rounded border-slate-300 text-[#1D4ED8]"
                  />
                  Production Runs
                </label>
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <span className="text-[11px] text-slate-500">
                Ready to share:{' '}
                <strong className="text-slate-700 font-mono">
                  {includeFactory ? productionSheets.length : 0}
                </strong>{' '}
                sheets ·{' '}
                <strong className="text-slate-700 font-mono">
                  {
                    data.items.filter((i) =>
                      i.category === ItemCategory.ONLINE_ITEM ? includeOnline : includeFactory,
                    ).length
                  }
                </strong>{' '}
                SKUs
              </span>
              <button
                type="submit"
                disabled={creating || !canCreate}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer whitespace-nowrap shrink-0"
              >
                <Link2 className="w-3.5 h-3.5" />
                {creating ? 'Creating...' : 'Create & Copy Link'}
              </button>
            </div>
          </form>

          {/* Existing Share Links */}
          <div className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-semibold text-slate-900">
                Active & Revoked Links ({links.length})
              </h3>
              <span className="text-[11px] text-slate-500">
                Click Sync after making edits to push updates
              </span>
            </div>

            {loading ? (
              <div className="text-xs text-slate-500 py-6 text-center">Loading share links...</div>
            ) : links.length === 0 ? (
              <div className="border border-slate-200 rounded-lg p-6 text-center text-xs text-slate-500">
                No share links created yet. Create one above to give someone view-only access.
              </div>
            ) : (
              <div className="space-y-3">
                {links.map((lk) => {
                  const url = buildShareUrl(lk.id);
                  const isBusy = busyId === lk.id;
                  const scopeParts: string[] = [];
                  if (lk.includeFactory) scopeParts.push('PO & Factory');
                  if (lk.includeOnline) scopeParts.push('Online');
                  if (lk.includeProduction) scopeParts.push('Production');

                  return (
                    <div
                      key={lk.id}
                      className={`border rounded-lg p-4 space-y-3 ${
                        lk.active ? 'border-slate-200 bg-white' : 'border-slate-200 bg-slate-50/70'
                      }`}
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2">
                            <span className="text-sm font-semibold text-slate-900 truncate">
                              {lk.title}
                            </span>
                            <span
                              className={`text-[11px] font-medium ${
                                lk.active ? 'text-emerald-700' : 'text-slate-500'
                              }`}
                            >
                              {lk.active ? 'Active' : 'Revoked'}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5 font-mono tabular-nums">
                            {lk.poCount} POs · {lk.snapshot?.productionSheets?.length ?? 0} sheets · {lk.itemCount} SKUs · {lk.eventCount} events · Synced {formatUpdated(lk)}
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Includes: {scopeParts.join(' · ')}
                          </div>
                        </div>
                      </div>

                      <div className="flex items-center gap-2">
                        <input
                          readOnly
                          value={url}
                          onFocus={(e) => e.currentTarget.select()}
                          className="flex-1 min-w-0 px-2.5 py-1.5 text-[11px] font-mono bg-slate-50 border border-slate-200 rounded text-slate-700"
                          aria-label="Share URL"
                        />
                        <button
                          type="button"
                          onClick={() => handleCopy(lk.id)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
                        >
                          {copiedId === lk.id ? (
                            <Check className="w-3.5 h-3.5 text-emerald-700" />
                          ) : (
                            <Copy className="w-3.5 h-3.5" />
                          )}
                          {copiedId === lk.id ? 'Copied' : 'Copy'}
                        </button>
                      </div>

                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 border-t border-slate-100">
                        <div className="flex flex-wrap items-center gap-2">
                          <button
                            type="button"
                            onClick={() => onPreviewShare(lk.id)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            Preview View
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleRefresh(lk)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <RefreshCw className="w-3.5 h-3.5" />
                            Sync Latest
                          </button>
                        </div>

                        <div className="flex items-center gap-3">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleToggleActive(lk)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-amber-700 hover:underline cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <Power className="w-3.5 h-3.5" />
                            {lk.active ? 'Revoke' : 'Re-enable'}
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleDelete(lk)}
                            className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline cursor-pointer whitespace-nowrap disabled:opacity-50"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                            Delete
                          </button>
                        </div>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </div>

        <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end">
          <button
            type="button"
            onClick={onClose}
            className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer"
          >
            Done
          </button>
        </div>
      </div>
    </div>
  );
};
