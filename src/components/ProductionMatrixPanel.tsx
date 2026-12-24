import React, { useEffect, useMemo, useState } from 'react';
import {
  ArrowLeft,
  ChevronDown,
  ChevronRight,
  Download,
  Edit3,
  FileSpreadsheet,
  Pencil,
  Plus,
  ScanLine,
  Search,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import {
  computeSheetMetrics,
  formatNum,
  roundQty,
  todayIso,
  type NavView,
  type ProductionSheet,
  type ProductionSheetEntry,
} from '../types/ledger';
import {
  addSheetEntry,
  createProductionSheetWithEntries,
  deleteProductionSheet,
  deleteSheetEntry,
  fetchEntriesForSheets,
  sanitizeSizes,
  subscribeSheetEntries,
  updateSheetRequired,
} from '../lib/productionSheetService';
import {
  exportPartySheetsExcel,
  exportProductionSheetExcel,
  formatDisplayDate,
} from '../lib/productionMatrixExcel';

interface Props {
  uid: string;
  sheets: ProductionSheet[];
  onNavigate?: (view: NavView) => void;
  onOpenScanner?: () => void;
  onToast: (msg: string) => void;
  readOnly?: boolean;
  initialSheetId?: string | null;
}

interface SheetFormState {
  partyName: string;
  articleName: string;
  color: string;
  poNumber: string;
  sizesText: string;
  requiredBySize: Record<string, string>;
  notes: string;
}

interface RollupTotals {
  requiredTotal: number;
  dispatchedTotal: number;
  pendingBalance: number;
  netBalance: number;
  extraTotal: number;
  billCount: number;
}

interface PoBucket extends RollupTotals {
  key: string;
  poNumber: string;
  partyName: string;
  sheets: ProductionSheet[];
}

interface PartyBucket extends RollupTotals {
  name: string;
  isUnassigned: boolean;
  allSheets: ProductionSheet[];
  pos: PoBucket[];
}

const DEFAULT_SIZES = ['6', '7', '8', '9', '10'];
const UNASSIGNED_PARTY = 'Unassigned Party';

function parseSizeListInput(text: string): string[] {
  return sanitizeSizes(
    text
      .split(/[\s,;/]+/)
      .map((s) => s.trim())
      .filter(Boolean),
  );
}

function getPartyName(sheet: ProductionSheet): string {
  const p = (sheet.partyName || '').trim();
  return p || UNASSIGNED_PARTY;
}

function formatPoBadge(poNumber: string): string {
  const raw = poNumber.trim();
  if (!raw) return 'PO';
  if (/^\d/.test(raw) || /^po[\s#-]/i.test(raw)) return `PO ${raw.replace(/^po[\s#-]+/i, '')}`;
  return raw;
}

function addTotals(acc: RollupTotals, s: ProductionSheet): void {
  acc.requiredTotal = roundQty(acc.requiredTotal + s.requiredTotal);
  acc.dispatchedTotal = roundQty(acc.dispatchedTotal + s.dispatchedTotal);
  acc.pendingBalance = roundQty(acc.pendingBalance + s.pendingBalance);
  acc.netBalance = roundQty(acc.netBalance + s.netBalance);
  if (s.requiredTotal > 0) acc.extraTotal = roundQty(acc.extraTotal + s.extraTotal);
  acc.billCount += s.entryCount;
}

function emptyTotals(): RollupTotals {
  return {
    requiredTotal: 0,
    dispatchedTotal: 0,
    pendingBalance: 0,
    netBalance: 0,
    extraTotal: 0,
    billCount: 0,
  };
}

export const ProductionMatrixPanel: React.FC<Props> = ({
  uid,
  sheets,
  onNavigate,
  onOpenScanner,
  onToast,
  readOnly = false,
  initialSheetId = null,
}) => {
  const [selectedId, setSelectedId] = useState<string | null>(initialSheetId);
  const [search, setSearch] = useState('');
  const [partyFilter, setPartyFilter] = useState<string>('ALL');
  const [collapsedParties, setCollapsedParties] = useState<Record<string, boolean>>({});
  const [collapsedPos, setCollapsedPos] = useState<Record<string, boolean>>({});
  const [exportingParty, setExportingParty] = useState<string | null>(null);
  const [entries, setEntries] = useState<ProductionSheetEntry[]>([]);
  const [entriesLoading, setEntriesLoading] = useState(false);

  // Add Bill form state
  const [billNo, setBillNo] = useState('');
  const [dispatchDate, setDispatchDate] = useState(todayIso());
  const [qtyDraft, setQtyDraft] = useState<Record<string, string>>({});
  const [addingBill, setAddingBill] = useState(false);
  const [billError, setBillError] = useState<string | null>(null);

  // New / Edit Sheet modal state
  const [modalMode, setModalMode] = useState<'create' | 'edit' | null>(null);
  const [sheetForm, setSheetForm] = useState<SheetFormState>({
    partyName: '',
    articleName: '',
    color: '',
    poNumber: '',
    sizesText: DEFAULT_SIZES.join(', '),
    requiredBySize: Object.fromEntries(DEFAULT_SIZES.map((s) => [s, ''])),
    notes: '',
  });
  const [savingSheet, setSavingSheet] = useState(false);
  const [formError, setFormError] = useState<string | null>(null);
  const [confirmDeleteSheet, setConfirmDeleteSheet] = useState(false);
  const [confirmDeletePoKey, setConfirmDeletePoKey] = useState<string | null>(null);

  useEffect(() => {
    if (initialSheetId) setSelectedId(initialSheetId);
  }, [initialSheetId]);

  const activeSheet = useMemo(
    () => sheets.find((s) => s.id === selectedId) || null,
    [sheets, selectedId],
  );

  // Sibling switcher: all sheets in the same Party + PO group, so each PO stays separate
  const siblingContext = useMemo(() => {
    if (!activeSheet) return { label: '', siblings: [] as ProductionSheet[] };
    const pName = getPartyName(activeSheet);
    const po = activeSheet.poNumber.trim();
    const sibs = sheets.filter(
      (s) =>
        getPartyName(s).toLowerCase() === pName.toLowerCase() &&
        s.poNumber.trim().toLowerCase() === po.toLowerCase(),
    );
    return {
      label: pName === UNASSIGNED_PARTY ? formatPoBadge(po) : `${pName} · ${formatPoBadge(po)}`,
      siblings: sibs,
    };
  }, [sheets, activeSheet]);

  useEffect(() => {
    if (!activeSheet || !uid) {
      setEntries([]);
      setEntriesLoading(false);
      return;
    }
    setEntriesLoading(true);
    setBillError(null);
    setConfirmDeleteSheet(false);
    const unsub = subscribeSheetEntries(
      uid,
      activeSheet.id,
      (list) => {
        setEntries(list);
        setEntriesLoading(false);
      },
      (err) => {
        setEntriesLoading(false);
        onToast(err.message);
      },
    );
    return unsub;
  }, [activeSheet?.id, uid]);

  const partyCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const s of sheets) {
      const p = getPartyName(s);
      map.set(p, (map.get(p) || 0) + 1);
    }
    return Array.from(map.entries()).sort((a, b) => {
      if (a[0] === UNASSIGNED_PARTY) return 1;
      if (b[0] === UNASSIGNED_PARTY) return -1;
      return a[0].localeCompare(b[0]);
    });
  }, [sheets]);

  const existingPartyNames = useMemo(
    () => partyCounts.map(([p]) => p).filter((p) => p !== UNASSIGNED_PARTY),
    [partyCounts],
  );

  const existingArticleNames = useMemo(() => {
    const set = new Set<string>();
    sheets.forEach((s) => {
      const a = (s.articleName || '').trim();
      if (a) set.add(a);
    });
    return Array.from(set).sort();
  }, [sheets]);

  const filteredSheets = useMemo(() => {
    const q = search.trim().toLowerCase();
    return sheets.filter((s) => {
      if (partyFilter !== 'ALL' && getPartyName(s) !== partyFilter) return false;
      if (!q) return true;
      return (
        (s.partyName || '').toLowerCase().includes(q) ||
        (s.articleName || '').toLowerCase().includes(q) ||
        s.poNumber.toLowerCase().includes(q) ||
        s.color.toLowerCase().includes(q)
      );
    });
  }, [sheets, search, partyFilter]);

  const groupedParties = useMemo((): PartyBucket[] => {
    const pMap = new Map<string, PartyBucket>();
    const poMapByParty = new Map<string, Map<string, PoBucket>>();

    for (const s of filteredSheets) {
      const pName = getPartyName(s);
      const isUnassigned = pName === UNASSIGNED_PARTY;
      let party = pMap.get(pName);
      if (!party) {
        party = {
          name: pName,
          isUnassigned,
          allSheets: [],
          pos: [],
          ...emptyTotals(),
        };
        pMap.set(pName, party);
        poMapByParty.set(pName, new Map());
      }
      party.allSheets.push(s);
      addTotals(party, s);

      const poNumber = s.poNumber.trim() || 'No PO';
      const poKey = poNumber.toLowerCase();
      const sub = poMapByParty.get(pName)!;
      let bucket = sub.get(poKey);
      if (!bucket) {
        bucket = {
          key: `${pName}::${poKey}`,
          poNumber: s.poNumber.trim(),
          partyName: pName,
          sheets: [],
          ...emptyTotals(),
        };
        sub.set(poKey, bucket);
      }
      bucket.sheets.push(s);
      addTotals(bucket, s);
    }

    const out = Array.from(pMap.values()).map((party) => {
      const sub = poMapByParty.get(party.name);
      party.pos = sub
        ? Array.from(sub.values()).sort((a, b) =>
            a.poNumber.localeCompare(b.poNumber, undefined, { numeric: true }),
          )
        : [];
      return party;
    });

    return out.sort((a, b) => {
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return a.name.localeCompare(b.name);
    });
  }, [filteredSheets]);

  const liveMetrics = useMemo(() => {
    if (!activeSheet) return null;
    return computeSheetMetrics(activeSheet.sizes, activeSheet.requiredBySize, entries);
  }, [activeSheet, entries]);

  const draftRowTotal = useMemo(() => {
    if (!activeSheet) return 0;
    return roundQty(
      activeSheet.sizes.reduce((sum, sz) => {
        const n = Number(qtyDraft[sz] || 0);
        return sum + (Number.isFinite(n) && n > 0 ? n : 0);
      }, 0),
    );
  }, [activeSheet, qtyDraft]);

  const modalSizes = useMemo(() => parseSizeListInput(sheetForm.sizesText), [sheetForm.sizesText]);

  const modalReqTotal = useMemo(
    () =>
      roundQty(
        modalSizes.reduce((sum, sz) => {
          const n = Number(sheetForm.requiredBySize[sz] || 0);
          return sum + (Number.isFinite(n) && n > 0 ? n : 0);
        }, 0),
      ),
    [modalSizes, sheetForm.requiredBySize],
  );

  const openCreateModal = (
    presetParty = '',
    presetArticle = '',
    presetSizes: string[] = DEFAULT_SIZES,
    presetPo = '',
  ) => {
    setFormError(null);
    setSheetForm({
      partyName: presetParty === UNASSIGNED_PARTY ? '' : presetParty,
      articleName: presetArticle,
      color: '',
      poNumber: presetPo,
      sizesText: presetSizes.join(', '),
      requiredBySize: Object.fromEntries(presetSizes.map((s) => [s, ''])),
      notes: '',
    });
    setModalMode('create');
  };

  const openEditModal = (sheet: ProductionSheet) => {
    setFormError(null);
    setSheetForm({
      partyName: sheet.partyName || '',
      articleName: sheet.articleName || '',
      color: sheet.color,
      poNumber: sheet.poNumber,
      sizesText: sheet.sizes.join(', '),
      requiredBySize: Object.fromEntries(
        sheet.sizes.map((s) => [s, sheet.requiredBySize[s] ? String(sheet.requiredBySize[s]) : '']),
      ),
      notes: sheet.notes || '',
    });
    setModalMode('edit');
  };

  const handleSaveSheet = async (e: React.FormEvent) => {
    e.preventDefault();
    setFormError(null);
    if (!sheetForm.color.trim()) {
      setFormError('Enter a color (e.g. Black, Night Watch, Brown).');
      return;
    }
    if (!sheetForm.poNumber.trim()) {
      setFormError('Enter a PO number or label (e.g. 67, Priority).');
      return;
    }
    if (modalSizes.length === 0) {
      setFormError('Enter at least one size (e.g. 6, 7, 8, 9, 10).');
      return;
    }
    const reqMap: Record<string, number> = {};
    for (const sz of modalSizes) {
      const n = Number(sheetForm.requiredBySize[sz] || 0);
      reqMap[sz] = Number.isFinite(n) && n > 0 ? roundQty(n) : 0;
    }

    setSavingSheet(true);
    try {
      const label = [
        sheetForm.partyName.trim(),
        sheetForm.articleName.trim(),
        sheetForm.color.trim(),
        formatPoBadge(sheetForm.poNumber.trim()),
      ]
        .filter(Boolean)
        .join(' · ');
      if (modalMode === 'create') {
        const newId = await createProductionSheetWithEntries({
          partyName: sheetForm.partyName.trim(),
          articleName: sheetForm.articleName.trim(),
          color: sheetForm.color.trim(),
          poNumber: sheetForm.poNumber.trim(),
          sizes: modalSizes,
          requiredBySize: reqMap,
          notes: sheetForm.notes.trim(),
        });
        setModalMode(null);
        setSelectedId(newId);
        onToast(`Created ${label}`);
      } else if (modalMode === 'edit' && activeSheet) {
        await updateSheetRequired(
          activeSheet.id,
          {
            partyName: sheetForm.partyName.trim(),
            articleName: sheetForm.articleName.trim(),
            color: sheetForm.color.trim(),
            poNumber: sheetForm.poNumber.trim(),
            sizes: modalSizes,
            requiredBySize: reqMap,
            notes: sheetForm.notes.trim(),
          },
          entries,
        );
        setModalMode(null);
        onToast(`Updated ${label}`);
      }
    } catch (err) {
      setFormError(err instanceof Error ? err.message : 'Unable to save sheet.');
    } finally {
      setSavingSheet(false);
    }
  };

  const openEditModalAtPoLevel = (po: PoBucket, partyName: string) => {
    const presetSizes = po.sheets.length > 0 ? po.sheets[0].sizes : DEFAULT_SIZES;
    const presetArticle = Array.from(
      new Set(po.sheets.map((s) => (s.articleName || '').trim()).filter(Boolean)),
    )[0];
    openCreateModal(partyName, presetArticle, presetSizes, po.poNumber);
    setSheetForm({
      partyName: partyName,
      articleName: presetArticle,
      color: po.sheets.length > 0 ? po.sheets[0].color : '',
      poNumber: po.poNumber,
      sizesText: presetSizes.join(', '),
      requiredBySize: Object.fromEntries(
        presetSizes.map((s) => [s, po.sheets.length > 0 ? String(po.sheets[0].requiredBySize[s] || '') : '']),
      ),
      notes: '',
    });
  };

  const handleDeletePo = async (po: PoBucket) => {
    try {
      // Delete all sheets in this PO bucket
      for (const sheet of po.sheets) {
        await deleteProductionSheet(sheet.id);
      }
      onToast(`Deleted PO ${po.poNumber} (${po.sheets.length} sheets)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Unable to delete PO.');
    } finally {
      setConfirmDeletePoKey(null);
    }
  };

  const handleAddBill = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeSheet) return;
    setBillError(null);
    if (!billNo.trim()) {
      setBillError('Enter a Bill No.');
      return;
    }
    const qtyMap: Record<string, number> = {};
    let total = 0;
    for (const sz of activeSheet.sizes) {
      const raw = qtyDraft[sz] || '';
      const n = Number(raw);
      if (raw !== '' && (!Number.isFinite(n) || n < 0)) {
        setBillError(`Invalid quantity for size ${sz}.`);
        return;
      }
      qtyMap[sz] = n > 0 ? roundQty(n) : 0;
      total += qtyMap[sz];
    }
    if (total <= 0) {
      setBillError('Enter a quantity for at least one size.');
      return;
    }

    setAddingBill(true);
    try {
      await addSheetEntry(activeSheet, {
        billNo: billNo.trim(),
        dispatchDate,
        qtyBySize: qtyMap,
      });
      setBillNo('');
      setQtyDraft({});
      onToast(`Added Bill #${billNo.trim()} (${formatNum(total)} pcs)`);
    } catch (err) {
      setBillError(err instanceof Error ? err.message : 'Could not add bill.');
    } finally {
      setAddingBill(false);
    }
  };

  const handleDeleteEntry = async (entry: ProductionSheetEntry) => {
    if (!activeSheet) return;
    try {
      await deleteSheetEntry(activeSheet, entry.id);
      onToast(`Removed Bill #${entry.billNo}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not delete bill.');
    }
  };

  const handleDeleteSheet = async () => {
    if (!activeSheet) return;
    try {
      await deleteProductionSheet(activeSheet.id);
      setSelectedId(null);
      setConfirmDeleteSheet(false);
      onToast(`Deleted ${activeSheet.color} · ${formatPoBadge(activeSheet.poNumber)}`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not delete sheet.');
    }
  };

  const handleExportSheet = () => {
    if (!activeSheet) return;
    const name = exportProductionSheetExcel(activeSheet, entries);
    onToast(`Downloaded ${name}`);
  };

  const handleExportParty = async (party: PartyBucket) => {
    if (!uid || party.allSheets.length === 0 || exportingParty) return;
    setExportingParty(party.name);
    try {
      const entriesBySheetId = await fetchEntriesForSheets(
        uid,
        party.allSheets.map((s) => s.id),
      );
      const name = exportPartySheetsExcel(
        party.isUnassigned ? 'PO_Sheets' : party.name,
        party.allSheets,
        entriesBySheetId,
      );
      onToast(`Downloaded ${name} (${party.allSheets.length} tabs)`);
    } catch (err) {
      onToast(err instanceof Error ? err.message : 'Could not export party workbook.');
    } finally {
      setExportingParty(null);
    }
  };

  const allCollapsed =
    groupedParties.length > 0 && groupedParties.every((p) => collapsedParties[p.name]);

  const setAllCollapsed = (collapsed: boolean) => {
    const nextParties: Record<string, boolean> = {};
    const nextPos: Record<string, boolean> = {};
    for (const p of groupedParties) {
      nextParties[p.name] = collapsed;
      for (const po of p.pos) nextPos[po.key] = collapsed;
    }
    setCollapsedParties(nextParties);
    setCollapsedPos(nextPos);
  };

  // Detail View: Exact Excel-style Size-Matrix Table with Sibling Switcher
  if (activeSheet && liveMetrics) {
    const sizes = activeSheet.sizes;
    const partyLabel = (activeSheet.partyName || '').trim();
    const articleLabel = (activeSheet.articleName || '').trim();
    return (
      <div className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <button
            type="button"
            onClick={() => setSelectedId(null)}
            className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer whitespace-nowrap"
          >
            <ArrowLeft className="w-3.5 h-3.5" />
            All Parties &amp; PO Sheets
          </button>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleExportSheet}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
            >
              <Download className="w-3.5 h-3.5 text-emerald-700" />
              Export Excel
            </button>
            {!readOnly && (
              <>
                <button
                  type="button"
                  onClick={() => openEditModal(activeSheet)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                >
                  <Pencil className="w-3.5 h-3.5" />
                  Edit PO / Req.
                </button>
                {!confirmDeleteSheet ? (
                  <button
                    type="button"
                    onClick={() => setConfirmDeleteSheet(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-rose-700 rounded-md hover:bg-rose-50 cursor-pointer whitespace-nowrap"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Delete
                  </button>
                ) : (
                  <div className="inline-flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={handleDeleteSheet}
                      className="px-3 py-1.5 text-xs font-semibold bg-rose-700 text-white rounded-md hover:bg-rose-800 cursor-pointer whitespace-nowrap"
                    >
                      Confirm Delete
                    </button>
                    <button
                      type="button"
                      onClick={() => setConfirmDeleteSheet(false)}
                      className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                    >
                      Cancel
                    </button>
                  </div>
                )}
              </>
            )}
          </div>
        </div>

        {/* Sibling Colors / PO Switcher Bar */}
        {(siblingContext.siblings.length > 1 || articleLabel || partyLabel) && (
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-2.5 flex flex-wrap items-center gap-2">
            <span className="text-xs font-semibold text-slate-500 mr-1">{siblingContext.label}:</span>
            {siblingContext.siblings.map((sib) => {
              const isCur = sib.id === activeSheet.id;
              return (
                <button
                  key={sib.id}
                  type="button"
                  onClick={() => setSelectedId(sib.id)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1 text-xs rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                    isCur
                      ? 'bg-[#1D4ED8] text-white border-[#1D4ED8] font-semibold'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-400'
                  }`}
                >
                  <span className="truncate">
                    {(sib.articleName || '').trim() ? `${(sib.articleName || '').trim()} · ${sib.color}` : sib.color}
                  </span>
                  <span
                    className={`font-mono text-[10px] px-1 rounded ${
                      isCur ? 'bg-[#FEF08A] text-slate-900 font-bold' : 'bg-[#FEF9C3] text-slate-800'
                    }`}
                  >
                    {formatPoBadge(sib.poNumber)}
                  </span>
                </button>
              );
            })}
            {!readOnly && (
              <button
                type="button"
                onClick={() =>
                  openCreateModal(
                    partyLabel,
                    articleLabel,
                    activeSheet.sizes,
                    activeSheet.poNumber,
                  )
                }
                className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-medium text-[#1D4ED8] hover:bg-blue-50 rounded-md cursor-pointer whitespace-nowrap"
              >
                <Plus className="w-3 h-3" />
                Add Color to PO
              </button>
            )}
          </div>
        )}

        {/* Summary Strip */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-3">
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-medium text-slate-500">Required Qty</div>
            <div className="font-mono text-lg font-bold tabular-nums text-slate-900 mt-0.5">
              {formatNum(liveMetrics.requiredTotal)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-medium text-slate-500">Total Sent ({entries.length} bills)</div>
            <div className="font-mono text-lg font-bold tabular-nums text-[#1D4ED8] mt-0.5">
              {formatNum(liveMetrics.dispatchedTotal)}
            </div>
          </div>
          <div className="bg-white border border-slate-200 rounded-lg px-4 py-3">
            <div className="text-[11px] font-medium text-slate-500">Actual Balance</div>
            <div className="font-mono text-lg font-bold tabular-nums text-slate-900 mt-0.5">
              {formatNum(liveMetrics.pendingBalance)}
            </div>
            <div className="text-[10px] text-slate-400">Net: {formatNum(liveMetrics.netBalance)}</div>
          </div>
          <div
            className={`border rounded-lg px-4 py-3 ${
              liveMetrics.requiredTotal > 0 && liveMetrics.extraTotal > 0
                ? 'bg-rose-50 border-rose-200'
                : 'bg-white border-slate-200'
            }`}
          >
            <div className="text-[11px] font-medium text-slate-500">Extra Sent</div>
            <div
              className={`font-mono text-lg font-bold tabular-nums mt-0.5 ${
                liveMetrics.requiredTotal > 0 && liveMetrics.extraTotal > 0
                  ? 'text-rose-700'
                  : 'text-slate-400'
              }`}
            >
              {liveMetrics.requiredTotal > 0 && liveMetrics.extraTotal > 0
                ? `-${formatNum(liveMetrics.extraTotal)}`
                : '0'}
            </div>
            {liveMetrics.requiredTotal > 0 && liveMetrics.extraTotal > 0 ? (
              <div className="text-[10px] text-rose-700">Over-dispatched across sizes</div>
            ) : liveMetrics.requiredTotal === 0 ? (
              <div className="text-[10px] text-slate-400">No PO required target set</div>
            ) : null}
          </div>
        </div>

        {/* Exact Excel-style Matrix Table */}
        {activeSheet.notes && (
          <div className="bg-slate-50 border border-slate-200 rounded-lg px-4 py-2 text-xs text-slate-700">
            {activeSheet.notes}
          </div>
        )}
        <div className="bg-white border border-slate-900/20 rounded-lg overflow-hidden shadow-xs">
          <div className="overflow-x-auto">
            <table className="w-full border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-300">
                  <th
                    colSpan={3 + sizes.length}
                    className="py-2.5 px-4 text-center font-display text-base font-bold tracking-tight text-slate-900 bg-white border-r border-slate-300"
                  >
                    {articleLabel && (
                      <span className="text-slate-500 font-semibold mr-2">{articleLabel} —</span>
                    )}
                    <span>{activeSheet.color}</span>
                    {partyLabel && (
                      <span className="ml-2 text-xs font-normal text-slate-500">· {partyLabel}</span>
                    )}
                  </th>
                  <th
                    className="py-2.5 px-3 text-center font-mono text-base font-bold text-slate-900 bg-[#FEF08A] border-l border-slate-300 whitespace-nowrap"
                    title="PO Number / Label"
                  >
                    {activeSheet.poNumber}
                  </th>
                  {!readOnly && <th className="w-9 bg-slate-50 border-l border-slate-200" />}
                </tr>

                <tr className="border-b border-slate-300 bg-slate-50/90 text-slate-900">
                  <th rowSpan={3} className="px-2.5 py-2 font-semibold text-center border-r border-slate-300 whitespace-nowrap w-14">
                    Sr.<br />No.
                  </th>
                  <th rowSpan={3} className="px-2.5 py-2 font-semibold text-center border-r border-slate-300 whitespace-nowrap min-w-[120px]">
                    Bill<br />No.
                  </th>
                  <th rowSpan={3} className="px-3 py-2 font-semibold text-center border-r border-slate-300 whitespace-nowrap w-28">
                    Dispatch<br />Date
                  </th>
                  <th
                    colSpan={sizes.length}
                    className="px-2 py-1.5 font-bold text-center border-b border-r border-slate-300 text-xs uppercase tracking-wider text-slate-700"
                  >
                    Size
                  </th>
                  <th rowSpan={2} className="px-3 py-2 font-bold text-center border-b border-slate-300 whitespace-nowrap w-24">
                    Total
                  </th>
                  {!readOnly && <th rowSpan={3} className="w-9 bg-slate-50 border-l border-slate-200" />}
                </tr>

                <tr className="border-b border-slate-300 bg-slate-50 text-slate-900">
                  {sizes.map((sz) => (
                    <th key={sz} className="px-2.5 py-1.5 font-mono font-bold text-center border-r border-slate-300 min-w-[60px]">
                      {sz}
                    </th>
                  ))}
                </tr>

                <tr className="border-b-2 border-slate-400 bg-slate-100/80 text-slate-900">
                  {sizes.map((sz) => (
                    <th
                      key={sz}
                      className="px-2.5 py-1.5 font-mono font-bold italic text-center tabular-nums border-r border-slate-300"
                      title={`Required qty for size ${sz}`}
                    >
                      {formatNum(activeSheet.requiredBySize[sz] || 0)}
                    </th>
                  ))}
                  <th className="px-3 py-1.5 font-mono font-bold italic text-center tabular-nums bg-slate-100">
                    {formatNum(liveMetrics.requiredTotal)}
                  </th>
                </tr>
              </thead>

              <tbody className="divide-y divide-slate-200">
                {entriesLoading ? (
                  <tr>
                    <td colSpan={sizes.length + (readOnly ? 4 : 5)} className="px-4 py-8 text-center text-slate-500">
                      Loading dispatch bills...
                    </td>
                  </tr>
                ) : entries.length === 0 ? (
                  <tr>
                    <td colSpan={sizes.length + (readOnly ? 4 : 5)} className="px-4 py-8 text-center text-slate-500">
                      No dispatch bills added yet. Use the form below to log a bill.
                    </td>
                  </tr>
                ) : (
                  entries.map((entry, idx) => (
                    <tr key={entry.id} className="hover:bg-blue-50/30 transition-colors">
                      <td className="px-2.5 py-2 text-center font-mono font-semibold text-slate-700 border-r border-slate-200 tabular-nums">
                        {entry.srNo || idx + 1}
                      </td>
                      <td className="px-2.5 py-2 text-center border-r border-slate-200 whitespace-nowrap">
                        <div className="font-mono font-semibold text-slate-900 tabular-nums">{entry.billNo}</div>
                        {entry.notes && (
                          <div className="text-[10px] text-slate-500 font-normal truncate max-w-[200px] mx-auto" title={entry.notes}>
                            {entry.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2 text-center font-mono font-medium text-slate-800 border-r border-slate-200 whitespace-nowrap">
                        {formatDisplayDate(entry.dispatchDate)}
                      </td>
                      {sizes.map((sz) => {
                        const q = entry.qtyBySize[sz] || 0;
                        return (
                          <td key={sz} className="px-2.5 py-2 text-center font-mono tabular-nums text-slate-800 border-r border-slate-200">
                            {q > 0 ? formatNum(q) : ''}
                          </td>
                        );
                      })}
                      <td className="px-3 py-2 text-center font-mono font-semibold italic tabular-nums text-slate-900 bg-slate-50/50">
                        {formatNum(entry.rowTotal)}
                      </td>
                      {!readOnly && (
                        <td className="px-1.5 py-2 text-center border-l border-slate-200">
                          <button
                            type="button"
                            onClick={() => handleDeleteEntry(entry)}
                            className="p-1 text-slate-300 hover:text-rose-700 rounded cursor-pointer"
                            title={`Remove Bill #${entry.billNo}`}
                            aria-label={`Remove Bill ${entry.billNo}`}
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      )}
                    </tr>
                  ))
                )}

                <tr className="border-t border-slate-300 bg-slate-50/80 text-slate-600">
                  <td colSpan={3} className="px-3 py-1.5 text-center text-[11px] font-medium border-r border-slate-300">
                    Total Sent
                  </td>
                  {sizes.map((sz) => (
                    <td key={sz} className="px-2.5 py-1.5 text-center font-mono text-[11px] font-medium tabular-nums border-r border-slate-200">
                      {formatNum(liveMetrics.sentBySize[sz] || 0)}
                    </td>
                  ))}
                  <td className="px-3 py-1.5 text-center font-mono text-[11px] font-semibold tabular-nums text-slate-700">
                    {formatNum(liveMetrics.dispatchedTotal)}
                  </td>
                  {!readOnly && <td className="border-l border-slate-200" />}
                </tr>

                <tr className="border-t-2 border-slate-400 bg-white font-bold">
                  <td colSpan={3} className="px-3 py-2 text-center italic text-sm text-slate-900 border-r border-slate-300">
                    Balance
                  </td>
                  {sizes.map((sz) => {
                    const bal = liveMetrics.balanceBySize[sz] ?? 0;
                    const noReq = liveMetrics.requiredTotal === 0;
                    const isExtra = !noReq && bal < 0;
                    return (
                      <td
                        key={sz}
                        className={`px-2.5 py-2 text-center font-mono italic text-sm tabular-nums border-r border-slate-300 ${
                          noReq
                            ? 'text-slate-400'
                            : isExtra
                              ? 'bg-rose-100 text-rose-800'
                              : bal === 0
                                ? 'bg-emerald-50 text-emerald-800'
                                : 'text-slate-900'
                        }`}
                        title={
                          noReq
                            ? 'No PO required qty set'
                            : isExtra
                              ? `Sent ${formatNum(Math.abs(bal))} extra for size ${sz}`
                              : `${formatNum(bal)} remaining for size ${sz}`
                        }
                      >
                        {noReq ? '—' : formatNum(bal)}
                      </td>
                    );
                  })}
                  <td className="px-3 py-2 text-center font-mono italic text-sm tabular-nums text-slate-900 bg-slate-50">
                    {liveMetrics.requiredTotal === 0 ? '—' : formatNum(liveMetrics.netBalance)}
                  </td>
                  {!readOnly && <td className="border-l border-slate-200 bg-slate-50" />}
                </tr>

                <tr className="border-t border-slate-300 bg-slate-50/70">
                  <td colSpan={3 + sizes.length} className="px-3 py-2 text-right text-[11px] font-medium text-slate-500 border-r border-slate-300">
                    Actual Balance (pending only, excluding extra sent)
                  </td>
                  <td className="px-3 py-2 text-center font-mono font-bold italic text-sm tabular-nums text-slate-900 bg-white">
                    {formatNum(liveMetrics.pendingBalance)}
                  </td>
                  {!readOnly && <td className="border-l border-slate-200" />}
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        {/* Inline Add Bill Row Form */}
        {!readOnly && (
          <form onSubmit={handleAddBill} className="bg-white border border-slate-200 rounded-lg p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-xs font-semibold text-slate-900">
                Add Bill / Dispatch Row to {articleLabel ? `${articleLabel} — ` : ''}{activeSheet.color} · {formatPoBadge(activeSheet.poNumber)}
              </div>
              <div className="text-xs font-mono text-slate-600 tabular-nums">
                Row Total: <strong className="text-slate-900">{formatNum(draftRowTotal)}</strong>
              </div>
            </div>

            {billError && (
              <div className="text-xs text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
                {billError}
              </div>
            )}

            <div className="grid grid-cols-2 sm:grid-cols-4 md:flex md:flex-wrap items-end gap-2.5">
              <div className="md:w-24">
                <label className="block text-[10px] font-medium text-slate-600 mb-1">Bill No.</label>
                <input
                  value={billNo}
                  onChange={(e) => setBillNo(e.target.value)}
                  placeholder="e.g. 295"
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              <div className="md:w-36">
                <label className="block text-[10px] font-medium text-slate-600 mb-1">Dispatch Date</label>
                <input
                  type="date"
                  value={dispatchDate}
                  onChange={(e) => setDispatchDate(e.target.value)}
                  className="w-full px-2.5 py-1.5 text-xs font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                />
              </div>
              {sizes.map((sz) => (
                <div key={sz} className="md:w-20">
                  <label className="block text-[10px] font-semibold text-slate-700 mb-1 text-center font-mono">
                    Size {sz}
                  </label>
                  <input
                    type="number"
                    min="0"
                    step="any"
                    value={qtyDraft[sz] || ''}
                    onChange={(e) => setQtyDraft((prev) => ({ ...prev, [sz]: e.target.value }))}
                    placeholder="0"
                    className="w-full px-2 py-1.5 text-xs font-mono text-center border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                  />
                </div>
              ))}
              <button
                type="submit"
                disabled={addingBill}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer whitespace-nowrap h-[30px]"
              >
                <Plus className="w-3.5 h-3.5" />
                {addingBill ? 'Saving...' : 'Add Bill'}
              </button>
            </div>
          </form>
        )}

        {modalMode && (
          <SheetFormModal
            mode={modalMode}
            form={sheetForm}
            sizes={modalSizes}
            reqTotal={modalReqTotal}
            existingParties={existingPartyNames}
            existingArticles={existingArticleNames}
            saving={savingSheet}
            error={formError}
            onChange={setSheetForm}
            onClose={() => setModalMode(null)}
            onSubmit={handleSaveSheet}
          />
        )}
      </div>
    );
  }

  // Expandable Hierarchy: Party -> Separate PO -> Color Cards
  return (
    <div className="space-y-4">
      <div className="bg-white border border-slate-200 rounded-lg p-3 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="relative flex-1 min-w-[200px]">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Search party, article, color, or PO #..."
              className="w-full pl-9 pr-3 py-1.5 text-sm bg-slate-50 border border-slate-200 rounded-md focus:outline-none focus:bg-white focus:border-[#1D4ED8]"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2">
            {groupedParties.length > 0 && (
              <button
                type="button"
                onClick={() => setAllCollapsed(!allCollapsed)}
                className="px-2.5 py-1.5 text-xs font-medium text-slate-600 hover:text-slate-900 border border-slate-200 rounded-md bg-slate-50 cursor-pointer whitespace-nowrap"
              >
                {allCollapsed ? 'Expand All' : 'Collapse All'}
              </button>
            )}
            {!readOnly && (
              <>
                {onOpenScanner && (
                  <button
                    type="button"
                    onClick={onOpenScanner}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    <ScanLine className="w-3.5 h-3.5 text-emerald-700" />
                    Scan Bill
                  </button>
                )}
                {onNavigate && (
                  <button
                    type="button"
                    onClick={() => onNavigate('upload')}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer whitespace-nowrap"
                  >
                    <Upload className="w-3.5 h-3.5 text-[#1D4ED8]" />
                    Upload Excel / CSV
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => openCreateModal(partyFilter === 'ALL' ? '' : partyFilter)}
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                >
                  <Plus className="w-3.5 h-3.5" />
                  New Size Sheet
                </button>
              </>
            )}
          </div>
        </div>

        {/* Party Filter Tabs */}
        {partyCounts.length > 1 && (
          <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setPartyFilter('ALL')}
              className={`px-2.5 py-1 text-xs rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                partyFilter === 'ALL'
                  ? 'bg-[#1D4ED8] text-white border-[#1D4ED8] font-semibold'
                  : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-300'
              }`}
            >
              All Parties ({sheets.length})
            </button>
            {partyCounts.map(([pName, count]) => (
              <button
                key={pName}
                type="button"
                onClick={() => setPartyFilter(pName)}
                className={`px-2.5 py-1 text-xs rounded-md border transition-colors cursor-pointer whitespace-nowrap ${
                  partyFilter === pName
                    ? 'bg-[#1D4ED8] text-white border-[#1D4ED8] font-semibold'
                    : 'bg-slate-50 text-slate-700 border-slate-200 hover:border-slate-300'
                }`}
              >
                {pName} ({count})
              </button>
            ))}
          </div>
        )}
      </div>

      {groupedParties.length === 0 ? (
        <div className="bg-white border border-dashed border-slate-300 rounded-lg p-12 text-center space-y-3">
          <FileSpreadsheet className="w-8 h-8 text-slate-400 mx-auto" />
          <div className="text-sm font-semibold text-slate-900">
            No PO Size-Matrix Sheets yet
          </div>
          <p className="text-xs text-slate-600 max-w-md mx-auto leading-relaxed">
            Upload your Party dispatch sheets (`.xlsx`, `.xls`, `.csv`, `.ods`, or `.pdf`) through <strong>Upload Data</strong>. Sheets are kept as <strong>Party → separate PO → Color</strong> so every company and PO stays distinct. Click any PO or color on the home board to open its full size sheet.
          </p>
          {!readOnly && (
            <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
              {onOpenScanner && (
                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-emerald-700 text-white rounded-md hover:bg-emerald-800 cursor-pointer"
                >
                  <ScanLine className="w-3.5 h-3.5" />
                  Scan Dispatch Bill
                </button>
              )}
              {onNavigate && (
                <button
                  type="button"
                  onClick={() => onNavigate('upload')}
                  className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer"
                >
                  <Upload className="w-3.5 h-3.5" />
                  Upload Excel / CSV
                </button>
              )}
              <button
                type="button"
                onClick={() => openCreateModal()}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-medium bg-white border border-slate-300 text-slate-800 rounded-md hover:bg-slate-50 cursor-pointer"
              >
                <Plus className="w-3.5 h-3.5" />
                Create Manually
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-4">
          {groupedParties.map((party) => {
            const pCollapsed = Boolean(collapsedParties[party.name]);
            const pPct =
              party.requiredTotal > 0
                ? Math.min(100, Math.round((party.dispatchedTotal / party.requiredTotal) * 100))
                : 0;

            return (
              <div
                key={party.name}
                className="bg-white border border-slate-300 rounded-lg overflow-hidden"
              >
                {/* Level 1: Party Header */}
                <div className="px-4 py-3 bg-slate-100/80 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <button
                    type="button"
                    onClick={() =>
                      setCollapsedParties((prev) => ({ ...prev, [party.name]: !prev[party.name] }))
                    }
                    className="flex items-center gap-2.5 text-left min-w-0 flex-1 cursor-pointer"
                  >
                    {pCollapsed ? (
                      <ChevronRight className="w-4 h-4 text-slate-600 shrink-0" />
                    ) : (
                      <ChevronDown className="w-4 h-4 text-slate-600 shrink-0" />
                    )}
                    <div className="min-w-0">
                      <div className="font-display text-base font-bold text-slate-900 truncate">
                        {party.name}
                      </div>
                      <div className="text-[11px] text-slate-600 font-mono">
                        {party.pos.length} {party.pos.length === 1 ? 'PO' : 'POs'} ·{' '}
                        {party.allSheets.length} {party.allSheets.length === 1 ? 'sheet' : 'sheets'} ·{' '}
                        {party.billCount} bills
                      </div>
                    </div>
                  </button>

                  <div className="flex flex-wrap items-center gap-3 text-xs font-mono tabular-nums">
                    <div>
                      <span className="text-[10px] font-sans text-slate-500 mr-1">Req</span>
                      <strong className="text-slate-900">{formatNum(party.requiredTotal)}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] font-sans text-slate-500 mr-1">Sent</span>
                      <strong className="text-[#1D4ED8]">{formatNum(party.dispatchedTotal)}</strong>
                    </div>
                    <div>
                      <span className="text-[10px] font-sans text-slate-500 mr-1">Bal</span>
                      <strong className="text-slate-900">{formatNum(party.pendingBalance)}</strong>
                    </div>
                    {party.extraTotal > 0 && (
                      <span className="text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded text-[11px] font-semibold">
                        Extra -{formatNum(party.extraTotal)}
                      </span>
                    )}
                    <div className="hidden sm:flex items-center gap-1.5 w-20">
                      <div className="flex-1 h-1.5 bg-slate-200 rounded overflow-hidden">
                        <div
                          className={`h-full ${party.pendingBalance <= 0 && party.requiredTotal > 0 ? 'bg-emerald-600' : 'bg-[#1D4ED8]'}`}
                          style={{ width: `${pPct}%` }}
                        />
                      </div>
                      <span className="text-[10px] text-slate-500 w-7 text-right">{pPct}%</span>
                    </div>
                    <button
                      type="button"
                      disabled={exportingParty === party.name}
                      onClick={() => handleExportParty(party)}
                      className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-sans font-medium bg-white border border-slate-300 text-slate-800 rounded hover:bg-slate-50 disabled:opacity-50 cursor-pointer whitespace-nowrap"
                    >
                      <Download className="w-3 h-3 text-emerald-700" />
                      {exportingParty === party.name ? 'Exporting...' : 'Export Excel'}
                    </button>
                  </div>
                </div>

                {!pCollapsed && (
                  <div className="p-3.5 space-y-3.5">
                    {party.pos.map((po) => {
                      const poCollapsed = Boolean(collapsedPos[po.key]);
                      const poPct =
                        po.requiredTotal > 0
                          ? Math.min(100, Math.round((po.dispatchedTotal / po.requiredTotal) * 100))
                          : 0;
                      const articles = Array.from(
                        new Set(po.sheets.map((s) => (s.articleName || '').trim()).filter(Boolean)),
                      );
                      const presetArticle = articles.length === 1 ? articles[0] : '';
                      const presetSizes = po.sheets[0]?.sizes || DEFAULT_SIZES;
                      return (
                        <div
                          key={po.key}
                          className="border border-slate-200 rounded-lg overflow-hidden bg-slate-50/50"
                        >
                          {/* Level 2: Separate PO Header */}
                          <div className="px-3.5 py-2.5 bg-white border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                            <button
                              type="button"
                              onClick={() =>
                                setCollapsedPos((prev) => ({
                                  ...prev,
                                  [po.key]: !prev[po.key],
                                }))
                              }
                              className="flex items-center gap-2 text-left min-w-0 flex-1 cursor-pointer"
                            >
                              {poCollapsed ? (
                                <ChevronRight className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              ) : (
                                <ChevronDown className="w-3.5 h-3.5 text-slate-500 shrink-0" />
                              )}
                              <span className="px-2 py-0.5 rounded bg-[#FEF08A] border border-amber-300 font-mono text-xs font-bold text-slate-900 whitespace-nowrap">
                                {formatPoBadge(po.poNumber)}
                              </span>
                              <span className="text-[11px] text-slate-500 font-mono truncate">
                                {po.sheets.length} {po.sheets.length === 1 ? 'color' : 'colors'} ·{' '}
                                {po.billCount} bills
                              </span>
                            </button>

                            <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono tabular-nums">
                              <span>
                                <span className="text-slate-500 font-sans mr-1">Req</span>
                                <strong className="text-slate-900">{formatNum(po.requiredTotal)}</strong>
                              </span>
                              <span>
                                <span className="text-slate-500 font-sans mr-1">Sent</span>
                                <strong className="text-[#1D4ED8]">{formatNum(po.dispatchedTotal)}</strong>
                              </span>
                              <span>
                                <span className="text-slate-500 font-sans mr-1">Bal</span>
                                <strong className="text-slate-900">{formatNum(po.pendingBalance)}</strong>
                              </span>
                              {po.extraTotal > 0 && (
                                <span className="text-rose-700 bg-rose-100 px-1.5 py-0.5 rounded font-semibold">
                                  -{formatNum(po.extraTotal)}
                                </span>
                              )}
                              <div className="hidden sm:flex items-center gap-1 w-16">
                                <div className="flex-1 h-1.5 bg-slate-200 rounded overflow-hidden">
                                  <div
                                    className={`h-full ${po.pendingBalance <= 0 && po.requiredTotal > 0 ? 'bg-emerald-600' : 'bg-[#1D4ED8]'}`}
                                    style={{ width: `${poPct}%` }}
                                  />
                                </div>
                                <span className="text-[10px] text-slate-500 w-6 text-right">{poPct}%</span>
                              </div>
                              {!readOnly && (
                                <button
                                  type="button"
                                  onClick={() =>
                                    openCreateModal(
                                      party.name,
                                      presetArticle,
                                      presetSizes,
                                      po.poNumber,
                                    )
                                  }
                                  className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-sans font-semibold text-[#1D4ED8] bg-white border border-blue-200 rounded hover:bg-blue-50 cursor-pointer whitespace-nowrap"
                                >
                                  <Plus className="w-3 h-3" />
                                  Add Color
                                </button>
                              )}
                            </div>
                          </div>

                          {/* Level 3: Color Cards inside this PO */}
                          {!poCollapsed && (
                            <div className="p-3 grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3">
                              {po.sheets.map((s) => (
                                <SheetCard key={s.id} sheet={s} onSelect={() => setSelectedId(s.id)} />
                              ))}
                            </div>
                          )}
                          {/* Bulk edit/delete at PO level */}
                          <div className="mt-4 pt-4 border-t border-slate-200">
                            {!readOnly && (
                              <div className="flex flex-col gap-2">
                                <button
                                  type="button"
                                  onClick={() => openEditModalAtPoLevel(po, party.name)}
                                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] cursor-pointer whitespace-nowrap"
                                >
                                  <Edit3 className="w-3.5 h-3.5" />
                                  Edit PO Sizes & Requirements
                                </button>
                                {confirmDeletePoKey !== po.key ? (
                                  <button
                                    type="button"
                                    onClick={() => setConfirmDeletePoKey(po.key)}
                                    className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium bg-rose-700 text-white rounded-md hover:bg-rose-800 cursor-pointer whitespace-nowrap"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                    Delete PO
                                  </button>
                                ) : (
                                  <div className="inline-flex items-center gap-1.5">
                                    <button
                                      type="button"
                                      onClick={() => handleDeletePo(po)}
                                      className="px-3 py-1.5 text-xs font-semibold bg-rose-700 text-white rounded-md hover:bg-rose-800 cursor-pointer whitespace-nowrap"
                                    >
                                      Confirm Delete
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() => setConfirmDeletePoKey(null)}
                                      className="px-2 py-1.5 text-xs text-slate-600 hover:text-slate-900 cursor-pointer"
                                    >
                                      Cancel
                                    </button>
                                  </div>
                                )}
                              </div>
                            )}
                            {activeSheet && po.sheets.some((s) => s.id === activeSheet.id) && (
                              <div className="mt-2 p-2 bg-slate-50 rounded text-xs text-slate-700">
                                <strong>Active sheet:</strong> {activeSheet.color} · {activeSheet.poNumber}
                              </div>
                            )}
                          </div>
                        </div>
                      );
                    })}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}

      {modalMode && (
        <SheetFormModal
          mode={modalMode}
          form={sheetForm}
          sizes={modalSizes}
          reqTotal={modalReqTotal}
          existingParties={existingPartyNames}
          existingArticles={existingArticleNames}
          saving={savingSheet}
          error={formError}
          onChange={setSheetForm}
          onClose={() => setModalMode(null)}
          onSubmit={handleSaveSheet}
        />
      )}
    </div>
  );
};

interface SheetCardProps {
  sheet: ProductionSheet;
  onSelect: () => void;
}

const SheetCard: React.FC<SheetCardProps> = ({ sheet: s, onSelect }) => {
  const sPct =
    s.requiredTotal > 0 ? Math.min(100, Math.round((s.dispatchedTotal / s.requiredTotal) * 100)) : 0;
  return (
    <button
      type="button"
      onClick={onSelect}
      className="text-left bg-white border border-slate-200 rounded-lg overflow-hidden hover:border-[#1D4ED8] transition-colors cursor-pointer"
    >
      <div className="flex items-stretch border-b border-slate-200">
        <div className="flex-1 px-3.5 py-2 min-w-0">
          {(s.articleName || '').trim() && (
            <div className="text-[10px] font-medium uppercase tracking-wide text-slate-500 truncate">
              {(s.articleName || '').trim()}
            </div>
          )}
          <div className="font-display text-sm font-bold text-slate-900 truncate">
            {s.color}
          </div>
        </div>
        <div className="px-3 py-2 bg-[#FEF08A] border-l border-slate-200 font-mono text-xs font-bold text-slate-900 whitespace-nowrap flex items-center">
          {formatPoBadge(s.poNumber)}
        </div>
      </div>

      <div className="p-3.5 space-y-2.5">
        <div className="grid grid-cols-3 gap-2 text-xs">
          <div>
            <div className="text-[10px] text-slate-500">Required</div>
            <div className="font-mono font-bold tabular-nums text-slate-900">
              {formatNum(s.requiredTotal)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500">Sent</div>
            <div className="font-mono font-bold tabular-nums text-[#1D4ED8]">
              {formatNum(s.dispatchedTotal)}
            </div>
          </div>
          <div>
            <div className="text-[10px] text-slate-500">Actual Bal</div>
            <div className="font-mono font-bold tabular-nums text-slate-900">
              {formatNum(s.pendingBalance)}
            </div>
          </div>
        </div>

        <div className="h-1.5 bg-slate-200 rounded overflow-hidden">
          <div
            className={`h-full ${s.pendingBalance <= 0 && s.requiredTotal > 0 ? 'bg-emerald-600' : 'bg-[#1D4ED8]'}`}
            style={{ width: `${sPct}%` }}
          />
        </div>

        <div className="flex items-center justify-between text-[11px]">
          <span className="text-slate-500 font-mono truncate">
            Sizes: {s.sizes.join(', ')} · {s.entryCount} bills
          </span>
          {s.requiredTotal > 0 && s.extraTotal > 0 ? (
            <span className="font-mono font-semibold text-rose-700 bg-rose-50 px-1.5 py-0.5 rounded shrink-0 ml-2">
              -{formatNum(s.extraTotal)}
            </span>
          ) : s.requiredTotal === 0 ? (
            <span className="font-medium text-indigo-700 shrink-0 ml-2">Dispatched</span>
          ) : s.pendingBalance <= 0 && s.requiredTotal > 0 ? (
            <span className="font-semibold text-emerald-700 shrink-0 ml-2">Done</span>
          ) : (
            <span className="font-mono text-slate-500 shrink-0 ml-2">Net {formatNum(s.netBalance)}</span>
          )}
        </div>
      </div>
    </button>
  );
};

interface SheetFormModalProps {
  mode: 'create' | 'edit';
  form: SheetFormState;
  sizes: string[];
  reqTotal: number;
  existingParties: string[];
  existingArticles: string[];
  saving: boolean;
  error: string | null;
  onChange: React.Dispatch<React.SetStateAction<SheetFormState>>;
  onClose: () => void;
  onSubmit: (e: React.FormEvent) => void;
}

const SheetFormModal: React.FC<SheetFormModalProps> = ({
  mode,
  form,
  sizes,
  reqTotal,
  existingParties,
  existingArticles,
  saving,
  error,
  onChange,
  onClose,
  onSubmit,
}) => {
  return (
    <div className="fixed inset-0 z-50 bg-slate-900/40 flex items-center justify-center p-4">
      <form
        onSubmit={onSubmit}
        className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg max-h-[90vh] overflow-y-auto"
      >
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between">
          <h2 className="font-display text-base font-bold text-slate-900">
            {mode === 'create' ? 'New PO Size-Matrix Sheet' : 'Edit PO Sheet & Required Qty'}
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="p-1 text-slate-400 hover:text-slate-700 cursor-pointer"
            aria-label="Close modal"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-xs">
          {error && (
            <div className="text-rose-700 bg-rose-50 border border-rose-200 rounded px-3 py-2">
              {error}
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Party / Buyer
              </label>
              <input
                list="party-group-suggestions"
                value={form.partyName}
                onChange={(e) => onChange((p) => ({ ...p, partyName: e.target.value }))}
                placeholder="e.g. Shreeji, Priority"
                className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
              {existingParties.length > 0 && (
                <datalist id="party-group-suggestions">
                  {existingParties.map((pt) => (
                    <option key={pt} value={pt} />
                  ))}
                </datalist>
              )}
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">
                Article / Group (optional)
              </label>
              <input
                list="article-group-suggestions"
                value={form.articleName}
                onChange={(e) => onChange((p) => ({ ...p, articleName: e.target.value }))}
                placeholder="e.g. Titanium PLM"
                className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
              {existingArticles.length > 0 && (
                <datalist id="article-group-suggestions">
                  {existingArticles.map((art) => (
                    <option key={art} value={art} />
                  ))}
                </datalist>
              )}
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block font-medium text-slate-700 mb-1">Color *</label>
              <input
                value={form.color}
                onChange={(e) => onChange((p) => ({ ...p, color: e.target.value }))}
                placeholder="e.g. Black, Night Watch, Brown"
                className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
            <div>
              <label className="block font-medium text-slate-700 mb-1">PO Number / Label *</label>
              <input
                value={form.poNumber}
                onChange={(e) => onChange((p) => ({ ...p, poNumber: e.target.value }))}
                placeholder="e.g. 67 or Priority"
                className="w-full px-3 py-2 font-mono font-bold bg-[#FEF9C3] border border-amber-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
              />
            </div>
          </div>

          <div>
            <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
              <label className="font-medium text-slate-700">Sizes (any count, up to 30) *</label>
              <div className="flex flex-wrap items-center gap-1">
                {[
                  { label: 'UK 6–10', value: '6, 7, 8, 9, 10' },
                  { label: 'EU 36–41', value: '36, 37, 38, 39, 40, 41' },
                  { label: 'EU 39–50', value: '39, 40, 41, 42, 43, 44, 45, 46, 47, 48, 49, 50' },
                  { label: 'S–XXL', value: 'S, M, L, XL, XXL' },
                ].map((preset) => (
                  <button
                    key={preset.label}
                    type="button"
                    onClick={() => onChange((p) => ({ ...p, sizesText: preset.value }))}
                    className="px-1.5 py-0.5 text-[10px] font-mono text-slate-600 bg-slate-100 hover:bg-slate-200 rounded cursor-pointer"
                  >
                    {preset.label}
                  </button>
                ))}
              </div>
            </div>
            <input
              value={form.sizesText}
              onChange={(e) => onChange((p) => ({ ...p, sizesText: e.target.value }))}
              placeholder="Type any sizes separated by commas"
              className="w-full px-3 py-2 font-mono border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>

          {sizes.length > 0 && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <span className="font-medium text-slate-700">Required Quantity per Size</span>
                <span className="font-mono font-bold text-slate-900 tabular-nums">
                  Total: {formatNum(reqTotal)}
                </span>
              </div>
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {sizes.map((sz) => (
                  <div key={sz}>
                    <label className="block text-[10px] font-mono font-semibold text-slate-600 text-center mb-1">
                      Size {sz}
                    </label>
                    <input
                      type="number"
                      min="0"
                      step="any"
                      value={form.requiredBySize[sz] || ''}
                      onChange={(e) =>
                        onChange((p) => ({
                          ...p,
                          requiredBySize: { ...p.requiredBySize, [sz]: e.target.value },
                        }))
                      }
                      placeholder="0"
                      className="w-full px-2 py-1.5 font-mono text-center border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
                    />
                  </div>
                ))}
              </div>
            </div>
          )}

          <div>
            <label className="block font-medium text-slate-700 mb-1">Notes (optional)</label>
            <input
              value={form.notes}
              onChange={(e) => onChange((p) => ({ ...p, notes: e.target.value }))}
              placeholder="Any remark about this PO sheet"
              className="w-full px-3 py-2 border border-slate-300 rounded-md focus:outline-none focus:border-[#1D4ED8]"
            />
          </div>
        </div>

        <div className="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-end gap-2">
          <button
            type="button"
            onClick={onClose}
            className="px-3.5 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 cursor-pointer"
          >
            Cancel
          </button>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 text-xs font-semibold bg-[#1D4ED8] text-white rounded-md hover:bg-[#1E40AF] disabled:opacity-50 cursor-pointer"
          >
            {saving ? 'Saving...' : mode === 'create' ? 'Create Sheet' : 'Save Changes'}
          </button>
        </div>
      </form>
    </div>
  );
};
