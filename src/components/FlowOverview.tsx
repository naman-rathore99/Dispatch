import React, { useMemo, useState } from 'react';
import {
  ChevronRight,
  LayoutGrid,
  List,
  Layers,
  Plus,
  RotateCcw,
  Search,
} from 'lucide-react';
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
  parseDispatchMeta,
  type ActiveModal,
  type NavView,
  type ProductionSheet,
  type SelectedEntity,
} from '../types/ledger';
import type { ReplaySnapshot } from '../lib/replayEngine';

interface Props {
  snapshot: ReplaySnapshot;
  productionSheets?: ProductionSheet[];
  selectedDate: string | null;
  onSelectDate: (date: string | null) => void;
  selectedEntity: SelectedEntity | null;
  onSelectEntity: (entity: SelectedEntity | null) => void;
  onOpenProductionSheet?: (sheetId: string) => void;
  onNavigate?: (view: NavView) => void;
  onOpenModal?: (modal: ActiveModal) => void;
  onLoadSample?: () => void;
  loadingSample?: boolean;
  hasAnyData: boolean;
  readOnly?: boolean;
}

type StageKey = 'raw' | 'production' | 'inventory' | 'pos' | 'sheets' | 'dispatches' | 'online';
type StatusFilter = 'all' | 'alert' | 'active' | 'done' | 'overdue';
type SortKey = 'sku' | 'alert' | 'qty' | 'date';
type ViewMode = 'board' | 'table';

interface FlowRow {
  key: string;
  stage: StageKey;
  stageLabel: string;
  entityType: 'item' | 'po' | 'production' | 'sheet';
  entityId: string;
  sku: string;
  name: string;
  refCode: string;
  secondary: string;
  totalQty: number;
  doneQty: number;
  leftQty: number;
  unit: string;
  progressPct: number | null;
  statusLabel: string;
  statusTone: 'nominal' | 'blue' | 'amber' | 'red' | 'teal' | 'muted';
  isAlert: boolean;
  isOverdue: boolean;
  isDone: boolean;
  isActive: boolean;
  dateStr: string;
  sortQty: number;
  variantType?: ItemVariantType;
  partnerSkus?: string[];
  sellerSkuCode?: string;
  groupItems?: Array<{
    id: string;
    label: string;
    qty: number;
    sent?: number;
    left?: number;
    sub?: string;
  }>;
  dispatchMeta?: {
    totalText?: string;
    taxText?: string;
    eWayBillNo?: string;
    packages?: string;
    supplierName?: string;
    poDate?: string;
  };
}

const STAGE_META: Record<
  StageKey,
  {
    title: string;
    subtitle: string;
    accentText: string;
    topBorder: string;
    leftBorder: string;
    bgTint: string;
  }
> = {
  raw: {
    title: 'Raw Stock',
    subtitle: 'Materials & inputs',
    accentText: 'text-slate-700',
    topBorder: 'border-t-slate-500',
    leftBorder: 'border-l-slate-500',
    bgTint: 'bg-slate-50',
  },
  production: {
    title: 'Production',
    subtitle: 'Active & finished runs',
    accentText: 'text-[#1D4ED8]',
    topBorder: 'border-t-[#1D4ED8]',
    leftBorder: 'border-l-[#1D4ED8]',
    bgTint: 'bg-blue-50/40',
  },
  inventory: {
    title: 'Inventory',
    subtitle: 'PO & factory warehouse',
    accentText: 'text-amber-700',
    topBorder: 'border-t-amber-600',
    leftBorder: 'border-l-amber-600',
    bgTint: 'bg-amber-50/40',
  },
  pos: {
    title: 'PO Dispatch',
    subtitle: 'Gone vs left by order',
    accentText: 'text-emerald-700',
    topBorder: 'border-t-emerald-600',
    leftBorder: 'border-l-emerald-600',
    bgTint: 'bg-emerald-50/40',
  },
  sheets: {
    title: 'PO Size Sheets',
    subtitle: 'Party PO required vs sent',
    accentText: 'text-[#1D4ED8]',
    topBorder: 'border-t-[#1D4ED8]',
    leftBorder: 'border-l-[#1D4ED8]',
    bgTint: 'bg-blue-50/40',
  },
  dispatches: {
    title: 'Dispatches',
    subtitle: 'Standalone bills & invoices',
    accentText: 'text-indigo-700',
    topBorder: 'border-t-indigo-600',
    leftBorder: 'border-l-indigo-600',
    bgTint: 'bg-indigo-50/40',
  },
  online: {
    title: 'Online Items',
    subtitle: 'Separate store stock',
    accentText: 'text-teal-700',
    topBorder: 'border-t-teal-600',
    leftBorder: 'border-l-teal-600',
    bgTint: 'bg-teal-50/50',
  },
};

const TONE_TEXT: Record<FlowRow['statusTone'], string> = {
  nominal: 'text-emerald-700',
  blue: 'text-[#1D4ED8]',
  amber: 'text-amber-700',
  red: 'text-red-700',
  teal: 'text-teal-700',
  muted: 'text-slate-500',
};

const TONE_BAR: Record<FlowRow['statusTone'], string> = {
  nominal: 'bg-emerald-600',
  blue: 'bg-[#1D4ED8]',
  amber: 'bg-amber-500',
  red: 'bg-red-600',
  teal: 'bg-teal-600',
  muted: 'bg-slate-400',
};

export const FlowOverview: React.FC<Props> = ({
  snapshot,
  productionSheets = [],
  selectedDate,
  onSelectDate,
  selectedEntity,
  onSelectEntity,
  onOpenProductionSheet,
  onNavigate,
  onOpenModal,
  onLoadSample,
  loadingSample,
  hasAnyData,
  readOnly = false,
}) => {
  const [search, setSearch] = useState('');
  const [stageFilter, setStageFilter] = useState<'all' | StageKey>('all');
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sortBy, setSortBy] = useState<SortKey>('sku');
  const [viewMode, setViewMode] = useState<ViewMode>('board');

  const itemSellerCodeMap = useMemo(() => {
    const map = new Map<string, string>();
    snapshot.items.forEach((it) => {
      if (it.sellerSkuCode) map.set(it.id, it.sellerSkuCode);
    });
    return map;
  }, [snapshot.items]);

  // Normalize all entities into unified sellerSkuCode-first rows
  const allRows = useMemo<FlowRow[]>(() => {
    const rows: FlowRow[] = [];

    for (const it of snapshot.items) {
      const partners = getLinkedPartners(it, snapshot.items);
      const partnerSkus = partners.map((p) => p.sku);
      if (it.category === ItemCategory.RAW_MATERIAL) {
        const avail = it.onHandQty - it.reservedQty;
        const isShort = avail < 0;
        const isLow = avail <= it.reorderLevel;
        rows.push({
          key: `item:${it.id}`,
          stage: 'raw',
          stageLabel: 'Raw Stock',
          entityType: 'item',
          entityId: it.id,
          sku: it.sku,
          name: it.name,
          refCode: CATEGORY_LABELS[it.category],
          secondary: it.location,
          totalQty: it.onHandQty,
          doneQty: it.reservedQty,
          leftQty: avail,
          unit: it.unit,
          progressPct: it.reorderLevel > 0 ? Math.min(100, Math.round((avail / (it.reorderLevel * 2)) * 100)) : null,
          statusLabel: isShort ? 'Shortage' : isLow ? 'Low Stock' : 'Nominal',
          statusTone: isShort ? 'red' : isLow ? 'amber' : 'nominal',
          isAlert: isLow || isShort,
          isOverdue: false,
          isDone: false,
          isActive: !isLow && !isShort,
          dateStr: '',
          sortQty: it.onHandQty,
          variantType: it.variantType,
          partnerSkus,
          sellerSkuCode: it.sellerSkuCode,
        });
      } else if (it.category === ItemCategory.ONLINE_ITEM) {
        const isLow = it.onHandQty <= it.reorderLevel;
        rows.push({
          key: `item:${it.id}`,
          stage: 'online',
          stageLabel: 'Online Items',
          entityType: 'item',
          entityId: it.id,
          sku: it.sku,
          name: it.name,
          refCode: partners.length > 0 ? `Shared (${partners.length + 1})` : 'Separate Store',
          secondary: it.location,
          totalQty: it.onHandQty,
          doneQty: 0,
          leftQty: it.onHandQty,
          unit: it.unit,
          progressPct: it.reorderLevel > 0 ? Math.min(100, Math.round((it.onHandQty / (it.reorderLevel * 2)) * 100)) : null,
          statusLabel: isLow ? 'Low Stock' : 'Nominal',
          statusTone: isLow ? 'amber' : 'teal',
          isAlert: isLow,
          isOverdue: false,
          isDone: false,
          isActive: !isLow,
          dateStr: '',
          sortQty: it.onHandQty,
          variantType: it.variantType,
          partnerSkus,
          sellerSkuCode: it.sellerSkuCode,
        });
      } else {
        const avail = it.onHandQty - it.reservedQty;
        const isShort = avail < 0;
        const isLow = avail <= it.reorderLevel;
        rows.push({
          key: `item:${it.id}`,
          stage: 'inventory',
          stageLabel: 'Inventory',
          entityType: 'item',
          entityId: it.id,
          sku: it.sku,
          name: it.name,
          refCode: CATEGORY_LABELS[it.category],
          secondary: it.location,
          totalQty: it.onHandQty,
          doneQty: it.reservedQty,
          leftQty: avail,
          unit: it.unit,
          progressPct: it.onHandQty > 0 ? Math.min(100, Math.round((Math.max(0, avail) / it.onHandQty) * 100)) : 0,
          statusLabel: isShort ? 'Shortage' : isLow ? 'Low Stock' : 'Nominal',
          statusTone: isShort ? 'red' : isLow ? 'amber' : 'nominal',
          isAlert: isLow || isShort,
          isOverdue: false,
          isDone: false,
          isActive: !isLow && !isShort,
          dateStr: '',
          sortQty: it.onHandQty,
          variantType: it.variantType,
          partnerSkus,
          sellerSkuCode: it.sellerSkuCode,
        });
      }
    }

    for (const r of snapshot.productionRuns) {
      const pct = r.targetQty > 0 ? Math.min(100, Math.round((r.producedQty / r.targetQty) * 100)) : 0;
      const isDone = r.status === ProductionStatus.COMPLETED;
      const isHold = r.status === ProductionStatus.ON_HOLD;
      const isOverdue = !isDone && !!snapshot.asOfDate && r.targetDate < snapshot.asOfDate;
      rows.push({
        key: `production:${r.id}`,
        stage: 'production',
        stageLabel: 'Production',
        entityType: 'production',
        entityId: r.id,
        sku: r.sku,
        sellerSkuCode: itemSellerCodeMap.get(r.itemId),
        name: r.itemName,
        refCode: r.batchCode,
        secondary: r.lineName,
        totalQty: r.targetQty,
        doneQty: r.producedQty,
        leftQty: Math.max(0, r.targetQty - r.producedQty),
        unit: r.unit,
        progressPct: pct,
        statusLabel: isOverdue ? 'Overdue' : PRODUCTION_STATUS_LABELS[r.status],
        statusTone: isDone ? 'nominal' : isHold || isOverdue ? 'red' : 'blue',
        isAlert: isHold || isOverdue,
        isOverdue,
        isDone,
        isActive: !isDone && !isHold,
        dateStr: r.targetDate,
        sortQty: r.producedQty,
      });
    }

    for (const po of snapshot.purchaseOrders) {
      const pct = po.orderedQty > 0 ? Math.min(100, Math.round((po.dispatchedQty / po.orderedQty) * 100)) : 0;
      const isDone = po.status === POStatus.FULFILLED;
      const isCancelled = po.status === POStatus.CANCELLED;
      const isOverdue = !isDone && !isCancelled && po.remainingQty > 0 && !!snapshot.asOfDate && po.dueDate < snapshot.asOfDate;
      rows.push({
        key: `po:${po.id}`,
        stage: 'pos',
        stageLabel: 'PO Dispatch',
        entityType: 'po',
        entityId: po.id,
        sku: po.sku,
        sellerSkuCode: itemSellerCodeMap.get(po.itemId),
        name: po.itemName,
        refCode: po.poNumber,
        secondary: po.partyName,
        totalQty: po.orderedQty,
        doneQty: po.dispatchedQty,
        leftQty: po.remainingQty,
        unit: po.unit,
        progressPct: pct,
        statusLabel: isOverdue ? 'Overdue' : PO_STATUS_LABELS[po.status],
        statusTone: isDone ? 'nominal' : isCancelled ? 'muted' : isOverdue ? 'red' : po.status === POStatus.PARTIAL ? 'amber' : 'blue',
        isAlert: isOverdue,
        isOverdue,
        isDone,
        isActive: !isDone && !isCancelled,
        dateStr: po.dueDate,
        sortQty: po.remainingQty,
      });
    }

    // Group sheets by Party + PO so each party and separate PO stays one clear card
    const regularGroups = new Map<string, ProductionSheet[]>();
    const dispatchGroups = new Map<string, ProductionSheet[]>();

    for (const s of productionSheets) {
      const key = dispatchGroupKey(s.poNumber, s.partyName);
      const bucket = isDispatchOnlySheet(s) ? dispatchGroups : regularGroups;
      const existing = bucket.get(key) || [];
      existing.push(s);
      bucket.set(key, existing);
    }

    // Add grouped regular PO sheets (Party -> separate PO with every color listed inside)
    for (const [groupKey, group] of regularGroups) {
      const first = group[0];
      const partyLabel = (first.partyName || '').trim() || 'Unassigned Party';
      const poRaw = first.poNumber.trim();
      const poDisplay = /^(\d|po[\s#-])/i.test(poRaw)
        ? `PO ${poRaw.replace(/^po[\s#-]+/i, '')}`
        : poRaw || 'No PO';
      const required = Math.round(group.reduce((sum, s) => sum + s.requiredTotal, 0) * 1000) / 1000;
      const dispatched = Math.round(group.reduce((sum, s) => sum + s.dispatchedTotal, 0) * 1000) / 1000;
      const pending = Math.round(group.reduce((sum, s) => sum + s.pendingBalance, 0) * 1000) / 1000;
      const extra = Math.round(group.reduce((sum, s) => sum + (s.extraTotal || 0), 0) * 1000) / 1000;
      const totalEntries = group.reduce((sum, s) => sum + s.entryCount, 0);
      const pct = required > 0 ? Math.min(100, Math.round((dispatched / required) * 100)) : null;
      const isDone = group.every(
        (s) => s.status === 'completed' || (s.requiredTotal > 0 && s.pendingBalance <= 0),
      );
      const hasExtra = extra > 0;
      const firstArticle = (first.articleName || '').trim();
      const sku =
        group.length === 1
          ? firstArticle
            ? `${firstArticle} · ${first.color}`
            : first.color
          : `${group.length} items`;
      const groupItems = group.map((s) => {
        const art = (s.articleName || '').trim();
        return {
          id: s.id,
          label: art ? `${art} · ${s.color}` : s.color,
          qty: s.requiredTotal,
          sent: s.dispatchedTotal,
          left: s.pendingBalance,
          sub: `${s.entryCount} ${s.entryCount === 1 ? 'bill' : 'bills'}`,
        };
      });
      rows.push({
        key: `sheetgroup:${groupKey}`,
        stage: 'sheets',
        stageLabel: 'PO Size Sheets',
        entityType: 'sheet',
        entityId: first.id,
        sku,
        name: partyLabel,
        refCode: poDisplay,
        secondary: `${group.length} ${group.length === 1 ? 'color' : 'colors'} · ${totalEntries} ${totalEntries === 1 ? 'bill' : 'bills'}`,
        totalQty: required,
        doneQty: dispatched,
        leftQty: pending,
        unit: 'PRS',
        progressPct: pct,
        statusLabel: hasExtra
          ? `Extra -${formatNum(extra)}`
          : isDone
            ? 'Completed'
            : 'Active',
        statusTone: hasExtra ? 'red' : isDone ? 'nominal' : 'blue',
        isAlert: hasExtra,
        isOverdue: false,
        isDone,
        isActive: !isDone,
        dateStr: '',
        sortQty: dispatched,
        groupItems,
      });
    }

    // Add grouped dispatch-only sheets
    for (const [groupKey, group] of dispatchGroups) {
      const first = group[0];
      const totalDispatched = Math.round(group.reduce((sum, s) => sum + s.dispatchedTotal, 0) * 100) / 100;
      const totalEntries = group.reduce((sum, s) => sum + s.entryCount, 0);
      const partyLabel = (first.partyName || '').trim() || 'Unassigned Party';
      const titleCode =
        group.length === 1
          ? (first.articleName || '').trim()
            ? `${(first.articleName || '').trim()} · ${first.color}`
            : first.color
          : Array.from(
              new Set(
                group.map((s) => (s.articleName || '').trim() || s.color).filter(Boolean),
              ),
            ).join(' · ');
      const groupItems = group.map((s) => {
        const art = (s.articleName || '').trim();
        return {
          id: s.id,
          label: art ? `${art} · ${s.color}` : s.color,
          qty: s.dispatchedTotal,
        };
      });
      const dispatchMeta: NonNullable<FlowRow['dispatchMeta']> = {};
      for (const s of group) {
        const m = parseDispatchMeta(s.notes || '');
        if (!dispatchMeta.totalText && m.totalText) dispatchMeta.totalText = m.totalText;
        if (!dispatchMeta.taxText && m.taxText) dispatchMeta.taxText = m.taxText;
        if (!dispatchMeta.eWayBillNo && m.eWayBillNo) dispatchMeta.eWayBillNo = m.eWayBillNo;
        if (!dispatchMeta.packages && m.packages) dispatchMeta.packages = m.packages;
        if (!dispatchMeta.supplierName && m.supplierName) dispatchMeta.supplierName = m.supplierName;
        if (!dispatchMeta.poDate && m.poDate) dispatchMeta.poDate = m.poDate;
      }
      const secondaryLabel =
        group.length > 1
          ? `${group.length} items`
          : `${totalEntries} ${totalEntries === 1 ? 'bill' : 'bills'}`;
      rows.push({
        key: `group:${groupKey}`,
        stage: 'dispatches',
        stageLabel: 'Dispatches',
        entityType: 'sheet',
        entityId: first.id,
        sku: titleCode,
        name: partyLabel,
        refCode: /^(\d|po[\s#-])/i.test(first.poNumber.trim())
          ? `PO ${first.poNumber.trim().replace(/^po[\s#-]+/i, '')}`
          : first.poNumber.trim(),
        secondary: secondaryLabel,
        totalQty: totalDispatched,
        doneQty: totalDispatched,
        leftQty: 0,
        unit: 'PRS',
        progressPct: null,
        statusLabel: 'Dispatched',
        statusTone: 'blue',
        isAlert: false,
        isOverdue: false,
        isDone: true,
        isActive: false,
        dateStr: '',
        sortQty: totalDispatched,
        groupItems,
        dispatchMeta,
      });
    }

    return rows;
  }, [snapshot, productionSheets, itemSellerCodeMap]);

  const { poSheetTotals, dispatchTotals } = useMemo(() => {
    const po = { count: 0, required: 0, sent: 0, pending: 0, extra: 0, bills: 0 };
    const disp = { count: 0, sent: 0, bills: 0 };
    for (const s of productionSheets) {
      if (isDispatchOnlySheet(s)) {
        disp.count += 1;
        disp.sent += s.dispatchedTotal;
        disp.bills += s.entryCount;
      } else {
        po.count += 1;
        po.required += s.requiredTotal;
        po.sent += s.dispatchedTotal;
        po.pending += s.pendingBalance;
        po.extra += s.extraTotal;
        po.bills += s.entryCount;
      }
    }
    return {
      poSheetTotals: {
        ...po,
        required: Math.round(po.required * 1000) / 1000,
        sent: Math.round(po.sent * 1000) / 1000,
        pending: Math.round(po.pending * 1000) / 1000,
        extra: Math.round(po.extra * 1000) / 1000,
      },
      dispatchTotals: {
        ...disp,
        sent: Math.round(disp.sent * 1000) / 1000,
      },
    };
  }, [productionSheets]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    const list = allRows.filter((row) => {
      if (stageFilter !== 'all' && row.stage !== stageFilter) return false;
      if (statusFilter === 'alert' && !row.isAlert) return false;
      if (statusFilter === 'active' && !row.isActive) return false;
      if (statusFilter === 'done' && !row.isDone) return false;
      if (statusFilter === 'overdue' && !row.isOverdue) return false;
      if (!q) return true;
      const variantLabel = row.variantType ? VARIANT_LABELS[row.variantType].toLowerCase() : '';
      const partnerMatch = row.partnerSkus?.some((s) => s.toLowerCase().includes(q)) ?? false;
      const sharedMatch = (row.partnerSkus?.length ?? 0) > 0 && ('shared'.includes(q) || 'synced'.includes(q));
      return (
        row.sku.toLowerCase().includes(q) ||
        (row.sellerSkuCode || '').toLowerCase().includes(q) ||
        row.name.toLowerCase().includes(q) ||
        row.refCode.toLowerCase().includes(q) ||
        row.secondary.toLowerCase().includes(q) ||
        row.stageLabel.toLowerCase().includes(q) ||
        (variantLabel !== '' && variantLabel.includes(q)) ||
        partnerMatch ||
        sharedMatch
      );
    });

    return list.sort((a, b) => {
      const keyA = a.sellerSkuCode || a.sku;
      const keyB = b.sellerSkuCode || b.sku;
      if (sortBy === 'alert') {
        if (a.isAlert !== b.isAlert) return a.isAlert ? -1 : 1;
        return keyA.localeCompare(keyB);
      }
      if (sortBy === 'qty') return b.sortQty - a.sortQty;
      if (sortBy === 'date') {
        if (!a.dateStr && !b.dateStr) return keyA.localeCompare(keyB);
        if (!a.dateStr) return 1;
        if (!b.dateStr) return -1;
        return a.dateStr.localeCompare(b.dateStr);
      }
      return keyA.localeCompare(keyB) || a.refCode.localeCompare(b.refCode);
    });
  }, [allRows, search, stageFilter, statusFilter, sortBy]);

  const countsByStage = useMemo(() => {
    const counts: Record<StageKey, number> = {
      raw: 0,
      production: 0,
      inventory: 0,
      pos: 0,
      sheets: 0,
      dispatches: 0,
      online: 0,
    };
    allRows.forEach((r) => {
      counts[r.stage] += 1;
    });
    return counts;
  }, [allRows]);

  const visibleStages: StageKey[] =
    stageFilter === 'all'
      ? ['dispatches', 'sheets', 'pos', 'production', 'inventory', 'raw', 'online']
      : [stageFilter];

  const hasActiveFilters =
    search.trim() !== '' ||
    stageFilter !== 'all' ||
    statusFilter !== 'all' ||
    sortBy !== 'sku' ||
    !snapshot.isLive;

  const resetFilters = () => {
    setSearch('');
    setStageFilter('all');
    setStatusFilter('all');
    setSortBy('sku');
    onSelectDate(null);
  };

  const headlineEvent =
    snapshot.eventsOnDate[snapshot.eventsOnDate.length - 1] ||
    snapshot.eventsUpToDate[snapshot.eventsUpToDate.length - 1];
  const headlineSku = headlineEvent?.itemId
    ? itemSellerCodeMap.get(headlineEvent.itemId) ||
      snapshot.items.find((i) => i.id === headlineEvent.itemId)?.sku
    : undefined;

  return (
    <div className="p-4 sm:p-5 lg:p-6 max-w-[1440px] w-full min-w-0 mx-auto space-y-5">
      {/* Page Header */}
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Operations Flow
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Track every SKU across raw stock, production, warehouse inventory, PO dispatches, and separate online items.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {!readOnly && onOpenModal && hasAnyData && (
            <>
              <button
                type="button"
                onClick={() => onOpenModal({ type: 'quick_update' })}
                className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold bg-emerald-50 border border-emerald-200 text-emerald-800 rounded-md hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
              >
                <span className="font-mono font-bold">±</span>
                Quick Update
              </button>
              <button
                type="button"
                onClick={() => onOpenModal({ type: 'log_dispatch' })}
                className="px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                Log Dispatch
              </button>
              <button
                type="button"
                onClick={() => onOpenModal({ type: 'new_po' })}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                New PO
              </button>
            </>
          )}
        </div>
      </div>

      {/* KPI Summary Strip */}
      {(() => {
        const usePoSheetsPrimary = snapshot.purchaseOrders.length === 0 && poSheetTotals.count > 0;
        const orderedVal = usePoSheetsPrimary ? poSheetTotals.required : snapshot.totals.totalOrdered;
        const leftVal = usePoSheetsPrimary ? poSheetTotals.pending : snapshot.totals.totalLeft;
        const goneVal = usePoSheetsPrimary ? poSheetTotals.sent : snapshot.totals.totalGone;
        return (
          <div className="grid grid-cols-2 sm:grid-cols-3 xl:grid-cols-5 gap-px bg-slate-200 border border-slate-200 rounded-lg overflow-hidden">
            <div className="bg-white px-4 py-3 min-w-0">
              <div className="text-[11px] text-slate-500 truncate">
                {usePoSheetsPrimary ? 'PO Required (Sheets)' : 'PO Ordered'}
              </div>
              <div className="font-mono text-lg font-bold text-slate-900 tabular-nums mt-0.5 truncate">
                {formatNum(orderedVal)}
              </div>
              {poSheetTotals.count > 0 && !usePoSheetsPrimary && (
                <div className="text-[10px] text-[#1D4ED8] truncate">
                  +{formatNum(poSheetTotals.required)} in PO sheets
                </div>
              )}
              {usePoSheetsPrimary && (
                <div className="text-[10px] text-[#1D4ED8] truncate">
                  {poSheetTotals.count} PO {poSheetTotals.count === 1 ? 'sheet' : 'sheets'}
                </div>
              )}
            </div>
            <div className="bg-white px-4 py-3 min-w-0">
              <div className="text-[11px] text-slate-500 truncate">
                PO Dispatched
              </div>
              <div className="font-mono text-lg font-bold text-emerald-700 tabular-nums mt-0.5 truncate">
                {formatNum(goneVal)}
              </div>
              {poSheetTotals.extra > 0 && (
                <div className="text-[10px] text-rose-700 truncate">
                  Extra: -{formatNum(poSheetTotals.extra)}
                </div>
              )}
            </div>
            <div className="bg-white px-4 py-3 min-w-0">
              <div className="text-[11px] text-slate-500 truncate">
                PO Balance Left
              </div>
              <div className="font-mono text-lg font-bold text-[#1D4ED8] tabular-nums mt-0.5 truncate">
                {formatNum(leftVal)}
              </div>
              {usePoSheetsPrimary && (
                <div className="text-[10px] text-slate-500 truncate">
                  {poSheetTotals.bills} PO bills
                </div>
              )}
            </div>
            <div className="bg-white px-4 py-3 min-w-0">
              <div className="text-[11px] text-indigo-700 font-medium truncate">
                Dispatches (Separate)
              </div>
              <div className="font-mono text-lg font-bold text-indigo-700 tabular-nums mt-0.5 truncate">
                {formatNum(dispatchTotals.sent)}
              </div>
              <div className="text-[10px] text-slate-500 truncate">
                {dispatchTotals.bills} {dispatchTotals.bills === 1 ? 'bill item' : 'bill items'}
              </div>
            </div>
            <div className="bg-white px-4 py-3 min-w-0 col-span-2 sm:col-span-1">
              <div className="text-[11px] text-teal-700 font-medium truncate">Online Stock (Separate)</div>
              <div className="font-mono text-lg font-bold text-teal-700 tabular-nums mt-0.5 truncate">
                {formatNum(snapshot.totals.totalOnlineQty)}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Empty State */}
      {!hasAnyData ? (
        <div className="bg-white border border-slate-200 rounded-xl p-10 text-center space-y-4">
          <h2 className="font-display text-lg font-semibold text-slate-900">
            {readOnly ? 'No records in this shared view' : 'Your operations board is ready'}
          </h2>
          <p className="text-sm text-slate-600 max-w-md mx-auto leading-relaxed">
            {readOnly
              ? 'The owner has not synced any operations records to this view-only link yet.'
              : 'Add your first SKU, upload an Excel/CSV sheet, or load sample operations to start tracking quantities gone and left by SKU.'}
          </p>
          {!readOnly && onLoadSample && onOpenModal && (
            <div className="flex flex-wrap items-center justify-center gap-3 pt-1">
              <button
                type="button"
                onClick={onLoadSample}
                disabled={loadingSample}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-60 cursor-pointer whitespace-nowrap"
              >
                <Layers className="w-3.5 h-3.5" />
                {loadingSample ? 'Loading sample...' : 'Load Sample Operations'}
              </button>
              <button
                type="button"
                onClick={() => onOpenModal({ type: 'new_item' })}
                className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3.5 h-3.5" />
                Add First SKU
              </button>
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('upload')}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  Upload Excel / Scan Bill
                </button>
              )}
            </div>
          )}
        </div>
      ) : (
        <>
          {/* Latest Activity Line */}
          {headlineEvent && (
            <button
              type="button"
              onClick={() =>
                onSelectEntity({
                  type: headlineEvent.entityType === 'dispatch' ? 'po' : headlineEvent.entityType,
                  id: headlineEvent.entityId,
                })
              }
              className="w-full bg-white border border-slate-200 hover:border-[#1D4ED8] rounded-lg px-4 py-2.5 flex items-center justify-between gap-4 text-left transition-colors cursor-pointer"
            >
              <div className="flex items-center gap-2.5 min-w-0 text-xs">
                <span className="text-[11px] text-slate-500 whitespace-nowrap shrink-0">Latest</span>
                {headlineSku && (
                  <span className="font-mono font-bold text-slate-900 whitespace-nowrap shrink-0">
                    {headlineSku}
                  </span>
                )}
                <span aria-hidden="true" className="text-slate-300">·</span>
                <span className="font-mono text-slate-500 whitespace-nowrap shrink-0">
                  {headlineEvent.eventDate}
                </span>
                <span aria-hidden="true" className="text-slate-300 hidden sm:inline">·</span>
                <span className="text-slate-700 truncate hidden sm:inline">{headlineEvent.what}</span>
              </div>
              <ChevronRight className="w-4 h-4 text-slate-400 shrink-0" />
            </button>
          )}

          {/* Filter & Control Toolbar */}
          <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-3 min-w-0">
            <div className="flex flex-wrap items-center gap-2">
              {/* SKU Search */}
              <div className="relative w-full sm:flex-1 min-w-0 sm:min-w-[200px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Filter by sellerSkuCode, PO#, batch, customer, or location..."
                  className="w-full min-w-0 pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
                />
              </div>

              {/* Status Filter */}
              <select
                value={statusFilter}
                onChange={(e) => setStatusFilter(e.target.value as StatusFilter)}
                aria-label="Filter by status"
                className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-800 cursor-pointer max-w-full min-w-0"
              >
                <option value="all">All Statuses</option>
                <option value="alert">Low Stock / Alerts</option>
                <option value="overdue">Overdue Only</option>
                <option value="active">Active / Open / Partial</option>
                <option value="done">Fulfilled / Completed</option>
              </select>

              {/* As-Of Date Filter */}
              {snapshot.dates.length > 0 && (
                <select
                  value={selectedDate || ''}
                  onChange={(e) => onSelectDate(e.target.value || null)}
                  aria-label="Filter as of date"
                  className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-800 cursor-pointer max-w-full min-w-0"
                >
                  <option value="">As of Live ({snapshot.dates[snapshot.dates.length - 1]})</option>
                  {[...snapshot.dates].reverse().map((d) => (
                    <option key={d} value={d}>
                      As of {d}
                    </option>
                  ))}
                </select>
              )}

              {/* Sort */}
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SortKey)}
                aria-label="Sort items"
                className="px-2.5 py-1.5 text-xs font-medium bg-white border border-slate-200 rounded-md text-slate-800 cursor-pointer max-w-full min-w-0"
              >
                <option value="sku">Sort: sellerSkuCode (A–Z)</option>
                <option value="alert">Sort: Alerts First</option>
                <option value="qty">Sort: Quantity</option>
                <option value="date">Sort: Date</option>
              </select>

              {/* Board / Table Switch */}
              <div className="flex items-center gap-0.5 bg-slate-100 p-0.5 rounded-md shrink-0">
                <button
                  type="button"
                  onClick={() => setViewMode('board')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    viewMode === 'board' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  Board
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    viewMode === 'table' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  <List className="w-3.5 h-3.5" />
                  Table
                </button>
              </div>
            </div>

            {/* Stage Filter Tabs */}
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
              <div className="flex flex-wrap items-center gap-1 bg-slate-100 p-0.5 rounded-md max-w-full">
                <button
                  type="button"
                  onClick={() => setStageFilter('all')}
                  className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap shrink-0 ${
                    stageFilter === 'all' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  All <span className="font-mono text-slate-400 ml-0.5 tabular-nums">{allRows.length}</span>
                </button>
                {(['dispatches', 'sheets', 'pos', 'production', 'inventory', 'raw', 'online'] as StageKey[]).map((key) => (
                  <button
                    key={key}
                    type="button"
                    onClick={() => setStageFilter(key)}
                    className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap shrink-0 ${
                      stageFilter === key
                        ? key === 'online'
                          ? 'bg-white text-teal-800 shadow-sm'
                          : key === 'dispatches'
                            ? 'bg-white text-indigo-800 shadow-sm'
                            : 'bg-white text-slate-900 shadow-sm'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    {STAGE_META[key].title}{' '}
                    <span className="font-mono text-slate-400 ml-0.5 tabular-nums">{countsByStage[key]}</span>
                  </button>
                ))}
              </div>

              <div className="flex items-center gap-3 text-xs text-slate-500 shrink-0">
                <span className="font-mono tabular-nums">
                  {filteredRows.length} {filteredRows.length === 1 ? 'record' : 'records'}
                </span>
                {hasActiveFilters && (
                  <button
                    type="button"
                    onClick={resetFilters}
                    className="inline-flex items-center gap-1 font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap"
                  >
                    <RotateCcw className="w-3 h-3" />
                    Reset
                  </button>
                )}
              </div>
            </div>
          </div>

          {/* Empty Filter Match */}
          {filteredRows.length === 0 ? (
            <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-2">
              <p className="text-sm font-medium text-slate-900">No SKU records match your filters</p>
              <button
                type="button"
                onClick={resetFilters}
                className="text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
              >
                Clear all filters
              </button>
            </div>
          ) : viewMode === 'board' ? (
            /* Full-Width Stacked Stage Sections with Spacious SKU Cards */
            <div className="space-y-4 min-w-0">
              {visibleStages.map((stage) => {
                const meta = STAGE_META[stage];
                const items = filteredRows.filter((r) => r.stage === stage);

                if (visibleStages.length > 1 && items.length === 0) {
                  return (
                    <section
                      key={stage}
                      className={`bg-white border border-slate-200 border-l-2 ${meta.leftBorder} rounded-lg px-4 py-2.5 flex flex-wrap items-center justify-between gap-2`}
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <h2 className={`text-xs font-bold ${meta.accentText}`}>{meta.title}</h2>
                        <span aria-hidden="true" className="text-slate-300">·</span>
                        <span className="text-xs text-slate-500 truncate">{meta.subtitle}</span>
                      </div>
                      <span className="text-xs text-slate-400">No matching SKUs</span>
                    </section>
                  );
                }

                return (
                  <section
                    key={stage}
                    className={`bg-white border border-slate-200 border-t-2 ${meta.topBorder} rounded-lg overflow-hidden min-w-0`}
                  >
                    <div className={`px-4 py-2.5 border-b border-slate-100 ${meta.bgTint} flex flex-wrap items-center justify-between gap-2`}>
                      <div className="flex items-baseline gap-2 min-w-0">
                        <h2 className={`text-sm font-bold ${meta.accentText}`}>{meta.title}</h2>
                        <span className="text-xs text-slate-500 truncate">{meta.subtitle}</span>
                      </div>
                      <span className="font-mono text-xs font-semibold text-slate-500 tabular-nums shrink-0">
                        {items.length}{' '}
                        {stage === 'dispatches'
                          ? items.length === 1
                            ? 'bill'
                            : 'bills'
                          : stage === 'sheets'
                            ? items.length === 1
                              ? 'PO'
                              : 'POs'
                            : items.length === 1
                              ? 'SKU'
                              : 'SKUs'}
                      </span>
                    </div>

                    <div className="p-3 sm:p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3">
                      {items.map((row) => (
                        <FlowCard
                          key={row.key}
                          row={row}
                          selected={
                            row.entityType !== 'sheet' &&
                            !!selectedEntity &&
                            selectedEntity.type === row.entityType &&
                            selectedEntity.id === row.entityId
                          }
                          onSelect={() => {
                            if (row.entityType === 'sheet') {
                              onOpenProductionSheet?.(row.entityId);
                            } else {
                              onSelectEntity({ type: row.entityType, id: row.entityId });
                            }
                          }}
                          onSelectItem={(id) => onOpenProductionSheet?.(id)}
                        />
                      ))}
                    </div>
                  </section>
                );
              })}
            </div>
          ) : (
            /* Flat Unified SKU-First Table View */
            <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-600">
                    <tr>
                      <th className="px-4 py-2.5">sellerSkuCode</th>
                      <th className="px-4 py-2.5">Stage</th>
                      <th className="px-4 py-2.5">Item / Party</th>
                      <th className="px-4 py-2.5">Reference</th>
                      <th className="px-4 py-2.5 text-right">Total / On Hand</th>
                      <th className="px-4 py-2.5 text-right">Gone / Reserved</th>
                      <th className="px-4 py-2.5 text-right">Left / Free</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5">Date</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredRows.map((row) => (
                      <tr
                        key={row.key}
                        onClick={() => {
                          if (row.entityType === 'sheet') {
                            onOpenProductionSheet?.(row.entityId);
                          } else {
                            onSelectEntity({ type: row.entityType, id: row.entityId });
                          }
                        }}
                        className="hover:bg-slate-50 transition-colors cursor-pointer"
                      >
                        <td className="px-4 py-2.5 font-mono text-xs font-bold text-slate-900 whitespace-nowrap">
                          <div>{row.sellerSkuCode || row.sku}</div>
                          {row.sellerSkuCode && row.sellerSkuCode !== row.sku && (
                            <div className="text-[10px] font-medium text-slate-500 mt-0.5">
                              {row.sku}
                            </div>
                          )}
                        </td>
                        <td className={`px-4 py-2.5 text-xs font-medium whitespace-nowrap ${STAGE_META[row.stage].accentText}`}>
                          {row.stageLabel}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-800">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span>{row.name}</span>
                            {row.variantType && (
                              <span className={`text-[10px] font-semibold ${row.variantType === ItemVariantType.ROADSTER ? 'text-indigo-700' : 'text-amber-700'}`}>
                                · {VARIANT_LABELS[row.variantType]}
                              </span>
                            )}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {row.secondary}
                            {row.partnerSkus && row.partnerSkus.length > 0 && (
                              <span className="font-mono text-slate-400"> · ↔ {row.partnerSkus.join(', ')}</span>
                            )}
                          </div>
                          {row.stage === 'sheets' && row.groupItems && row.groupItems.length > 0 && (
                            <div className="text-[10px] text-slate-500 mt-0.5 truncate">
                              {row.groupItems.map((it) => it.label).join(' · ')}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-600 whitespace-nowrap">
                          {row.refCode}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-slate-900 whitespace-nowrap">
                          {formatNum(row.totalQty)} <span className="text-slate-400">{row.unit}</span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs tabular-nums text-emerald-700 whitespace-nowrap">
                          {row.stage === 'online' ? '—' : formatNum(row.doneQty)}
                        </td>
                        <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold tabular-nums text-slate-900 whitespace-nowrap">
                          {row.stage === 'dispatches' ? '—' : formatNum(row.leftQty)}
                        </td>
                        <td className={`px-4 py-2.5 text-xs font-medium whitespace-nowrap ${TONE_TEXT[row.statusTone]}`}>
                          {row.statusLabel}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-500 whitespace-nowrap">
                          {row.dateStr || '—'}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
};

interface CardProps {
  row: FlowRow;
  selected: boolean;
  onSelect: () => void;
  onSelectItem?: (id: string) => void;
}

const FlowCard: React.FC<CardProps> = ({ row, selected, onSelect, onSelectItem }) => {
  const openOnKey = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.target !== e.currentTarget) return;
    if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      onSelect();
    }
  };
  return (
    <div
      role="button"
      tabIndex={0}
      onClick={onSelect}
      onKeyDown={openOnKey}
      className={`w-full min-w-0 overflow-hidden text-left p-3.5 rounded-md border transition-colors cursor-pointer space-y-2.5 ${
        selected
          ? 'bg-blue-50/60 border-[#1D4ED8]'
          : 'bg-white border-slate-200 hover:border-slate-300 hover:bg-slate-50/60'
      }`}
    >
      {row.stage === 'sheets' ? (
        <>
          {/* Party + PO Group Header */}
          <div className="flex items-start justify-between gap-2 min-w-0">
            <div className="min-w-0 flex-1">
              <div className="font-display text-sm font-bold text-slate-900 truncate">{row.name}</div>
              <div className="text-[11px] text-slate-500 truncate mt-0.5">{row.secondary}</div>
            </div>
            <span className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${TONE_TEXT[row.statusTone]}`}>
              {row.statusLabel}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center px-2 py-0.5 rounded bg-[#FEF08A] border border-amber-300 font-mono text-[11px] font-bold text-slate-900">
              {row.refCode}
            </span>
            {row.progressPct !== null && (
              <div className="flex-1 min-w-[60px] h-1.5 bg-slate-100 rounded overflow-hidden">
                <div
                  className={`h-full ${TONE_BAR[row.statusTone]}`}
                  style={{ width: `${Math.max(4, Math.min(100, row.progressPct))}%` }}
                />
              </div>
            )}
          </div>

          {/* Individual Colors / Items inside this PO — click one to open its full sheet */}
          {row.groupItems && row.groupItems.length > 0 && (
            <div className="border-t border-slate-100 pt-2 space-y-1.5">
              {row.groupItems.map((item) => (
                <button
                  key={item.id}
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    if (onSelectItem) onSelectItem(item.id);
                    else onSelect();
                  }}
                  className="w-full text-left rounded-md px-2 py-1.5 border border-slate-100 bg-slate-50/60 hover:border-blue-200 hover:bg-blue-50/50 transition-colors cursor-pointer"
                >
                  <div className="flex items-center justify-between gap-2 min-w-0">
                    <span className="text-[11px] font-semibold text-slate-800 truncate">{item.label}</span>
                    {item.sub && (
                      <span className="text-[10px] text-slate-400 shrink-0 font-mono">{item.sub}</span>
                    )}
                  </div>
                  <div className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] font-mono tabular-nums text-slate-500 mt-0.5">
                    <span>Req <strong className="text-slate-800">{formatNum(item.qty)}</strong></span>
                    <span>Sent <strong className="text-emerald-700">{formatNum(item.sent ?? 0)}</strong></span>
                    <span>Bal <strong className="text-[#1D4ED8]">{formatNum(item.left ?? 0)}</strong></span>
                  </div>
                </button>
              ))}
            </div>
          )}

          {/* Group Totals */}
          <div className="grid grid-cols-3 gap-2 pt-1 border-t border-slate-100 text-[11px]">
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Total Req</div>
              <div className="font-mono font-semibold text-slate-800 tabular-nums truncate">{formatNum(row.totalQty)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Total Sent</div>
              <div className="font-mono font-semibold text-emerald-700 tabular-nums truncate">{formatNum(row.doneQty)}</div>
            </div>
            <div className="text-right min-w-0">
              <div className="text-[10px] text-slate-400">Total Bal</div>
              <div className="font-mono font-bold text-[#1D4ED8] tabular-nums truncate">{formatNum(row.leftQty)}</div>
            </div>
          </div>
          <div className="text-[10px] font-medium text-[#1D4ED8]">
            Click a color to open its full size sheet →
          </div>
        </>
      ) : (
        <>
      {/* Primary Identifier: sellerSkuCode */}
      <div className="flex items-start justify-between gap-2 min-w-0">
        <div className="min-w-0 flex-1">
          <div className="font-mono text-xs font-bold text-slate-900 truncate">
            {row.sellerSkuCode || row.sku}
          </div>
          {row.sellerSkuCode && row.sellerSkuCode !== row.sku && (
            <div className="font-mono text-[10px] font-medium text-slate-500 truncate">
              {row.sku}
            </div>
          )}
          <div className="text-[11px] text-slate-600 truncate mt-0.5">{row.name}</div>
          {(row.variantType || (row.partnerSkus && row.partnerSkus.length > 0)) && (
            <div className="text-[10px] font-medium truncate mt-0.5 flex items-center gap-1 min-w-0">
              {row.variantType && (
                <span className={row.variantType === ItemVariantType.ROADSTER ? 'text-indigo-700' : 'text-amber-700'}>
                  {VARIANT_LABELS[row.variantType]}
                </span>
              )}
              {row.variantType && row.partnerSkus && row.partnerSkus.length > 0 && (
                <span className="text-slate-300">·</span>
              )}
              {row.partnerSkus && row.partnerSkus.length > 0 && (
                <span className="font-mono text-slate-500 truncate">↔ {row.partnerSkus[0]}</span>
              )}
            </div>
          )}
        </div>
        <span className={`text-[11px] font-medium whitespace-nowrap shrink-0 ${TONE_TEXT[row.statusTone]}`}>
          {row.statusLabel}
        </span>
      </div>

      {/* Simple Progress Bar */}
      {row.progressPct !== null && (
        <div className="h-1.5 w-full bg-slate-100 rounded overflow-hidden">
          <div
            className={`h-full ${TONE_BAR[row.statusTone]}`}
            style={{ width: `${Math.max(4, Math.min(100, row.progressPct))}%` }}
          />
        </div>
      )}

      {/* Key Numbers */}
      <div className="grid grid-cols-3 gap-2 pt-0.5 text-[11px]">
        {row.stage === 'online' ? (
          <>
            <div className="col-span-2 min-w-0">
              <div className="text-[10px] text-slate-400">On Hand</div>
              <div className="font-mono font-semibold text-teal-800 tabular-nums truncate">
                {formatNum(row.totalQty)} {row.unit}
              </div>
            </div>
            <div className="text-right min-w-0">
              <div className="text-[10px] text-slate-400">Type</div>
              <div className="text-teal-700 font-medium truncate">Online</div>
            </div>
          </>
        ) : row.stage === 'dispatches' ? (
          <>
            <div className={row.dispatchMeta?.totalText ? 'min-w-0' : 'col-span-2 min-w-0'}>
              <div className="text-[10px] text-slate-400">Dispatched Qty</div>
              <div className="font-mono font-bold text-indigo-700 tabular-nums truncate">
                {formatNum(row.doneQty)} {row.unit}
              </div>
            </div>
            {row.dispatchMeta?.totalText && (
              <div className="min-w-0">
                <div className="text-[10px] text-slate-400">Total</div>
                <div className="font-mono font-bold text-slate-900 tabular-nums truncate">
                  {row.dispatchMeta.totalText}
                </div>
              </div>
            )}
            <div className="text-right min-w-0">
              <div className="text-[10px] text-slate-400">
                {row.dispatchMeta?.taxText ? 'GST' : 'Type'}
              </div>
              <div className="font-mono text-indigo-700 font-medium tabular-nums truncate">
                {row.dispatchMeta?.taxText || 'Bill'}
              </div>
            </div>
            {(row.dispatchMeta?.eWayBillNo ||
              row.dispatchMeta?.packages ||
              row.dispatchMeta?.supplierName ||
              row.dispatchMeta?.poDate) && (
              <div className="col-span-3 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[10px] text-slate-500 pt-1 border-t border-slate-100">
                {row.dispatchMeta.eWayBillNo && (
                  <span className="font-mono">
                    e-Way: <strong className="text-slate-700">{row.dispatchMeta.eWayBillNo}</strong>
                  </span>
                )}
                {row.dispatchMeta.packages && (
                  <span className="text-slate-700 font-medium">{row.dispatchMeta.packages}</span>
                )}
                {row.dispatchMeta.poDate && (
                  <span className="font-mono">PO: {row.dispatchMeta.poDate}</span>
                )}
                {row.dispatchMeta.supplierName && (
                  <span className="truncate">{row.dispatchMeta.supplierName}</span>
                )}
              </div>
            )}
            {row.groupItems && row.groupItems.length > 1 && (
              <div className="col-span-3 pt-1.5 mt-0.5 border-t border-slate-100 space-y-0.5">
                {row.groupItems.map((item) => (
                  <div
                    key={item.id}
                    className="flex items-center justify-between gap-2 text-[10px] text-slate-600"
                  >
                    <span className="truncate">{item.label}</span>
                    <span className="font-mono font-medium text-slate-800 tabular-nums shrink-0">
                      {formatNum(item.qty)}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </>
        ) : row.stage === 'pos' ? (
          <>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Ordered</div>
              <div className="font-mono font-semibold text-slate-800 tabular-nums truncate">{formatNum(row.totalQty)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Gone</div>
              <div className="font-mono font-semibold text-emerald-700 tabular-nums truncate">{formatNum(row.doneQty)}</div>
            </div>
            <div className="text-right min-w-0">
              <div className="text-[10px] text-slate-400">Left</div>
              <div className="font-mono font-bold text-[#1D4ED8] tabular-nums truncate">{formatNum(row.leftQty)}</div>
            </div>
          </>
        ) : row.stage === 'production' ? (
          <>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Target</div>
              <div className="font-mono font-semibold text-slate-800 tabular-nums truncate">{formatNum(row.totalQty)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Done</div>
              <div className="font-mono font-semibold text-[#1D4ED8] tabular-nums truncate">{formatNum(row.doneQty)}</div>
            </div>
            <div className="text-right min-w-0">
              <div className="text-[10px] text-slate-400">Left</div>
              <div className="font-mono font-semibold text-slate-700 tabular-nums truncate">{formatNum(row.leftQty)}</div>
            </div>
          </>
        ) : (
          <>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">Stock</div>
              <div className="font-mono font-semibold text-slate-800 tabular-nums truncate">{formatNum(row.totalQty)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-[10px] text-slate-400">PO Res.</div>
              <div className="font-mono font-semibold text-amber-700 tabular-nums truncate">{formatNum(row.doneQty)}</div>
            </div>
            <div className="text-right min-w-0">
              <div className="text-[10px] text-slate-400">Free</div>
              <div className={`font-mono font-bold tabular-nums truncate ${row.leftQty < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                {formatNum(row.leftQty)}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Secondary Reference Line */}
      <div className="flex items-center justify-between gap-2 text-[10px] text-slate-500 border-t border-slate-100 pt-1.5 min-w-0">
        <span className="font-mono truncate">{row.refCode}</span>
        <span className="truncate shrink-0 max-w-[50%]">{row.dateStr || row.secondary}</span>
      </div>
        </>
      )}
    </div>
  );
};
