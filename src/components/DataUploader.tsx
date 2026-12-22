import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  RotateCcw,
  ScanLine,
  Upload,
} from 'lucide-react';
import {
  CATEGORY_LABELS,
  ItemCategory,
  ItemVariantType,
  VARIANT_LABELS,
  computeSheetMetrics,
  formatNum,
  type NavView,
  type ProductionSheet,
  type WorkspaceData,
} from '../types/ledger';
import {
  IMPORT_FIELDS,
  applyDispatchImport,
  applyPOImport,
  applyStockImport,
  autoMapColumns,
  buildDispatchPreview,
  buildPOPreview,
  buildStockPreview,
  downloadTemplate,
  parseUploadFile,
  type ImportKind,
  type ParsedWorkbook,
  type StockApplyMode,
} from '../lib/importEngine';
import {
  downloadMatrixTemplate,
  formatDisplayDate,
  parseProductionMatrixFile,
  type ParsedMatrixSheet,
} from '../lib/productionMatrixExcel';
import { createProductionSheetWithEntries } from '../lib/productionSheetService';
import { DispatchBillScanner } from './DispatchBillScanner';

export type UploadTab = ImportKind | 'matrix' | 'scan';

interface Props {
  data: WorkspaceData;
  productionSheets: ProductionSheet[];
  initialTab?: UploadTab;
  onNavigate: (view: NavView, matrixSheetId?: string) => void;
  onToast: (msg: string) => void;
}

const KIND_TABS: { id: UploadTab; label: string; desc: string }[] = [
  {
    id: 'scan',
    label: 'Scan Dispatch Bill',
    desc: 'Drop an invoice or challan photo/PDF to auto-detect Party, PO #, e-Way bill, items, and sizes for review.',
  },
  {
    id: 'matrix',
    label: 'PO Size Matrix (Production)',
    desc: 'Upload Party dispatch sheets (.xlsx / .csv) organized as Party → Article → Color. Auto-detects stacked and side-by-side PO tables.',
  },
  {
    id: 'stock',
    label: 'Stock & Inventory',
    desc: 'Update warehouse or online item quantities by sellerSkuCode (with auto Roadster/Based detection), or add new items in bulk.',
  },
  {
    id: 'pos',
    label: 'Purchase Orders',
    desc: 'Create new POs or update gone/left balances on existing open and partial POs.',
  },
  {
    id: 'dispatches',
    label: 'Dispatches (PO Gone)',
    desc: 'Upload dated shipment logs to deduct PO balances, warehouse stock, and update the timeline.',
  },
];

export const DataUploader: React.FC<Props> = ({
  data,
  productionSheets,
  initialTab,
  onNavigate,
  onToast,
}) => {
  const inputRef = useRef<HTMLInputElement | null>(null);
  const [tab, setTab] = useState<UploadTab>(initialTab || 'matrix');
  const kind: ImportKind = tab === 'matrix' || tab === 'scan' ? 'stock' : tab;

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
      setResultMsg(null);
      setError(null);
    }
  }, [initialTab]);
  const [stockMode, setStockMode] = useState<StockApplyMode>('set');
  const [defaultCategory, setDefaultCategory] = useState<ItemCategory>(ItemCategory.FINISHED_GOOD);
  const [autoCreateMissingSku, setAutoCreateMissingSku] = useState(true);
  const [dragging, setDragging] = useState(false);

  const [rawFile, setRawFile] = useState<File | null>(null);
  const [parsed, setParsed] = useState<ParsedWorkbook | null>(null);
  const [matrixSheets, setMatrixSheets] = useState<ParsedMatrixSheet[]>([]);
  const [lastMatrixId, setLastMatrixId] = useState<string | undefined>(undefined);
  const [mapping, setMapping] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [importing, setImporting] = useState(false);
  const [resultMsg, setResultMsg] = useState<string | null>(null);

  const loadFile = async (file: File, sheetName?: string, targetTab: UploadTab = tab) => {
    setError(null);
    setResultMsg(null);
    setLastMatrixId(undefined);
    const ext = file.name.toLowerCase().split('.').pop() || '';
    if (!['xlsx', 'xls', 'xlsm', 'xlsb', 'ods', 'csv'].includes(ext)) {
      setError('Unsupported file format. Please upload an Excel (.xlsx, .xls, .xlsm, .xlsb), OpenDocument (.ods), or CSV (.csv) file.');
      return;
    }
    if (targetTab === 'scan') return;
    try {
      if (targetTab === 'matrix') {
        const sheets = await parseProductionMatrixFile(file);
        setRawFile(file);
        setMatrixSheets(sheets);
        setParsed(null);
      } else {
        const wb = await parseUploadFile(file, sheetName);
        setRawFile(file);
        setParsed(wb);
        setMatrixSheets([]);
        setMapping(autoMapColumns(targetTab, wb.headers));
        if (targetTab === 'stock') {
          const lowerName = file.name.toLowerCase();
          if (
            lowerName.includes('myntra') ||
            lowerName.includes('ims_download') ||
            lowerName.includes('online') ||
            lowerName.includes('roadster') ||
            lowerName.includes('based')
          ) {
            setDefaultCategory(ItemCategory.ONLINE_ITEM);
          }
        }
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to read the uploaded file.');
    }
  };

  const handleKindChange = (next: UploadTab) => {
    setTab(next);
    setResultMsg(null);
    setError(null);
    setLastMatrixId(undefined);
    if (next === 'matrix' || next === 'scan') {
      setParsed(null);
      setMapping({});
      if (rawFile && matrixSheets.length === 0) {
        setRawFile(null);
        if (inputRef.current) inputRef.current.value = '';
      }
      if (next === 'scan') {
        setMatrixSheets([]);
      }
    } else {
      setMatrixSheets([]);
      if (parsed) {
        setMapping(autoMapColumns(next, parsed.headers));
      } else if (rawFile) {
        setRawFile(null);
        if (inputRef.current) inputRef.current.value = '';
      }
    }
  };

  const handleSheetChange = (sheet: string) => {
    if (!rawFile || tab === 'matrix' || tab === 'scan') return;
    loadFile(rawFile, sheet, tab);
  };

  const handleReset = () => {
    setRawFile(null);
    setParsed(null);
    setMatrixSheets([]);
    setMapping({});
    setError(null);
    setResultMsg(null);
    if (inputRef.current) inputRef.current.value = '';
  };

  const handleDownloadTemplate = () => {
    const fileName = tab === 'matrix' ? downloadMatrixTemplate() : downloadTemplate(kind, data);
    onToast(`Downloaded ${fileName}`);
  };

  const handleImportMatrix = async () => {
    const chosen = matrixSheets.filter((s) => s.selected && s.color.trim() && s.poNumber.trim());
    if (chosen.length === 0) {
      setError('Select at least one sheet with a Color and PO number.');
      return;
    }
    setError(null);
    setImporting(true);
    try {
      let firstId: string | undefined;
      for (const s of chosen) {
        const createdId = await createProductionSheetWithEntries({
          articleName: s.articleName.trim(),
          color: s.color.trim(),
          poNumber: s.poNumber.trim(),
          partyName: s.partyName.trim(),
          sizes: s.sizes,
          requiredBySize: s.requiredBySize,
          sourceFile: rawFile?.name || '',
          entries: s.entries,
        });
        if (!firstId) firstId = createdId;
      }
      setLastMatrixId(firstId);
      const totalBills = chosen.reduce((sum, s) => sum + s.entries.length, 0);
      const msg = `Imported ${chosen.length} PO size ${chosen.length === 1 ? 'sheet' : 'sheets'} (${totalBills} bill rows).`;
      setResultMsg(msg);
      onToast(msg);
      setRawFile(null);
      setMatrixSheets([]);
      if (inputRef.current) inputRef.current.value = '';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Matrix import failed.');
    } finally {
      setImporting(false);
    }
  };

  const stockPreview = useMemo(() => {
    if (!parsed || tab !== 'stock') return [];
    return buildStockPreview(parsed.rows, mapping, data, stockMode, defaultCategory);
  }, [parsed, tab, mapping, data, stockMode, defaultCategory]);

  const poPreview = useMemo(() => {
    if (!parsed || tab !== 'pos') return [];
    return buildPOPreview(parsed.rows, mapping, data, autoCreateMissingSku);
  }, [parsed, tab, mapping, data, autoCreateMissingSku]);

  const dispatchPreview = useMemo(() => {
    if (!parsed || tab !== 'dispatches') return [];
    return buildDispatchPreview(parsed.rows, mapping, data);
  }, [parsed, tab, mapping, data]);

  const stats = useMemo(() => {
    if (tab === 'stock') {
      const creates = stockPreview.filter((r) => r.action === 'create').length;
      const updates = stockPreview.filter((r) => r.action === 'update').length;
      const errors = stockPreview.filter((r) => r.action === 'error').length;
      return { creates, updates, errors, total: stockPreview.length, valid: creates + updates };
    }
    if (tab === 'pos') {
      const creates = poPreview.filter((r) => r.action === 'create').length;
      const updates = poPreview.filter((r) => r.action === 'update').length;
      const errors = poPreview.filter((r) => r.action === 'error').length;
      return { creates, updates, errors, total: poPreview.length, valid: creates + updates };
    }
    const creates = dispatchPreview.filter((r) => r.action === 'create').length;
    const errors = dispatchPreview.filter((r) => r.action === 'error').length;
    return { creates, updates: 0, errors, total: dispatchPreview.length, valid: creates };
  }, [tab, stockPreview, poPreview, dispatchPreview]);

  const missingRequired = useMemo(() => {
    if (tab === 'matrix' || tab === 'scan') return [];
    const req = IMPORT_FIELDS[kind].filter((f) => f.required && !mapping[f.key]);
    if (tab === 'stock' && !mapping.sellerSkuCode && !mapping.sku && !mapping.name) {
      return [
        { key: 'sellerSkuCode', label: 'sellerSkuCode, Internal SKU, or Item Name', required: true, aliases: [] },
        ...req,
      ];
    }
    return req;
  }, [tab, kind, mapping]);

  const handleImport = async () => {
    if (!parsed || stats.valid === 0 || tab === 'matrix' || tab === 'scan') return;
    setError(null);
    setImporting(true);
    try {
      if (tab === 'stock') {
        const res = await applyStockImport(stockPreview, parsed.fileName, data.items);
        const msg = `Imported stock: ${res.created} created, ${res.updated} updated.`;
        setResultMsg(msg);
        onToast(msg);
      } else if (tab === 'pos') {
        const res = await applyPOImport(poPreview, parsed.fileName);
        const msg = `Imported POs: ${res.created} created, ${res.updated} updated.`;
        setResultMsg(msg);
        onToast(msg);
      } else {
        const res = await applyDispatchImport(dispatchPreview, data, parsed.fileName);
        const msg = `Posted ${res.posted} dated dispatches and updated PO & warehouse balances.`;
        setResultMsg(msg);
        onToast(msg);
      }
      setRawFile(null);
      setParsed(null);
      setMapping({});
      if (inputRef.current) inputRef.current.value = '';
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Import failed.');
    } finally {
      setImporting(false);
    }
  };

  return (
    <div className="p-6 max-w-[1320px] mx-auto space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-2xl font-bold tracking-tight text-slate-900">
            Upload Data
          </h1>
          <p className="text-sm text-slate-600 mt-1">
            Scan dispatch bill photos/PDFs for review, or import Excel (`.xlsx`, `.xls`) and CSV (`.csv`) files.
          </p>
        </div>
        {tab !== 'scan' && (
          <button
            type="button"
            onClick={handleDownloadTemplate}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Download className="w-3.5 h-3.5 text-emerald-700" />
            Download{' '}
            {tab === 'matrix'
              ? 'PO Matrix'
              : tab === 'stock'
                ? 'Stock'
                : tab === 'pos'
                  ? 'PO'
                  : 'Dispatch'}{' '}
            Template (.xlsx)
          </button>
        )}
      </div>

      {/* Mode Selector */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
        {KIND_TABS.map((t) => {
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => handleKindChange(t.id)}
              className={`text-left p-4 rounded-lg border transition-colors cursor-pointer ${
                active
                  ? 'bg-blue-50/70 border-[#1D4ED8]'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className={`text-sm font-semibold flex items-center gap-1.5 ${active ? 'text-[#1D4ED8]' : 'text-slate-900'}`}>
                {t.id === 'scan' && <ScanLine className="w-3.5 h-3.5 shrink-0" />}
                <span>{t.label}</span>
              </div>
              <p className="text-xs text-slate-600 mt-1 leading-relaxed">{t.desc}</p>
            </button>
          );
        })}
      </div>

      {tab === 'scan' ? (
        <DispatchBillScanner
          productionSheets={productionSheets}
          onNavigate={onNavigate}
          onToast={onToast}
        />
      ) : (
      <>
      {/* Import Options Bar */}
      <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center gap-5 text-xs">
        {tab === 'matrix' && (
          <span className="text-slate-600">
            Auto-reads <strong>Color</strong> &amp; highlighted <strong>PO #</strong>, <strong>Sr. No. / Bill No. / Dispatch Date / Size</strong>, <strong>Required</strong> row, and all bill rows. Balances &amp; extra sent (negative) are calculated automatically.
          </span>
        )}
        {tab === 'stock' && (
          <>
            <div className="flex items-center gap-2">
              <span className="font-medium text-slate-700">Quantity Mode:</span>
              <div className="flex items-center gap-1 bg-slate-100 p-0.5 rounded-md">
                <button
                  type="button"
                  onClick={() => setStockMode('set')}
                  className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    stockMode === 'set' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Set On-Hand Balance
                </button>
                <button
                  type="button"
                  onClick={() => setStockMode('delta')}
                  className={`px-2.5 py-1 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                    stockMode === 'delta' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'
                  }`}
                >
                  Add / Deduct (+/-)
                </button>
              </div>
            </div>

            <div className="flex items-center gap-2">
              <span className="font-medium text-slate-700">Default Type (New SKUs):</span>
              <select
                value={defaultCategory}
                onChange={(e) => setDefaultCategory(e.target.value as ItemCategory)}
                className="px-2.5 py-1 text-xs bg-white border border-slate-300 rounded-md text-slate-800"
              >
                <option value={ItemCategory.FINISHED_GOOD}>{CATEGORY_LABELS[ItemCategory.FINISHED_GOOD]}</option>
                <option value={ItemCategory.RAW_MATERIAL}>{CATEGORY_LABELS[ItemCategory.RAW_MATERIAL]}</option>
                <option value={ItemCategory.WIP}>{CATEGORY_LABELS[ItemCategory.WIP]}</option>
                <option value={ItemCategory.ONLINE_ITEM}>Online Item (Independent)</option>
              </select>
            </div>
          </>
        )}

        {tab === 'pos' && (
          <label className="inline-flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
            <input
              type="checkbox"
              checked={autoCreateMissingSku}
              onChange={(e) => setAutoCreateMissingSku(e.target.checked)}
              className="rounded border-slate-300 text-[#1D4ED8]"
            />
            Auto-create missing factory SKUs referenced by new POs
          </label>
        )}

        {tab === 'dispatches' && (
          <span className="text-slate-600">
            Each valid row posts a dated shipment, increments PO gone qty, reduces remaining left qty, and deducts warehouse stock.
          </span>
        )}
      </div>

      {error && (
        <div className="flex items-center gap-2 text-xs text-red-700 bg-red-50 border border-red-200 rounded-lg px-4 py-3">
          <AlertCircle className="w-4 h-4 shrink-0" />
          <span>{error}</span>
        </div>
      )}

      {resultMsg && (
        <div className="bg-emerald-50 border border-emerald-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2 text-sm font-medium text-emerald-900">
            <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" />
            <span>{resultMsg}</span>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() =>
                tab === 'matrix'
                  ? onNavigate('production', lastMatrixId)
                  : onNavigate(tab === 'stock' ? 'inventory' : 'pos')
              }
              className="px-3 py-1.5 text-xs font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 cursor-pointer whitespace-nowrap"
            >
              View{' '}
              {tab === 'matrix'
                ? 'PO Size Sheet'
                : tab === 'stock'
                  ? 'Inventory'
                  : 'Purchase Orders'}
            </button>
            <button
              type="button"
              onClick={() => onNavigate('timeline')}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-emerald-300 text-emerald-900 rounded-md hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
            >
              Check Timeline
            </button>
            <button
              type="button"
              onClick={() => onNavigate('stage')}
              className="px-3 py-1.5 text-xs font-medium bg-white border border-emerald-300 text-emerald-900 rounded-md hover:bg-emerald-100 cursor-pointer whitespace-nowrap"
            >
              Open Operations Flow
            </button>
          </div>
        </div>
      )}

      {/* Drag-and-Drop Dropzone */}
      {!parsed && matrixSheets.length === 0 && (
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
            if (f) loadFile(f);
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
            accept=".xlsx,.xls,.xlsm,.xlsb,.ods,.csv"
            className="hidden"
            onChange={(e) => {
              const f = e.target.files?.[0];
              if (f) loadFile(f);
            }}
          />
          <div className="mx-auto w-11 h-11 rounded-lg bg-slate-100 flex items-center justify-center mb-3">
            <Upload className="w-5 h-5 text-[#1D4ED8]" />
          </div>
          <p className="text-sm font-semibold text-slate-900">
            Drop your Excel or CSV file here, or click to browse
          </p>
          <p className="text-xs text-slate-500 mt-1">
            {tab === 'matrix'
              ? 'Supports .xlsx, .xls, and .csv matching your Color / PO # / Size / Bill No. / Dispatch Date layout (single or multi-tab workbooks).'
              : 'Supports .xlsx, .xls, and .csv (up to 1,000 rows per upload). Auto-detects sellerSkuCode, inventoryCount, blockedOrderCount, and Roadster/Based items.'}
          </p>
        </div>
      )}

      {/* PO Size Matrix Preview & Import */}
      {tab === 'matrix' && matrixSheets.length > 0 && (
        <div className="space-y-4">
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">
                  {rawFile?.name}
                </div>
                <div className="text-xs text-slate-500 font-mono tabular-nums">
                  {matrixSheets.length} size-matrix {matrixSheets.length === 1 ? 'table' : 'tables'} detected across{' '}
                  {new Set(matrixSheets.map((s) => s.sheetName)).size}{' '}
                  {new Set(matrixSheets.map((s) => s.sheetName)).size === 1 ? 'tab' : 'tabs'}
                </div>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Choose Another File
              </button>
              <button
                type="button"
                disabled={importing || matrixSheets.filter((s) => s.selected).length === 0}
                onClick={handleImportMatrix}
                className="inline-flex items-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer whitespace-nowrap"
              >
                <Upload className="w-3.5 h-3.5" />
                {importing
                  ? 'Importing...'
                  : `Import ${matrixSheets.filter((s) => s.selected).length} ${matrixSheets.filter((s) => s.selected).length === 1 ? 'Sheet' : 'Sheets'}`}
              </button>
            </div>
          </div>

          {matrixSheets.map((s) => {
            const metrics = computeSheetMetrics(s.sizes, s.requiredBySize, s.entries);
            return (
              <div
                key={s.id}
                className={`bg-white border rounded-lg overflow-hidden ${
                  s.selected ? 'border-slate-300' : 'border-slate-200 opacity-60'
                }`}
              >
                <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div className="flex flex-wrap items-center gap-3">
                    <input
                      type="checkbox"
                      checked={s.selected}
                      onChange={(e) =>
                        setMatrixSheets((prev) =>
                          prev.map((x) => (x.id === s.id ? { ...x, selected: e.target.checked } : x)),
                        )
                      }
                      className="rounded border-slate-300 text-[#1D4ED8]"
                      aria-label={`Include sheet ${s.sheetName}`}
                    />
                    <span className="text-[11px] font-mono text-slate-500">
                      Tab: {s.sheetName}
                    </span>
                    <label className="inline-flex items-center gap-1.5 text-xs">
                      <span className="text-slate-500">Party</span>
                      <input
                        value={s.partyName}
                        onChange={(e) =>
                          setMatrixSheets((prev) =>
                            prev.map((x) => (x.id === s.id ? { ...x, partyName: e.target.value } : x)),
                          )
                        }
                        placeholder="e.g. Shreeji"
                        className="px-2 py-1 text-xs font-medium border border-slate-300 rounded bg-white w-28"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs">
                      <span className="text-slate-500">Article</span>
                      <input
                        value={s.articleName}
                        onChange={(e) =>
                          setMatrixSheets((prev) =>
                            prev.map((x) => (x.id === s.id ? { ...x, articleName: e.target.value } : x)),
                          )
                        }
                        placeholder="Optional"
                        className="px-2 py-1 text-xs font-medium border border-slate-300 rounded bg-white w-32"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs">
                      <span className="text-slate-500">Color</span>
                      <input
                        value={s.color}
                        onChange={(e) =>
                          setMatrixSheets((prev) =>
                            prev.map((x) => (x.id === s.id ? { ...x, color: e.target.value } : x)),
                          )
                        }
                        className="px-2 py-1 text-xs font-semibold border border-slate-300 rounded bg-white w-28"
                      />
                    </label>
                    <label className="inline-flex items-center gap-1.5 text-xs">
                      <span className="text-slate-500">PO #</span>
                      <input
                        value={s.poNumber}
                        onChange={(e) =>
                          setMatrixSheets((prev) =>
                            prev.map((x) => (x.id === s.id ? { ...x, poNumber: e.target.value } : x)),
                          )
                        }
                        className="px-2 py-1 text-xs font-mono font-bold border border-amber-300 rounded bg-[#FEF08A] w-20"
                      />
                    </label>
                  </div>

                  <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                    <span>Req: <strong>{formatNum(metrics.requiredTotal)}</strong></span>
                    <span className="text-[#1D4ED8]">Sent: <strong>{formatNum(metrics.dispatchedTotal)}</strong></span>
                    <span>Pending: <strong>{formatNum(metrics.pendingBalance)}</strong></span>
                    {metrics.extraTotal > 0 && (
                      <span className="text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded font-semibold">
                        Extra -{formatNum(metrics.extraTotal)}
                      </span>
                    )}
                  </div>
                </div>

                {s.warnings.length > 0 && (
                  <div className="px-4 py-2 bg-amber-50 border-b border-amber-200 text-[11px] text-amber-800">
                    {s.warnings.join(' · ')}
                  </div>
                )}

                <div className="overflow-x-auto">
                  <table className="w-full text-xs border-collapse">
                    <thead>
                      <tr className="bg-slate-50 border-b border-slate-200 text-[11px] text-slate-600">
                        <th className="px-2.5 py-1.5 text-center border-r border-slate-200">Sr.</th>
                        <th className="px-2.5 py-1.5 text-center border-r border-slate-200">Bill</th>
                        <th className="px-2.5 py-1.5 text-center border-r border-slate-200">Date</th>
                        {s.sizes.map((sz) => (
                          <th key={sz} className="px-2.5 py-1.5 text-center font-mono font-bold text-slate-900 border-r border-slate-200">
                            {sz}
                          </th>
                        ))}
                        <th className="px-2.5 py-1.5 text-center font-bold text-slate-900">Total</th>
                      </tr>
                      <tr className="bg-slate-100/70 border-b border-slate-300 font-mono font-bold italic">
                        <td colSpan={3} className="px-2.5 py-1 text-center text-[10px] font-sans not-italic text-slate-500 border-r border-slate-200">
                          Required
                        </td>
                        {s.sizes.map((sz) => (
                          <td key={sz} className="px-2.5 py-1 text-center tabular-nums border-r border-slate-200">
                            {formatNum(s.requiredBySize[sz] || 0)}
                          </td>
                        ))}
                        <td className="px-2.5 py-1 text-center tabular-nums">
                          {formatNum(metrics.requiredTotal)}
                        </td>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {s.entries.slice(0, 25).map((e, i) => (
                        <tr key={`${e.billNo}-${i}`}>
                          <td className="px-2.5 py-1 text-center font-mono text-slate-500 border-r border-slate-100">{e.srNo}</td>
                          <td className="px-2.5 py-1 text-center font-mono font-semibold text-slate-800 border-r border-slate-100">{e.billNo}</td>
                          <td className="px-2.5 py-1 text-center font-mono text-slate-700 border-r border-slate-100 whitespace-nowrap">
                            {formatDisplayDate(e.dispatchDate)}
                          </td>
                          {s.sizes.map((sz) => (
                            <td key={sz} className="px-2.5 py-1 text-center font-mono tabular-nums text-slate-700 border-r border-slate-100">
                              {e.qtyBySize[sz] ? formatNum(e.qtyBySize[sz]) : ''}
                            </td>
                          ))}
                          <td className="px-2.5 py-1 text-center font-mono font-semibold italic tabular-nums">
                            {formatNum(e.rowTotal)}
                          </td>
                        </tr>
                      ))}
                      {s.entries.length > 25 && (
                        <tr>
                          <td colSpan={4 + s.sizes.length} className="px-3 py-1.5 text-center text-[11px] text-slate-500">
                            Showing first 25 of {s.entries.length} bills (all will be imported).
                          </td>
                        </tr>
                      )}
                      <tr className="border-t-2 border-slate-300 font-bold italic">
                        <td colSpan={3} className="px-2.5 py-1.5 text-center border-r border-slate-200">
                          Balance
                        </td>
                        {s.sizes.map((sz) => {
                          const bal = metrics.balanceBySize[sz] ?? 0;
                          return (
                            <td
                              key={sz}
                              className={`px-2.5 py-1.5 text-center font-mono tabular-nums border-r border-slate-200 ${
                                bal < 0 ? 'bg-rose-100 text-rose-800' : 'text-slate-900'
                              }`}
                            >
                              {formatNum(bal)}
                            </td>
                          );
                        })}
                        <td className="px-2.5 py-1.5 text-center font-mono tabular-nums bg-slate-50">
                          {formatNum(metrics.netBalance)}
                        </td>
                      </tr>
                    </tbody>
                  </table>
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Parsed Column Mapping + Validation Preview */}
      {tab !== 'matrix' && parsed && (
        <div className="space-y-5">
          {/* File Header + Sheet Selector */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <FileSpreadsheet className="w-5 h-5 text-emerald-700 shrink-0" />
              <div className="min-w-0">
                <div className="text-sm font-semibold text-slate-900 truncate">{parsed.fileName}</div>
                <div className="text-xs text-slate-500 font-mono tabular-nums">
                  {parsed.rows.length} rows detected · {parsed.headers.length} columns
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {parsed.sheetNames.length > 1 && (
                <select
                  value={parsed.activeSheet}
                  onChange={(e) => handleSheetChange(e.target.value)}
                  className="px-2.5 py-1.5 text-xs bg-white border border-slate-300 rounded-md"
                  aria-label="Select worksheet"
                >
                  {parsed.sheetNames.map((s) => (
                    <option key={s} value={s}>
                      Sheet: {s}
                    </option>
                  ))}
                </select>
              )}
              <button
                type="button"
                onClick={handleReset}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium border border-slate-300 text-slate-700 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                Choose Another File
              </button>
            </div>
          </div>

          {/* Column Mapper */}
          <div className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h2 className="font-display text-sm font-semibold text-slate-900">Column Mapping</h2>
              {missingRequired.length > 0 && (
                <span className="text-xs font-medium text-amber-700">
                  Required: {missingRequired.map((m) => m.label).join(', ')}
                </span>
              )}
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              {IMPORT_FIELDS[kind].map((f) => (
                <div key={f.key}>
                  <label className="block text-[11px] font-medium text-slate-600 mb-1">
                    {f.label}{' '}
                    {(f.required ||
                      (kind === 'stock' &&
                        f.key === 'sellerSkuCode' &&
                        !mapping.sku &&
                        !mapping.name)) && <span className="text-red-600">*</span>}
                  </label>
                  <select
                    value={mapping[f.key] || ''}
                    onChange={(e) => setMapping((prev) => ({ ...prev, [f.key]: e.target.value }))}
                    className={`w-full px-2.5 py-1.5 text-xs bg-white border rounded-md ${
                      (f.required && !mapping[f.key]) ||
                      (kind === 'stock' &&
                        (f.key === 'sellerSkuCode' || f.key === 'sku' || f.key === 'name') &&
                        !mapping.sellerSkuCode &&
                        !mapping.sku &&
                        !mapping.name)
                        ? 'border-amber-400'
                        : 'border-slate-300'
                    }`}
                  >
                    <option value="">— Skip / Default —</option>
                    {parsed.headers.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </select>
                </div>
              ))}
            </div>
          </div>

          {/* Summary Bar + Commit Action */}
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3 flex flex-wrap items-center justify-between gap-4">
            <div className="flex items-center gap-5 text-xs font-mono tabular-nums">
              <span className="text-slate-900">
                Total: <strong>{stats.total}</strong>
              </span>
              <span className="text-emerald-700">
                New: <strong>{stats.creates}</strong>
              </span>
              {kind !== 'dispatches' && (
                <span className="text-[#1D4ED8]">
                  Update: <strong>{stats.updates}</strong>
                </span>
              )}
              <span className={stats.errors > 0 ? 'text-red-700' : 'text-slate-400'}>
                Errors/Skipped: <strong>{stats.errors}</strong>
              </span>
            </div>

            <button
              type="button"
              disabled={importing || stats.valid === 0 || missingRequired.length > 0}
              onClick={handleImport}
              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer whitespace-nowrap shrink-0"
            >
              <Upload className="w-3.5 h-3.5" />
              {importing
                ? 'Importing...'
                : `Import ${stats.valid} Valid ${stats.valid === 1 ? 'Row' : 'Rows'}`}
            </button>
          </div>

          {/* Validation Preview Table */}
          <div className="bg-white border border-slate-200 rounded-lg overflow-hidden">
            <div className="overflow-x-auto max-h-[420px]">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 border-b border-slate-200 text-[11px] font-medium text-slate-600 sticky top-0">
                  {kind === 'stock' && (
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="px-3 py-2">sellerSkuCode</th>
                      <th className="px-3 py-2">Internal SKU</th>
                      <th className="px-3 py-2">Name</th>
                      <th className="px-3 py-2">Type</th>
                      <th className="px-3 py-2">Location / Channel</th>
                      <th className="px-3 py-2 text-right">Current</th>
                      <th className="px-3 py-2 text-right">New On Hand</th>
                      <th className="px-3 py-2">Note</th>
                    </tr>
                  )}
                  {kind === 'pos' && (
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="px-3 py-2">PO #</th>
                      <th className="px-3 py-2">Customer / Party</th>
                      <th className="px-3 py-2">SKU</th>
                      <th className="px-3 py-2 text-right">Ordered</th>
                      <th className="px-3 py-2 text-right">Gone</th>
                      <th className="px-3 py-2 text-right">Left</th>
                      <th className="px-3 py-2">Due Date</th>
                      <th className="px-3 py-2">Note</th>
                    </tr>
                  )}
                  {kind === 'dispatches' && (
                    <tr>
                      <th className="px-3 py-2">Row</th>
                      <th className="px-3 py-2">Action</th>
                      <th className="px-3 py-2">PO #</th>
                      <th className="px-3 py-2">Date</th>
                      <th className="px-3 py-2 text-right">Qty Going Out</th>
                      <th className="px-3 py-2 text-right">Left After</th>
                      <th className="px-3 py-2">Location</th>
                      <th className="px-3 py-2">Waybill</th>
                      <th className="px-3 py-2">Note</th>
                    </tr>
                  )}
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {kind === 'stock' &&
                    stockPreview.slice(0, 500).map((r) => (
                      <tr key={r.rowNum} className={r.action === 'error' ? 'bg-red-50/50' : ''}>
                        <td className="px-3 py-2 font-mono text-slate-400">{r.rowNum}</td>
                        <td
                          className={`px-3 py-2 font-semibold whitespace-nowrap ${
                            r.action === 'create'
                              ? 'text-emerald-700'
                              : r.action === 'update'
                                ? 'text-[#1D4ED8]'
                                : 'text-red-700'
                          }`}
                        >
                          {r.action === 'create' ? 'New Item' : r.action === 'update' ? 'Update' : 'Error'}
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold text-indigo-700 whitespace-nowrap">
                          {r.sellerSkuCode || '—'}
                        </td>
                        <td className="px-3 py-2 font-mono text-slate-700 whitespace-nowrap">
                          {r.sku || '—'}
                          {r.skuAutoGenerated && (
                            <span className="ml-1 text-[10px] font-sans font-medium text-teal-700">
                              (auto)
                            </span>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-700">{r.name}</td>
                        <td className="px-3 py-2 text-slate-600 whitespace-nowrap">
                          <div>{CATEGORY_LABELS[r.category]}</div>
                          {r.variantType !== ItemVariantType.STANDARD && (
                            <div
                              className={`text-[10px] font-semibold ${
                                r.variantType === ItemVariantType.ROADSTER
                                  ? 'text-indigo-700'
                                  : 'text-amber-700'
                              }`}
                            >
                              {VARIANT_LABELS[r.variantType]}
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{r.location}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-500">
                          {r.currentQty !== undefined ? formatNum(r.currentQty) : '—'}
                        </td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-slate-900">
                          {formatNum(r.newOnHand)}
                        </td>
                        <td className={`px-3 py-2 ${r.error ? 'text-red-700' : 'text-teal-700'}`}>
                          {r.error || r.note || ''}
                        </td>
                      </tr>
                    ))}

                  {kind === 'pos' &&
                    poPreview.slice(0, 120).map((r) => (
                      <tr key={r.rowNum} className={r.action === 'error' ? 'bg-red-50/50' : ''}>
                        <td className="px-3 py-2 font-mono text-slate-400">{r.rowNum}</td>
                        <td
                          className={`px-3 py-2 font-semibold whitespace-nowrap ${
                            r.action === 'create'
                              ? 'text-emerald-700'
                              : r.action === 'update'
                                ? 'text-[#1D4ED8]'
                                : 'text-red-700'
                          }`}
                        >
                          {r.action === 'create' ? 'New PO' : r.action === 'update' ? 'Update' : 'Error'}
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">{r.poNumber || '—'}</td>
                        <td className="px-3 py-2 text-slate-700">{r.partyName}</td>
                        <td className="px-3 py-2 font-mono text-slate-700">
                          {r.sku}
                          {r.willCreateItem && <span className="text-emerald-700 ml-1">(new SKU)</span>}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatNum(r.orderedQty)}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-emerald-700">{formatNum(r.dispatchedQty)}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums">{formatNum(r.remainingQty)}</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{r.dueDate}</td>
                        <td className="px-3 py-2 text-red-700">{r.error || ''}</td>
                      </tr>
                    ))}

                  {kind === 'dispatches' &&
                    dispatchPreview.slice(0, 120).map((r) => (
                      <tr key={r.rowNum} className={r.action === 'error' ? 'bg-red-50/50' : ''}>
                        <td className="px-3 py-2 font-mono text-slate-400">{r.rowNum}</td>
                        <td
                          className={`px-3 py-2 font-semibold whitespace-nowrap ${
                            r.action === 'create' ? 'text-emerald-700' : 'text-red-700'
                          }`}
                        >
                          {r.action === 'create' ? 'Post' : 'Error'}
                        </td>
                        <td className="px-3 py-2 font-mono font-semibold text-slate-900">{r.poNumber || '—'}</td>
                        <td className="px-3 py-2 font-mono text-slate-700">{r.dispatchDate || '—'}</td>
                        <td className="px-3 py-2 text-right font-mono font-semibold tabular-nums text-emerald-700">
                          {formatNum(r.qtyDispatched)}
                        </td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums text-slate-900">
                          {r.remainingAfter !== undefined ? formatNum(r.remainingAfter) : '—'}
                        </td>
                        <td className="px-3 py-2 text-slate-600">{r.sourceLocation}</td>
                        <td className="px-3 py-2 font-mono text-slate-600">{r.referenceNo || '—'}</td>
                        <td className="px-3 py-2 text-red-700">{r.error || ''}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
            {stats.total > 120 && (
              <div className="px-4 py-2 bg-slate-50 border-t border-slate-200 text-[11px] text-slate-500">
                Showing first 120 of {stats.total} rows. All valid rows will be imported.
              </div>
            )}
          </div>
        </div>
      )}
      </>
      )}
    </div>
  );
};
