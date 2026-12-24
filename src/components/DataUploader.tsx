import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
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
  convertPdfDispatchToWorkbook,
  convertPdfPOToWorkbook,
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
  parseProductionMatrixPdf,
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
    label: 'Dispatch Size Sheets',
    desc: 'Upload Party dispatch sheets (.xlsx / .xls / .csv / .ods / .pdf) organized as Party → PO → Color. Auto-detects stacked and side-by-side PO tables. PDFs auto-route here from any tab.',
  },
  {
    id: 'stock',
    label: 'Stock & Inventory',
    desc: 'Update warehouse or online item quantities by sellerSkuCode (with auto Roadster/Based detection), or add new items in bulk.',
  },
  {
    id: 'po',
    label: 'Purchase Order',
    desc: 'Upload PDF or Excel to create/update POs. Single PO # merges duplicates. Edit/delete at PO level.',
  },
  {
    id: 'dispatch',
    label: 'Dispatch (PO Gone)',
    desc: 'Upload dated shipment logs to deduct PO balances, warehouse stock, and update the timeline. Shares PO merge logic.',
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
  const [docType, setDocType] = useState<'po' | 'dispatch' | null>(null);
  const kind: ImportKind = tab === 'matrix' || tab === 'scan' ? 'stock' : tab;

  useEffect(() => {
    if (initialTab) {
      setTab(initialTab);
      setResultMsg(null);
      setError(null);
      setDocType(null);
    }
  }, [initialTab]);

  const handleDownloadTemplate = () => {
    const isPoOrDispatch = tab === 'po' || tab === 'dispatch';
    const fileName = isPoOrDispatch ? 'PO' : tab === 'stock' ? 'Stock' : 'PO Matrix';
    onToast(`Downloaded ${fileName} Template (.xlsx)`);
  };

  const handleKindChange = (next: UploadTab) => {
    setTab(next);
    setResultMsg(null);
    setError(null);
    setLastMatrixId(undefined);
    setDocType(null);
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
    setDocType(null);
    if (inputRef.current) inputRef.current.value = '';
  };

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
      } else if (tab === 'po') {
        const res = await applyPOImport(poPreview, parsed.fileName);
        const msg = `Imported POs: ${res.created} created, ${res.updated} updated.`;
        setResultMsg(msg);
        onToast(msg);
      } else if (tab === 'dispatch') {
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
            Scan dispatch bill photos/PDFs for review, or import Excel (`.xlsx`, `.xls`), CSV (`.csv`), and dispatch sheet PDFs.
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
                : tab === 'po'
                  ? 'PO'
                  : 'Dispatch'}{' '}
            Template (.xlsx)
          </button>
        )}
        {['matrix', 'stock'].includes(tab) ? null : (
          <div className="flex items-center gap-2 bg-white border border-slate-200 rounded-lg px-3 py-2">
            <span className="text-sm text-slate-600 font-medium">Document Type:</span>
            <div className="flex gap-1">
              <button
                type="button"
                onClick={() => setDocType('po')}
                className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  docType === 'po' ? 'bg-[#1D4ED8] text-white' : 'bg-white text-slate-700 border border-slate-300'
                }`}
              >
                PO
              </button>
              <button
                type="button"
                onClick={() => setDocType('dispatch')}
                className={`px-3 py-1.5 text-xs font-medium rounded cursor-pointer whitespace-nowrap ${
                  docType === 'dispatch' ? 'bg-[#1D4ED8] text-white' : 'bg-white text-slate-700 border border-slate-300'
                }`}
              >
                Dispatch
              </button>
            </div>
          </div>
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