import React, { useState } from 'react';
import { Download, FileSpreadsheet, FileText } from 'lucide-react';
import { formatNum, type WorkspaceData } from '../types/ledger';
import {
  exportExcelWorkbook,
  exportPdfReport,
  type ExportScope,
} from '../lib/exportEngine';

interface Props {
  data: WorkspaceData;
  onToast: (msg: string) => void;
}

const SCOPES: { id: ExportScope; title: string; desc: string }[] = [
  {
    id: 'full',
    title: 'Full Operations Workbook',
    desc: 'Summary KPIs, Purchase Orders, Dated Dispatches, Inventory, Production Runs, and the What · Why · How Timeline.',
  },
  {
    id: 'timeline',
    title: 'What · Why · How Timeline',
    desc: 'Full chronological event trace explaining every movement, reason, and execution path.',
  },
  {
    id: 'pos',
    title: 'Purchase Orders (Gone vs. Left)',
    desc: 'Ordered quantity, cumulative dispatched quantity, remaining balance, due dates, and statuses.',
  },
  {
    id: 'dispatches',
    title: 'Dated Dispatch History',
    desc: 'Every shipment entry by date with PO number, warehouse location, waybill reference, and reason.',
  },
  {
    id: 'inventory',
    title: 'PO & Factory Inventory',
    desc: 'Raw materials, WIP, and finished goods linked to production and purchase orders.',
  },
  {
    id: 'online',
    title: 'Online Items Inventory',
    desc: 'Separate online storefront SKUs (website, marketplaces) tracked independently of POs.',
  },
  {
    id: 'production',
    title: 'Production Runs',
    desc: 'Batch targets, good output, scrap counts, stock-in postings, and target dates.',
  },
  {
    id: 'single_po',
    title: 'Single PO Statement',
    desc: 'Focused buyer-ready statement for one selected PO number with its date-by-date dispatch history.',
  },
];

export const ExportCenter: React.FC<Props> = ({ data, onToast }) => {
  const [scope, setScope] = useState<ExportScope>('full');
  const [dateFrom, setDateFrom] = useState('');
  const [dateTo, setDateTo] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [poId, setPoId] = useState(data.purchaseOrders[0]?.id || '');

  const runExport = (kind: 'xlsx' | 'pdf') => {
    const opts = { scope, dateFrom, dateTo, statusFilter, poId };
    const name = kind === 'xlsx' ? exportExcelWorkbook(data, opts) : exportPdfReport(data, opts);
    onToast(`Downloaded ${name}`);
  };

  const totalOrdered = data.purchaseOrders.reduce((s, p) => s + p.orderedQty, 0);
  const totalGone = data.purchaseOrders.reduce((s, p) => s + p.dispatchedQty, 0);
  const totalLeft = data.purchaseOrders.reduce((s, p) => s + p.remainingQty, 0);

  return (
    <div className="p-6 max-w-[1160px] mx-auto space-y-6">
      <div>
        <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
          Export Center
        </h1>
        <p className="text-sm text-slate-600 mt-1">
          Generate clean Excel workbooks (`.xlsx`) and print-ready PDF reports (`.pdf`) directly from your live ledger.
        </p>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        {/* Left: Scope Selector */}
        <div className="lg:col-span-7 bg-white border border-slate-200 rounded-lg divide-y divide-slate-100">
          {SCOPES.map((s) => {
            const active = scope === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => setScope(s.id)}
                className={`w-full text-left px-5 py-3.5 transition-colors cursor-pointer flex items-start gap-3 ${
                  active ? 'bg-blue-50/70' : 'hover:bg-slate-50'
                }`}
              >
                <span
                  className={`mt-1 w-3.5 h-3.5 rounded-full border shrink-0 flex items-center justify-center ${
                    active ? 'border-[#1D4ED8]' : 'border-slate-300'
                  }`}
                >
                  {active && <span className="w-2 h-2 rounded-full bg-[#1D4ED8]" />}
                </span>
                <div>
                  <div className={`text-sm font-semibold ${active ? 'text-[#1D4ED8]' : 'text-slate-900'}`}>
                    {s.title}
                  </div>
                  <div className="text-xs text-slate-500 mt-0.5 leading-relaxed">{s.desc}</div>
                </div>
              </button>
            );
          })}
        </div>

        {/* Right: Filters & Download Actions */}
        <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg p-5 space-y-5">
          <div className="space-y-4">
            <h2 className="font-display text-sm font-semibold text-slate-900">Report Filters</h2>

            {scope === 'single_po' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Select Purchase Order</label>
                <select
                  value={poId}
                  onChange={(e) => setPoId(e.target.value)}
                  className="w-full px-3 py-2 text-sm bg-white border border-slate-300 rounded-md"
                >
                  {data.purchaseOrders.length === 0 && <option value="">No POs created yet</option>}
                  {data.purchaseOrders.map((p) => (
                    <option key={p.id} value={p.id}>
                      {p.poNumber} · {p.partyName} ({formatNum(p.dispatchedQty)}/{formatNum(p.orderedQty)})
                    </option>
                  ))}
                </select>
              </div>
            )}

            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">From Date</label>
                <input
                  type="date"
                  value={dateFrom}
                  onChange={(e) => setDateFrom(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">To Date</label>
                <input
                  type="date"
                  value={dateTo}
                  onChange={(e) => setDateTo(e.target.value)}
                  className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-md"
                />
              </div>
            </div>

            {(scope === 'pos' || scope === 'production') && (
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Status Filter</label>
                <select
                  value={statusFilter}
                  onChange={(e) => setStatusFilter(e.target.value)}
                  className="w-full px-3 py-2 text-xs bg-white border border-slate-300 rounded-md"
                >
                  <option value="all">All Statuses</option>
                  {scope === 'pos' ? (
                    <>
                      <option value="open">Open</option>
                      <option value="partial">Partial</option>
                      <option value="fulfilled">Fulfilled</option>
                    </>
                  ) : (
                    <>
                      <option value="in_progress">In Progress</option>
                      <option value="completed">Completed</option>
                    </>
                  )}
                </select>
              </div>
            )}
          </div>

          <div className="border-t border-slate-100 pt-4 space-y-2 text-xs">
            <div className="flex justify-between text-slate-600">
              <span>Live records available</span>
              <span className="font-mono text-slate-900 tabular-nums">
                {data.purchaseOrders.length} POs · {data.items.length} SKUs · {data.timelineEvents.length} events
              </span>
            </div>
            <div className="flex justify-between text-slate-600">
              <span>Current PO Totals</span>
              <span className="font-mono text-slate-900 tabular-nums">
                {formatNum(totalOrdered)} ord / {formatNum(totalGone)} gone / {formatNum(totalLeft)} left
              </span>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2">
            <button
              type="button"
              onClick={() => runExport('xlsx')}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Download Excel
            </button>
            <button
              type="button"
              onClick={() => runExport('pdf')}
              className="inline-flex items-center justify-center gap-2 px-4 py-2.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] transition-colors cursor-pointer whitespace-nowrap"
            >
              <FileText className="w-4 h-4" />
              Download PDF
            </button>
          </div>

          <div className="pt-2 flex items-center gap-2 text-[11px] text-slate-500">
            <Download className="w-3.5 h-3.5 shrink-0" />
            <span>Both formats generate instantly in your browser with typed numbers and pagination.</span>
          </div>
        </div>
      </div>
    </div>
  );
};
