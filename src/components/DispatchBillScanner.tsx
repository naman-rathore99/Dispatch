import React, { useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  Camera,
  CheckCircle2,
  FileText,
  Loader2,
  Plus,
  RotateCcw,
  Save,
  ScanLine,
  Trash2,
} from 'lucide-react';
import {
  VALIDATION_BOUNDS,
  clampStr,
  formatNum,
  roundQty,
  todayIso,
  type NavView,
  type ProductionSheet,
} from '../types/ledger';
import {
  addSheetEntry,
  createProductionSheetWithEntries,
} from '../lib/productionSheetService';

interface ScannedSizeQty {
  size: string;
  qty: number;
}

interface ScannedLineItem {
  description: string;
  design: string;
  color: string;
  hsnCode: string;
  qty: number;
  unit: string;
  rate: number;
  amount: number;
  sizeBreakdown: ScannedSizeQty[];
}

interface ScannedInvoice {
  supplierName: string;
  partyName: string;
  invoiceNo: string;
  eWayBillNo: string;
  dispatchDate: string;
  poNumber: string;
  poDate: string;
  packages: string;
  dispatchedThrough: string;
  destination: string;
  taxableValue: number;
  taxAmount: number;
  grandTotal: number;
  lineItems: ScannedLineItem[];
}

interface ReviewLineItem extends ScannedLineItem {
  id: string;
  selected: boolean;
  /** 'new' creates a new PO Size Sheet, otherwise an existing ProductionSheet.id */
  targetSheetId: string;
  sizeDraft: Array<{ id: string; size: string; qty: string }>;
}

interface Props {
  productionSheets: ProductionSheet[];
  onNavigate: (view: NavView, matrixSheetId?: string) => void;
  onToast: (msg: string) => void;
}

function makeId(prefix: string): string {
  return `${prefix}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
}

function findMatchingSheet(
  sheets: ProductionSheet[],
  partyName: string,
  poNumber: string,
  design: string,
  color: string,
): ProductionSheet | undefined {
  const p = partyName.trim().toLowerCase();
  const po = poNumber.trim().toLowerCase();
  const d = design.trim().toLowerCase();
  const c = color.trim().toLowerCase();

  // Best match: Party + Design/Article + Color
  const exact = sheets.find(
    (s) =>
      (!p || (s.partyName || '').trim().toLowerCase() === p) &&
      d &&
      (s.articleName || '').trim().toLowerCase() === d &&
      c &&
      s.color.trim().toLowerCase() === c,
  );
  if (exact) return exact;

  // Fallback: PO # + Color
  if (po && c) {
    return sheets.find(
      (s) =>
        s.poNumber.trim().toLowerCase() === po &&
        s.color.trim().toLowerCase() === c,
    );
  }
  return undefined;
}

function fileToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected file.'));
    reader.readAsDataURL(file);
  });
}

function buildEntryNotes(
  invoice: ScannedInvoice,
  item: ReviewLineItem,
  effectiveQty: number,
): string {
  const parts: string[] = [];
  if (invoice.eWayBillNo) parts.push(`e-Way: ${invoice.eWayBillNo}`);
  if (invoice.packages) parts.push(invoice.packages);
  if (item.rate > 0) parts.push(`Rate ₹${formatNum(item.rate)}/${item.unit || 'PRS'}`);
  const effectiveAmount =
    item.amount > 0
      ? item.amount
      : item.rate > 0 && effectiveQty > 0
        ? roundQty(item.rate * effectiveQty)
        : 0;
  if (effectiveAmount > 0) parts.push(`Amt ₹${formatNum(effectiveAmount)}`);
  if (item.hsnCode) parts.push(`HSN ${item.hsnCode}`);
  if (invoice.poDate) parts.push(`PO Date: ${invoice.poDate}`);
  if (invoice.supplierName) parts.push(invoice.supplierName);
  if (item.description && item.design && !item.description.toLowerCase().includes(item.design.toLowerCase())) {
    parts.push(item.description);
  }
  return clampStr(parts.join(' · '), VALIDATION_BOUNDS.ENTRY_NOTES_MAX);
}

function buildSheetNotes(invoice: ScannedInvoice, computedSubtotal: number): string {
  const parts: string[] = [];
  if (invoice.invoiceNo) parts.push(`Bill ${invoice.invoiceNo}`);
  if (invoice.eWayBillNo) parts.push(`e-Way: ${invoice.eWayBillNo}`);
  if (invoice.packages) parts.push(invoice.packages);
  if (invoice.taxAmount > 0) parts.push(`GST ₹${formatNum(invoice.taxAmount)}`);
  const effectiveTotal =
    invoice.grandTotal > 0
      ? invoice.grandTotal
      : computedSubtotal > 0
        ? roundQty(computedSubtotal + Math.max(0, invoice.taxAmount || 0))
        : 0;
  if (effectiveTotal > 0) parts.push(`Total ₹${formatNum(effectiveTotal)}`);
  if (invoice.poDate) parts.push(`PO Date: ${invoice.poDate}`);
  if (invoice.supplierName) parts.push(invoice.supplierName);
  return clampStr(parts.join(' · '), VALIDATION_BOUNDS.NOTES_MAX);
}

export const DispatchBillScanner: React.FC<Props> = ({
  productionSheets,
  onNavigate,
  onToast,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [dragging, setDragging] = useState(false);
  const [fileName, setFileName] = useState<string>('');
  const [fileMime, setFileMime] = useState<string>('');
  const [previewUrl, setPreviewUrl] = useState<string>('');
  const [scanning, setScanning] = useState(false);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [savedSheetId, setSavedSheetId] = useState<string | undefined>(undefined);
  const [savedMsg, setSavedMsg] = useState<string | null>(null);

  const [invoice, setInvoice] = useState<ScannedInvoice | null>(null);
  const [items, setItems] = useState<ReviewLineItem[]>([]);

  const handleFile = async (file: File) => {
    setError(null);
    setSavedMsg(null);
    setSavedSheetId(undefined);

    const mime = file.type || (file.name.toLowerCase().endsWith('.pdf') ? 'application/pdf' : 'image/jpeg');
    const okMime = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp', 'image/heic', 'image/heif', 'application/pdf'].includes(
      mime.toLowerCase(),
    );
    if (!okMime) {
      setError('Upload a JPG, PNG, WebP, HEIC image or PDF invoice.');
      return;
    }
    if (file.size > 10 * 1024 * 1024) {
      setError('File is too large. Keep invoice photos/PDFs under 10 MB.');
      return;
    }

    try {
      const dataUrl = await fileToDataUrl(file);
      setFileName(file.name);
      setFileMime(mime);
      setPreviewUrl(dataUrl);
      setInvoice(null);
      setItems([]);
      setScanning(true);

      const resp = await fetch('/api/scan-dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          mimeType: mime,
          data: dataUrl,
        }),
      });
      const payload = (await resp.json().catch(() => ({}))) as {
        invoice?: ScannedInvoice;
        error?: string;
      };
      if (!resp.ok || !payload.invoice) {
        throw new Error(payload.error || 'Could not scan this dispatch bill.');
      }

      const inv = payload.invoice;
      if (!inv.dispatchDate) inv.dispatchDate = todayIso();
      setInvoice(inv);
      setItems(
        inv.lineItems.map((li) => {
          const match = findMatchingSheet(
            productionSheets,
            inv.partyName,
            inv.poNumber,
            li.design || li.description,
            li.color,
          );
          const sizeDraft =
            li.sizeBreakdown.length > 0
              ? li.sizeBreakdown.map((s) => ({
                  id: makeId('sz'),
                  size: s.size,
                  qty: String(s.qty || ''),
                }))
              : [];
          return {
            ...li,
            id: makeId('li'),
            selected: true,
            targetSheetId: match ? match.id : 'new',
            sizeDraft,
          };
        }),
      );
      onToast(`Detected ${inv.lineItems.length} line ${inv.lineItems.length === 1 ? 'item' : 'items'} — please review before saving.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to scan bill.');
    } finally {
      setScanning(false);
    }
  };

  const handleReset = () => {
    setFileName('');
    setFileMime('');
    setPreviewUrl('');
    setInvoice(null);
    setItems([]);
    setError(null);
    setSavedMsg(null);
    setSavedSheetId(undefined);
    if (inputRef.current) inputRef.current.value = '';
  };

  const updateItem = (id: string, patch: Partial<ReviewLineItem>) => {
    setItems((prev) => prev.map((it) => (it.id === id ? { ...it, ...patch } : it)));
  };

  const addEmptyItem = () => {
    setItems((prev) => [
      ...prev,
      {
        id: makeId('li'),
        selected: true,
        targetSheetId: 'new',
        description: '',
        design: '',
        color: '',
        hsnCode: '',
        qty: 0,
        unit: 'PRS',
        rate: 0,
        amount: 0,
        sizeBreakdown: [],
        sizeDraft: [],
      },
    ]);
  };

  const selectedCount = useMemo(() => items.filter((i) => i.selected).length, [items]);
  const totalSelectedQty = useMemo(
    () =>
      roundQty(
        items
          .filter((i) => i.selected)
          .reduce((sum, it) => {
            const szSum = it.sizeDraft.reduce((s, x) => s + (Number(x.qty) > 0 ? Number(x.qty) : 0), 0);
            return sum + (szSum > 0 ? szSum : it.qty > 0 ? it.qty : 0);
          }, 0),
      ),
    [items],
  );

  const handleSaveReviewed = async () => {
    if (!invoice) return;
    const chosen = items.filter((i) => i.selected);
    if (chosen.length === 0) {
      setError('Select at least one line item to save.');
      return;
    }
    const billNo = clampStr(invoice.invoiceNo || '', VALIDATION_BOUNDS.BILL_NO_MAX);
    if (!billNo) {
      setError('Enter the Invoice / Bill No. before saving.');
      return;
    }
    const dispatchDate = /^\d{4}-\d{2}-\d{2}$/.test(invoice.dispatchDate)
      ? invoice.dispatchDate
      : todayIso();

    setError(null);
    setSaving(true);
    try {
      const computedSubtotal = roundQty(
        chosen.reduce((sum, item) => {
          const validQty = item.sizeDraft
            .filter((s) => s.size.trim() && Number(s.qty) > 0)
            .reduce((acc, s) => acc + Number(s.qty), 0);
          const qty = validQty > 0 ? validQty : item.qty;
          const lineAmt = item.amount > 0 ? item.amount : item.rate > 0 ? qty * item.rate : 0;
          return sum + lineAmt;
        }, 0),
      );
      const sheetNotes = buildSheetNotes(invoice, computedSubtotal);
      let firstSheetId: string | undefined;
      let savedCount = 0;

      for (const item of chosen) {
        const qtyBySize: Record<string, number> = {};
        let sizeLabels: string[] = [];

        const validSizes = item.sizeDraft.filter((s) => s.size.trim() && Number(s.qty) > 0);
        if (validSizes.length > 0) {
          for (const s of validSizes) {
            const label = clampStr(s.size.trim(), VALIDATION_BOUNDS.SIZE_MAX);
            qtyBySize[label] = roundQty((qtyBySize[label] || 0) + Number(s.qty));
          }
          sizeLabels = Object.keys(qtyBySize);
        } else if (item.qty > 0) {
          const fallbackLabel = item.color.trim().toLowerCase() === 'mix' ? 'Mix' : 'Total';
          qtyBySize[fallbackLabel] = roundQty(item.qty);
          sizeLabels = [fallbackLabel];
        } else {
          continue;
        }

        const effectiveQty = roundQty(
          Object.values(qtyBySize).reduce((sum, q) => sum + q, 0),
        );
        const notes = buildEntryNotes(invoice, item, effectiveQty);
        const existingSheet =
          item.targetSheetId !== 'new'
            ? productionSheets.find((s) => s.id === item.targetSheetId)
            : undefined;

        if (existingSheet) {
          await addSheetEntry(existingSheet, {
            billNo,
            dispatchDate,
            qtyBySize,
            notes,
          });
          if (!firstSheetId) firstSheetId = existingSheet.id;
        } else {
          const articleName = (item.design || item.description || '').trim();
          const color = (item.color || 'Mix').trim();
          const poNumber = (invoice.poNumber || billNo).trim();
          const requiredBySize: Record<string, number> = {};
          sizeLabels.forEach((sz) => {
            requiredBySize[sz] = 0;
          });
          const createdId = await createProductionSheetWithEntries({
            partyName: invoice.partyName.trim(),
            articleName,
            color,
            poNumber,
            sizes: sizeLabels,
            requiredBySize,
            sourceFile: fileName || 'invoice-scan',
            notes: sheetNotes,
            entries: [
              {
                srNo: 1,
                billNo,
                dispatchDate,
                qtyBySize,
                notes,
              },
            ],
          });
          if (!firstSheetId) firstSheetId = createdId;
        }
        savedCount++;
      }

      if (savedCount === 0) {
        setError('No items had quantities above 0 to save.');
        return;
      }

      setSavedSheetId(firstSheetId);
      const msg = `Saved ${savedCount} dispatch ${savedCount === 1 ? 'item' : 'items'} from Bill #${billNo} (${formatNum(totalSelectedQty)} total qty).`;
      setSavedMsg(msg);
      onToast(msg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Could not save dispatch items.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-4">
      {error && (
        <div className="flex items-start gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          <AlertCircle className="w-4 h-4 shrink-0 mt-0.5" />
          <span>{error}</span>
        </div>
      )}

      {savedMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{savedMsg}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => onNavigate('pos', savedSheetId)}
              className="px-3 py-1.5 text-xs font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 cursor-pointer whitespace-nowrap"
            >
              Open Dispatches
            </button>
            <button
              type="button"
              onClick={handleReset}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-emerald-300 text-emerald-900 rounded-md hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
            >
              Scan Another Bill
            </button>
          </div>
        </div>
      )}

      {/* Initial Dropzone */}
      {!previewUrl && (
        <div
          onDragOver={(e) => {
            e.preventDefault();
            setDragging(true);
          }}
          onDragLeave={() => setDragging(false)}
          onDrop={(e) => {
            e.preventDefault();
            setDragging(false);
            const f = e.dataTransfer.files?.[0];
            if (f) handleFile(f);
          }}
          onClick={() => inputRef.current?.click()}
          className={`border-2 border-dashed rounded-xl p-12 text-center transition-colors cursor-pointer ${
            dragging
              ? 'border-[#1D4ED8] bg-blue-50/70'
              : 'border-slate-300 bg-white hover:border-[#1D4ED8] hover:bg-slate-50/70'
          }`}
        >
          <input
            ref={inputRef}
            type="file"
            accept="image/*,.pdf"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) handleFile(f);
            }}
          />
          <div className="mx-auto w-12 h-12 rounded-lg bg-blue-50 flex items-center justify-center mb-3">
            <Camera className="w-6 h-6 text-[#1D4ED8]" />
          </div>
          <p className="text-sm font-semibold text-slate-900">
            Drop a dispatch invoice photo or PDF here, or click to upload
          </p>
          <p className="text-xs text-slate-500 mt-1 max-w-md mx-auto leading-relaxed">
            Auto-reads Party, Invoice No., Date, PO #, e-Way Bill No., Pkts, Design, Color, Rates, and Size-to-Qty splits — nothing is saved until you review and confirm.
          </p>
        </div>
      )}

      {/* Side-by-side Preview & Editable Review Form */}
      {previewUrl && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
          {/* Left: Uploaded Bill Preview */}
          <div className="lg:col-span-5 bg-white border border-slate-200 rounded-lg overflow-hidden lg:sticky lg:top-4">
            <div className="px-4 py-2.5 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="flex items-center gap-2 min-w-0">
                <ScanLine className="w-4 h-4 text-[#1D4ED8] shrink-0" />
                <span className="text-xs font-semibold text-slate-800 truncate">{fileName}</span>
              </div>
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-600 hover:text-slate-900 cursor-pointer shrink-0"
              >
                <RotateCcw className="w-3 h-3" />
                New Photo
              </button>
            </div>
            <div className="p-3 bg-slate-100/70 max-h-[680px] overflow-auto flex items-center justify-center">
              {fileMime === 'application/pdf' ? (
                <div className="py-12 text-center space-y-2">
                  <FileText className="w-10 h-10 text-slate-400 mx-auto" />
                  <div className="text-xs font-medium text-slate-700">{fileName}</div>
                  <div className="text-[11px] text-slate-500">PDF Document attached for reading</div>
                </div>
              ) : (
                <img
                  src={previewUrl}
                  alt="Uploaded dispatch invoice"
                  className="w-full h-auto rounded border border-slate-200 bg-white object-contain"
                />
              )}
            </div>
          </div>

          {/* Right: Detected Details Review Form */}
          <div className="lg:col-span-7 space-y-4">
            {scanning && (
              <div className="bg-white border border-slate-200 rounded-lg p-10 text-center space-y-3">
                <Loader2 className="w-7 h-7 text-[#1D4ED8] animate-spin mx-auto" />
                <div className="text-sm font-semibold text-slate-900">
                  Reading dispatch bill details...
                </div>
                <p className="text-xs text-slate-500">
                  Extracting invoice number, party, PO #, e-Way bill, items, and size breakdowns for your review.
                </p>
              </div>
            )}

            {!scanning && invoice && (
              <>
                {/* Invoice Header Card */}
                <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-sm font-bold text-slate-900">
                        Review Detected Invoice Details
                      </h3>
                      <p className="text-[11px] text-slate-500">
                        Compare with the bill photo and edit anything before saving.
                      </p>
                    </div>
                    {invoice.grandTotal > 0 && (
                      <div className="font-mono text-xs font-bold text-slate-900 bg-slate-100 px-2.5 py-1 rounded">
                        Bill Total: ₹{formatNum(invoice.grandTotal)}
                      </div>
                    )}
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 text-xs">
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Party / Buyer (Ship To)
                      </label>
                      <input
                        value={invoice.partyName}
                        onChange={(e) => setInvoice({ ...invoice, partyName: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Supplier
                      </label>
                      <input
                        value={invoice.supplierName}
                        onChange={(e) => setInvoice({ ...invoice, supplierName: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Invoice / Bill No. *
                      </label>
                      <input
                        value={invoice.invoiceNo}
                        onChange={(e) => setInvoice({ ...invoice, invoiceNo: e.target.value })}
                        className="w-full px-2.5 py-1.5 font-mono font-semibold border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Dispatch Date
                      </label>
                      <input
                        type="date"
                        value={invoice.dispatchDate}
                        onChange={(e) => setInvoice({ ...invoice, dispatchDate: e.target.value })}
                        className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Buyer PO #
                      </label>
                      <input
                        value={invoice.poNumber}
                        onChange={(e) => setInvoice({ ...invoice, poNumber: e.target.value })}
                        className="w-full px-2.5 py-1.5 font-mono font-bold bg-[#FEF9C3] border border-amber-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        e-Way Bill No.
                      </label>
                      <input
                        value={invoice.eWayBillNo}
                        onChange={(e) => setInvoice({ ...invoice, eWayBillNo: e.target.value })}
                        className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Packets / Cartons
                      </label>
                      <input
                        value={invoice.packages}
                        onChange={(e) => setInvoice({ ...invoice, packages: e.target.value })}
                        className="w-full px-2.5 py-1.5 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Taxable Value (₹)
                      </label>
                      <input
                        type="number"
                        value={invoice.taxableValue || ''}
                        onChange={(e) => setInvoice({ ...invoice, taxableValue: Number(e.target.value) || 0 })}
                        className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-medium text-slate-500 mb-1">
                        Tax / GST (₹)
                      </label>
                      <input
                        type="number"
                        value={invoice.taxAmount || ''}
                        onChange={(e) => setInvoice({ ...invoice, taxAmount: Number(e.target.value) || 0 })}
                        className="w-full px-2.5 py-1.5 font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                      />
                    </div>
                  </div>
                </div>

                {/* Detected Line Items */}
                <div className="space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-800">
                      Detected Dispatch Line Items ({items.length})
                    </span>
                    <button
                      type="button"
                      onClick={addEmptyItem}
                      className="inline-flex items-center gap-1 text-xs font-medium text-[#1D4ED8] hover:underline cursor-pointer"
                    >
                      <Plus className="w-3.5 h-3.5" />
                      Add Line Item
                    </button>
                  </div>

                  {items.map((item) => {
                    const sizeSum = roundQty(
                      item.sizeDraft.reduce((s, x) => s + (Number(x.qty) > 0 ? Number(x.qty) : 0), 0),
                    );
                    const hasSizeSplit = item.sizeDraft.length > 0;
                    const sizeMatches = !hasSizeSplit || item.qty === 0 || Math.abs(sizeSum - item.qty) < 0.01;

                    return (
                      <div
                        key={item.id}
                        className={`bg-white border rounded-lg p-4 space-y-3 ${
                          item.selected ? 'border-slate-300' : 'border-slate-200 opacity-60'
                        }`}
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <label className="inline-flex items-center gap-2 cursor-pointer">
                            <input
                              type="checkbox"
                              checked={item.selected}
                              onChange={(e) => updateItem(item.id, { selected: e.target.checked })}
                              className="rounded border-slate-300 text-[#1D4ED8]"
                            />
                            <span className="text-xs font-semibold text-slate-900">
                              {item.design || item.description || 'Unnamed Item'}
                              {item.color ? ` · ${item.color}` : ''}
                            </span>
                          </label>

                          <div className="flex items-center gap-2">
                            {hasSizeSplit && (
                              <span
                                className={`text-[10px] font-mono px-1.5 py-0.5 rounded ${
                                  sizeMatches
                                    ? 'bg-emerald-50 text-emerald-700'
                                    : 'bg-amber-50 text-amber-800'
                                }`}
                              >
                                Size sum: {formatNum(sizeSum)}
                                {!sizeMatches && ` (bill says ${formatNum(item.qty)})`}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => setItems((prev) => prev.filter((x) => x.id !== item.id))}
                              className="p-1 text-slate-400 hover:text-rose-700 cursor-pointer"
                              aria-label="Remove item"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 text-xs">
                          <div>
                            <label className="block text-[10px] text-slate-500 mb-1">Article / Design</label>
                            <input
                              value={item.design}
                              onChange={(e) => updateItem(item.id, { design: e.target.value })}
                              placeholder="e.g. 95-RUN"
                              className="w-full px-2 py-1.5 border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-slate-500 mb-1">Color</label>
                            <input
                              value={item.color}
                              onChange={(e) => updateItem(item.id, { color: e.target.value })}
                              placeholder="e.g. Black"
                              className="w-full px-2 py-1.5 border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-slate-500 mb-1">Total Qty ({item.unit || 'PRS'})</label>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={item.qty || ''}
                              onChange={(e) => updateItem(item.id, { qty: Number(e.target.value) || 0 })}
                              className="w-full px-2 py-1.5 font-mono font-bold border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                            />
                          </div>
                          <div>
                            <label className="block text-[10px] text-slate-500 mb-1">Rate (₹)</label>
                            <input
                              type="number"
                              min="0"
                              step="any"
                              value={item.rate || ''}
                              onChange={(e) => updateItem(item.id, { rate: Number(e.target.value) || 0 })}
                              className="w-full px-2 py-1.5 font-mono border border-slate-300 rounded focus:outline-none focus:border-[#1D4ED8]"
                            />
                          </div>
                        </div>

                        {/* Size Breakdown Editor */}
                        <div className="space-y-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-[10px] font-medium text-slate-500">
                              Size Breakdown {hasSizeSplit ? '' : '(optional — leave empty to save total qty)'}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                updateItem(item.id, {
                                  sizeDraft: [...item.sizeDraft, { id: makeId('sz'), size: '', qty: '' }],
                                })
                              }
                              className="text-[10px] font-semibold text-[#1D4ED8] hover:underline cursor-pointer"
                            >
                              + Add Size
                            </button>
                          </div>
                          {hasSizeSplit && (
                            <div className="flex flex-wrap gap-2">
                              {item.sizeDraft.map((sz) => (
                                <div
                                  key={sz.id}
                                  className="inline-flex items-center bg-slate-50 border border-slate-200 rounded overflow-hidden"
                                >
                                  <input
                                    value={sz.size}
                                    onChange={(e) =>
                                      updateItem(item.id, {
                                        sizeDraft: item.sizeDraft.map((x) =>
                                          x.id === sz.id ? { ...x, size: e.target.value } : x,
                                        ),
                                      })
                                    }
                                    placeholder="Size"
                                    className="w-11 px-1.5 py-1 text-[11px] font-mono font-bold text-center bg-slate-100 border-r border-slate-200 focus:outline-none"
                                  />
                                  <input
                                    type="number"
                                    min="0"
                                    step="any"
                                    value={sz.qty}
                                    onChange={(e) =>
                                      updateItem(item.id, {
                                        sizeDraft: item.sizeDraft.map((x) =>
                                          x.id === sz.id ? { ...x, qty: e.target.value } : x,
                                        ),
                                      })
                                    }
                                    placeholder="0"
                                    className="w-14 px-1.5 py-1 text-[11px] font-mono text-center bg-white focus:outline-none"
                                  />
                                  <button
                                    type="button"
                                    onClick={() =>
                                      updateItem(item.id, {
                                        sizeDraft: item.sizeDraft.filter((x) => x.id !== sz.id),
                                      })
                                    }
                                    className="px-1 text-slate-400 hover:text-rose-700 cursor-pointer"
                                    aria-label="Remove size"
                                  >
                                    ×
                                  </button>
                                </div>
                              ))}
                            </div>
                          )}
                        </div>

                        {/* Save Target */}
                        <div className="pt-2 border-t border-slate-100 flex flex-wrap items-center gap-2 text-xs">
                          <span className="text-[11px] text-slate-500">Save to:</span>
                          <select
                            value={item.targetSheetId}
                            onChange={(e) => updateItem(item.id, { targetSheetId: e.target.value })}
                            className="flex-1 min-w-[200px] px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                          >
                            <option value="new">
                              Create new PO Size Sheet ({invoice.partyName || 'Unassigned'} · {item.design || item.description || 'Article'} · {item.color || 'Mix'})
                            </option>
                            {productionSheets.map((s) => (
                              <option key={s.id} value={s.id}>
                                Add bill to: {[s.partyName, s.articleName, s.color, `PO ${s.poNumber}`].filter(Boolean).join(' · ')}
                              </option>
                            ))}
                          </select>
                        </div>
                      </div>
                    );
                  })}
                </div>

                {/* Sticky Confirm & Save Bar */}
                <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
                  <div className="text-xs text-slate-600 font-mono tabular-nums">
                    Selected: <strong className="text-slate-900">{selectedCount}</strong> items · Total Qty:{' '}
                    <strong className="text-[#1D4ED8]">{formatNum(totalSelectedQty)}</strong>
                  </div>
                  <button
                    type="button"
                    disabled={saving || selectedCount === 0}
                    onClick={handleSaveReviewed}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer whitespace-nowrap"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {saving ? 'Saving...' : `Save Reviewed Dispatch (${selectedCount})`}
                  </button>
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
};
