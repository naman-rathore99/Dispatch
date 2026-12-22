import React, { useMemo, useState } from 'react';
import { Link2, Minus, Plus, Search, X } from 'lucide-react';
import {
  ADJUST_REASONS,
  DISPATCH_REASONS,
  ItemCategory,
  ItemVariantType,
  POStatus,
  ProductionStatus,
  VARIANT_LABELS,
  formatNum,
  getLinkedPartners,
  normalizeGroupKey,
  todayIso,
  type ActiveModal,
  type WorkspaceData,
} from '../types/ledger';
import {
  adjustItemStock,
  createItem,
  createPairedRoadsterBasedItems,
  createProductionRun,
  createPurchaseOrder,
  logDispatch,
  logProductionOutput,
} from '../lib/ledgerService';

interface Props {
  modal: ActiveModal;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (message: string) => void;
  onSwitchModal?: (modal: ActiveModal) => void;
}

const inputCls =
  'w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md text-slate-900 placeholder:text-slate-400 focus:outline-none focus:ring-2 focus:ring-[#1D4ED8]/25 focus:border-[#1D4ED8]';
const labelCls = 'block text-xs font-medium text-slate-700 mb-1';

export const ActionModals: React.FC<Props> = ({ modal, data, onClose, onSuccess, onSwitchModal }) => {
  if (!modal) return null;

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <div className="bg-white border border-slate-200 rounded-lg w-full max-w-lg max-h-[92vh] overflow-y-auto shadow-xl">
        {modal.type === 'quick_update' && (
          <QuickUpdateForm
            defaultItemId={modal.itemId}
            data={data}
            onClose={onClose}
            onSuccess={onSuccess}
            onCreateMissingSku={(sku) => onSwitchModal ? onSwitchModal({ type: 'new_item', defaultCategory: ItemCategory.ONLINE_ITEM, defaultSku: sku }) : undefined}
          />
        )}
        {modal.type === 'new_item' && (
          <NewItemForm
            defaultCategory={modal.defaultCategory}
            defaultSku={modal.defaultSku}
            onClose={onClose}
            onSuccess={onSuccess}
          />
        )}
        {modal.type === 'adjust_stock' && (
          <AdjustStockForm itemId={modal.itemId} data={data} onClose={onClose} onSuccess={onSuccess} />
        )}
        {modal.type === 'new_po' && (
          <NewPOForm defaultItemId={modal.itemId} data={data} onClose={onClose} onSuccess={onSuccess} />
        )}
        {modal.type === 'log_dispatch' && (
          <LogDispatchForm defaultPoId={modal.poId} data={data} onClose={onClose} onSuccess={onSuccess} />
        )}
        {modal.type === 'new_production' && (
          <NewProductionForm defaultItemId={modal.itemId} data={data} onClose={onClose} onSuccess={onSuccess} />
        )}
        {modal.type === 'log_output' && (
          <LogOutputForm runId={modal.runId} data={data} onClose={onClose} onSuccess={onSuccess} />
        )}
      </div>
    </div>
  );
};

const ModalHeader: React.FC<{ title: string; subtitle: string; onClose: () => void }> = ({
  title,
  subtitle,
  onClose,
}) => (
  <div className="px-6 py-4 border-b border-slate-200 flex items-start justify-between gap-4">
    <div>
      <h2 className="font-display text-base font-semibold text-slate-900">{title}</h2>
      <p className="text-xs text-slate-500 mt-0.5">{subtitle}</p>
    </div>
    <button
      type="button"
      onClick={onClose}
      className="p-1 text-slate-400 hover:text-slate-700 rounded cursor-pointer"
      aria-label="Close modal"
    >
      <X className="w-4 h-4" />
    </button>
  </div>
);

const ErrorBanner: React.FC<{ msg: string | null }> = ({ msg }) =>
  msg ? (
    <div className="text-xs text-red-700 bg-red-50 border border-red-200 rounded-md px-3 py-2">{msg}</div>
  ) : null;

const QuickUpdateForm: React.FC<{
  defaultItemId?: string;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (m: string) => void;
  onCreateMissingSku?: (sku: string) => void;
}> = ({ defaultItemId, data, onClose, onSuccess, onCreateMissingSku }) => {
  const [itemSearch, setItemSearch] = useState('');
  const [selectedId, setSelectedId] = useState<string>(defaultItemId || data.items[0]?.id || '');
  const [mode, setMode] = useState<'remove' | 'add'>('remove');
  const [qtyInput, setQtyInput] = useState('1');
  const [reasonCode, setReasonCode] = useState<string>(ADJUST_REASONS[0]);
  const [eventDate, setEventDate] = useState(todayIso());
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const trimmedQuery = itemSearch.trim();

  const matchingItems = useMemo(() => {
    const q = trimmedQuery.toLowerCase();
    if (!q) return data.items;
    const score = (it: WorkspaceData['items'][number]) => {
      const sku = it.sku.toLowerCase();
      const seller = (it.sellerSkuCode || '').toLowerCase();
      const name = it.name.toLowerCase();
      if (seller && seller === q) return 0;
      if (sku === q) return 0;
      if (seller && seller.startsWith(q)) return 1;
      if (sku.startsWith(q)) return 1;
      if (seller && seller.includes(q)) return 2;
      if (sku.includes(q)) return 2;
      if (name === q) return 3;
      if (name.startsWith(q)) return 4;
      if (name.includes(q)) return 5;
      return 6;
    };
    return data.items
      .filter(
        (i) =>
          (i.sellerSkuCode || '').toLowerCase().includes(q) ||
          i.sku.toLowerCase().includes(q) ||
          i.name.toLowerCase().includes(q) ||
          (i.variantType && VARIANT_LABELS[i.variantType].toLowerCase().includes(q)),
      )
      .sort((a, b) => score(a) - score(b) || a.sku.localeCompare(b.sku));
  }, [data.items, trimmedQuery]);

  // Always follow the active search filter so typing a sellerSkuCode or SKU immediately targets it
  const exactSkuMatch = trimmedQuery
    ? matchingItems.find(
        (i) =>
          (i.sellerSkuCode || '').toLowerCase() === trimmedQuery.toLowerCase() ||
          i.sku.toLowerCase() === trimmedQuery.toLowerCase(),
      )
    : undefined;
  const item = exactSkuMatch
    ? exactSkuMatch
    : matchingItems.some((i) => i.id === selectedId)
      ? matchingItems.find((i) => i.id === selectedId)
      : trimmedQuery
        ? matchingItems[0]
        : data.items.find((i) => i.id === selectedId) || data.items[0];

  const partners = item ? getLinkedPartners(item, data.items) : [];

  const handleQtyChange = (raw: string) => {
    if (raw.startsWith('+')) {
      setMode('add');
      setReasonCode('Customer Return (+)');
      setQtyInput(raw.slice(1));
      return;
    }
    if (raw.startsWith('-')) {
      setMode('remove');
      setReasonCode('Customer Order / Sold (−)');
      setQtyInput(raw.slice(1));
      return;
    }
    setQtyInput(raw);
  };

  const qtyNum = Math.abs(Number(qtyInput) || 0);
  const signedDelta = mode === 'add' ? qtyNum : -qtyNum;
  const previewMain = item ? item.onHandQty + signedDelta : 0;
  const wouldGoNegative =
    !item || previewMain < 0 || partners.some((p) => p.onHandQty + signedDelta < 0);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!item) {
      setError('Add an item first before updating quantities.');
      return;
    }
    if (qtyNum <= 0) {
      setError('Enter a quantity greater than 0.');
      return;
    }
    if (wouldGoNegative) {
      setError('Not enough stock available to subtract that quantity.');
      return;
    }
    setSaving(true);
    try {
      const res = await adjustItemStock({
        itemId: item.id,
        deltaQty: signedDelta,
        eventDate,
        reasonCode,
        notes,
        locationRef: item.location,
        knownPartnerIds: partners.map((p) => p.id),
        sharedStockGroup: item.sharedStockGroup,
      });
      const sign = signedDelta >= 0 ? '+' : '';
      const syncedText =
        res.syncedSkus.length > 0 ? ` · synced ${res.syncedSkus.join(', ')}` : '';
      onSuccess(
        `${sign}${formatNum(signedDelta)} ${item.unit} on ${item.name} (${item.sku})${syncedText}. Now ${formatNum(res.newBalance)} ${item.unit}.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to update stock.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader
        title="Quick Stock Update"
        subtitle="Select or type a sellerSkuCode or item name, then enter + (return/add) or − (sold/out). Linked Roadster & Based items sync together."
        onClose={onClose}
      />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />

        {data.items.length === 0 ? (
          <div className="text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-md p-4 space-y-2">
            <p>No items yet. Add a Roadster/Based item pair or inventory SKU first.</p>
            {onCreateMissingSku && (
              <button
                type="button"
                onClick={() => onCreateMissingSku('')}
                className="text-xs font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
              >
                + Add your first SKU
              </button>
            )}
          </div>
        ) : (
          <>
            <div className="space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-medium text-slate-700">sellerSkuCode / Item Name</label>
                {item && (
                  <span className="font-mono text-[11px] font-bold text-[#1D4ED8] truncate">
                    {item.sellerSkuCode || item.sku}
                  </span>
                )}
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={itemSearch}
                  onChange={(e) => {
                    const next = e.target.value;
                    setItemSearch(next);
                    const q = next.trim().toLowerCase();
                    if (q) {
                      const exact = data.items.find(
                        (i) =>
                          (i.sellerSkuCode || '').toLowerCase() === q ||
                          i.sku.toLowerCase() === q,
                      );
                      if (exact) setSelectedId(exact.id);
                    }
                  }}
                  placeholder="Enter sellerSkuCode or item name..."
                  className={`${inputCls} pl-8 font-mono`}
                />
              </div>
              {matchingItems.length > 0 ? (
                <select
                  value={item?.id || ''}
                  onChange={(e) => setSelectedId(e.target.value)}
                  className={`${inputCls} font-mono text-xs`}
                  required
                >
                  {matchingItems.map((it) => {
                    const vLabel = it.variantType ? ` [${VARIANT_LABELS[it.variantType]}]` : '';
                    const primaryCode = it.sellerSkuCode || it.sku;
                    const altSku = it.sellerSkuCode && it.sellerSkuCode !== it.sku ? ` (${it.sku})` : '';
                    const linkMark = it.sharedStockGroup ? ' ↔' : '';
                    return (
                      <option key={it.id} value={it.id}>
                        {primaryCode}
                        {altSku} — {it.name}
                        {vLabel} ({formatNum(it.onHandQty)} {it.unit})
                        {linkMark}
                      </option>
                    );
                  })}
                </select>
              ) : (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-2.5 rounded-md border border-amber-200 bg-amber-50 text-xs text-amber-900">
                  <span>
                    No saved sellerSkuCode matches{' '}
                    <strong className="font-mono">{trimmedQuery.toUpperCase()}</strong>.
                  </span>
                  {onCreateMissingSku && (
                    <button
                      type="button"
                      onClick={() => onCreateMissingSku(trimmedQuery.toUpperCase())}
                      className="font-semibold text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                    >
                      + Add {trimmedQuery.toUpperCase()}
                    </button>
                  )}
                </div>
              )}
              {item && (
                <div className="flex flex-wrap items-center justify-between gap-2 px-3 py-1.5 rounded bg-slate-50 border border-slate-200 text-[11px] text-slate-600">
                  <div className="flex flex-wrap items-center gap-1.5 min-w-0">
                    <span className="font-mono font-bold text-indigo-700">
                      {item.sellerSkuCode || item.sku}
                    </span>
                    {item.sellerSkuCode && item.sellerSkuCode !== item.sku && (
                      <>
                        <span className="text-slate-300">·</span>
                        <span className="font-mono text-slate-500">{item.sku}</span>
                      </>
                    )}
                    <span className="text-slate-300">·</span>
                    <span className="truncate">{item.name}</span>
                    {item.variantType && (
                      <span
                        className={`font-semibold ${
                          item.variantType === ItemVariantType.ROADSTER
                            ? 'text-indigo-700'
                            : 'text-amber-700'
                        }`}
                      >
                        · {VARIANT_LABELS[item.variantType]}
                      </span>
                    )}
                  </div>
                  <span className="font-mono font-semibold text-slate-800 tabular-nums whitespace-nowrap">
                    {formatNum(item.onHandQty)} {item.unit}
                  </span>
                </div>
              )}
            </div>

            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setMode('remove');
                  setReasonCode('Customer Order / Sold (−)');
                }}
                className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold rounded-md border cursor-pointer transition-colors ${
                  mode === 'remove'
                    ? 'bg-red-50 border-red-400 text-red-800'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Minus className="w-3.5 h-3.5" />
                Sold / Out (−)
              </button>
              <button
                type="button"
                onClick={() => {
                  setMode('add');
                  setReasonCode('Customer Return (+)');
                }}
                className={`flex items-center justify-center gap-1.5 py-2.5 text-xs font-semibold rounded-md border cursor-pointer transition-colors ${
                  mode === 'add'
                    ? 'bg-emerald-50 border-emerald-400 text-emerald-800'
                    : 'bg-white border-slate-200 text-slate-600 hover:bg-slate-50'
                }`}
              >
                <Plus className="w-3.5 h-3.5" />
                Return / Add (+)
              </button>
            </div>

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>
                  Quantity ({item?.unit || 'pcs'}) — type 2, +2, or -2
                </label>
                <input
                  type="text"
                  inputMode="decimal"
                  value={qtyInput}
                  onChange={(e) => handleQtyChange(e.target.value)}
                  placeholder="2"
                  className={`${inputCls} font-mono text-base font-semibold tabular-nums`}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>Date</label>
                <input
                  type="date"
                  value={eventDate}
                  onChange={(e) => setEventDate(e.target.value)}
                  className={`${inputCls} font-mono`}
                  required
                />
              </div>
            </div>

            {/* Live Sync Preview */}
            {item && (
              <div className="rounded-md border border-slate-200 bg-slate-50 p-3 space-y-1.5 text-xs">
                <div className="flex items-center justify-between gap-2">
                  <span className="text-slate-700 truncate">
                    <strong>{item.name}</strong>
                    {item.variantType ? ` · ${VARIANT_LABELS[item.variantType]}` : ''}{' '}
                    <span className="font-mono text-slate-500">({item.sku})</span>
                  </span>
                  <span
                    className={`font-mono font-bold tabular-nums whitespace-nowrap ${
                      previewMain < 0 ? 'text-red-700' : mode === 'add' ? 'text-emerald-700' : 'text-slate-900'
                    }`}
                  >
                    {formatNum(item.onHandQty)} → {formatNum(previewMain)} {item.unit}
                  </span>
                </div>
                {partners.map((p) => {
                  const pNext = p.onHandQty + signedDelta;
                  return (
                    <div
                      key={p.id}
                      className="flex items-center justify-between gap-2 pt-1.5 border-t border-slate-200/80 text-teal-800"
                    >
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Link2 className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">
                          {p.variantType ? VARIANT_LABELS[p.variantType] : p.name}{' '}
                          <span className="font-mono text-teal-700">({p.sku})</span> auto-syncs
                        </span>
                      </span>
                      <span
                        className={`font-mono font-bold tabular-nums whitespace-nowrap ${
                          pNext < 0 ? 'text-red-700' : 'text-teal-800'
                        }`}
                      >
                        {formatNum(p.onHandQty)} → {formatNum(pNext)} {p.unit}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Reason</label>
                <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} className={inputCls}>
                  {ADJUST_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {r}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className={labelCls}>Note (optional)</label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Order ID / Return note"
                  className={inputCls}
                />
              </div>
            </div>
          </>
        )}
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button
          type="button"
          onClick={onClose}
          className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer"
        >
          Cancel
        </button>
        <button
          type="submit"
          disabled={saving || !item || qtyNum <= 0 || wouldGoNegative}
          className={`px-4 py-2 text-xs font-semibold text-white rounded-md disabled:opacity-60 cursor-pointer ${
            mode === 'add'
              ? 'bg-emerald-700 hover:bg-emerald-800'
              : 'bg-[#1D4ED8] hover:bg-[#1E40AF]'
          }`}
        >
          {saving
            ? 'Updating...'
            : partners.length > 0
              ? `Update Both (${mode === 'add' ? '+' : '−'}${formatNum(qtyNum)})`
              : `Update Stock (${mode === 'add' ? '+' : '−'}${formatNum(qtyNum)})`}
        </button>
      </div>
    </form>
  );
};

const NewItemForm: React.FC<{
  defaultCategory?: ItemCategory;
  defaultSku?: string;
  onClose: () => void;
  onSuccess: (m: string) => void;
}> = ({ defaultCategory, defaultSku, onClose, onSuccess }) => {
  const initialCategory = defaultCategory ?? ItemCategory.ONLINE_ITEM;
  const [name, setName] = useState('');
  const [sellerSkuCode, setSellerSkuCode] = useState(defaultSku || '');
  const [sku, setSku] = useState('');
  const [roadsterSku, setRoadsterSku] = useState('');
  const [basedSku, setBasedSku] = useState('');
  const [roadsterSellerCode, setRoadsterSellerCode] = useState(defaultSku || '');
  const [basedSellerCode, setBasedSellerCode] = useState('');
  const [variantType, setVariantType] = useState<ItemVariantType>(ItemVariantType.STANDARD);
  const [createPair, setCreatePair] = useState(false);
  const [category, setCategory] = useState<ItemCategory>(initialCategory);
  const [location, setLocation] = useState(
    initialCategory === ItemCategory.ONLINE_ITEM
      ? 'Website · Direct Store'
      : 'Warehouse A · Rack 1',
  );
  const [unit, setUnit] = useState('pcs');
  const [onHandQty, setOnHandQty] = useState('0');
  const [reorderLevel, setReorderLevel] = useState('20');
  const [why, setWhy] = useState(
    initialCategory === ItemCategory.ONLINE_ITEM
      ? 'Online storefront catalog onboarding'
      : 'Initial stock baseline onboarding',
  );
  const [how, setHow] = useState(
    initialCategory === ItemCategory.ONLINE_ITEM
      ? 'Marketplace inventory sync'
      : 'Physical warehouse count',
  );
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const isOnline = category === ItemCategory.ONLINE_ITEM;

  const suggestSku = (prefix: string, rawName: string) => {
    const slug = normalizeGroupKey(rawName).slice(0, 14) || 'ITEM';
    return `${prefix}-${slug}`;
  };

  const handleCategoryChange = (next: ItemCategory) => {
    setCategory(next);
    if (next === ItemCategory.ONLINE_ITEM) {
      if (location === 'Warehouse A · Rack 1') setLocation('Website · Direct Store');
      if (why === 'Initial stock baseline onboarding') setWhy('Online storefront catalog onboarding');
      if (how === 'Physical warehouse count') setHow('Marketplace inventory sync');
    } else {
      if (location === 'Website · Direct Store') setLocation('Warehouse A · Rack 1');
      if (why === 'Online storefront catalog onboarding') setWhy('Initial stock baseline onboarding');
      if (how === 'Marketplace inventory sync') setHow('Physical warehouse count');
    }
  };

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!name.trim()) {
      setError('Item name is required.');
      return;
    }
    setSaving(true);
    try {
      if (createPair) {
        const finalRd = (roadsterSku.trim() || roadsterSellerCode.trim() || suggestSku('RD', name)).toUpperCase();
        const finalBs = (basedSku.trim() || basedSellerCode.trim() || suggestSku('BS', name)).toUpperCase();
        if (finalRd === finalBs) {
          setError('Roadster sellerSkuCode / SKU and Based sellerSkuCode / SKU must be different.');
          setSaving(false);
          return;
        }
        await createPairedRoadsterBasedItems({
          name,
          roadsterSku: finalRd,
          basedSku: finalBs,
          roadsterSellerCode,
          basedSellerCode,
          category,
          location,
          unit,
          onHandQty: Number(onHandQty) || 0,
          reorderLevel: Number(reorderLevel) || 0,
          why,
          how,
        });
        onSuccess(
          `Added paired Roadster (${finalRd}) & Based (${finalBs}) sharing ${formatNum(Number(onHandQty) || 0)} ${unit}.`,
        );
        onClose();
        return;
      }

      const effectiveSku = (sku.trim() || sellerSkuCode.trim()).toUpperCase();
      if (!effectiveSku) {
        setError('sellerSkuCode is required.');
        setSaving(false);
        return;
      }
      await createItem({
        sku: effectiveSku,
        sellerSkuCode: sellerSkuCode.trim() || effectiveSku,
        name,
        category,
        location,
        unit,
        onHandQty: Number(onHandQty) || 0,
        reorderLevel: Number(reorderLevel) || 0,
        variantType,
        why,
        how,
      });
      onSuccess(
        isOnline
          ? `Added online item ${(sellerSkuCode.trim() || effectiveSku).toUpperCase()} (separate from POs).`
          : `Added ${effectiveSku} to inventory.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create item.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader
        title={createPair ? 'Add Paired Roadster + Based Item' : isOnline ? 'Add Online Item' : 'Add Inventory SKU'}
        subtitle={
          createPair
            ? 'Creates two separate listings that automatically share the exact same stock quantity.'
            : isOnline
              ? 'Track storefront or marketplace stock separately from POs and production.'
              : 'Register raw material, WIP, or finished goods with opening stock.'
        }
        onClose={onClose}
      />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />

        <div>
          <label className={labelCls}>Item Name</label>
          <input
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={isOnline ? 'Classic Cotton Tee (Black)' : 'Stainless Valve Housing'}
            className={inputCls}
            required
          />
        </div>

        {/* Pair Toggle for Roadster & Based */}
        <label className="flex items-start gap-2.5 p-3 rounded-md border border-teal-200 bg-teal-50/60 cursor-pointer">
          <input
            type="checkbox"
            checked={createPair}
            onChange={(e) => setCreatePair(e.target.checked)}
            className="mt-0.5 rounded border-teal-400 text-[#0F766E]"
          />
          <div className="text-xs">
            <div className="font-semibold text-teal-900">
              Create as paired Roadster + Based listings (shared stock)
            </div>
            <div className="text-teal-700 mt-0.5">
              When Based −2, Roadster also −2. Returns (+) add back to both automatically.
            </div>
          </div>
        </label>

        {createPair ? (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Roadster sellerSkuCode</label>
                <input
                  value={roadsterSellerCode}
                  onChange={(e) => setRoadsterSellerCode(e.target.value)}
                  placeholder="e.g. RD-SELLER-001"
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Based sellerSkuCode</label>
                <input
                  value={basedSellerCode}
                  onChange={(e) => setBasedSellerCode(e.target.value)}
                  placeholder="e.g. BS-SELLER-001"
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>Roadster Internal SKU (optional)</label>
                <input
                  value={roadsterSku}
                  onChange={(e) => setRoadsterSku(e.target.value)}
                  placeholder={roadsterSellerCode.trim() || suggestSku('RD', name)}
                  className={`${inputCls} font-mono`}
                />
              </div>
              <div>
                <label className={labelCls}>Based Internal SKU (optional)</label>
                <input
                  value={basedSku}
                  onChange={(e) => setBasedSku(e.target.value)}
                  placeholder={basedSellerCode.trim() || suggestSku('BS', name)}
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-3">
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className={labelCls}>sellerSkuCode</label>
                <input
                  value={sellerSkuCode}
                  onChange={(e) => setSellerSkuCode(e.target.value)}
                  placeholder="e.g. SLR-RD-001"
                  className={`${inputCls} font-mono`}
                  required
                />
              </div>
              <div>
                <label className={labelCls}>Internal SKU (optional)</label>
                <input
                  value={sku}
                  onChange={(e) => setSku(e.target.value)}
                  placeholder={sellerSkuCode.trim() || (isOnline ? 'RD-TEE-BLK' : 'FG-VLV-300')}
                  className={`${inputCls} font-mono`}
                />
              </div>
            </div>
            <div>
              <label className={labelCls}>Item Type</label>
              <select
                value={variantType}
                onChange={(e) => {
                  const nextVar = e.target.value as ItemVariantType;
                  setVariantType(nextVar);
                  if (
                    nextVar === ItemVariantType.ROADSTER ||
                    nextVar === ItemVariantType.BASED
                  ) {
                    handleCategoryChange(ItemCategory.ONLINE_ITEM);
                  }
                }}
                className={inputCls}
              >
                <option value={ItemVariantType.STANDARD}>Standard</option>
                <option value={ItemVariantType.ROADSTER}>Roadster (Online)</option>
                <option value={ItemVariantType.BASED}>Based (Online)</option>
              </select>
            </div>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Category</label>
            <select
              value={category}
              onChange={(e) => handleCategoryChange(e.target.value as ItemCategory)}
              className={inputCls}
            >
              <option value={ItemCategory.ONLINE_ITEM}>Online Item (Independent)</option>
              <option value={ItemCategory.FINISHED_GOOD}>Finished Good</option>
              <option value={ItemCategory.WIP}>Work in Progress</option>
              <option value={ItemCategory.RAW_MATERIAL}>Raw Material</option>
            </select>
          </div>
          <div>
            <label className={labelCls}>
              {isOnline ? 'Channel / Storefront' : 'Warehouse Location'}
            </label>
            <input
              value={location}
              onChange={(e) => setLocation(e.target.value)}
              placeholder={isOnline ? 'Shared Pool · Online' : 'Warehouse A · Rack 1'}
              className={inputCls}
              required
            />
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={labelCls}>{createPair ? 'Shared Qty' : 'Opening Qty'}</label>
            <input type="number" min="0" step="any" value={onHandQty} onChange={(e) => setOnHandQty(e.target.value)} className={`${inputCls} font-mono tabular-nums`} />
          </div>
          <div>
            <label className={labelCls}>Reorder Level</label>
            <input type="number" min="0" step="any" value={reorderLevel} onChange={(e) => setReorderLevel(e.target.value)} className={`${inputCls} font-mono tabular-nums`} />
          </div>
          <div>
            <label className={labelCls}>Unit</label>
            <input value={unit} onChange={(e) => setUnit(e.target.value)} placeholder="pcs / kg" className={inputCls} />
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label className={labelCls}>Why (Timeline Note)</label>
            <input value={why} onChange={(e) => setWhy(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>How (Method)</label>
            <input value={how} onChange={(e) => setHow(e.target.value)} className={inputCls} />
          </div>
        </div>
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer">
          {saving ? 'Saving...' : createPair ? 'Save Roadster + Based Pair' : isOnline ? 'Save Online Item' : 'Save SKU'}
        </button>
      </div>
    </form>
  );
};

const AdjustStockForm: React.FC<{
  itemId: string;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (m: string) => void;
}> = ({ itemId, data, onClose, onSuccess }) => {
  const item = data.items.find((i) => i.id === itemId);
  const [delta, setDelta] = useState('50');
  const [mode, setMode] = useState<'add' | 'remove'>('add');
  const [eventDate, setEventDate] = useState(todayIso());
  const [reasonCode, setReasonCode] = useState<string>(ADJUST_REASONS[0]);
  const [notes, setNotes] = useState('');
  const [locationRef, setLocationRef] = useState(item?.location || '');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!item) return null;

  const partners = getLinkedPartners(item, data.items);
  const qtyNum = Number(delta) || 0;
  const signedDelta = mode === 'add' ? qtyNum : -qtyNum;
  const previewBalance = item.onHandQty + signedDelta;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (qtyNum <= 0) {
      setError('Enter a quantity greater than 0.');
      return;
    }
    setSaving(true);
    try {
      const res = await adjustItemStock({
        itemId: item.id,
        deltaQty: signedDelta,
        eventDate,
        reasonCode,
        notes,
        locationRef,
        knownPartnerIds: partners.map((p) => p.id),
        sharedStockGroup: item.sharedStockGroup,
      });
      const syncedNote =
        res.syncedSkus.length > 0 ? ` (synced ${res.syncedSkus.join(', ')})` : '';
      onSuccess(
        `Adjusted ${item.sku}${syncedNote}: now ${formatNum(res.newBalance)} ${item.unit} on hand.`,
      );
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Stock adjustment failed.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader
        title={`Adjust Stock — ${item.sku}`}
        subtitle={`${item.name}${item.variantType ? ` · ${VARIANT_LABELS[item.variantType]}` : ''} · Current: ${formatNum(item.onHandQty)} ${item.unit}`}
        onClose={onClose}
      />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />
        <div className="flex gap-1 p-1 bg-slate-100 rounded-md">
          <button
            type="button"
            onClick={() => setMode('add')}
            className={`flex-1 py-1.5 text-xs font-medium rounded cursor-pointer ${mode === 'add' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
          >
            Add / Return (+)
          </button>
          <button
            type="button"
            onClick={() => setMode('remove')}
            className={`flex-1 py-1.5 text-xs font-medium rounded cursor-pointer ${mode === 'remove' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
          >
            Deduct / Sold (−)
          </button>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Quantity ({item.unit}) — What</label>
            <input type="number" min="0.01" step="any" value={delta} onChange={(e) => setDelta(e.target.value)} className={`${inputCls} font-mono tabular-nums`} required />
          </div>
          <div>
            <label className={labelCls}>Date</label>
            <input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
        </div>
        <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md space-y-1.5 text-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="text-slate-600">Projected On-Hand Balance</span>
            <span className={`font-mono font-semibold tabular-nums ${previewBalance < 0 ? 'text-red-700' : 'text-slate-900'}`}>
              {formatNum(item.onHandQty)} → {formatNum(previewBalance)} {item.unit}
            </span>
          </div>
          {partners.map((p) => (
            <div key={p.id} className="flex items-center justify-between gap-2 pt-1 border-t border-slate-200/70 text-teal-800">
              <span className="inline-flex items-center gap-1 truncate">
                <Link2 className="w-3 h-3 shrink-0" />
                {p.sku} ({p.variantType ? VARIANT_LABELS[p.variantType] : 'Linked'}) auto-syncs
              </span>
              <span className="font-mono font-semibold tabular-nums whitespace-nowrap">
                {formatNum(p.onHandQty)} → {formatNum(p.onHandQty + signedDelta)} {p.unit}
              </span>
            </div>
          ))}
        </div>
        <div>
          <label className={labelCls}>Why (Reason)</label>
          <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} className={inputCls}>
            {ADJUST_REASONS.map((r) => (
              <option key={r} value={r}>{r}</option>
            ))}
          </select>
        </div>
        <div>
          <label className={labelCls}>Context Note</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="GRN / Supplier invoice / count variance note" className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>How (Location / Bin)</label>
          <input value={locationRef} onChange={(e) => setLocationRef(e.target.value)} className={inputCls} />
        </div>
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={saving || previewBalance < 0} className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer">
          {saving ? 'Updating...' : 'Apply Adjustment'}
        </button>
      </div>
    </form>
  );
};

const NewPOForm: React.FC<{
  defaultItemId?: string;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (m: string) => void;
}> = ({ defaultItemId, data, onClose, onSuccess }) => {
  const poItems = data.items.filter((i) => i.category !== ItemCategory.ONLINE_ITEM);
  const validDefault = poItems.some((i) => i.id === defaultItemId) ? defaultItemId : undefined;
  const [poNumber, setPoNumber] = useState(`PO-${Math.floor(1050 + Math.random() * 890)}`);
  const [partyName, setPartyName] = useState('');
  const [itemId, setItemId] = useState(validDefault || poItems[0]?.id || '');
  const [orderedQty, setOrderedQty] = useState('250');
  const [orderDate, setOrderDate] = useState(todayIso());
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 7);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [why, setWhy] = useState('Customer purchase order commitment');
  const [how, setHow] = useState('Scheduled dock dispatch');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const selectedItem = poItems.find((i) => i.id === itemId);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!itemId) {
      setError('Add an inventory SKU before creating a Purchase Order.');
      return;
    }
    if (!poNumber.trim() || !partyName.trim() || (Number(orderedQty) || 0) <= 0) {
      setError('PO number, customer name, and positive ordered quantity are required.');
      return;
    }
    setSaving(true);
    try {
      await createPurchaseOrder({
        poNumber,
        partyName,
        itemId,
        orderedQty: Number(orderedQty),
        orderDate,
        dueDate,
        notes,
        why,
        how,
      });
      onSuccess(`Created ${poNumber.toUpperCase()} (${orderedQty} ${selectedItem?.unit || 'pcs'}).`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to create PO.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader title="New Purchase Order" subtitle="Reserve stock and start tracking gone vs. left quantities by date." onClose={onClose} />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>PO Number</label>
            <input value={poNumber} onChange={(e) => setPoNumber(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
          <div>
            <label className={labelCls}>Ordered Qty ({selectedItem?.unit || 'units'})</label>
            <input type="number" min="0.01" step="any" value={orderedQty} onChange={(e) => setOrderedQty(e.target.value)} className={`${inputCls} font-mono tabular-nums`} required />
          </div>
        </div>
        <div>
          <label className={labelCls}>Customer / Party Name</label>
          <input value={partyName} onChange={(e) => setPartyName(e.target.value)} placeholder="Acme Industrial Supply" className={inputCls} required />
        </div>
        <div>
          <label className={labelCls}>Linked SKU (What)</label>
          <select value={itemId} onChange={(e) => setItemId(e.target.value)} className={inputCls} required>
            {poItems.length === 0 && <option value="">No PO/factory SKUs available — add a SKU first</option>}
            {poItems.map((it) => (
              <option key={it.id} value={it.id}>
                {it.sku} — {it.name} ({formatNum(it.onHandQty)} {it.unit} on hand)
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-500 mt-1">
            Online items are tracked separately in Inventory → Online Items.
          </p>
        </div>
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Order Date</label>
            <input type="date" value={orderDate} onChange={(e) => setOrderDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
          <div>
            <label className={labelCls}>Due Date</label>
            <input type="date" value={dueDate} onChange={(e) => setDueDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
        </div>
        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label className={labelCls}>Why (Order Purpose)</label>
            <input value={why} onChange={(e) => setWhy(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>How (Fulfillment Method)</label>
            <input value={how} onChange={(e) => setHow(e.target.value)} className={inputCls} />
          </div>
        </div>
        <div>
          <label className={labelCls}>Notes</label>
          <textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Delivery terms or partial release schedule" className={inputCls} />
        </div>
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={saving || !itemId} className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer">
          {saving ? 'Creating...' : 'Create PO'}
        </button>
      </div>
    </form>
  );
};

const LogDispatchForm: React.FC<{
  defaultPoId?: string;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (m: string) => void;
}> = ({ defaultPoId, data, onClose, onSuccess }) => {
  const openPOs = data.purchaseOrders.filter((p) => p.status === POStatus.OPEN || p.status === POStatus.PARTIAL);
  const [poId, setPoId] = useState(defaultPoId || openPOs[0]?.id || '');
  const po = data.purchaseOrders.find((p) => p.id === poId);
  const linkedItem = data.items.find((i) => i.id === po?.itemId);

  const [dispatchDate, setDispatchDate] = useState(todayIso());
  const [qtyDispatched, setQtyDispatched] = useState(() => String(po ? Math.min(100, po.remainingQty) : 50));
  const [sourceLocation, setSourceLocation] = useState(linkedItem?.location || 'Warehouse A');
  const [referenceNo, setReferenceNo] = useState('');
  const [reasonCode, setReasonCode] = useState<string>(DISPATCH_REASONS[0]);
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const qtyNum = Number(qtyDispatched) || 0;
  const remainingAfter = po ? po.remainingQty - qtyNum : 0;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!po) {
      setError('Select an open purchase order.');
      return;
    }
    if (qtyNum <= 0) {
      setError('Quantity dispatched must be greater than 0.');
      return;
    }
    if (qtyNum > po.remainingQty + 0.0001) {
      setError(`Exceeds remaining PO balance (${formatNum(po.remainingQty)} ${po.unit}).`);
      return;
    }
    setSaving(true);
    try {
      await logDispatch({
        poId: po.id,
        dispatchDate,
        qtyDispatched: qtyNum,
        sourceLocation: sourceLocation || linkedItem?.location || 'Main Warehouse',
        referenceNo,
        reasonCode,
        notes,
        knownPartnerIds: linkedItem
          ? getLinkedPartners(linkedItem, data.items).map((p) => p.id)
          : [],
      });
      onSuccess(`Dispatched ${formatNum(qtyNum)} ${po.unit} on ${po.poNumber} — ${formatNum(Math.max(0, remainingAfter))} left.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log dispatch.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader
        title="Log Dated Dispatch"
        subtitle="Atomically updates PO qty gone, qty left, warehouse stock, and the timeline."
        onClose={onClose}
      />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />
        <div>
          <label className={labelCls}>Purchase Order</label>
          <select
            value={poId}
            onChange={(e) => {
              const nextPo = openPOs.find((p) => p.id === e.target.value);
              setPoId(e.target.value);
              if (nextPo) {
                setQtyDispatched(String(Math.min(100, nextPo.remainingQty)));
                const it = data.items.find((i) => i.id === nextPo.itemId);
                if (it) setSourceLocation(it.location);
              }
            }}
            className={inputCls}
            required
          >
            {openPOs.length === 0 && <option value="">No open POs available</option>}
            {openPOs.map((p) => (
              <option key={p.id} value={p.id}>
                {p.poNumber} · {p.partyName} — {formatNum(p.remainingQty)} {p.unit} left
              </option>
            ))}
          </select>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Qty Going Out (What)</label>
            <input type="number" min="0.01" step="any" value={qtyDispatched} onChange={(e) => setQtyDispatched(e.target.value)} className={`${inputCls} font-mono tabular-nums`} required />
          </div>
          <div>
            <label className={labelCls}>Dispatch Date</label>
            <input type="date" value={dispatchDate} onChange={(e) => setDispatchDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
        </div>

        {po && (
          <div className="px-3 py-2 bg-slate-50 border border-slate-200 rounded-md flex items-center justify-between text-xs">
            <span className="text-slate-600">
              Gone: <strong className="font-mono text-slate-900">{formatNum(po.dispatchedQty + qtyNum)}</strong> / {formatNum(po.orderedQty)} {po.unit}
            </span>
            <span className={`font-mono font-semibold tabular-nums ${remainingAfter < 0 ? 'text-red-700' : remainingAfter === 0 ? 'text-emerald-700' : 'text-[#1D4ED8]'}`}>
              {formatNum(Math.max(0, remainingAfter))} {po.unit} left
            </span>
          </div>
        )}

        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label className={labelCls}>Why (Reason)</label>
            <select value={reasonCode} onChange={(e) => setReasonCode(e.target.value)} className={inputCls}>
              {DISPATCH_REASONS.map((r) => (
                <option key={r} value={r}>{r}</option>
              ))}
            </select>
          </div>
          <div>
            <label className={labelCls}>Waybill / Invoice Ref (How)</label>
            <input value={referenceNo} onChange={(e) => setReferenceNo(e.target.value)} placeholder="WB-8850" className={`${inputCls} font-mono`} />
          </div>
        </div>

        <div>
          <label className={labelCls}>Source Warehouse Location (How)</label>
          <input value={sourceLocation} onChange={(e) => setSourceLocation(e.target.value)} className={inputCls} required />
        </div>

        <div>
          <label className={labelCls}>Dispatch Notes</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Carrier, vehicle number, or dock instruction" className={inputCls} />
        </div>
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={saving || !po || remainingAfter < -0.0001} className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer">
          {saving ? 'Posting...' : 'Post Dispatch'}
        </button>
      </div>
    </form>
  );
};

const NewProductionForm: React.FC<{
  defaultItemId?: string;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (m: string) => void;
}> = ({ defaultItemId, data, onClose, onSuccess }) => {
  const prodItems = data.items.filter((i) => i.category !== ItemCategory.ONLINE_ITEM);
  const validDefault = prodItems.some((i) => i.id === defaultItemId) ? defaultItemId : undefined;
  const [batchCode, setBatchCode] = useState(`BCH-${Math.floor(2410 + Math.random() * 500)}`);
  const [itemId, setItemId] = useState(validDefault || prodItems[0]?.id || '');
  const [lineName, setLineName] = useState('CNC Line 1');
  const [targetQty, setTargetQty] = useState('300');
  const [startDate, setStartDate] = useState(todayIso());
  const [targetDate, setTargetDate] = useState(() => {
    const d = new Date();
    d.setDate(d.getDate() + 5);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  });
  const [why, setWhy] = useState('Stock replenishment for open PO demand');
  const [notes, setNotes] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!itemId || (Number(targetQty) || 0) <= 0) {
      setError('Select a SKU and enter a positive target quantity.');
      return;
    }
    setSaving(true);
    try {
      await createProductionRun({
        batchCode,
        itemId,
        lineName,
        targetQty: Number(targetQty),
        startDate,
        targetDate,
        notes,
        why,
      });
      onSuccess(`Started production batch ${batchCode.toUpperCase()}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to start production run.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader title="New Production Run" subtitle="Schedule a manufacturing batch feeding finished inventory." onClose={onClose} />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />
        <div className="grid grid-cols-2 gap-3">
          <div>
            <label className={labelCls}>Batch Code</label>
            <input value={batchCode} onChange={(e) => setBatchCode(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
          <div>
            <label className={labelCls}>Target Output Qty</label>
            <input type="number" min="1" step="any" value={targetQty} onChange={(e) => setTargetQty(e.target.value)} className={`${inputCls} font-mono tabular-nums`} required />
          </div>
        </div>
        <div>
          <label className={labelCls}>Output SKU (What)</label>
          <select value={itemId} onChange={(e) => setItemId(e.target.value)} className={inputCls} required>
            {prodItems.length === 0 && <option value="">No factory SKUs available — add a SKU first</option>}
            {prodItems.map((it) => (
              <option key={it.id} value={it.id}>
                {it.sku} — {it.name} ({it.unit})
              </option>
            ))}
          </select>
          <p className="text-[11px] text-slate-500 mt-1">
            Online items are tracked separately in Inventory → Online Items.
          </p>
        </div>
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={labelCls}>Line (How)</label>
            <input value={lineName} onChange={(e) => setLineName(e.target.value)} className={inputCls} required />
          </div>
          <div>
            <label className={labelCls}>Start Date</label>
            <input type="date" value={startDate} onChange={(e) => setStartDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
          <div>
            <label className={labelCls}>Target Date</label>
            <input type="date" value={targetDate} onChange={(e) => setTargetDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
        </div>
        <div>
          <label className={labelCls}>Why (Production Trigger)</label>
          <input value={why} onChange={(e) => setWhy(e.target.value)} className={inputCls} />
        </div>
        <div>
          <label className={labelCls}>Shift / Tooling Notes</label>
          <input value={notes} onChange={(e) => setNotes(e.target.value)} placeholder="Optional setup notes" className={inputCls} />
        </div>
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={saving || !itemId} className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer">
          {saving ? 'Starting...' : 'Start Batch'}
        </button>
      </div>
    </form>
  );
};

const LogOutputForm: React.FC<{
  runId: string;
  data: WorkspaceData;
  onClose: () => void;
  onSuccess: (m: string) => void;
}> = ({ runId, data, onClose, onSuccess }) => {
  const run = data.productionRuns.find((r) => r.id === runId);
  const [goodQty, setGoodQty] = useState(() => String(run ? Math.max(10, Math.min(100, run.targetQty - run.producedQty)) : 50));
  const [scrapQty, setScrapQty] = useState('0');
  const [eventDate, setEventDate] = useState(todayIso());
  const [postToStock, setPostToStock] = useState(true);
  const [markCompleted, setMarkCompleted] = useState(false);
  const [why, setWhy] = useState('Daily shift production output');
  const [howNote, setHowNote] = useState('QC passed');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  if (!run || run.status === ProductionStatus.COMPLETED) return null;

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    setSaving(true);
    try {
      const runItem = data.items.find((i) => i.id === run.itemId);
      await logProductionOutput({
        runId: run.id,
        eventDate,
        goodQty: Number(goodQty) || 0,
        scrapQty: Number(scrapQty) || 0,
        postToStock,
        markCompleted,
        why,
        howNote,
        knownPartnerIds: runItem
          ? getLinkedPartners(runItem, data.items).map((p) => p.id)
          : [],
      });
      onSuccess(`Logged +${formatNum(Number(goodQty) || 0)} ${run.unit} on ${run.batchCode}.`);
      onClose();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Failed to log production output.');
      setSaving(false);
    }
  };

  return (
    <form onSubmit={submit}>
      <ModalHeader
        title={`Log Production Output — ${run.batchCode}`}
        subtitle={`${run.sku} · ${formatNum(run.producedQty)} / ${formatNum(run.targetQty)} ${run.unit} completed so far`}
        onClose={onClose}
      />
      <div className="p-6 space-y-4">
        <ErrorBanner msg={error} />
        <div className="grid grid-cols-3 gap-3">
          <div>
            <label className={labelCls}>Good Qty (What)</label>
            <input type="number" min="0" step="any" value={goodQty} onChange={(e) => setGoodQty(e.target.value)} className={`${inputCls} font-mono tabular-nums`} required />
          </div>
          <div>
            <label className={labelCls}>Scrap / Reject</label>
            <input type="number" min="0" step="any" value={scrapQty} onChange={(e) => setScrapQty(e.target.value)} className={`${inputCls} font-mono tabular-nums`} />
          </div>
          <div>
            <label className={labelCls}>Date</label>
            <input type="date" value={eventDate} onChange={(e) => setEventDate(e.target.value)} className={`${inputCls} font-mono`} required />
          </div>
        </div>
        <div className="flex flex-col gap-2 py-1">
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" checked={postToStock} onChange={(e) => setPostToStock(e.target.checked)} className="rounded border-slate-300 text-[#1D4ED8]" />
            Immediately post good quantity into warehouse inventory
          </label>
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input type="checkbox" checked={markCompleted} onChange={(e) => setMarkCompleted(e.target.checked)} className="rounded border-slate-300 text-[#1D4ED8]" />
            Mark this batch as completed (locks further output edits)
          </label>
        </div>
        <div className="grid grid-cols-2 gap-3 pt-2 border-t border-slate-100">
          <div>
            <label className={labelCls}>Why (Shift / Purpose)</label>
            <input value={why} onChange={(e) => setWhy(e.target.value)} className={inputCls} />
          </div>
          <div>
            <label className={labelCls}>How (QC / Transfer Note)</label>
            <input value={howNote} onChange={(e) => setHowNote(e.target.value)} className={inputCls} />
          </div>
        </div>
      </div>
      <div className="px-6 py-3 bg-slate-50 border-t border-slate-200 flex justify-end gap-2">
        <button type="button" onClick={onClose} className="px-4 py-2 text-xs font-medium text-slate-700 hover:bg-slate-200/70 rounded-md cursor-pointer">
          Cancel
        </button>
        <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer">
          {saving ? 'Logging...' : 'Post Output'}
        </button>
      </div>
    </form>
  );
};
