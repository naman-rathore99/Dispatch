import React, { useEffect, useMemo, useState } from 'react';
import {
  ChevronDown,
  ChevronRight,
  FileText,
  ScanLine,
  Search,
  Trash2,
} from 'lucide-react';
import {
  formatNum,
  parseDispatchMeta,
  roundQty,
  type ProductionSheet,
  type ProductionSheetEntry,
} from '../types/ledger';
import {
  deleteProductionSheet,
  fetchEntriesForSheets,
} from '../lib/productionSheetService';
import { formatDisplayDate } from '../lib/productionMatrixExcel';

interface Props {
  uid: string;
  dispatchSheets: ProductionSheet[];
  onOpenScanner?: () => void;
  onToast: (msg: string) => void;
  readOnly?: boolean;
  initialSheetId?: string | null;
}

interface BillLineRow {
  sheet: ProductionSheet;
  entry: ProductionSheetEntry;
  meta: ReturnType<typeof parseDispatchMeta>;
  sheetMeta: ReturnType<typeof parseDispatchMeta>;
  computedAmount: number;
}

function parseNumericCurrency(text: string): number {
  const m = text.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
  return m ? Number(m[1]) : 0;
}

interface GroupedDispatchBill {
  billKey: string;
  billNo: string;
  dispatchDate: string;
  partyName: string;
  supplierName: string;
  poNumber: string;
  poDate: string;
  eWayBillNo: string;
  packages: string;
  totalText: string;
  taxText: string;
  computedSubtotal: number;
  totalQty: number;
  lines: BillLineRow[];
}

export const DispatchInvoicesPanel: React.FC<Props> = ({
  uid,
  dispatchSheets,
  onOpenScanner,
  onToast,
  readOnly = false,
  initialSheetId = null,
}) => {
  const [entriesBySheet, setEntriesBySheet] = useState<Record<string, ProductionSheetEntry[]>>({});
  const [loading, setLoading] = useState(false);
  const [search, setSearch] = useState('');
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [deletingBillKey, setDeletingBillKey] = useState<string | null>(null);

  const sheetIdsKey = useMemo(
    () => dispatchSheets.map((s) => `${s.id}:${s.entryCount}`).sort().join('|'),
    [dispatchSheets],
  );

  useEffect(() => {
    if (!uid || dispatchSheets.length === 0) {
      setEntriesBySheet({});
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    fetchEntriesForSheets(
      uid,
      dispatchSheets.map((s) => s.id),
    )
      .then((res) => {
        if (!active) return;
        setEntriesBySheet(res);
      })
      .catch((err) => {
        if (!active) return;
        onToast(err instanceof Error ? err.message : 'Unable to load dispatch bills.');
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => {
      active = false;
    };
  }, [uid, sheetIdsKey]);

  const bills = useMemo<GroupedDispatchBill[]>(() => {
    const map = new Map<string, GroupedDispatchBill>();
    for (const sheet of dispatchSheets) {
      const sheetMeta = parseDispatchMeta(sheet.notes || '');
      const entries = entriesBySheet[sheet.id] || [];
      if (entries.length === 0 && sheet.dispatchedTotal > 0) {
        // Fallback summary before subcollection resolves
        continue;
      }
      for (const entry of entries) {
        const meta = parseDispatchMeta(entry.notes || '');
        const party = (sheet.partyName || '').trim() || 'Unassigned Party';
        const billKey = `${entry.billNo.trim().toUpperCase()}::${party.toUpperCase()}`;
        let bill = map.get(billKey);
        if (!bill) {
          bill = {
            billKey,
            billNo: entry.billNo,
            dispatchDate: entry.dispatchDate,
            partyName: party,
            supplierName: meta.supplierName || sheetMeta.supplierName,
            poNumber: sheet.poNumber || '',
            poDate: meta.poDate || sheetMeta.poDate,
            eWayBillNo: meta.eWayBillNo || sheetMeta.eWayBillNo,
            packages: meta.packages || sheetMeta.packages,
            totalText: sheetMeta.totalText || meta.totalText,
            taxText: sheetMeta.taxText || meta.taxText,
            computedSubtotal: 0,
            totalQty: 0,
            lines: [],
          };
          map.set(billKey, bill);
        } else {
          if (!bill.supplierName) bill.supplierName = meta.supplierName || sheetMeta.supplierName;
          if (!bill.eWayBillNo) bill.eWayBillNo = meta.eWayBillNo || sheetMeta.eWayBillNo;
          if (!bill.packages) bill.packages = meta.packages || sheetMeta.packages;
          if (!bill.totalText) bill.totalText = sheetMeta.totalText || meta.totalText;
          if (!bill.taxText) bill.taxText = sheetMeta.taxText || meta.taxText;
          if (!bill.poDate) bill.poDate = meta.poDate || sheetMeta.poDate;
        }
        const rawAmt = meta.amountText ? parseNumericCurrency(meta.amountText) : 0;
        const rateNum = meta.rateText ? parseNumericCurrency(meta.rateText) : 0;
        const computedAmount =
          rawAmt > 0 ? rawAmt : rateNum > 0 ? roundQty(rateNum * entry.rowTotal) : 0;
        bill.computedSubtotal = roundQty(bill.computedSubtotal + computedAmount);
        bill.totalQty = roundQty(bill.totalQty + entry.rowTotal);
        bill.lines.push({ sheet, entry, meta, sheetMeta, computedAmount });
      }
    }
    return Array.from(map.values()).sort((a, b) =>
      b.dispatchDate.localeCompare(a.dispatchDate) || b.billNo.localeCompare(a.billNo),
    );
  }, [dispatchSheets, entriesBySheet]);

  const filteredBills = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return bills;
    return bills.filter((b) => {
      if (
        b.billNo.toLowerCase().includes(q) ||
        b.partyName.toLowerCase().includes(q) ||
        b.supplierName.toLowerCase().includes(q) ||
        b.poNumber.toLowerCase().includes(q) ||
        b.eWayBillNo.toLowerCase().includes(q)
      ) {
        return true;
      }
      return b.lines.some(
        (l) =>
          (l.sheet.articleName || '').toLowerCase().includes(q) ||
          l.sheet.color.toLowerCase().includes(q),
      );
    });
  }, [bills, search]);

  const totalPairs = useMemo(
    () => roundQty(filteredBills.reduce((sum, b) => sum + b.totalQty, 0)),
    [filteredBills],
  );

  const handleDeleteBill = async (bill: GroupedDispatchBill) => {
    if (deletingBillKey) return;
    setDeletingBillKey(bill.billKey);
    try {
      const sheetIds = Array.from(new Set(bill.lines.map((l) => l.sheet.id)));
      for (const id of sheetIds) {
        await deleteProductionSheet(id);
      }
      onToast(`Removed Dispatch Bill #${bill.billNo}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not delete dispatch bill.');
    } finally {
      setDeletingBillKey(null);
    }
  };

  return (
    <div className="space-y-4">
      {/* Toolbar */}
      <div className="bg-white border border-slate-200 rounded-lg p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="relative flex-1 min-w-[200px]">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search bill no., party, supplier, PO #, e-Way bill, design..."
            className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
          />
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <div className="text-xs font-mono text-slate-600 tabular-nums whitespace-nowrap">
            <strong className="text-slate-900">{filteredBills.length}</strong>{' '}
            {filteredBills.length === 1 ? 'bill' : 'bills'} ·{' '}
            <strong className="text-indigo-700">{formatNum(totalPairs)}</strong> dispatched
          </div>
          {!readOnly && onOpenScanner && (
            <button
              type="button"
              onClick={onOpenScanner}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
            >
              <ScanLine className="w-3.5 h-3.5" />
              Scan Dispatch Bill
            </button>
          )}
        </div>
      </div>

      {loading && bills.length === 0 ? (
        <div className="bg-white border border-slate-200 rounded-lg p-10 text-center text-sm text-slate-500">
          Loading dispatch bills...
        </div>
      ) : filteredBills.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-lg p-12 text-center space-y-3">
          <FileText className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-900">
            No standalone dispatch bills yet
          </div>
          <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
            Scan an invoice or challan photo/PDF using <strong>Scan Dispatch Bill</strong>. Standalone dispatches stay cleanly separated from your PO Size Sheets.
          </p>
          {!readOnly && onOpenScanner && (
            <button
              type="button"
              onClick={onOpenScanner}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer"
            >
              <ScanLine className="w-3.5 h-3.5" />
              Scan Dispatch Bill
            </button>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          {filteredBills.map((bill) => {
            const isCollapsed = Boolean(collapsed[bill.billKey]);

            return (
              <div
                key={bill.billKey}
                className="bg-white border border-slate-300 rounded-lg overflow-hidden"
              >
                {/* Dispatch Bill Header */}
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsed((prev) => ({
                        ...prev,
                        [bill.billKey]: !isCollapsed,
                      }))
                    }
                    className="flex items-start gap-2.5 text-left min-w-0 flex-1 cursor-pointer"
                  >
                    {isCollapsed ? (
                      <ChevronRight className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-500 mt-0.5 shrink-0" />
                    )}
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900">
                          {bill.billNo}
                        </span>
                        <span className="text-xs font-semibold text-slate-700">
                          {bill.partyName}
                        </span>
                        {bill.poNumber && bill.poNumber !== bill.billNo && (
                          <span className="font-mono text-[10px] font-bold bg-[#FEF08A] text-slate-900 px-1.5 py-0.5 rounded">
                            {bill.poNumber}
                          </span>
                        )}
                        <span className="font-mono text-[11px] text-slate-500">
                          {formatDisplayDate(bill.dispatchDate)}
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px] text-slate-600">
                        {bill.supplierName && <span>From: <strong>{bill.supplierName}</strong></span>}
                        {bill.eWayBillNo && (
                          <span className="font-mono">e-Way: <strong>{bill.eWayBillNo}</strong></span>
                        )}
                        {bill.packages && <span>{bill.packages}</span>}
                        {bill.poDate && (
                          <span className="font-mono">PO Date: {formatDisplayDate(bill.poDate)}</span>
                        )}
                      </div>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center gap-3 shrink-0">
                    <div className="text-right">
                      <div className="font-mono text-sm font-bold text-indigo-700 tabular-nums">
                        {formatNum(bill.totalQty)} PRS
                      </div>
                      {(bill.totalText || bill.taxText || bill.computedSubtotal > 0) && (
                        <div className="font-mono text-[11px] font-semibold text-slate-800">
                          {bill.totalText
                            ? `Total: ${bill.totalText}`
                            : `Subtotal: ₹${formatNum(bill.computedSubtotal)}`}
                          {bill.taxText ? ` · GST: ${bill.taxText}` : ''}
                        </div>
                      )}
                    </div>
                    {!readOnly && (
                      <button
                        type="button"
                        disabled={deletingBillKey === bill.billKey}
                        onClick={() => handleDeleteBill(bill)}
                        className="p-1.5 text-slate-400 hover:text-rose-700 rounded cursor-pointer disabled:opacity-40"
                        title={`Delete Dispatch Bill #${bill.billNo}`}
                        aria-label={`Delete Dispatch Bill ${bill.billNo}`}
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}
                  </div>
                </div>

                {/* Line Items Table */}
                {!isCollapsed && (
                  <div className="overflow-x-auto">
                    <table className="w-full text-xs text-left">
                      <thead className="bg-slate-50/70 border-b border-slate-200 text-[11px] font-medium text-slate-600">
                        <tr>
                          <th className="px-4 py-2">Article / Design</th>
                          <th className="px-3 py-2">Color</th>
                          <th className="px-3 py-2">Size Breakdown</th>
                          <th className="px-3 py-2 text-right">Qty</th>
                          <th className="px-3 py-2 text-right">Rate</th>
                          <th className="px-4 py-2 text-right">Amount</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {bill.lines.map(({ sheet, entry, meta, computedAmount }) => {
                          const sizePairs = sheet.sizes
                            .map((sz) => ({ sz, qty: entry.qtyBySize[sz] || 0 }))
                            .filter((x) => x.qty > 0);
                          return (
                            <tr key={`${sheet.id}:${entry.id}`} className="hover:bg-slate-50/60">
                              <td className="px-4 py-2.5">
                                <div className="font-semibold text-slate-900">
                                  {(sheet.articleName || '').trim() || meta.description || '—'}
                                </div>
                                {(meta.description || meta.hsnCode) && (
                                  <div className="text-[10px] text-slate-500">
                                    {[meta.description, meta.hsnCode ? `HSN ${meta.hsnCode}` : '']
                                      .filter(Boolean)
                                      .join(' · ')}
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2.5 font-medium text-slate-700 whitespace-nowrap">
                                {sheet.color}
                              </td>
                              <td className="px-3 py-2.5">
                                {sizePairs.length > 0 && !(sizePairs.length === 1 && (sizePairs[0].sz === 'Mix' || sizePairs[0].sz === 'Total')) ? (
                                  <div className="flex flex-wrap gap-1.5">
                                    {sizePairs.map(({ sz, qty }) => (
                                      <span
                                        key={sz}
                                        className="inline-flex items-center font-mono text-[11px] bg-slate-100 border border-slate-200 rounded px-1.5 py-0.5 tabular-nums"
                                      >
                                        <strong className="text-slate-600 mr-1">{sz}:</strong>
                                        <span className="text-slate-900 font-semibold">{formatNum(qty)}</span>
                                      </span>
                                    ))}
                                  </div>
                                ) : (
                                  <span className="text-slate-400 text-[11px]">No size split</span>
                                )}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                                {formatNum(entry.rowTotal)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-slate-600 whitespace-nowrap">
                                {meta.rateText || '—'}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono font-semibold text-slate-800 whitespace-nowrap">
                                {meta.amountText ||
                                  (computedAmount > 0 ? `₹${formatNum(computedAmount)}` : '—')}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                      <tfoot className="bg-slate-50 border-t border-slate-200 text-xs">
                        <tr>
                          <td colSpan={3} className="px-4 py-2 font-semibold text-slate-700">
                            {bill.lines.length} {bill.lines.length === 1 ? 'line item' : 'line items'}
                            {bill.taxText ? (
                              <span className="ml-2 font-mono font-normal text-slate-600">
                                · GST: <strong className="text-slate-900">{bill.taxText}</strong>
                              </span>
                            ) : null}
                          </td>
                          <td className="px-3 py-2 text-right font-mono font-bold text-indigo-700 tabular-nums whitespace-nowrap">
                            {formatNum(bill.totalQty)}
                          </td>
                          <td className="px-3 py-2 text-right text-[11px] text-slate-500 whitespace-nowrap">
                            {bill.totalText ? 'Total' : bill.computedSubtotal > 0 ? 'Subtotal' : ''}
                          </td>
                          <td className="px-4 py-2 text-right font-mono font-bold text-slate-900 tabular-nums whitespace-nowrap">
                            {bill.totalText ||
                              (bill.computedSubtotal > 0
                                ? `₹${formatNum(bill.computedSubtotal)}`
                                : '—')}
                          </td>
                        </tr>
                      </tfoot>
                    </table>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};
