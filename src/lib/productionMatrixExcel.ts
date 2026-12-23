import * as XLSX from 'xlsx';
import {
  VALIDATION_BOUNDS,
  clampStr,
  computeSheetMetrics,
  roundQty,
  todayIso,
  type ProductionSheet,
  type ProductionSheetEntry,
} from '../types/ledger';

export interface ParsedMatrixSheet {
  id: string;
  sheetName: string;
  articleName: string;
  color: string;
  poNumber: string;
  partyName: string;
  sizes: string[];
  requiredBySize: Record<string, number>;
  entries: Array<{
    srNo: number;
    billNo: string;
    dispatchDate: string;
    qtyBySize: Record<string, number>;
    rowTotal: number;
    notes: string;
    // Extended fields for non-size_matrix tables
    itemName?: string;
    design?: string;
    billColor?: string;
    hsnCode?: string;
    qty?: number;
    unit?: string;
    rate?: number;
    amount?: number;
  }>;
  warnings: string[];
  selected: boolean;
}

function normCell(v: unknown): string {
  return String(v ?? '').trim();
}

function normKey(v: unknown): string {
  return normCell(v)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

function toNum(v: unknown): number {
  if (typeof v === 'number' && Number.isFinite(v)) return roundQty(v);
  const s = normCell(v).replace(/,/g, '');
  if (!s) return 0;
  const n = Number(s);
  return Number.isFinite(n) ? roundQty(n) : 0;
}

function parseDdMmYyyyOrExcelDate(raw: unknown): string {
  if (raw === null || raw === undefined || normCell(raw) === '') return todayIso();
  if (typeof raw === 'number' && raw > 20000 && raw < 90000) {
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const s = normCell(raw);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ymd = s.match(/^(\d{4})[\/.\-](\d{1,2})[\/.\-](\d{1,2})$/);
  if (ymd) {
    return `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
  }
  // User sheets follow DD-MM-YYYY (e.g., 10-10-2026, 04-12-2026 = Dec 4, 2026)
  const dmy = s.match(/^(\d{1,2})[\/.\-](\d{1,2})[\/.\-](\d{2,4})$/);
  if (dmy) {
    let year = Number(dmy[3]);
    if (year < 100) year += 2000;
    const first = Number(dmy[1]);
    const second = Number(dmy[2]);
    const day = second > 12 ? second : first;
    const month = second > 12 ? first : second;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
  return todayIso();
}

export function formatDisplayDate(iso: string): string {
  const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return iso;
  return `${m[3]}-${m[2]}-${m[1]}`;
}

function normalizePriorityLabel(raw: string): string {
  const trimmed = raw.trim();
  // Normalize common typo "Pirorty" / "Priorty" seen in factory priority sheets
  if (/^p[ir]{1,2}or[it]{1,2}y$/i.test(trimmed)) return 'Priority';
  return trimmed;
}

function cleanPoText(raw: string): string {
  const trimmed = normalizePriorityLabel(raw);
  const stripped = trimmed.replace(/^po\s*(no\.?|number|#|:)?\s*/i, '').trim();
  return clampStr(stripped || trimmed, VALIDATION_BOUNDS.PO_NUMBER_MAX);
}

function isGenericSheetOrFileName(name: string): boolean {
  const k = name.trim().toLowerCase().replace(/\s+/g, '');
  return (
    !k ||
    /^sheet\d*$/.test(k) ||
    /^tab\d*$/.test(k) ||
    /^table\d*$/.test(k) ||
    /^book\d*$/.test(k) ||
    k === 'data' ||
    k === 'csv' ||
    k === 'export'
  );
}

function derivePartyName(sheetName: string, fileName: string): string {
  // Prefer meaningful Excel worksheet tab names (e.g. "Shreeji", "Priority")
  const cleanTab = normalizePriorityLabel(sheetName.replace(/[_-]+/g, ' ').trim());
  if (!isGenericSheetOrFileName(cleanTab)) {
    return clampStr(cleanTab, VALIDATION_BOUNDS.PARTY_NAME_MAX);
  }

  // Fallback to cleaning exported filename tail (e.g. "Dispatch_Details_2026-2027_Shreeji_cd773e97.csv" -> "Shreeji")
  let base = fileName.replace(/\.[^.]+$/, '').trim();
  base = base.replace(/[_-][0-9a-f]{6,12}$/i, '');
  base = base.replace(/^(dispatch[_\s-]*details|production[_\s-]*details|production|dispatch|po[_\s-]*details|po[_\s-]*matrix|sheet)(?=$|[_\s-])/i, '');
  base = base.replace(/[_-]/g, ' ');
  base = base.replace(/\b20\d{2}\s+20\d{2}\b/g, ' ');
  base = base.replace(/\b20\d{2}\b/g, ' ');
  base = base.replace(/\s+/g, ' ').trim();
  base = normalizePriorityLabel(base);
  if (isGenericSheetOrFileName(base)) return '';
  return clampStr(base, VALIDATION_BOUNDS.PARTY_NAME_MAX);
}

function isSummaryLabel(text: string): boolean {
  const k = normKey(text);
  if (!k) return false;
  return (
    k === 'balance' ||
    k === 'actualbalance' ||
    k === 'netbalance' ||
    k === 'pendingbalance' ||
    k === 'bal' ||
    k === 'total' ||
    k === 'totals' ||
    k === 'grandtotal' ||
    k === 'pending' ||
    k === 'remaining' ||
    k === 'extra' ||
    k === 'diff' ||
    k === 'difference' ||
    k.startsWith('balance') ||
    k.includes('actualbal') ||
    k.startsWith('totaldispatched') ||
    k.startsWith('totalsent') ||
    k.startsWith('pendingonly')
  );
}

function isSrKey(k: string): boolean {
  return k === 'sr' || k === 'srno' || k === 'sno' || k === 'slno' || k === 'serial';
}

function isBillKey(k: string): boolean {
  return (
    k === 'bill' ||
    k === 'billno' ||
    k === 'inv' ||
    k === 'invoiceno' ||
    k === 'challan' ||
    k === 'challanno'
  );
}

function isDateKey(k: string): boolean {
  return (
    k.includes('dispatchdate') ||
    k === 'date' ||
    k.includes('shipdate') ||
    k.includes('sentdate')
  );
}

function isSizeKey(k: string): boolean {
  return k === 'size' || k === 'sizes';
}

function isTotalKey(k: string): boolean {
  return k === 'total' || k === 'rowtotal' || k === 'qtytotal';
}

interface DetectedBlock {
  headerRowIdx: number;
  startCol: number;
  endColExclusive: number;
  srCol: number;
  billCol: number;
  dateCol: number;
  sizeHeaderCol: number;
  totalCol: number;
}

function findBlocksOnRow(row: unknown[], maxWidth: number, rowIdx: number): DetectedBlock[] {
  const anchors: number[] = [];
  for (let c = 0; c < row.length; c++) {
    const k = normKey(row[c]);
    if (isSrKey(k)) {
      anchors.push(c);
    }
  }

  // Fallback when sheets omit Sr. No. and start with Bill No.
  if (anchors.length === 0) {
    for (let c = 0; c < row.length; c++) {
      const k = normKey(row[c]);
      if (isBillKey(k)) {
        anchors.push(c);
      }
    }
  }

  const blocks: DetectedBlock[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const startCol = anchors[i];
    const searchLimit = i + 1 < anchors.length ? anchors[i + 1] : Math.max(row.length, maxWidth);

    let srCol = -1;
    let billCol = -1;
    let dateCol = -1;
    let sizeHeaderCol = -1;
    let totalCol = -1;

    for (let c = startCol; c < Math.min(searchLimit, row.length); c++) {
      const k = normKey(row[c]);
      if (!k) continue;
      if (srCol === -1 && isSrKey(k)) srCol = c;
      else if (billCol === -1 && isBillKey(k)) billCol = c;
      else if (dateCol === -1 && isDateKey(k)) dateCol = c;
      else if (sizeHeaderCol === -1 && isSizeKey(k)) sizeHeaderCol = c;
      else if (totalCol === -1 && isTotalKey(k)) {
        totalCol = c;
        break;
      }
    }

    const matchCount =
      (srCol !== -1 ? 1 : 0) +
      (billCol !== -1 ? 1 : 0) +
      (dateCol !== -1 ? 1 : 0) +
      (sizeHeaderCol !== -1 ? 1 : 0) +
      (totalCol !== -1 ? 1 : 0);

    if (matchCount >= 3 || (matchCount >= 2 && (billCol !== -1 || dateCol !== -1) && sizeHeaderCol !== -1)) {
      const endColExclusive =
        totalCol !== -1
          ? totalCol + 1
          : i + 1 < anchors.length
            ? anchors[i + 1]
            : maxWidth;

      blocks.push({
        headerRowIdx: rowIdx,
        startCol,
        endColExclusive,
        srCol,
        billCol,
        dateCol,
        sizeHeaderCol,
        totalCol,
      });
    }
  }
  return blocks;
}

const KNOWN_COLOR_WORDS = [
  'night watch',
  'teal blue',
  'navy blue',
  'sky blue',
  'royal blue',
  'bottle green',
  'olive green',
  'army green',
  'off white',
  'dark grey',
  'light grey',
  'charcoal grey',
  'black',
  'white',
  'navy',
  'blue',
  'grey',
  'gray',
  'charcoal',
  'olive',
  'green',
  'maroon',
  'red',
  'beige',
  'khaki',
  'brown',
  'tan',
  'cream',
  'yellow',
  'mustard',
  'orange',
  'pink',
  'purple',
  'lavender',
  'teal',
  'wine',
  'rust',
  'camel',
  'coffee',
  'silver',
  'gold',
  'indigo',
  'mint',
  'sage',
];

function splitArticleAndColor(rawTitle: string, fallbackArticle: string): { article: string; color: string } {
  const cleaned = rawTitle.trim().replace(/\s+/g, ' ');
  if (!cleaned) return { article: fallbackArticle, color: '' };

  // Explicit delimiter: "Titanium PLM - Black" or "Titanium PLM / Night Watch"
  const delimMatch = cleaned.match(/^(.+?)\s*[-/|:]\s*([a-zA-Z0-9\s]+)$/);
  if (delimMatch) {
    const left = delimMatch[1].trim();
    const right = delimMatch[2].trim();
    if (left && right) {
      return { article: left, color: right };
    }
  }

  // Known trailing color phrase: "Titanium PLM Night Watch" -> article: "Titanium PLM", color: "Night Watch"
  const lower = cleaned.toLowerCase();
  for (const colorWord of KNOWN_COLOR_WORDS) {
    if (lower === colorWord) {
      return { article: fallbackArticle, color: cleaned };
    }
    if (lower.endsWith(` ${colorWord}`) && cleaned.length > colorWord.length + 1) {
      const prefix = cleaned.slice(0, cleaned.length - colorWord.length).trim();
      const suffix = cleaned.slice(cleaned.length - colorWord.length).trim();
      return { article: prefix, color: suffix };
    }
  }

  return { article: fallbackArticle, color: cleaned };
}

function stripDuplicateArticlePrefix(article: string, color: string): string {
  const art = article.trim();
  const col = color.trim();
  if (!art || !col) return col;
  const artLower = art.toLowerCase();
  const colLower = col.toLowerCase();
  if (colLower.startsWith(`${artLower} `) && col.length > art.length + 1) {
    return col.slice(art.length).trim();
  }
  const delimPrefix = col.match(new RegExp(`^${art.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\s*[-/|:]\\s*(.+)$`, 'i'));
  if (delimPrefix && delimPrefix[1].trim()) {
    return delimPrefix[1].trim();
  }
  return col;
}

function parseBlock(
  grid: unknown[][],
  block: DetectedBlock,
  sheetName: string,
  partyName: string,
  prevHeaderRowIdx: number,
  idx: number,
  inheritedArticle: string,
): ParsedMatrixSheet | null {
  const { headerRowIdx, startCol, endColExclusive, srCol, billCol, dateCol, sizeHeaderCol, totalCol } = block;
  const maxScanAbove = Math.max(0, Math.max(prevHeaderRowIdx + 1, headerRowIdx - 4));

  // Look above header row within this block's horizontal column range for Article / Color / PO #
  const nonEmptyRowsAbove: Array<Array<{ col: number; text: string }>> = [];
  for (let r = headerRowIdx - 1; r >= maxScanAbove; r--) {
    const row = grid[r];
    if (!Array.isArray(row)) continue;
    const cells = [];
    for (let c = startCol; c < Math.min(endColExclusive, row.length); c++) {
      const t = normCell(row[c]);
      if (t) cells.push({ col: c, text: t });
    }
    if (cells.length === 0) {
      if (nonEmptyRowsAbove.length > 0) break;
      continue;
    }
    // Stop if we bump into previous block's Balance / summary numbers
    if (cells.some((x) => isSummaryLabel(x.text))) break;
    if (nonEmptyRowsAbove.length > 0 && cells.every((x) => /^[\d,.\-]+$/.test(x.text))) break;
    nonEmptyRowsAbove.push(cells);
    if (nonEmptyRowsAbove.length >= 2) break;
  }

  let rawTitle = '';
  let poNumber = '';
  let detectedArticle = inheritedArticle;

  if (nonEmptyRowsAbove.length >= 1) {
    const titleRow = nonEmptyRowsAbove[0];
    if (titleRow.length >= 2) {
      rawTitle = titleRow[0].text;
      poNumber = cleanPoText(titleRow[titleRow.length - 1].text);
    } else if (titleRow.length === 1) {
      const t = titleRow[0].text;
      if (/^po[\s#:\-]*\d+/i.test(t) || /^\d+$/.test(t)) {
        poNumber = cleanPoText(t);
      } else {
        rawTitle = t;
      }
    }
  }

  if (nonEmptyRowsAbove.length >= 2) {
    const artRow = nonEmptyRowsAbove[1];
    const artText = artRow[0]?.text || '';
    // Avoid picking up a standalone numeric pending total (like 4473) from the table above
    if (artText && !/^[\d,.\-]+$/.test(artText)) {
      detectedArticle = artText;
    }
  }

  const split = splitArticleAndColor(rawTitle, detectedArticle);
  const articleName = clampStr(split.article || '', VALIDATION_BOUNDS.ITEM_NAME_MAX);
  const cleanedColor = stripDuplicateArticlePrefix(articleName, split.color || rawTitle || '');
  let color = clampStr(cleanedColor, VALIDATION_BOUNDS.COLOR_MAX);

  const warnings: string[] = [];
  if (!color) {
    color = clampStr(partyName || sheetName || `Color ${idx + 1}`, VALIDATION_BOUNDS.COLOR_MAX);
    warnings.push('Color not found above header — defaulted from sheet name.');
  }
  if (!poNumber) {
    const poFromTab = sheetName.match(/po[\s#:\-]*([a-z0-9\-]+)/i);
    poNumber = poFromTab ? cleanPoText(poFromTab[1]) : `PO-${idx + 1}`;
    warnings.push('PO # not found in top cell — please verify PO number.');
  }

  const lastMetaCol = Math.max(
    srCol,
    billCol,
    dateCol,
    sizeHeaderCol > startCol ? sizeHeaderCol - 1 : startCol,
  );
  const startSizeCol = sizeHeaderCol !== -1 ? sizeHeaderCol : lastMetaCol + 1;
  const endSizeColExclusive =
    totalCol !== -1 && totalCol > startSizeCol ? totalCol : endColExclusive;

  // Locate size labels row
  let sizeRowIdx = headerRowIdx + 1;
  if (sizeRowIdx >= grid.length) return null;

  let sizesWithCol: Array<{ col: number; label: string }> = [];
  const candidateRow = grid[sizeRowIdx];
  if (Array.isArray(candidateRow)) {
    for (let c = startSizeCol; c < Math.min(endSizeColExclusive, candidateRow.length); c++) {
      const label = clampStr(normCell(candidateRow[c]), VALIDATION_BOUNDS.SIZE_MAX);
      if (label) sizesWithCol.push({ col: c, label });
    }
  }

  // Fallback if size labels sit on the header row itself
  if (sizesWithCol.length === 0) {
    sizeRowIdx = headerRowIdx;
    const hRow = grid[headerRowIdx];
    for (let c = lastMetaCol + 1; c < Math.min(endSizeColExclusive, hRow.length); c++) {
      const label = clampStr(normCell(hRow[c]), VALIDATION_BOUNDS.SIZE_MAX);
      if (label && !isSizeKey(normKey(label))) {
        sizesWithCol.push({ col: c, label });
      }
    }
  }

  if (sizesWithCol.length === 0) return null;
  if (sizesWithCol.length > 30) {
    sizesWithCol = sizesWithCol.slice(0, 30);
    warnings.push('Trimmed size columns to maximum of 30.');
  }

  const sizes = sizesWithCol.map((s) => s.label);

  // Required quantity row immediately below size row
  let dataStartRow = sizeRowIdx + 1;
  const requiredBySize: Record<string, number> = {};
  sizes.forEach((sz) => {
    requiredBySize[sz] = 0;
  });

  if (dataStartRow < grid.length) {
    const reqCandidate = grid[dataStartRow];
    if (Array.isArray(reqCandidate)) {
      const srVal = srCol !== -1 ? normCell(reqCandidate[srCol]) : '';
      const billVal = billCol !== -1 ? normCell(reqCandidate[billCol]) : '';
      const dateVal = dateCol !== -1 ? normCell(reqCandidate[dateCol]) : '';
      const metaText = `${srVal} ${billVal} ${dateVal}`.toLowerCase();
      const looksLikeRequired =
        (!srVal && !billVal && !dateVal) ||
        metaText.includes('req') ||
        metaText.includes('order') ||
        metaText.includes('target') ||
        metaText.includes('po qty');

      const hasAnySizeNumber = sizesWithCol.some(({ col }) => toNum(reqCandidate[col]) > 0);
      if (looksLikeRequired && hasAnySizeNumber) {
        for (const { col, label } of sizesWithCol) {
          requiredBySize[label] = Math.max(0, toNum(reqCandidate[col]));
        }
        dataStartRow++;
      } else if (looksLikeRequired && !hasAnySizeNumber) {
        // Blank required row (all zeros) — advance silently to bill rows
        dataStartRow++;
      } else {
        warnings.push('Required quantity row not clearly detected — verify values below.');
      }
    }
  }

  // Parse bill/dispatch rows until Balance summary row or start of another table block
  const entries: ParsedMatrixSheet['entries'] = [];
  let blankStreak = 0;
  const metaBoundary = Math.max(lastMetaCol, startSizeCol - 1);

  for (let r = dataStartRow; r < grid.length; r++) {
    const row = grid[r];
    if (!Array.isArray(row)) {
      blankStreak++;
      if (blankStreak >= 2 && entries.length > 0) break;
      continue;
    }

    // Stop if a new table header begins inside this column span
    let hitNextHeader = false;
    for (let c = startCol; c <= Math.min(metaBoundary, row.length - 1); c++) {
      const k = normKey(row[c]);
      if (isSrKey(k) || isBillKey(k)) {
        hitNextHeader = true;
        break;
      }
    }
    if (hitNextHeader) break;

    // Stop at Balance / summary row
    let hitSummary = false;
    for (let c = startCol; c <= Math.min(metaBoundary, row.length - 1); c++) {
      if (isSummaryLabel(normCell(row[c]))) {
        hitSummary = true;
        break;
      }
    }
    if (hitSummary) break;

    const srRaw = srCol !== -1 ? normCell(row[srCol]) : '';
    const billRaw = billCol !== -1 ? normCell(row[billCol]) : '';
    const dateRaw = dateCol !== -1 ? row[dateCol] : '';

    const qtyBySize: Record<string, number> = {};
    let rowSum = 0;
    for (const { col, label } of sizesWithCol) {
      const q = Math.max(0, toNum(row[col]));
      qtyBySize[label] = q;
      rowSum = roundQty(rowSum + q);
    }

    const hasMeta = Boolean(srRaw || billRaw || normCell(dateRaw));
    if (!hasMeta && rowSum === 0) {
      blankStreak++;
      if (blankStreak >= 2) break;
      continue;
    }
    blankStreak = 0;
    // Skip standalone totals row (only total cell filled)
    if (!hasMeta && rowSum > 0) continue;
    if (rowSum === 0 && !billRaw) continue;

    const srNum = toNum(srRaw);
    entries.push({
      srNo: srNum > 0 ? Math.min(10000, Math.round(srNum)) : entries.length + 1,
      billNo: clampStr(billRaw || String(entries.length + 1), VALIDATION_BOUNDS.BILL_NO_MAX),
      dispatchDate: parseDdMmYyyyOrExcelDate(dateRaw),
      qtyBySize,
      rowTotal: rowSum,
      notes: '',
    });
  }

  return {
    id: `imp_${idx}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
    sheetName,
    articleName,
    color,
    poNumber,
    partyName,
    sizes,
    requiredBySize,
    entries,
    warnings,
    selected: true,
  };
}

function parseAllBlocksInWorksheet(
  ws: XLSX.WorkSheet,
  sheetName: string,
  fileName: string,
  seedIdx: number,
): ParsedMatrixSheet[] {
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    raw: true,
    defval: '',
    blankrows: true,
  });
  if (grid.length < 3) return [];

  const maxWidth = grid.reduce((m, row) => Math.max(m, Array.isArray(row) ? row.length : 0), 0);
  const allBlocks: DetectedBlock[] = [];
  for (let r = 0; r < grid.length; r++) {
    const row = grid[r];
    if (!Array.isArray(row)) continue;
    const found = findBlocksOnRow(row, maxWidth, r);
    for (const b of found) allBlocks.push(b);
  }

  if (allBlocks.length === 0) return [];

  const partyName = derivePartyName(sheetName, fileName);
  const results: ParsedMatrixSheet[] = [];
  const seenBlocks: Array<{ startCol: number; endColExclusive: number; headerRowIdx: number }> = [];
  let lastArticle = '';

  for (let i = 0; i < allBlocks.length; i++) {
    const b = allBlocks[i];
    // Find the closest earlier header whose horizontal column span overlaps this block
    let prevRow = -1;
    for (const prev of seenBlocks) {
      const overlaps = b.startCol < prev.endColExclusive && b.endColExclusive > prev.startCol;
      if (overlaps && prev.headerRowIdx < b.headerRowIdx && prev.headerRowIdx > prevRow) {
        prevRow = prev.headerRowIdx;
      }
    }
    const parsed = parseBlock(grid, b, sheetName, partyName, prevRow, seedIdx + i, lastArticle);
    if (parsed) {
      if (parsed.articleName) lastArticle = parsed.articleName;
      results.push(parsed);
      seenBlocks.push({
        startCol: b.startCol,
        endColExclusive: b.endColExclusive,
        headerRowIdx: b.headerRowIdx,
      });
    }
  }

  return results;
}

/**
 * Dynamically groups blocks whose titles share a common word prefix even when the
 * color/variant words are custom or unknown (e.g., "Aero Pro Moss" + "Aero Pro Carbon"
 * -> article "Aero Pro", colors "Moss" and "Carbon"). Also ensures no color retains a
 * duplicate leading article name (e.g., "Titanium LZ" + "Titanium LZ Casterrock").
 */
function refineArticleGroupsByCommonPrefix(sheets: ParsedMatrixSheet[]): ParsedMatrixSheet[] {
  if (sheets.length === 0) return sheets;

  // First pass: strip any duplicated article prefix from color (handles custom colors like "Casterrock")
  for (const s of sheets) {
    if (s.articleName) {
      s.color = clampStr(stripDuplicateArticlePrefix(s.articleName, s.color), VALIDATION_BOUNDS.COLOR_MAX);
    }
  }

  if (sheets.length < 2) return sheets;

  // Second pass: group remaining unsplit multi-word titles sharing a common word prefix
  const candidates = sheets.map((s) => {
    const needsSplit = !s.articleName;
    const words = s.color.trim().split(/\s+/).filter(Boolean);
    return { sheet: s, needsSplit, words };
  });

  const prefixCounts = new Map<string, { display: string; len: number; count: number }>();
  for (const c of candidates) {
    if (!c.needsSplit || c.words.length < 2) continue;
    const partyKey = (c.sheet.partyName || '').trim().toLowerCase();
    for (let len = 1; len < c.words.length; len++) {
      const display = c.words.slice(0, len).join(' ');
      const key = `${partyKey}::${display.toLowerCase()}`;
      const prev = prefixCounts.get(key);
      prefixCounts.set(key, { display, len, count: (prev?.count || 0) + 1 });
    }
  }

  for (const c of candidates) {
    if (!c.needsSplit || c.words.length < 2) continue;
    const partyKey = (c.sheet.partyName || '').trim().toLowerCase();
    let bestDisplay = '';
    let bestLen = 0;
    for (let len = c.words.length - 1; len >= 1; len--) {
      const display = c.words.slice(0, len).join(' ');
      const hit = prefixCounts.get(`${partyKey}::${display.toLowerCase()}`);
      if (hit && hit.count >= 2) {
        bestDisplay = display;
        bestLen = len;
        break;
      }
    }
    if (bestDisplay && bestLen > 0) {
      const remainder = c.words.slice(bestLen).join(' ').trim();
      if (remainder) {
        c.sheet.articleName = clampStr(bestDisplay, VALIDATION_BOUNDS.ITEM_NAME_MAX);
        c.sheet.color = clampStr(remainder, VALIDATION_BOUNDS.COLOR_MAX);
      }
    }
  }

  return sheets;
}

export async function parseProductionMatrixFile(file: File): Promise<ParsedMatrixSheet[]> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: false });
  if (wb.SheetNames.length === 0) {
    throw new Error('The uploaded file contains no readable sheets.');
  }

  const parsed: ParsedMatrixSheet[] = [];
  let counter = 0;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    const blocks = parseAllBlocksInWorksheet(ws, name, file.name, counter);
    for (const b of blocks) {
      parsed.push(b);
      counter++;
    }
  }

  if (parsed.length === 0) {
    throw new Error(
      'Could not detect the PO Size-Matrix layout. Make sure your sheet has Color & PO # at the top, followed by Sr. No., Bill No., Dispatch Date, Size columns, Required row, and bill rows. Or download our template below.',
    );
  }

  return refineArticleGroupsByCommonPrefix(parsed);
}

interface PdfMatrixTable {
  tableType?: 'size_matrix' | 'dispatch_bill' | 'stock_report' | 'purchase_order' | 'other';
  partyName?: string;
  poNumber?: string;
  articleName?: string;
  color?: string;
  sizes?: string[];
  requiredQty?: number[];
  bills?: Array<{
    srNo?: number;
    billNo?: string;
    dispatchDate?: string;
    qtyBySize?: number[];
    rowTotal?: number;
    notes?: string;
    itemName?: string;
    design?: string;
    color?: string;
    hsnCode?: string;
    qty?: number;
    unit?: string;
    rate?: number;
    amount?: number;
  }>;
}

function readFileAsDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected PDF.'));
    reader.readAsDataURL(file);
  });
}

export async function parseProductionMatrixPdf(file: File): Promise<ParsedMatrixSheet[]> {
  if (file.size > 3 * 1024 * 1024) {
    throw new Error('PDF is too large. Keep dispatch sheet PDFs under 3 MB (or upload Excel/CSV).');
  }
  const dataUrl = await readFileAsDataUrl(file);
  let resp: Response;
  try {
    resp = await fetch('/api/parse-matrix-pdf', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ mimeType: 'application/pdf', data: dataUrl, fileName: file.name }),
    });
  } catch {
    throw new Error('Could not reach the PDF reader. Check your connection and try again.');
  }
  const payload = (await resp.json().catch(() => ({}))) as {
    tables?: PdfMatrixTable[];
    error?: string;
  };
  if (!resp.ok) {
    throw new Error(payload.error || 'Could not read this PDF.');
  }
  const tables = Array.isArray(payload.tables) ? payload.tables : [];
  if (tables.length === 0) {
    throw new Error(
      'No tables were detected in this PDF. Make sure the PDF contains tabular data with column headers and data rows.',
    );
  }

  const fallbackParty = derivePartyName('', file.name);
  const parsed: ParsedMatrixSheet[] = [];
  tables.forEach((t, idx) => {
    const sizes = sanitizePdfSizes(Array.isArray(t.sizes) ? t.sizes : []);
    // Accept tables even without size columns (e.g., dispatch bills, stock reports)
    // But we need some data to create a sheet
    const hasSizes = sizes.length > 0;
    const hasBills = Array.isArray(t.bills) && t.bills.length > 0;
    if (!hasSizes && !hasBills) return;
    const requiredBySize: Record<string, number> = {};
    sizes.forEach((sz, i) => {
      requiredBySize[sz] = Math.max(0, toNum(Array.isArray(t.requiredQty) ? t.requiredQty[i] : 0));
    });
    const entries = (Array.isArray(t.bills) ? t.bills : [])
      .map((b, bi) => {
        const qtyBySize: Record<string, number> = {};
        sizes.forEach((sz, i) => {
          qtyBySize[sz] = Math.max(0, toNum(Array.isArray(b.qtyBySize) ? b.qtyBySize[i] : 0));
        });
        const rowTotal = roundQty(sizes.reduce((sum, sz) => sum + qtyBySize[sz], 0));
        const rawDate = normCell(b.dispatchDate);
        return {
          srNo: Math.max(1, Math.round(toNum(b.srNo)) || bi + 1),
          billNo: clampStr(normCell(b.billNo), VALIDATION_BOUNDS.BILL_NO_MAX),
          dispatchDate: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayIso(),
          qtyBySize,
          rowTotal,
          notes: clampStr(normCell(b.notes), VALIDATION_BOUNDS.ENTRY_NOTES_MAX),
        };
      })
      .filter((e) => e.billNo.length > 0 || e.rowTotal > 0);

    const partyName = clampStr(normCell(t.partyName) || fallbackParty, VALIDATION_BOUNDS.PARTY_NAME_MAX);
    const color = clampStr(normCell(t.color), VALIDATION_BOUNDS.COLOR_MAX);
    const poNumber = clampStr(normCell(t.poNumber), VALIDATION_BOUNDS.PO_NUMBER_MAX);
    const articleName = clampStr(normCell(t.articleName), VALIDATION_BOUNDS.ITEM_NAME_MAX);
    const warnings: string[] = [];

    // For size_matrix tables, require sizes, color, poNumber
    if (t.tableType === 'size_matrix' || t.tableType === undefined) {
      if (!color) warnings.push('Color not detected in PDF — please enter it.');
      if (!poNumber) warnings.push('PO # not detected in PDF — please enter it.');
      if (sizes.length === 0) warnings.push('Size columns not detected — please verify.');
    }

    // Build entries - use bills array, but for non-size_matrix tables, bills may have different fields
    const processedEntries = (Array.isArray(t.bills) ? t.bills : []).map((b, bi) => {
      const qtyBySize: Record<string, number> = {};
      if (hasSizes) {
        sizes.forEach((sz, i) => {
          qtyBySize[sz] = Math.max(0, toNum(Array.isArray(b.qtyBySize) ? b.qtyBySize[i] : 0));
        });
      }
      const rowTotal = hasSizes
        ? roundQty(sizes.reduce((sum, sz) => sum + qtyBySize[sz], 0))
        : Math.max(0, toNum(b.qty) || 0);

      const rawDate = normCell(b.dispatchDate);
      return {
        srNo: Math.max(1, Math.round(toNum(b.srNo)) || bi + 1),
        billNo: clampStr(normCell(b.billNo), VALIDATION_BOUNDS.BILL_NO_MAX),
        dispatchDate: /^\d{4}-\d{2}-\d{2}$/.test(rawDate) ? rawDate : todayIso(),
        qtyBySize,
        rowTotal,
        notes: clampStr(normCell(b.notes), VALIDATION_BOUNDS.ENTRY_NOTES_MAX),
        // Extended fields for non-size_matrix tables
        itemName: b.itemName ? clampStr(normCell(b.itemName), VALIDATION_BOUNDS.ITEM_NAME_MAX) : undefined,
        design: b.design ? clampStr(normCell(b.design), 80) : undefined,
        billColor: b.color ? clampStr(normCell(b.color), VALIDATION_BOUNDS.COLOR_MAX) : undefined,
        hsnCode: b.hsnCode ? clampStr(normCell(b.hsnCode), 20) : undefined,
        qty: Math.max(0, toNum(b.qty) || 0),
        unit: b.unit ? clampStr(normCell(b.unit), 16) : undefined,
        rate: Math.max(0, toNum(b.rate) || 0),
        amount: Math.max(0, toNum(b.amount) || 0),
      };
    }).filter((e) => {
      // Keep if has bill number, row total, or qty
      return e.billNo.length > 0 || e.rowTotal > 0 || e.qty > 0;
    });

    parsed.push({
      id: `pdf_${idx}_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 5)}`,
      sheetName: `PDF Table ${idx + 1}`,
      articleName,
      color,
      poNumber,
      partyName,
      sizes,
      requiredBySize,
      entries: processedEntries,
      warnings,
      selected: true,
    });
  });

  if (parsed.length === 0) {
    throw new Error('The PDF reader did not find any complete size-matrix tables.');
  }
  return refineArticleGroupsByCommonPrefix(parsed);
}

function sanitizePdfSizes(raw: unknown[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of raw) {
    const clean = clampStr(normCell(s), VALIDATION_BOUNDS.SIZE_MAX);
    if (!clean) continue;
    const key = clean.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

function buildWorksheetForSheet(
  articleName: string,
  color: string,
  poNumber: string,
  sizes: string[],
  requiredBySize: Record<string, number>,
  entries: Array<{ srNo: number; billNo: string; dispatchDate: string; qtyBySize: Record<string, number>; rowTotal: number }>,
): XLSX.WorkSheet {
  const sizeCount = sizes.length;
  const totalColIdx = 3 + sizeCount;
  const metrics = computeSheetMetrics(sizes, requiredBySize, entries);
  const bannerLabel = articleName && !color.toLowerCase().includes(articleName.toLowerCase())
    ? `${articleName} — ${color}`
    : color;

  const topRow: (string | number)[] = [
    bannerLabel,
    ...Array(Math.max(0, totalColIdx - 1)).fill(''),
    poNumber,
  ];
  const headerRow: (string | number)[] = [
    'Sr. No.',
    'Bill No.',
    'Dispatch Date',
    'Size',
    ...Array(Math.max(0, sizeCount - 1)).fill(''),
    'Total',
  ];
  const sizeRow: (string | number)[] = ['', '', '', ...sizes, ''];
  const reqRow: (string | number)[] = [
    '',
    '',
    '',
    ...sizes.map((sz) => requiredBySize[sz] || 0),
    metrics.requiredTotal,
  ];
  const dataRows: (string | number)[][] = entries.map((e, i) => [
    e.srNo || i + 1,
    e.billNo,
    formatDisplayDate(e.dispatchDate),
    ...sizes.map((sz) => (e.qtyBySize[sz] ? e.qtyBySize[sz] : '')),
    e.rowTotal,
  ]);
  const balanceRow: (string | number)[] = [
    'Balance',
    '',
    '',
    ...sizes.map((sz) => metrics.balanceBySize[sz] ?? 0),
    metrics.netBalance,
  ];
  const pendingRow: (string | number)[] = [
    '',
    '',
    '',
    ...Array(sizeCount).fill(''),
    metrics.pendingBalance,
  ];

  const aoa = [topRow, headerRow, sizeRow, reqRow, ...dataRows, balanceRow, pendingRow];
  const ws = XLSX.utils.aoa_to_sheet(aoa);
  const balanceRowIdx = 4 + dataRows.length;

  ws['!merges'] = [
    { s: { r: 0, c: 0 }, e: { r: 0, c: totalColIdx - 1 } },
    { s: { r: 1, c: 0 }, e: { r: 3, c: 0 } },
    { s: { r: 1, c: 1 }, e: { r: 3, c: 1 } },
    { s: { r: 1, c: 2 }, e: { r: 3, c: 2 } },
    { s: { r: 1, c: 3 }, e: { r: 1, c: totalColIdx - 1 } },
    { s: { r: 1, c: totalColIdx }, e: { r: 2, c: totalColIdx } },
    { s: { r: balanceRowIdx, c: 0 }, e: { r: balanceRowIdx, c: 2 } },
  ];
  ws['!cols'] = [
    { wch: 9 },
    { wch: 11 },
    { wch: 15 },
    ...sizes.map(() => ({ wch: 10 })),
    { wch: 12 },
  ];
  return ws;
}

export function downloadMatrixTemplate(): string {
  const wb = XLSX.utils.book_new();
  const sizes = ['6', '7', '8', '9', '10'];

  const ws1 = buildWorksheetForSheet(
    'Titanium PLM',
    'Black',
    '67',
    sizes,
    { '6': 1375, '7': 2760, '8': 4820, '9': 4130, '10': 2065 },
    [
      { srNo: 1, billNo: '217', dispatchDate: '2026-10-10', qtyBySize: { '6': 120, '7': 209, '8': 240, '9': 213, '10': 206 }, rowTotal: 988 },
      { srNo: 2, billNo: '223', dispatchDate: '2026-10-13', qtyBySize: { '6': 35, '7': 192, '8': 447, '9': 72, '10': 0 }, rowTotal: 746 },
    ],
  );
  const ws2 = buildWorksheetForSheet(
    'Titanium PLM',
    'Night Watch',
    '68',
    sizes,
    { '6': 500, '7': 800, '8': 1000, '9': 900, '10': 400 },
    [
      { srNo: 1, billNo: '240', dispatchDate: '2026-10-18', qtyBySize: { '6': 100, '7': 200, '8': 250, '9': 150, '10': 100 }, rowTotal: 800 },
    ],
  );

  XLSX.utils.book_append_sheet(wb, ws1, 'Titanium PLM Black');
  XLSX.utils.book_append_sheet(wb, ws2, 'Titanium PLM Night Watch');
  const fileName = `FlowLedger_Production_Matrix_Template_${todayIso()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

export function exportProductionSheetExcel(
  sheet: ProductionSheet,
  entries: ProductionSheetEntry[],
): string {
  const wb = XLSX.utils.book_new();
  const ws = buildWorksheetForSheet(
    sheet.articleName || '',
    sheet.color,
    sheet.poNumber,
    sheet.sizes,
    sheet.requiredBySize,
    entries,
  );
  const tabName = `${sheet.articleName ? `${sheet.articleName} ` : ''}${sheet.color} ${sheet.poNumber}`
    .replace(/[\\/*?:[\]]/g, '')
    .slice(0, 31) || 'Sheet';
  XLSX.utils.book_append_sheet(wb, ws, tabName);
  const fileName = `PO_${sheet.poNumber}_${(sheet.articleName ? `${sheet.articleName}_` : '') + sheet.color}`
    .replace(/[^a-zA-Z0-9_-]+/g, '_') + `_${todayIso()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}

export function exportPartySheetsExcel(
  partyName: string,
  sheets: ProductionSheet[],
  entriesBySheetId: Record<string, ProductionSheetEntry[]>,
): string {
  const wb = XLSX.utils.book_new();
  const usedNames = new Set<string>();

  for (const sheet of sheets) {
    const ws = buildWorksheetForSheet(
      sheet.articleName || '',
      sheet.color,
      sheet.poNumber,
      sheet.sizes,
      sheet.requiredBySize,
      entriesBySheetId[sheet.id] || [],
    );
    const base = `${sheet.articleName ? `${sheet.articleName} ` : ''}${sheet.color} ${sheet.poNumber}`
      .replace(/[\\/*?:[\]]/g, '')
      .trim() || 'Sheet';
    let candidate = base.slice(0, 31);
    let suffix = 2;
    while (usedNames.has(candidate.toLowerCase())) {
      const tail = ` ${suffix}`;
      candidate = base.slice(0, 31 - tail.length) + tail;
      suffix++;
    }
    usedNames.add(candidate.toLowerCase());
    XLSX.utils.book_append_sheet(wb, ws, candidate);
  }

  const safeParty = (partyName || 'PO_Sheets').replace(/[^a-zA-Z0-9_-]+/g, '_');
  const fileName = `${safeParty}_Size_Sheets_${todayIso()}.xlsx`;
  XLSX.writeFile(wb, fileName);
  return fileName;
}
