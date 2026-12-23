import React, { useMemo, useState } from 'react';
import { ArrowUpRight, Box, ChevronLeft, ChevronRight, Download, FileSpreadsheet, Search } from 'lucide-react';
import {
  EVENT_TYPE_LABELS,
  TimelineEventType,
  formatNum,
  type SelectedEntity,
  type TimelineEvent,
  type WorkspaceData,
} from '../types/ledger';
import { exportExcelWorkbook, exportPdfReport } from '../lib/exportEngine';

interface Props {
  data: WorkspaceData;
  onSelectEntity: (entity: SelectedEntity) => void;
  onJumpTo3DDate: (date: string) => void;
  onToast: (msg: string) => void;
}

const EVENT_ACCENTS: Record<TimelineEventType, string> = {
  [TimelineEventType.PO_CREATED]: 'text-[#1D4ED8]',
  [TimelineEventType.DISPATCH]: 'text-emerald-700',
  [TimelineEventType.PRODUCTION_START]: 'text-slate-700',
  [TimelineEventType.PRODUCTION_OUTPUT]: 'text-[#1D4ED8]',
  [TimelineEventType.STOCK_ADJUST]: 'text-amber-700',
  [TimelineEventType.ITEM_CREATED]: 'text-slate-700',
};

const PAGE_SIZES = [10, 25, 50, 100];

export const TimelineView: React.FC<Props> = ({ data, onSelectEntity, onJumpTo3DDate, onToast }) => {
  const [search, setSearch] = useState('');
  const [typeFilter, setTypeFilter] = useState<'all' | TimelineEventType>('all');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [page, setPage] = useState(0);
  const [pageSize, setPageSize] = useState(25);

  const itemSkuMap = useMemo(() => {
    const map = new Map<string, string>();
    data.items.forEach((i) => map.set(i.id, i.sellerSkuCode || i.sku));
    return map;
  }, [data.items]);

  const getEventSku = (ev: TimelineEvent): string => {
    if (ev.itemId && itemSkuMap.has(ev.itemId)) return itemSkuMap.get(ev.itemId)!;
    const po = data.purchaseOrders.find((p) => p.id === ev.entityId || p.poNumber === ev.referenceCode);
    if (po) return po.sku;
    const run = data.productionRuns.find((r) => r.id === ev.entityId || r.batchCode === ev.referenceCode);
    if (run) return run.sku;
    return ev.referenceCode;
  };

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return data.timelineEvents.filter((e) => {
      if (typeFilter !== 'all' && e.eventType !== typeFilter) return false;
      if (dateFrom && e.eventDate < dateFrom) return false;
      if (dateTo && e.eventDate > dateTo) return false;
      if (!q) return true;
      const sku = getEventSku(e).toLowerCase();
      return (
        sku.includes(q) ||
        e.referenceCode.toLowerCase().includes(q) ||
        e.what.toLowerCase().includes(q) ||
        e.why.toLowerCase().includes(q) ||
        e.how.toLowerCase().includes(q) ||
        e.actorName.toLowerCase().includes(q)
      );
    });
  }, [data.timelineEvents, data.purchaseOrders, data.productionRuns, itemSkuMap, search, typeFilter, dateFrom, dateTo]);

  const groupedByDate = useMemo(() => {
    const map = new Map<string, TimelineEvent[]>();
    for (const ev of filtered) {
      const list = map.get(ev.eventDate) || [];
      list.push(ev);
      map.set(ev.eventDate, list);
    }
    return Array.from(map.entries()).sort((a, b) => b[0].localeCompare(a[0]));
  }, [filtered]);

  const totalPages = Math.max(1, Math.ceil(groupedByDate.length / pageSize));
  const startIdx = page * pageSize;
  const pagedGroups = groupedByDate.slice(startIdx, startIdx + pageSize);

  const handleExport = (kind: 'xlsx' | 'pdf') => {
    const opts = { scope: 'timeline' as const, dateFrom, dateTo };
    const name = kind === 'xlsx' ? exportExcelWorkbook(data, opts) : exportPdfReport(data, opts);
    onToast(`Downloaded ${name}`);
  };

  const resetPage = () => setPage(0);

  return (
    <div className="p-4 sm:p-6 max-w-[1280px] w-full min-w-0 mx-auto space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div className="min-w-0">
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            What · Why · How Timeline
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Every PO opening, dated dispatch, production output, and stock adjustment in chronological order.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button type="button" onClick={() => handleExport('xlsx')} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap">
            <FileSpreadsheet className="w-3.5 h-3.5 text-emerald-700" />
            Export Excel
          </button>
          <button type="button" onClick={() => handleExport('pdf')} className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap">
            <Download className="w-3.5 h-3.5 text-[#1D4ED8]" />
            Export PDF
          </button>
        </div>
      </div>

      {/* Filter Bar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center gap-2.5 min-w-0">
        <div className="relative w-full sm:flex-1 min-w-0 sm:min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input value={search} onChange={(e) => { setSearch(e.target.value); resetPage(); }} placeholder="Search sellerSkuCode, PO#, batch, reason, or waybill..." className="w-full min-w-0 pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]" />
        </div>
        <select value={typeFilter} onChange={(e) => { setTypeFilter(e.target.value as 'all' | TimelineEventType); resetPage(); }} className="px-3 py-1.5 text-xs bg-white border border-slate-200 rounded-md text-slate-800 max-w-full min-w-0">
          <option value="all">All Event Types</option>
          {Object.values(TimelineEventType).map((t) => (
            <option key={t} value={t}>{EVENT_TYPE_LABELS[t]}</option>
          ))}
        </select>
        <div className="flex flex-wrap items-center gap-2 max-w-full">
          <input type="date" value={dateFrom} onChange={(e) => { setDateFrom(e.target.value); resetPage(); }} className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-800 max-w-full" aria-label="Filter from date" />
          <span className="text-xs text-slate-400">to</span>
          <input type="date" value={dateTo} onChange={(e) => { setDateTo(e.target.value); resetPage(); }} className="px-2.5 py-1.5 text-xs font-mono bg-white border border-slate-200 rounded-md text-slate-800 max-w-full" aria-label="Filter to date" />
        </div>
      </div>

      {/* Results count + page size */}
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
        <span>{groupedByDate.length} date group{groupedByDate.length !== 1 ? 's' : ''} · {filtered.length} event{filtered.length !== 1 ? 's' : ''}</span>
        <select value={pageSize} onChange={(e) => { setPageSize(Number(e.target.value)); setPage(0); }} className="px-2 py-1 text-xs bg-white border border-slate-200 rounded text-slate-800 cursor-pointer">
          {PAGE_SIZES.map((s) => <option key={s} value={s}>{s} per page</option>)}
        </select>
      </div>

      {/* Grouped Date Spine */}
      {pagedGroups.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-12 text-center space-y-2">
          <p className="text-sm font-medium text-slate-900">No timeline events match your filters</p>
          <p className="text-xs text-slate-500">
            Post a dispatch, adjust stock, or load sample operations from Operations Flow to populate the timeline.
          </p>
        </div>
      ) : (
        <>
          <div className="space-y-8">
            {pagedGroups.map(([date, events]) => (
              <section key={date} className="space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 pb-2">
                  <div className="flex items-center gap-3">
                    <h2 className="font-mono text-sm font-semibold text-slate-900">{date}</h2>
                    <span className="text-xs text-slate-500">{events.length} {events.length === 1 ? 'event' : 'events'}</span>
                  </div>
                  <button type="button" onClick={() => onJumpTo3DDate(date)} className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer whitespace-nowrap">
                    <Box className="w-3.5 h-3.5" />
                    View this date in Flow
                  </button>
                </div>
                <div className="space-y-2.5">
                  {events.map((ev) => (
                    <article key={ev.id} className="bg-white border border-slate-200 rounded-lg p-4 hover:border-slate-300 transition-colors">
                      <div className="flex flex-wrap items-center justify-between gap-2 pb-3 border-b border-slate-100">
                        <div className="flex flex-wrap items-center gap-2 text-xs">
                          <span className="font-mono font-bold text-slate-900">{getEventSku(ev)}</span>
                          <span aria-hidden="true" className="text-slate-300">·</span>
                          <span className={`font-semibold ${EVENT_ACCENTS[ev.eventType]}`}>{EVENT_TYPE_LABELS[ev.eventType]}</span>
                          {ev.referenceCode !== getEventSku(ev) && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className="font-mono text-slate-600">{ev.referenceCode}</span>
                            </>
                          )}
                          {ev.qtyDelta !== 0 && (
                            <>
                              <span aria-hidden="true" className="text-slate-300">·</span>
                              <span className={`font-mono font-medium tabular-nums ${ev.qtyDelta > 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                                {ev.qtyDelta > 0 ? '+' : ''}{formatNum(ev.qtyDelta)} {ev.unit}
                              </span>
                            </>
                          )}
                        </div>
                        <button type="button" onClick={() => onSelectEntity({ type: ev.entityType === 'dispatch' ? 'po' : ev.entityType, id: ev.entityId })} className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-[#1D4ED8] cursor-pointer whitespace-nowrap">
                          Inspect <ArrowUpRight className="w-3.5 h-3.5" />
                        </button>
                      </div>
                      <div className="grid grid-cols-1 md:grid-cols-3 gap-4 pt-3 text-xs">
                        <div className="space-y-1"><div className="font-mono text-[10px] font-semibold tracking-wider text-slate-500">WHAT</div><p className="text-slate-900 leading-relaxed">{ev.what}</p></div>
                        <div className="space-y-1"><div className="font-mono text-[10px] font-semibold tracking-wider text-slate-500">WHY</div><p className="text-slate-700 leading-relaxed">{ev.why}</p></div>
                        <div className="space-y-1"><div className="font-mono text-[10px] font-semibold tracking-wider text-slate-500">HOW</div><p className="text-slate-700 leading-relaxed">{ev.how}</p></div>
                      </div>
                    </article>
                  ))}
                </div>
              </section>
            ))}
          </div>

          {/* Pagination controls */}
          {totalPages > 1 && (
            <nav className="flex flex-wrap items-center justify-center gap-2" aria-label="Timeline pagination">
              <button type="button" onClick={() => setPage((p) => Math.max(0, p - 1))} disabled={page === 0} className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer">
                <ChevronLeft className="w-3.5 h-3.5" /> Prev
              </button>
              <span className="px-2 text-xs text-slate-600" aria-live="polite">Page {page + 1} of {totalPages}</span>
              <button type="button" onClick={() => setPage((p) => Math.min(totalPages - 1, p + 1))} disabled={page === totalPages - 1} className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 disabled:opacity-50 disabled:cursor-not-allowed cursor-pointer">
                Next <ChevronRight className="w-3.5 h-3.5" />
              </button>
            </nav>
          )}
        </>
      )}
    </div>
  );
};