import React, { useEffect, useMemo, useState } from 'react';
import { ChevronDown, ChevronRight, Download, FileSpreadsheet, Plus, Search } from 'lucide-react';
import {
  CATEGORY_LABELS,
  ItemCategory,
  ItemVariantType,
  POStatus,
  PO_STATUS_LABELS,
  PRODUCTION_STATUS_LABELS,
  ProductionStatus,
  VARIANT_LABELS,
  dispatchGroupKey,
  formatNum,
  getLinkedPartners,
  isDispatchOnlySheet,
  todayIso,
  type ActiveModal,
  type NavView,
  type ProductionSheet,
  type SelectedEntity,
  type WorkspaceData,
} from '../types/ledger';
import { exportExcelWorkbook, exportPdfReport } from '../lib/exportEngine';
import { ProductionMatrixPanel } from './ProductionMatrixPanel';
import { DispatchInvoicesPanel } from './DispatchInvoicesPanel';

interface LedgerProps {
  data: WorkspaceData;
  onSelectEntity: (entity: SelectedEntity) => void;
  onOpenModal?: (modal: ActiveModal) => void;
  onToast: (msg: string) => void;
  readOnly?: boolean;
  uid?: string;
  productionSheets?: ProductionSheet[];
  onNavigate?: (view: NavView) => void;
  onOpenScanner?: () => void;
  initialSheetId?: string | null;
}

export const PurchaseOrdersLedger: React.FC<LedgerProps> = ({
  data,
  onSelectEntity,
  onOpenModal,
  onToast,
  readOnly = false,
  uid = '',
  productionSheets = [],
  onNavigate,
  onOpenScanner,
  initialSheetId = null,
}) => {
  const dispatchSheets = useMemo(
    () => productionSheets.filter((s) => isDispatchOnlySheet(s)),
    [productionSheets],
  );
  const dispatchBillCount = useMemo(() => {
    const keys = new Set<string>();
    for (const s of dispatchSheets) {
      keys.add(dispatchGroupKey(s.poNumber, s.partyName));
    }
    return keys.size;
  }, [dispatchSheets]);
  const poSizeSheets = useMemo(
    () => productionSheets.filter((s) => !isDispatchOnlySheet(s)),
    [productionSheets],
  );

  const [section, setSection] = useState<'dispatches' | 'sheets' | 'pos'>(() => {
    if (initialSheetId) {
      const target = productionSheets.find((s) => s.id === initialSheetId);
      if (target) return isDispatchOnlySheet(target) ? 'dispatches' : 'sheets';
    }
    if (dispatchSheets.length > 0) return 'dispatches';
    if (poSizeSheets.length > 0) return 'sheets';
    return 'pos';
  });
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | POStatus>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const today = todayIso();

  useEffect(() => {
    if (!initialSheetId) return;
    const target = productionSheets.find((s) => s.id === initialSheetId);
    if (target) {
      setSection(isDispatchOnlySheet(target) ? 'dispatches' : 'sheets');
    } else {
      setSection('dispatches');
    }
  }, [initialSheetId, productionSheets]);

  const itemSellerMap = useMemo(() => {
    const map = new Map<string, string>();
    data.items.forEach((i) => {
      if (i.sellerSkuCode) map.set(i.id, i.sellerSkuCode);
    });
    return map;
  }, [data.items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.purchaseOrders.filter((po) => {
      if (statusFilter !== 'all' && po.status !== statusFilter) return false;
      if (!q) return true;
      const seller = (itemSellerMap.get(po.itemId) || '').toLowerCase();
      return (
        po.poNumber.toLowerCase().includes(q) ||
        po.partyName.toLowerCase().includes(q) ||
        seller.includes(q) ||
        po.sku.toLowerCase().includes(q) ||
        po.itemName.toLowerCase().includes(q)
      );
    });
  }, [data.purchaseOrders, itemSellerMap, search, statusFilter]);

  const handleExport = (kind: 'xlsx' | 'pdf') => {
    const opts = { scope: 'pos' as const, statusFilter };
    const name = kind === 'xlsx' ? exportExcelWorkbook(data, opts) : exportPdfReport(data, opts);
    onToast(`Downloaded ${name}`);
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1320px] w-full min-w-0 mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            PO &amp; Dispatches
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {section === 'dispatches'
              ? 'Standalone dispatch bills and scanned GST invoices grouped by Bill No. — kept separate from PO targets.'
              : section === 'sheets'
                ? 'PO Size-Matrix trackers organized as Party → separate PO → Color, with Required, Sent, Balance, and Excel export.'
                : 'Expand any PO to inspect dated dispatches, quantities gone by now, and exact remaining balance.'}
          </p>
        </div>
        {section === 'pos' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
              Excel
            </button>
            <button
              type="button"
              onClick={() => handleExport('pdf')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
              PDF
            </button>
            {!readOnly && onOpenModal && (
              <>
                <button
                  type="button"
                  onClick={() => onOpenModal({ type: 'log_dispatch' })}
                  className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  Log Dispatch
                </button>
                <button
                  type="button"
                  onClick={() => onOpenModal({ type: 'new_po' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New PO
                </button>
              </>
            )}
          </div>
        )}
      </div>

      {/* Section Tabs */}
      <div className="flex flex-wrap items-center gap-1 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-0.5 rounded-md">
          <button
            type="button"
            onClick={() => setSection('dispatches')}
            className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
              section === 'dispatches' ? 'bg-white text-indigo-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Dispatches{' '}
            <span className="font-mono text-slate-400 ml-1 tabular-nums">
              {dispatchBillCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSection('sheets')}
            className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
              section === 'sheets' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PO Size Sheets{' '}
            <span className="font-mono text-slate-400 ml-1 tabular-nums">
              {poSizeSheets.length}
            </span>
          </button>
          <button
            type="button"
            onClick={() => setSection('pos')}
            className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
              section === 'pos' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Purchase Orders{' '}
            <span className="font-mono text-slate-400 ml-1 tabular-nums">
              {data.purchaseOrders.length}
            </span>
          </button>
        </div>
      </div>

      {section === 'dispatches' ? (
        <DispatchInvoicesPanel
          uid={uid}
          dispatchSheets={dispatchSheets}
          onOpenScanner={onOpenScanner}
          onToast={onToast}
          readOnly={readOnly}
          initialSheetId={initialSheetId}
        />
      ) : section === 'sheets' ? (
        <ProductionMatrixPanel
          uid={uid}
          sheets={poSizeSheets}
          onNavigate={onNavigate}
          onOpenScanner={onOpenScanner}
          onToast={onToast}
          readOnly={readOnly}
          initialSheetId={initialSheetId}
        />
      ) : (
      <>
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center gap-3 min-w-0">
        <div className="relative w-full sm:flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search PO number, customer, or sellerSkuCode..."
            className="w-full min-w-0 pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-md max-w-full">
          {(['all', POStatus.OPEN, POStatus.PARTIAL, POStatus.FULFILLED] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st === 'all' ? 'All' : PO_STATUS_LABELS[st]}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-600">
              <tr>
                <th className="w-8 px-3 py-2.5" />
                <th className="px-3 py-2.5">sellerSkuCode</th>
                <th className="px-3 py-2.5">PO #</th>
                <th className="px-3 py-2.5">Customer / Party</th>
                <th className="px-3 py-2.5 text-right">Ordered</th>
                <th className="px-3 py-2.5 text-right">Gone by Now</th>
                <th className="px-3 py-2.5 text-right">Left</th>
                <th className="px-3 py-2.5">Status</th>
                <th className="px-3 py-2.5">Due Date</th>
                <th className="px-3 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-sm text-slate-500">
                    No purchase orders found. Create your first PO to begin tracking dispatches.
                  </td>
                </tr>
              ) : (
                filtered.map((po) => {
                  const isExpanded = expandedId === po.id;
                  const poDispatches = data.dispatches.filter((d) => d.poId === po.id);
                  const isOverdue = po.remainingQty > 0 && po.dueDate < today && po.status !== POStatus.CANCELLED;
                  const statusColor =
                    po.status === POStatus.FULFILLED
                      ? 'text-emerald-700'
                      : po.status === POStatus.CANCELLED
                        ? 'text-slate-400'
                        : isOverdue
                          ? 'text-red-700'
                          : po.status === POStatus.PARTIAL
                            ? 'text-amber-700'
                            : 'text-[#1D4ED8]';

                  return (
                    <React.Fragment key={po.id}>
                      <tr className="hover:bg-slate-50/80 transition-colors">
                        <td className="px-3 py-2.5">
                          <button
                            type="button"
                            onClick={() => setExpandedId(isExpanded ? null : po.id)}
                            className="p-0.5 text-slate-400 hover:text-slate-700 cursor-pointer"
                            aria-label="Toggle dispatch dates"
                          >
                            {isExpanded ? <ChevronDown className="w-4 h-4" /> : <ChevronRight className="w-4 h-4" />}
                          </button>
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs font-semibold text-slate-900">
                          <button
                            type="button"
                            onClick={() => onSelectEntity({ type: 'po', id: po.id })}
                            className="hover:text-[#1D4ED8] hover:underline cursor-pointer"
                          >
                            {itemSellerMap.get(po.itemId) || po.sku}
                          </button>
                          {itemSellerMap.get(po.itemId) && itemSellerMap.get(po.itemId) !== po.sku && (
                            <div className="text-[10px] font-mono text-slate-500 mt-0.5">{po.sku}</div>
                          )}
                        </td>
                        <td className="px-3 py-2.5 font-mono text-xs text-slate-600">{po.poNumber}</td>
                        <td className="px-3 py-2.5 text-xs text-slate-800">{po.partyName}</td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs tabular-nums text-slate-900">
                          {formatNum(po.orderedQty)} <span className="text-slate-400">{po.unit}</span>
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs font-medium tabular-nums text-emerald-700">
                          {formatNum(po.dispatchedQty)}
                        </td>
                        <td className="px-3 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-slate-900">
                          {formatNum(po.remainingQty)}
                        </td>
                        <td className={`px-3 py-2.5 text-xs font-medium ${statusColor}`}>
                          {isOverdue ? 'Overdue' : PO_STATUS_LABELS[po.status]}
                        </td>
                        <td className={`px-3 py-2.5 font-mono text-xs ${isOverdue ? 'text-red-700 font-semibold' : 'text-slate-600'}`}>
                          {po.dueDate}
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          {!readOnly && onOpenModal && (po.status === POStatus.OPEN || po.status === POStatus.PARTIAL) ? (
                            <button
                              type="button"
                              onClick={() => onOpenModal({ type: 'log_dispatch', poId: po.id })}
                              className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                            >
                              Dispatch
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => onSelectEntity({ type: 'po', id: po.id })}
                              className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap"
                            >
                              Statement
                            </button>
                          )}
                        </td>
                      </tr>

                      {isExpanded && (
                        <tr className="bg-slate-50/70">
                          <td colSpan={10} className="px-10 py-3">
                            <div className="text-[11px] font-semibold text-slate-700 mb-2">
                              Dated Dispatch History ({poDispatches.length} entries)
                            </div>
                            {poDispatches.length === 0 ? (
                              <p className="text-xs text-slate-500">No quantities dispatched yet.</p>
                            ) : (
                              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                                {poDispatches.map((d) => (
                                  <div
                                    key={d.id}
                                    className="bg-white border border-slate-200 rounded px-3 py-2 text-xs space-y-0.5"
                                  >
                                    <div className="flex items-center justify-between font-mono">
                                      <span className="font-semibold text-slate-900">{d.dispatchDate}</span>
                                      <span className="text-emerald-700 font-semibold tabular-nums">
                                        {formatNum(d.qtyDispatched)} {d.unit}
                                      </span>
                                    </div>
                                    <div className="text-slate-600 truncate">
                                      {d.reasonCode}
                                      {d.referenceNo ? ` · ${d.referenceNo}` : ''}
                                    </div>
                                    <div className="text-[11px] text-slate-400 truncate">
                                      {d.sourceLocation} · {d.loggedBy}
                                    </div>
                                  </div>
                                ))}
                              </div>
                            )}
                          </td>
                        </tr>
                      )}
                    </React.Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
      )}
    </div>
  );
};

export const InventoryLedger: React.FC<LedgerProps> = ({
  data,
  onSelectEntity,
  onOpenModal,
  onToast,
  readOnly = false,
}) => {
  const [search, setSearch] = useState('');
  const [viewTab, setViewTab] = useState<'all' | 'factory' | 'online'>('all');
  const [catFilter, setCatFilter] = useState<'all' | ItemCategory>('all');
  const [variantFilter, setVariantFilter] = useState<'all' | ItemVariantType.ROADSTER | ItemVariantType.BASED>('all');

  const factoryItems = useMemo(
    () => data.items.filter((i) => i.category !== ItemCategory.ONLINE_ITEM),
    [data.items],
  );
  const onlineItems = useMemo(
    () => data.items.filter((i) => i.category === ItemCategory.ONLINE_ITEM),
    [data.items],
  );
  const hasVariants = useMemo(
    () =>
      data.items.some(
        (i) => i.variantType === ItemVariantType.ROADSTER || i.variantType === ItemVariantType.BASED,
      ),
    [data.items],
  );

  const isOnlineTab = viewTab === 'online';

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    const base =
      viewTab === 'online'
        ? onlineItems
        : viewTab === 'factory'
          ? factoryItems
          : data.items;
    return base.filter((i) => {
      if (viewTab === 'factory' && catFilter !== 'all' && i.category !== catFilter) return false;
      if (variantFilter !== 'all' && i.variantType !== variantFilter) return false;
      if (!q) return true;
      const variantLabel = i.variantType ? VARIANT_LABELS[i.variantType].toLowerCase() : '';
      const partners = getLinkedPartners(i, data.items);
      const partnerMatch = partners.some((p) => p.sku.toLowerCase().includes(q));
      const sharedMatch = partners.length > 0 && ('shared'.includes(q) || 'synced'.includes(q));
      return (
        i.sku.toLowerCase().includes(q) ||
        (i.sellerSkuCode || '').toLowerCase().includes(q) ||
        i.name.toLowerCase().includes(q) ||
        i.location.toLowerCase().includes(q) ||
        (variantLabel !== '' && variantLabel.includes(q)) ||
        partnerMatch ||
        sharedMatch
      );
    });
  }, [data.items, factoryItems, onlineItems, viewTab, search, catFilter, variantFilter]);

  const handleExport = (kind: 'xlsx' | 'pdf') => {
    const opts = { scope: isOnlineTab ? ('online' as const) : ('inventory' as const) };
    const name = kind === 'xlsx' ? exportExcelWorkbook(data, opts) : exportPdfReport(data, opts);
    onToast(`Downloaded ${name}`);
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1320px] w-full min-w-0 mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            {isOnlineTab ? 'Online Items Inventory' : 'Inventory Levels'}
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {isOnlineTab
              ? 'Storefront and marketplace stock tracked separately from Purchase Orders and factory production.'
              : 'Track PO/factory stock separately from independent online storefront items.'}
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => handleExport('xlsx')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Excel
          </button>
          <button
            type="button"
            onClick={() => handleExport('pdf')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
            PDF
          </button>
          {!readOnly && onOpenModal && (
            <>
              <button
                type="button"
                onClick={() => onOpenModal({ type: 'quick_update' })}
                className="inline-flex items-center gap-1 px-3 py-2 text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-md hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
              >
                <span className="font-mono font-bold">±</span>
                Quick Update
              </button>
              {isOnlineTab ? (
                <button
                  type="button"
                  onClick={() =>
                    onOpenModal({ type: 'new_item', defaultCategory: ItemCategory.ONLINE_ITEM })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#0F766E] text-white rounded-md hover:bg-[#115E59] cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Online Item
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => onOpenModal({ type: 'new_item' })}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Add Item
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Primary Stock Group Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 pb-3">
        <div className="flex flex-wrap items-center gap-1 bg-slate-200/70 p-0.5 rounded-md max-w-full">
          <button
            type="button"
            onClick={() => {
              setViewTab('all');
              setCatFilter('all');
            }}
            className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
              viewTab === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            All Stock <span className="font-mono text-slate-400 ml-1 tabular-nums">{data.items.length}</span>
          </button>
          <button
            type="button"
            onClick={() => setViewTab('factory')}
            className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
              viewTab === 'factory' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            PO & Factory <span className="font-mono text-slate-400 ml-1 tabular-nums">{factoryItems.length}</span>
          </button>
          <button
            type="button"
            onClick={() => {
              setViewTab('online');
              setCatFilter('all');
            }}
            className={`px-3 py-1.5 text-xs font-semibold rounded cursor-pointer whitespace-nowrap ${
              viewTab === 'online' ? 'bg-white text-teal-800 shadow-sm' : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            Online Items <span className="font-mono text-teal-700/70 ml-1 tabular-nums">{onlineItems.length}</span>
          </button>
        </div>

        {!readOnly && onOpenModal && !isOnlineTab && (
          <button
            type="button"
            onClick={() =>
              onOpenModal({ type: 'new_item', defaultCategory: ItemCategory.ONLINE_ITEM })
            }
            className="text-xs font-medium text-teal-700 hover:underline cursor-pointer whitespace-nowrap"
          >
            + Add independent online item
          </button>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center gap-3 min-w-0">
        <div className="relative w-full sm:flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder={
              isOnlineTab
                ? 'Search sellerSkuCode, item name, or storefront channel...'
                : 'Search sellerSkuCode, item name, warehouse, or channel...'
            }
            className="w-full min-w-0 pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        {hasVariants && (
          <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-md max-w-full">
            {(['all', ItemVariantType.ROADSTER, ItemVariantType.BASED] as const).map((vt) => (
              <button
                key={vt || 'all'}
                type="button"
                onClick={() => setVariantFilter(vt)}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  variantFilter === vt ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {vt === 'all' ? 'All Types' : VARIANT_LABELS[vt]}
              </button>
            ))}
          </div>
        )}
        {viewTab === 'factory' && (
          <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-md max-w-full">
            {(['all', ItemCategory.RAW_MATERIAL, ItemCategory.WIP, ItemCategory.FINISHED_GOOD] as const).map((cat) => (
              <button
                key={cat}
                type="button"
                onClick={() => setCatFilter(cat)}
                className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  catFilter === cat ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {cat === 'all' ? 'All' : CATEGORY_LABELS[cat]}
              </button>
            ))}
          </div>
        )}
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-600">
              <tr>
                <th className="px-4 py-2.5">sellerSkuCode</th>
                <th className="px-4 py-2.5">Item</th>
                <th className="px-4 py-2.5">Type</th>
                <th className="px-4 py-2.5">{isOnlineTab ? 'Channel / Store' : 'Location / Channel'}</th>
                <th className="px-4 py-2.5 text-right">On Hand</th>
                {!isOnlineTab && <th className="px-4 py-2.5 text-right">Reserved (PO)</th>}
                {!isOnlineTab && <th className="px-4 py-2.5 text-right">Available</th>}
                <th className="px-4 py-2.5 text-right">Reorder</th>
                <th className="px-4 py-2.5">State</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={isOnlineTab ? 8 : 10} className="px-6 py-12 text-center text-sm text-slate-500">
                    {isOnlineTab
                      ? 'No online items yet. Add storefront SKUs to track them separately from POs.'
                      : 'No inventory items found. Add your first SKU to track stock levels.'}
                  </td>
                </tr>
              ) : (
                filtered.map((item) => {
                  const isOnline = item.category === ItemCategory.ONLINE_ITEM;
                  const avail = isOnline ? item.onHandQty : item.onHandQty - item.reservedQty;
                  const low = avail <= item.reorderLevel;
                  const partners = getLinkedPartners(item, data.items);
                  return (
                    <tr key={item.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900 whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => onSelectEntity({ type: 'item', id: item.id })}
                          className={`hover:underline cursor-pointer ${
                            isOnline ? 'hover:text-teal-700' : 'hover:text-[#1D4ED8]'
                          }`}
                        >
                          {item.sellerSkuCode || item.sku}
                        </button>
                        {item.sellerSkuCode && item.sellerSkuCode !== item.sku && (
                          <div className="text-[10px] font-mono font-medium text-slate-500 mt-0.5">
                            {item.sku}
                          </div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-800">
                        <div>{item.name}</div>
                        {(item.variantType || partners.length > 0) && (
                          <div className="text-[11px] flex flex-wrap items-center gap-1 mt-0.5">
                            {item.variantType && (
                              <span
                                className={`font-semibold ${
                                  item.variantType === ItemVariantType.ROADSTER
                                    ? 'text-indigo-700'
                                    : 'text-amber-700'
                                }`}
                              >
                                {VARIANT_LABELS[item.variantType]}
                              </span>
                            )}
                            {item.variantType && partners.length > 0 && (
                              <span className="text-slate-300">·</span>
                            )}
                            {partners.length > 0 && (
                              <button
                                type="button"
                                onClick={() => onSelectEntity({ type: 'item', id: partners[0].id })}
                                className="font-mono text-slate-500 hover:text-[#1D4ED8] hover:underline cursor-pointer"
                                title="Synced stock pool — updates automatically together"
                              >
                                Shared w/ {partners.map((p) => p.sku).join(', ')}
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                      <td className={`px-4 py-2.5 text-xs font-medium whitespace-nowrap ${isOnline ? 'text-teal-700' : 'text-slate-600'}`}>
                        {CATEGORY_LABELS[item.category]}
                      </td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{item.location}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-900 whitespace-nowrap">
                        {formatNum(item.onHandQty)} <span className="text-slate-400">{item.unit}</span>
                      </td>
                      {!isOnlineTab && (
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-amber-700 whitespace-nowrap">
                          {isOnline ? <span className="text-slate-400">—</span> : formatNum(item.reservedQty)}
                        </td>
                      )}
                      {!isOnlineTab && (
                        <td
                          className={`px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums whitespace-nowrap ${
                            avail < 0 ? 'text-red-700' : low ? 'text-amber-700' : isOnline ? 'text-teal-700' : 'text-emerald-700'
                          }`}
                        >
                          {formatNum(avail)}
                        </td>
                      )}
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-500 whitespace-nowrap">
                        {formatNum(item.reorderLevel)}
                      </td>
                      <td
                        className={`px-4 py-2.5 text-xs font-medium whitespace-nowrap ${
                          avail < 0 ? 'text-red-700' : low ? 'text-amber-700' : isOnline ? 'text-teal-700' : 'text-emerald-700'
                        }`}
                      >
                        {avail < 0 ? 'Shortage' : low ? 'Low Stock' : 'Nominal'}
                      </td>
                      <td className="px-4 py-2.5 text-right whitespace-nowrap">
                        {!readOnly && onOpenModal ? (
                          <div className="inline-flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => onOpenModal({ type: 'quick_update', itemId: item.id })}
                              className="text-xs font-semibold text-emerald-700 hover:underline cursor-pointer whitespace-nowrap"
                            >
                              Quick ±
                            </button>
                            <button
                              type="button"
                              onClick={() => onOpenModal({ type: 'adjust_stock', itemId: item.id })}
                              className={`text-xs font-medium hover:underline cursor-pointer whitespace-nowrap ${
                                isOnline ? 'text-teal-700' : 'text-slate-500 hover:text-slate-800'
                              }`}
                            >
                              Adjust
                            </button>
                          </div>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onSelectEntity({ type: 'item', id: item.id })}
                            className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap"
                          >
                            Inspect
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

export const ProductionLedger: React.FC<LedgerProps> = ({
  data,
  onSelectEntity,
  onOpenModal,
  onToast,
  readOnly = false,
  uid = '',
  productionSheets = [],
  onNavigate,
  onOpenScanner,
  initialSheetId = null,
}) => {
  const [section, setSection] = useState<'batches' | 'matrix'>(
    initialSheetId ? 'matrix' : 'batches',
  );
  const [search, setSearch] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | ProductionStatus>('all');

  const itemSellerMap = useMemo(() => {
    const map = new Map<string, string>();
    data.items.forEach((i) => {
      if (i.sellerSkuCode) map.set(i.id, i.sellerSkuCode);
    });
    return map;
  }, [data.items]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.productionRuns.filter((r) => {
      if (statusFilter !== 'all' && r.status !== statusFilter) return false;
      if (!q) return true;
      const seller = (itemSellerMap.get(r.itemId) || '').toLowerCase();
      return (
        r.batchCode.toLowerCase().includes(q) ||
        seller.includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.lineName.toLowerCase().includes(q)
      );
    });
  }, [data.productionRuns, itemSellerMap, search, statusFilter]);

  const handleExport = (kind: 'xlsx' | 'pdf') => {
    const opts = { scope: 'production' as const, statusFilter };
    const name = kind === 'xlsx' ? exportExcelWorkbook(data, opts) : exportPdfReport(data, opts);
    onToast(`Downloaded ${name}`);
  };

  return (
    <div className="p-4 sm:p-6 max-w-[1320px] w-full min-w-0 mx-auto space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Production
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            {section === 'matrix'
              ? 'PO & Color size-matrix dispatch sheets with automatic balance, extra sent, and pending totals.'
              : 'Track shift output, scrap, and finished stock posted directly to inventory.'}
          </p>
        </div>
        {section === 'batches' && (
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => handleExport('xlsx')}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Excel
          </button>
          <button
            type="button"
            onClick={() => handleExport('pdf')}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
          >
            <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
            PDF
          </button>
          {!readOnly && onOpenModal && (
            <button
              type="button"
              onClick={() => onOpenModal({ type: 'new_production' })}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
            >
              <Plus className="w-3.5 h-3.5" />
              New Batch
            </button>
          )}
          </div>
        )}
      </div>

      {/* Section Header */}
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-3">
        <span className="text-xs font-semibold text-slate-700">
          Batch Runs <span className="font-mono text-slate-400 ml-1 tabular-nums">{data.productionRuns.length}</span>
        </span>
        {onNavigate && (
          <button
            type="button"
            onClick={() => onNavigate('pos')}
            className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
          >
            Dispatches &amp; PO Size Sheets →
          </button>
        )}
      </div>

      <>
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center gap-3 min-w-0">
        <div className="relative w-full sm:flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search batch code, sellerSkuCode, or line..."
            className="w-full min-w-0 pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-md max-w-full">
          {(['all', ProductionStatus.IN_PROGRESS, ProductionStatus.COMPLETED] as const).map((st) => (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(st)}
              className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                statusFilter === st ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {st === 'all' ? 'All' : PRODUCTION_STATUS_LABELS[st]}
            </button>
          ))}
        </div>
      </div>

      <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-600">
              <tr>
                <th className="px-4 py-2.5">sellerSkuCode</th>
                <th className="px-4 py-2.5">Batch</th>
                <th className="px-4 py-2.5">Line</th>
                <th className="px-4 py-2.5 text-right">Target</th>
                <th className="px-4 py-2.5 text-right">Produced</th>
                <th className="px-4 py-2.5 text-right">Scrap</th>
                <th className="px-4 py-2.5">Progress</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Target Date</th>
                <th className="px-4 py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.length === 0 ? (
                <tr>
                  <td colSpan={10} className="px-6 py-12 text-center text-sm text-slate-500">
                    No production runs scheduled yet.
                  </td>
                </tr>
              ) : (
                filtered.map((run) => {
                  const pct = run.targetQty > 0 ? Math.min(100, Math.round((run.producedQty / run.targetQty) * 100)) : 0;
                  return (
                    <tr key={run.id} className="hover:bg-slate-50/80 transition-colors">
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold text-slate-900">
                        <button
                          type="button"
                          onClick={() => onSelectEntity({ type: 'production', id: run.id })}
                          className="hover:text-[#1D4ED8] hover:underline cursor-pointer"
                        >
                          {itemSellerMap.get(run.itemId) || run.sku}
                        </button>
                        {itemSellerMap.get(run.itemId) && itemSellerMap.get(run.itemId) !== run.sku && (
                          <div className="text-[10px] font-mono text-slate-500 mt-0.5">{run.sku}</div>
                        )}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{run.batchCode}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-700">{run.lineName}</td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-900">
                        {formatNum(run.targetQty)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-[#1D4ED8]">
                        {formatNum(run.producedQty)}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-red-700">
                        {formatNum(run.scrapQty)}
                      </td>
                      <td className="px-4 py-2.5 w-36">
                        <div className="flex items-center gap-2">
                          <div className="flex-1 h-1.5 bg-slate-200 rounded overflow-hidden">
                            <div
                              className={`h-full ${run.status === ProductionStatus.COMPLETED ? 'bg-emerald-600' : 'bg-[#1D4ED8]'}`}
                              style={{ width: `${pct}%` }}
                            />
                          </div>
                          <span className="font-mono text-[11px] text-slate-600 tabular-nums w-8 text-right">{pct}%</span>
                        </div>
                      </td>
                      <td
                        className={`px-4 py-2.5 text-xs font-medium ${
                          run.status === ProductionStatus.COMPLETED ? 'text-emerald-700' : 'text-[#1D4ED8]'
                        }`}
                      >
                        {PRODUCTION_STATUS_LABELS[run.status]}
                      </td>
                      <td className="px-4 py-2.5 font-mono text-xs text-slate-600">{run.targetDate}</td>
                      <td className="px-4 py-2.5 text-right">
                        {!readOnly && onOpenModal && run.status !== ProductionStatus.COMPLETED ? (
                          <button
                            type="button"
                            onClick={() => onOpenModal({ type: 'log_output', runId: run.id })}
                            className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                          >
                            Log Output
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => onSelectEntity({ type: 'production', id: run.id })}
                            className="text-xs font-medium text-slate-500 hover:text-slate-800 cursor-pointer whitespace-nowrap"
                          >
                            {run.status === ProductionStatus.COMPLETED ? 'Closed' : 'Inspect'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>
      </>
    </div>
  );
};
