import React, { useEffect, useState } from 'react';
import {
  Ban,
  Download,
  FileSpreadsheet,
  Link2,
  Plus,
  Trash2,
  Unlink,
  X,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  EVENT_TYPE_LABELS,
  ItemCategory,
  ItemVariantType,
  POStatus,
  PO_STATUS_LABELS,
  PRODUCTION_STATUS_LABELS,
  ProductionStatus,
  VARIANT_LABELS,
  formatNum,
  getLinkedPartners,
  type ActiveModal,
  type SelectedEntity,
  type WorkspaceData,
} from '../types/ledger';
import {
  cancelPurchaseOrder,
  deleteRecord,
  linkItemPair,
  unlinkItemFromGroup,
  updateItemSellerCode,
} from '../lib/ledgerService';
import { exportExcelWorkbook, exportPdfReport } from '../lib/exportEngine';

interface Props {
  entity: SelectedEntity | null;
  data: WorkspaceData;
  onClose: () => void;
  onSelectEntity: (entity: SelectedEntity) => void;
  onOpenModal?: (modal: ActiveModal) => void;
  onToast: (msg: string) => void;
  readOnly?: boolean;
}

export const InspectorDrawer: React.FC<Props> = ({
  entity,
  data,
  onClose,
  onSelectEntity,
  onOpenModal,
  onToast,
  readOnly = false,
}) => {
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [busy, setBusy] = useState(false);
  const [showLinkForm, setShowLinkForm] = useState(false);
  const [linkPartnerId, setLinkPartnerId] = useState('');
  const [selfType, setSelfType] = useState<ItemVariantType>(ItemVariantType.ROADSTER);
  const [partnerType, setPartnerType] = useState<ItemVariantType>(ItemVariantType.BASED);
  const [syncQtyTo, setSyncQtyTo] = useState<'a' | 'b'>('a');
  const [editingSellerCode, setEditingSellerCode] = useState(false);
  const [sellerCodeDraft, setSellerCodeDraft] = useState('');

  const entityKey = entity ? `${entity.type}:${entity.id}` : '';
  useEffect(() => {
    setConfirmDelete(false);
    setShowLinkForm(false);
    setLinkPartnerId('');
    setSyncQtyTo('a');
    setEditingSellerCode(false);
    if (entity?.type === 'item') {
      const found = data.items.find((i) => i.id === entity.id);
      setSellerCodeDraft(found?.sellerSkuCode || '');
      if (found?.variantType === ItemVariantType.BASED) {
        setSelfType(ItemVariantType.BASED);
        setPartnerType(ItemVariantType.ROADSTER);
      } else {
        setSelfType(ItemVariantType.ROADSTER);
        setPartnerType(ItemVariantType.BASED);
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [entityKey]);

  if (!entity) return null;

  const item = entity.type === 'item' ? data.items.find((i) => i.id === entity.id) : undefined;
  const po = entity.type === 'po' ? data.purchaseOrders.find((p) => p.id === entity.id) : undefined;
  const run = entity.type === 'production' ? data.productionRuns.find((r) => r.id === entity.id) : undefined;

  if (!item && !po && !run) return null;

  const linkedPartners = item ? getLinkedPartners(item, data.items) : [];
  const linkCandidates = item
    ? data.items.filter(
        (cand) =>
          cand.id !== item.id &&
          (!item.sharedStockGroup?.trim() ||
            cand.sharedStockGroup?.trim() !== item.sharedStockGroup.trim()),
      )
    : [];
  const selectedPartner = linkCandidates.find((c) => c.id === linkPartnerId);

  const relatedEvents = data.timelineEvents.filter((ev) => {
    if (po) {
      return ev.entityId === po.id || ev.linkedToId === po.id || ev.referenceCode === po.poNumber;
    }
    if (item) {
      return ev.itemId === item.id || ev.entityId === item.id || ev.referenceCode === item.sku;
    }
    if (run) {
      return ev.entityId === run.id || ev.linkedFromId === run.id || ev.referenceCode === run.batchCode;
    }
    return false;
  });

  const poDispatches = po
    ? data.dispatches
        .filter((d) => d.poId === po.id)
        .sort((a, b) => b.dispatchDate.localeCompare(a.dispatchDate))
    : [];

  const handleDelete = async () => {
    setBusy(true);
    try {
      const col =
        entity.type === 'item'
          ? 'items'
          : entity.type === 'po'
            ? 'purchaseOrders'
            : 'productionRuns';
      await deleteRecord(col, entity.id);
      onToast('Record removed.');
      setConfirmDelete(false);
      onClose();
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete record.');
      setBusy(false);
    }
  };

  const handleCancelPO = async () => {
    if (!po) return;
    setBusy(true);
    try {
      await cancelPurchaseOrder(po.id);
      onToast(`${po.poNumber} cancelled.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to cancel PO.');
    } finally {
      setBusy(false);
    }
  };

  const handleExportSingle = (kind: 'xlsx' | 'pdf') => {
    if (!po) return;
    const opts = { scope: 'single_po' as const, poId: po.id };
    const name = kind === 'xlsx' ? exportExcelWorkbook(data, opts) : exportPdfReport(data, opts);
    onToast(`Downloaded ${name}`);
  };

  const handleLinkPartner = async () => {
    if (!item || !linkPartnerId) return;
    setBusy(true);
    try {
      await linkItemPair(item.id, linkPartnerId, selfType, partnerType, syncQtyTo);
      const partner = data.items.find((i) => i.id === linkPartnerId);
      onToast(`Linked ${item.sku} ↔ ${partner?.sku || 'partner'} on shared stock.`);
      setShowLinkForm(false);
      setLinkPartnerId('');
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to link items.');
    } finally {
      setBusy(false);
    }
  };

  const handleSaveSellerCode = async () => {
    if (!item) return;
    setBusy(true);
    try {
      await updateItemSellerCode(item.id, sellerCodeDraft);
      onToast(
        sellerCodeDraft.trim()
          ? `Saved sellerSkuCode ${sellerCodeDraft.trim().toUpperCase()} for ${item.sku}.`
          : `Cleared sellerSkuCode for ${item.sku}.`,
      );
      setEditingSellerCode(false);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to save sellerSkuCode.');
    } finally {
      setBusy(false);
    }
  };

  const handleUnlink = async () => {
    if (!item) return;
    setBusy(true);
    try {
      await unlinkItemFromGroup(item.id);
      onToast(`${item.sku} unlinked from shared stock group.`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to unlink item.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex justify-end bg-slate-900/20"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) {
          setConfirmDelete(false);
          onClose();
        }
      }}
    >
      <aside className="w-full max-w-md bg-white border-l border-slate-200 h-full flex flex-col shadow-xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[11px] font-mono text-slate-500">
              {item && (
                <>
                  {item.category === ItemCategory.ONLINE_ITEM
                    ? 'Online Inventory'
                    : `Inventory · ${CATEGORY_LABELS[item.category]}`}
                  {item.variantType ? ` · ${VARIANT_LABELS[item.variantType]}` : ''}
                </>
              )}
              {po && `Purchase Order · ${PO_STATUS_LABELS[po.status]}`}
              {run && `Production Run · ${PRODUCTION_STATUS_LABELS[run.status]}`}
            </div>
            <h2 className="font-mono text-lg font-bold text-slate-900 truncate mt-0.5">
              {item?.sellerSkuCode || item?.sku || po?.sku || run?.sku}
            </h2>
            <p className="text-xs text-slate-600 truncate">
              {item?.name || (po ? `${po.poNumber} · ${po.partyName}` : `${run?.batchCode} · ${run?.lineName}`)}
            </p>
          </div>
          <button
            type="button"
            onClick={() => {
              setConfirmDelete(false);
              onClose();
            }}
            className="p-1.5 text-slate-400 hover:text-slate-800 rounded cursor-pointer shrink-0"
            aria-label="Close inspector"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Scrollable Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-6">
          {/* Quantitative Balance Card */}
          {po && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 border border-slate-200 rounded-lg divide-x divide-slate-200 bg-slate-50">
                <div className="p-3">
                  <div className="text-[10px] text-slate-500">Ordered</div>
                  <div className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                    {formatNum(po.orderedQty)}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[10px] text-slate-500">Gone by Now</div>
                  <div className="font-mono text-sm font-bold text-emerald-700 tabular-nums mt-0.5">
                    {formatNum(po.dispatchedQty)}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[10px] text-slate-500">Left</div>
                  <div className="font-mono text-sm font-bold text-[#1D4ED8] tabular-nums mt-0.5">
                    {formatNum(po.remainingQty)}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-xs text-slate-600">
                  <span>Fulfillment progress</span>
                  <span className="font-mono font-semibold text-slate-900 tabular-nums">
                    {po.orderedQty > 0 ? Math.round((po.dispatchedQty / po.orderedQty) * 100) : 0}%
                  </span>
                </div>
                <div className="h-2 w-full bg-slate-200 rounded overflow-hidden">
                  <div
                    className={`h-full ${po.status === POStatus.FULFILLED ? 'bg-emerald-600' : 'bg-[#1D4ED8]'}`}
                    style={{
                      width: `${Math.min(100, po.orderedQty > 0 ? (po.dispatchedQty / po.orderedQty) * 100 : 0)}%`,
                    }}
                  />
                </div>
                <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 pt-0.5">
                  <span>Order: {po.orderDate}</span>
                  <span>Due: {po.dueDate}</span>
                </div>
              </div>

              {/* Actions */}
              <div className="flex flex-wrap gap-2">
                {!readOnly && onOpenModal && (po.status === POStatus.OPEN || po.status === POStatus.PARTIAL) && (
                  <button
                    type="button"
                    onClick={() => onOpenModal({ type: 'log_dispatch', poId: po.id })}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Log Dispatch
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleExportSingle('xlsx')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
                  Excel
                </button>
                <button
                  type="button"
                  onClick={() => handleExportSingle('pdf')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
                  PDF
                </button>
              </div>

              {/* Date-by-Date Dispatch History */}
              <div className="space-y-2">
                <h3 className="text-xs font-semibold text-slate-900">Dispatch History by Date</h3>
                {poDispatches.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-slate-200 rounded-md p-3">
                    No dispatches logged yet for {po.poNumber}.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-md divide-y divide-slate-100">
                    {poDispatches.map((d) => (
                      <div key={d.id} className="px-3 py-2.5 text-xs space-y-1">
                        <div className="flex items-center justify-between">
                          <span className="font-mono font-semibold text-slate-900">{d.dispatchDate}</span>
                          <span className="font-mono font-semibold text-emerald-700 tabular-nums">
                            {formatNum(d.qtyDispatched)} {d.unit} gone
                          </span>
                        </div>
                        <div className="text-slate-600">
                          {d.reasonCode}
                          {d.referenceNo ? ` · Ref ${d.referenceNo}` : ''}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {d.sourceLocation} · {d.loggedBy}
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <button
                type="button"
                onClick={() => onSelectEntity({ type: 'item', id: po.itemId })}
                className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
              >
                Jump to linked inventory SKU ({po.sku}) →
              </button>
            </div>
          )}

          {item && (
            <div className="space-y-4">
              {/* Seller SKU Code (sellerSkuCode) */}
              <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2 rounded-md border border-slate-200 bg-white text-xs">
                <span className="text-slate-500 font-medium">sellerSkuCode</span>
                {editingSellerCode && !readOnly ? (
                  <div className="flex items-center gap-1.5 flex-1 min-w-[160px] justify-end">
                    <input
                      value={sellerCodeDraft}
                      onChange={(e) => setSellerCodeDraft(e.target.value)}
                      placeholder="e.g. SLR-RD-001"
                      className="flex-1 min-w-0 max-w-[180px] px-2 py-1 text-xs font-mono border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                    />
                    <button
                      type="button"
                      disabled={busy}
                      onClick={handleSaveSellerCode}
                      className="px-2.5 py-1 text-xs font-semibold bg-[#1D4ED8] text-white rounded hover:bg-[#1E40AF] cursor-pointer"
                    >
                      Save
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setSellerCodeDraft(item.sellerSkuCode || '');
                        setEditingSellerCode(false);
                      }}
                      className="px-1.5 py-1 text-xs text-slate-500 hover:text-slate-800 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                ) : (
                  <div className="flex items-center gap-2">
                    <span className="font-mono font-semibold text-indigo-700">
                      {item.sellerSkuCode || 'Not set'}
                    </span>
                    {!readOnly && (
                      <button
                        type="button"
                        onClick={() => {
                          setSellerCodeDraft(item.sellerSkuCode || '');
                          setEditingSellerCode(true);
                        }}
                        className="text-[11px] font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                      >
                        {item.sellerSkuCode ? 'Edit' : 'Add'}
                      </button>
                    )}
                  </div>
                )}
              </div>

              {item.category === ItemCategory.ONLINE_ITEM ? (
                <>
                  <div className="grid grid-cols-3 border border-slate-200 rounded-lg divide-x divide-slate-200 bg-slate-50">
                    <div className="p-3">
                      <div className="text-[10px] text-slate-500">On Hand</div>
                      <div className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                        {formatNum(item.onHandQty)}
                      </div>
                    </div>
                    <div className="p-3">
                      <div className="text-[10px] text-slate-500">Reorder</div>
                      <div className="font-mono text-sm font-bold text-slate-700 tabular-nums mt-0.5">
                        {formatNum(item.reorderLevel)}
                      </div>
                    </div>
                    <div className="p-3">
                      <div className="text-[10px] text-slate-500">State</div>
                      <div
                        className={`text-xs font-bold mt-1 ${
                          item.onHandQty <= item.reorderLevel ? 'text-amber-700' : 'text-teal-700'
                        }`}
                      >
                        {item.onHandQty <= item.reorderLevel ? 'Low Stock' : 'Nominal'}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-600 flex items-center justify-between border-b border-slate-100 pb-2">
                    <span>Channel / Store: {item.location}</span>
                    <span className="font-mono text-slate-500">{item.unit}</span>
                  </div>

                  <p className="text-[11px] text-slate-500">
                    Tracked separately from factory production and Purchase Orders.
                  </p>

                  {!readOnly && onOpenModal && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenModal({ type: 'quick_update', itemId: item.id })}
                        className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-md hover:bg-emerald-700 cursor-pointer whitespace-nowrap"
                      >
                        <span className="font-mono font-bold">±</span>
                        Quick Update
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal({ type: 'adjust_stock', itemId: item.id })}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#0F766E] text-white rounded-md hover:bg-[#115E59] cursor-pointer whitespace-nowrap"
                      >
                        Adjust Stock
                      </button>
                    </div>
                  )}
                </>
              ) : (
                <>
                  <div className="grid grid-cols-3 border border-slate-200 rounded-lg divide-x divide-slate-200 bg-slate-50">
                    <div className="p-3">
                      <div className="text-[10px] text-slate-500">On Hand</div>
                      <div className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                        {formatNum(item.onHandQty)}
                      </div>
                    </div>
                    <div className="p-3">
                      <div className="text-[10px] text-slate-500">Reserved</div>
                      <div className="font-mono text-sm font-bold text-amber-700 tabular-nums mt-0.5">
                        {formatNum(item.reservedQty)}
                      </div>
                    </div>
                    <div className="p-3">
                      <div className="text-[10px] text-slate-500">Available</div>
                      <div
                        className={`font-mono text-sm font-bold tabular-nums mt-0.5 ${
                          item.onHandQty - item.reservedQty <= item.reorderLevel
                            ? 'text-red-700'
                            : 'text-emerald-700'
                        }`}
                      >
                        {formatNum(item.onHandQty - item.reservedQty)}
                      </div>
                    </div>
                  </div>

                  <div className="text-xs text-slate-600 flex items-center justify-between border-b border-slate-100 pb-2">
                    <span>Location: {item.location}</span>
                    <span className="font-mono tabular-nums">Reorder: {formatNum(item.reorderLevel)} {item.unit}</span>
                  </div>

                  {!readOnly && onOpenModal && (
                    <div className="flex flex-wrap gap-2">
                      <button
                        type="button"
                        onClick={() => onOpenModal({ type: 'quick_update', itemId: item.id })}
                        className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold bg-emerald-600 text-white rounded-md hover:bg-emerald-700 cursor-pointer whitespace-nowrap"
                      >
                        <span className="font-mono font-bold">±</span>
                        Quick Update
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal({ type: 'adjust_stock', itemId: item.id })}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                      >
                        Adjust Stock
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal({ type: 'new_production', itemId: item.id })}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                      >
                        Start Run
                      </button>
                      <button
                        type="button"
                        onClick={() => onOpenModal({ type: 'new_po', itemId: item.id })}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                      >
                        New PO
                      </button>
                    </div>
                  )}
                </>
              )}

              {/* Shared Stock Pool (Roadster ↔ Based) */}
              <div className="border border-slate-200 rounded-lg p-3 space-y-2.5 bg-slate-50/70">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-semibold text-slate-900">
                    <Link2 className="w-3.5 h-3.5 text-indigo-700" />
                    <span>Shared Stock Pool</span>
                  </div>
                  {!readOnly && linkedPartners.length > 0 && (
                    <button
                      type="button"
                      onClick={handleUnlink}
                      disabled={busy}
                      className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-red-700 cursor-pointer"
                    >
                      <Unlink className="w-3 h-3" />
                      Unlink
                    </button>
                  )}
                </div>

                {linkedPartners.length > 0 ? (
                  <>
                    <p className="text-[11px] text-slate-600 leading-relaxed">
                      Subtracting (−) or returning (+) stock on this item automatically updates its linked partner{linkedPartners.length > 1 ? 's' : ''}.
                    </p>
                    <div className="space-y-1.5">
                      {linkedPartners.map((partner) => (
                        <button
                          key={partner.id}
                          type="button"
                          onClick={() => onSelectEntity({ type: 'item', id: partner.id })}
                          className="w-full text-left bg-white border border-slate-200 hover:border-indigo-400 rounded-md px-3 py-2 flex items-center justify-between gap-2 cursor-pointer transition-colors"
                        >
                          <div className="min-w-0">
                            <div className="flex items-center gap-1.5 text-xs">
                              <span className="font-mono font-bold text-slate-900">{partner.sku}</span>
                              {partner.variantType && (
                                <span
                                  className={`text-[10px] font-semibold ${
                                    partner.variantType === ItemVariantType.ROADSTER
                                      ? 'text-indigo-700'
                                      : 'text-amber-700'
                                  }`}
                                >
                                  {VARIANT_LABELS[partner.variantType]}
                                </span>
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500 truncate">{partner.name}</div>
                          </div>
                          <span className="font-mono text-xs font-semibold text-slate-800 tabular-nums shrink-0">
                            {formatNum(partner.onHandQty)} {partner.unit}
                          </span>
                        </button>
                      ))}
                    </div>
                  </>
                ) : readOnly ? (
                  <p className="text-[11px] text-slate-500">Tracked independently (not linked to a partner item).</p>
                ) : !showLinkForm ? (
                  <div className="flex items-center justify-between gap-2">
                    <p className="text-[11px] text-slate-500">Not linked to another Roadster / Based item.</p>
                    {linkCandidates.length > 0 && (
                      <button
                        type="button"
                        onClick={() => setShowLinkForm(true)}
                        className="text-xs font-semibold text-indigo-700 hover:underline cursor-pointer whitespace-nowrap"
                      >
                        Link pair
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="space-y-2.5 pt-1">
                    <div className="space-y-1">
                      <label className="block text-[11px] font-medium text-slate-700">Partner item</label>
                      <select
                        value={linkPartnerId}
                        onChange={(e) => setLinkPartnerId(e.target.value)}
                        className="w-full px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-indigo-500"
                      >
                        <option value="">Select item to share stock with...</option>
                        {linkCandidates.map((cand) => (
                          <option key={cand.id} value={cand.id}>
                            {cand.sku} — {cand.name} ({formatNum(cand.onHandQty)} {cand.unit})
                          </option>
                        ))}
                      </select>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-700">This item ({item.sku})</label>
                        <select
                          value={selfType}
                          onChange={(e) => {
                            const next = e.target.value as ItemVariantType;
                            setSelfType(next);
                            setPartnerType(
                              next === ItemVariantType.ROADSTER
                                ? ItemVariantType.BASED
                                : ItemVariantType.ROADSTER,
                            );
                          }}
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        >
                          <option value={ItemVariantType.ROADSTER}>Roadster</option>
                          <option value={ItemVariantType.BASED}>Based</option>
                        </select>
                      </div>
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-700">Partner type</label>
                        <select
                          value={partnerType}
                          onChange={(e) => setPartnerType(e.target.value as ItemVariantType)}
                          className="w-full px-2 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                        >
                          <option value={ItemVariantType.BASED}>Based</option>
                          <option value={ItemVariantType.ROADSTER}>Roadster</option>
                        </select>
                      </div>
                    </div>

                    {selectedPartner && selectedPartner.onHandQty !== item.onHandQty && (
                      <div className="space-y-1">
                        <label className="block text-[11px] font-medium text-slate-700">Sync starting quantity to</label>
                        <div className="grid grid-cols-2 gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSyncQtyTo('a')}
                            className={`px-2 py-1.5 text-[11px] font-mono rounded border cursor-pointer ${
                              syncQtyTo === 'a'
                                ? 'bg-indigo-50 border-indigo-500 text-indigo-900 font-semibold'
                                : 'bg-white border-slate-200 text-slate-600'
                            }`}
                          >
                            {item.sku}: {formatNum(item.onHandQty)}
                          </button>
                          <button
                            type="button"
                            onClick={() => setSyncQtyTo('b')}
                            className={`px-2 py-1.5 text-[11px] font-mono rounded border cursor-pointer ${
                              syncQtyTo === 'b'
                                ? 'bg-indigo-50 border-indigo-500 text-indigo-900 font-semibold'
                                : 'bg-white border-slate-200 text-slate-600'
                            }`}
                          >
                            {selectedPartner.sku}: {formatNum(selectedPartner.onHandQty)}
                          </button>
                        </div>
                      </div>
                    )}

                    <div className="flex items-center justify-end gap-2 pt-0.5">
                      <button
                        type="button"
                        onClick={() => {
                          setShowLinkForm(false);
                          setLinkPartnerId('');
                        }}
                        className="px-2.5 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                      >
                        Cancel
                      </button>
                      <button
                        type="button"
                        disabled={!linkPartnerId || busy}
                        onClick={handleLinkPartner}
                        className="px-3 py-1.5 text-xs font-semibold bg-indigo-700 text-white rounded-md hover:bg-indigo-800 disabled:opacity-50 cursor-pointer"
                      >
                        {busy ? 'Linking...' : 'Link Stock'}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </div>
          )}

          {run && (
            <div className="space-y-4">
              <div className="grid grid-cols-3 border border-slate-200 rounded-lg divide-x divide-slate-200 bg-slate-50">
                <div className="p-3">
                  <div className="text-[10px] text-slate-500">Target</div>
                  <div className="font-mono text-sm font-bold text-slate-900 tabular-nums mt-0.5">
                    {formatNum(run.targetQty)}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[10px] text-slate-500">Produced</div>
                  <div className="font-mono text-sm font-bold text-[#1D4ED8] tabular-nums mt-0.5">
                    {formatNum(run.producedQty)}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[10px] text-slate-500">Scrap</div>
                  <div className="font-mono text-sm font-bold text-red-700 tabular-nums mt-0.5">
                    {formatNum(run.scrapQty)}
                  </div>
                </div>
              </div>

              <div className="text-xs text-slate-600 flex items-center justify-between font-mono">
                <span>Start: {run.startDate}</span>
                <span>Target: {run.targetDate}</span>
              </div>

              <div className="flex flex-wrap gap-2">
                {!readOnly && onOpenModal && run.status !== ProductionStatus.COMPLETED && (
                  <button
                    type="button"
                    onClick={() => onOpenModal({ type: 'log_output', runId: run.id })}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Log Output
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => onSelectEntity({ type: 'item', id: run.itemId })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  Open SKU ({run.sku})
                </button>
              </div>
            </div>
          )}

          {/* Embedded What · Why · How Mini Timeline */}
          <div className="space-y-3 pt-4 border-t border-slate-200">
            <h3 className="text-xs font-semibold text-slate-900">What · Why · How History</h3>
            {relatedEvents.length === 0 ? (
              <p className="text-xs text-slate-500">No timeline entries linked yet.</p>
            ) : (
              <div className="space-y-3">
                {relatedEvents.map((ev) => (
                  <div key={ev.id} className="border border-slate-200 rounded-md p-3 space-y-2 text-xs">
                    <div className="flex items-center justify-between text-[11px] font-mono text-slate-500">
                      <span>{ev.eventDate}</span>
                      <span>{EVENT_TYPE_LABELS[ev.eventType]}</span>
                    </div>
                    <div>
                      <span className="font-mono text-[10px] font-semibold text-slate-400 mr-1.5">WHAT</span>
                      <span className="text-slate-900">{ev.what}</span>
                    </div>
                    <div>
                      <span className="font-mono text-[10px] font-semibold text-slate-400 mr-1.5">WHY</span>
                      <span className="text-slate-700">{ev.why}</span>
                    </div>
                    <div>
                      <span className="font-mono text-[10px] font-semibold text-slate-400 mr-1.5">HOW</span>
                      <span className="text-slate-700">{ev.how}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Footer Management Actions (Owner Only) */}
        {!readOnly && (
          <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-2">
            {po && (po.status === POStatus.OPEN || po.status === POStatus.PARTIAL) ? (
              <button
                type="button"
                onClick={handleCancelPO}
                disabled={busy}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 hover:underline cursor-pointer"
              >
                <Ban className="w-3.5 h-3.5" />
                Cancel PO
              </button>
            ) : (
              <span />
            )}

            {!confirmDelete ? (
              <button
                type="button"
                onClick={() => setConfirmDelete(true)}
                className="inline-flex items-center gap-1 text-xs font-medium text-red-700 hover:underline cursor-pointer"
              >
                <Trash2 className="w-3.5 h-3.5" />
                Delete
              </button>
            ) : (
              <div className="flex items-center gap-2">
                <span className="text-xs text-slate-600">Confirm delete?</span>
                <button
                  type="button"
                  onClick={handleDelete}
                  disabled={busy}
                  className="px-2.5 py-1 text-xs font-medium bg-red-700 text-white rounded cursor-pointer"
                >
                  Yes
                </button>
                <button
                  type="button"
                  onClick={() => setConfirmDelete(false)}
                  className="px-2 py-1 text-xs text-slate-600 cursor-pointer"
                >
                  No
                </button>
              </div>
            )}
          </div>
        )}
      </aside>
    </div>
  );
};
