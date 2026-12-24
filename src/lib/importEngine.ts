import * as XLSX from 'xlsx';
import {
  collection,
  doc,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  EntityType,
  ItemCategory,
  ItemVariantType,
  POStatus,
  TimelineEventType,
  VALIDATION_BOUNDS,
  clampStr,
  detectMarketplaceVariant,
  formatNum,
  isMarketplaceOnlineItem,
  normalizeGroupKey,
  roundQty,
  todayIso,
  type InventoryItem,
  type PurchaseOrder,
  type WorkspaceData,
} from '../types/ledger';

export type ImportKind = 'stock' | 'pos' | 'dispatches';
export type StockApplyMode = 'set' | 'delta';

export interface ParsedWorkbook {
  fileName: string;
  sheetNames: string[];
  activeSheet: string;
  headers: string[];
  rows: Record<string, unknown>[];
}

export interface ColumnFieldDef {
  key: string;
  label: string;
  required: boolean;
  aliases: string[];
}

export const IMPORT_FIELDS: Record<ImportKind, ColumnFieldDef[]> = {
  stock: [
    {
      key: 'sellerSkuCode',
      label: 'sellerSkuCode',
      required: false,
      aliases: [
        'sellerskucode',
        'skusellercode',
        'sellersku',
        'sellercode',
        'sellerskuid',
        'msku',
        'vendorsku',
        'variantsku',
        'channelsku',
        'listingsku',
        'partnercode',
      ],
    },
    {
      key: 'sku',
      label: 'Internal SKU',
      required: false,
      aliases: [
        'sku',
        'skucode',
        'skuid',
        'itemcode',
        'itemid',
        'partno',
        'partnumber',
        'productcode',
        'productid',
        'stylecode',
        'style',
        'articlecode',
        'article',
        'variantcode',
        'fsn',
        'asin',
        'ean',
        'upc',
        'barcode',
        'refcode',
        'code',
      ],
    },
    { key: 'qty', label: 'Quantity / On Hand', required: true, aliases: ['inventorycount', 'onhand', 'onhandqty', 'qty', 'quantity', 'stock', 'stockqty', 'balance', 'count', 'delta', 'change', 'available', 'inventory', 'units'] },
    { key: 'reservedQty', label: 'Blocked / Reserved Qty', required: false, aliases: ['blockedordercount', 'blockedcount', 'blocked', 'reserved', 'reservedqty', 'onhold'] },
    { key: 'name', label: 'Item Name', required: false, aliases: ['name', 'itemname', 'title', 'product', 'productname', 'description', 'item', 'listingname'] },
    { key: 'category', label: 'Category / Type', required: false, aliases: ['category', 'type', 'stage', 'group', 'kind'] },
    { key: 'location', label: 'Location / Channel', required: false, aliases: ['location', 'warehouse', 'channel', 'store', 'storefront', 'marketplace', 'bin', 'rack'] },
    { key: 'unit', label: 'Unit', required: false, aliases: ['unit', 'uom', 'units'] },
    { key: 'reorderLevel', label: 'Reorder Level', required: false, aliases: ['reorder', 'reorderlevel', 'minstock', 'minqty', 'safety', 'safetystock'] },
    { key: 'reason', label: 'Why / Reason', required: false, aliases: ['why', 'reason', 'reasoncode', 'notes', 'note', 'remarks'] },
  ],
  pos: [
    { key: 'poNumber', label: 'PO Number', required: true, aliases: ['ponumber', 'po', 'pono', 'orderno', 'ordernumber', 'purchaseorder'] },
    { key: 'partyName', label: 'Customer / Party', required: true, aliases: ['party', 'partyname', 'customer', 'customername', 'client', 'buyer', 'vendor', 'supplier', 'company'] },
    { key: 'sku', label: 'Linked SKU', required: true, aliases: ['sku', 'skucode', 'itemcode', 'partno', 'productcode', 'item'] },
    { key: 'orderedQty', label: 'Ordered Qty', required: true, aliases: ['ordered', 'orderedqty', 'orderqty', 'qty', 'quantity', 'totalqty'] },
    { key: 'dispatchedQty', label: 'Dispatched / Gone Qty', required: false, aliases: ['dispatched', 'dispatchedqty', 'gone', 'qtygone', 'shipped', 'delivered', 'sent'] },
    { key: 'orderDate', label: 'Order Date', required: false, aliases: ['orderdate', 'podate', 'date', 'createddate'] },
    { key: 'dueDate', label: 'Due Date', required: false, aliases: ['duedate', 'deliverydate', 'targetdate', 'expecteddate', 'deadline'] },
    { key: 'unit', label: 'Unit', required: false, aliases: ['unit', 'uom'] },
    { key: 'itemName', label: 'Item Name', required: false, aliases: ['itemname', 'name', 'product', 'description'] },
    { key: 'notes', label: 'Notes / Why', required: false, aliases: ['notes', 'note', 'remarks', 'why', 'reason'] },
  ],
  dispatches: [
    { key: 'poNumber', label: 'PO Number', required: true, aliases: ['ponumber', 'po', 'pono', 'orderno', 'ordernumber', 'purchaseorder'] },
    { key: 'qtyDispatched', label: 'Qty Dispatched / Gone', required: true, aliases: ['qtydispatched', 'dispatchedqty', 'dispatched', 'gone', 'qtygone', 'shipped', 'qty', 'quantity'] },
    { key: 'dispatchDate', label: 'Dispatch Date', required: true, aliases: ['dispatchdate', 'date', 'shipdate', 'sentdate', 'deliverydate'] },
    { key: 'sourceLocation', label: 'Source Location', required: false, aliases: ['sourcelocation', 'location', 'warehouse', 'from', 'dock'] },
    { key: 'referenceNo', label: 'Waybill / Ref #', required: false, aliases: ['referenceno', 'ref', 'refno', 'waybill', 'invoice', 'tracking', 'challan', 'awb'] },
    { key: 'reasonCode', label: 'Why / Reason', required: false, aliases: ['reason', 'reasoncode', 'why'] },
    { key: 'notes', label: 'Notes', required: false, aliases: ['notes', 'note', 'remarks'] },
  ],
};

function normHeader(raw: string): string {
  return String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');
}

export function autoMapColumns(kind: ImportKind, headers: string[]): Record<string, string> {
  const mapping: Record<string, string> = {};
  const used = new Set<string>();
  const normalized = headers.map((h) => ({ raw: h, norm: normHeader(h) }));

  for (const field of IMPORT_FIELDS[kind]) {
    let best = '';
    for (const alias of field.aliases) {
      const exact = normalized.find((h) => !used.has(h.raw) && h.norm === alias);
      if (exact) {
        best = exact.raw;
        break;
      }
    }
    if (!best) {
      for (const alias of field.aliases) {
        if (alias.length < 4) continue;
        const partial = normalized.find(
          (h) => !used.has(h.raw) && (h.norm.includes(alias) || alias.includes(h.norm)),
        );
        if (partial) {
          best = partial.raw;
          break;
        }
      }
    }
    if (best) {
      mapping[field.key] = best;
      used.add(best);
    } else {
      mapping[field.key] = '';
    }
  }

  return mapping;
}

export async function parseUploadFile(file: File, sheetName?: string): Promise<ParsedWorkbook> {
  const buf = await file.arrayBuffer();
  const wb = XLSX.read(buf, { type: 'array', cellDates: false });
  const sheetNames = wb.SheetNames;
  if (sheetNames.length === 0) {
    throw new Error('The uploaded file contains no readable sheets.');
  }
  const activeSheet = sheetName && sheetNames.includes(sheetName) ? sheetName : sheetNames[0];
  const ws = wb.Sheets[activeSheet];
  const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
    defval: '',
    raw: true,
  });

  const headerSet = new Set<string>();
  const headerRows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1 });
  const firstRow = Array.isArray(headerRows[0]) ? headerRows[0] : [];
  for (const cell of firstRow) {
    const label = String(cell ?? '').trim();
    if (label) headerSet.add(label);
  }
  for (const row of rows.slice(0, 20)) {
    for (const k of Object.keys(row)) {
      if (k && !k.startsWith('__EMPTY')) headerSet.add(k);
    }
  }

  const headers = Array.from(headerSet);
  if (headers.length === 0) {
    throw new Error('No column headers found in the selected sheet.');
  }

  return {
    fileName: file.name,
    sheetNames,
    activeSheet,
    headers,
    rows: rows.slice(0, 1000),
  };
}

export function convertPdfPOToWorkbook(
  sheets: import('../lib/productionMatrixExcel').ParsedMatrixSheet[],
  fileName: string
): ParsedWorkbook {
  const rows: Record<string, unknown>[] = [];
  for (const sheet of sheets) {
    if (sheet.articleName && sheet.color) {
      // Check if this sheet has orderLines (purchase_order table type)
      // The entries in ParsedMatrixSheet from PDF contain extended fields for purchase_order
      const hasOrderData = sheet.entries.some(e => e.itemName || e.design || e.qty > 0);
      if (hasOrderData) {
        for (const entry of sheet.entries) {
          if (entry.itemName || entry.design || entry.qty > 0) {
            rows.push({
              'PO Number': sheet.poNumber,
              'Customer / Party': sheet.partyName,
              SKU: entry.design || entry.itemName || sheet.articleName,
              'Item Name': entry.itemName || entry.design || sheet.articleName,
              'Ordered Qty': entry.qty || entry.rowTotal,
              'Dispatched Qty': 0,
              Unit: entry.unit || 'pcs',
              'Order Date': todayIso(),
              'Due Date': todayIso(),
              Notes: entry.notes || `From PDF: ${sheet.sheetName}`,
            });
          }
        }
      }
    }
  }

  const headers = [
    'PO Number',
    'Customer / Party',
    'SKU',
    'Item Name',
    'Ordered Qty',
    'Dispatched Qty',
    'Unit',
    'Order Date',
    'Due Date',
    'Notes',
  ];

  return {
    fileName,
    sheetNames: ['PDF Purchase Orders'],
    activeSheet: 'PDF Purchase Orders',
    headers,
    rows: rows.slice(0, 1000),
  };
}

export function convertPdfDispatchToWorkbook(
  sheets: import('../lib/productionMatrixExcel').ParsedMatrixSheet[],
  fileName: string
): ParsedWorkbook {
  const rows: Record<string, unknown>[] = [];
  for (const sheet of sheets) {
    // For dispatch sheets, we use the entries which contain bill data
    for (const entry of sheet.entries) {
      if (entry.billNo || entry.rowTotal > 0 || entry.qty > 0) {
        rows.push({
          'PO Number': sheet.poNumber,
          'Qty Dispatched': entry.rowTotal || entry.qty,
          'Dispatch Date': entry.dispatchDate,
          'Source Location': '',
          'Waybill / Ref #': entry.billNo,
          'Why / Reason': 'Bulk Upload Dispatch',
          Notes: entry.notes || `From PDF: ${sheet.sheetName}`,
        });
      }
    }
  }

  const headers = [
    'PO Number',
    'Qty Dispatched',
    'Dispatch Date',
    'Source Location',
    'Waybill / Ref #',
    'Why / Reason',
    'Notes',
  ];

  return {
    fileName,
    sheetNames: ['PDF Dispatches'],
    activeSheet: 'PDF Dispatches',
    headers,
    rows: rows.slice(0, 1000),
  };
}

export function downloadTemplate(kind: ImportKind, data: WorkspaceData): string {
  const wb = XLSX.utils.book_new();
  const today = todayIso();
  const sampleFactory = data.items.find((i) => i.category !== ItemCategory.ONLINE_ITEM);
  const samplePo = data.purchaseOrders.find(
    (p) => p.status === POStatus.OPEN || p.status === POStatus.PARTIAL,
  );

  let sheetName = 'Stock';
  let fileName = `FlowLedger_Stock_Template_${today}.xlsx`;
  let rows: Record<string, string | number>[] = [];

  if (kind === 'stock') {
    sheetName = 'Stock Update';
    fileName = `FlowLedger_Stock_Template_${today}.xlsx`;
    rows = [
      {
        sellerSkuCode: sampleFactory?.sellerSkuCode || 'SLR-VLV-200',
        SKU: sampleFactory?.sku || 'FG-VLV-200',
        'Item Name': sampleFactory?.name || 'Precision Valve Housing V2',
        Category: 'finished_good',
        'Location / Channel': sampleFactory?.location || 'Warehouse A · Rack 2',
        'On Hand': sampleFactory ? sampleFactory.onHandQty + 50 : 500,
        'Reorder Level': sampleFactory?.reorderLevel ?? 150,
        Unit: sampleFactory?.unit || 'pcs',
        Reason: 'Cycle count update',
      },
      {
        sellerSkuCode: 'RD-SELLER-001',
        SKU: 'RD-TEE-BLK',
        'Item Name': 'Classic Cotton Tee (Black)',
        Category: 'online_item',
        'Location / Channel': 'Shared Pool · Online',
        'On Hand': 60,
        'Reorder Level': 15,
        Unit: 'pcs',
        Reason: 'Weekly online stock upload',
      },
    ];
  } else if (kind === 'pos') {
    sheetName = 'Purchase Orders';
    fileName = `FlowLedger_PO_Template_${today}.xlsx`;
    const due = new Date();
    due.setDate(due.getDate() + 10);
    const dueIso = `${due.getFullYear()}-${String(due.getMonth() + 1).padStart(2, '0')}-${String(due.getDate()).padStart(2, '0')}`;
    rows = [
      {
        'PO Number': 'PO-2001',
        'Customer / Party': 'Acme Industrial Supply',
        SKU: sampleFactory?.sku || 'FG-VLV-200',
        'Item Name': sampleFactory?.name || 'Precision Valve Housing V2',
        'Ordered Qty': 300,
        'Dispatched Qty': 0,
        Unit: sampleFactory?.unit || 'pcs',
        'Order Date': today,
        'Due Date': dueIso,
        Notes: 'Uploaded from buyer order sheet',
      },
      {
        'PO Number': 'PO-2002',
        'Customer / Party': 'Beacon Robotics',
        SKU: 'FG-BRK-99',
        'Item Name': 'Heavy Mount Bracket',
        'Ordered Qty': 150,
        'Dispatched Qty': 50,
        Unit: 'pcs',
        'Order Date': today,
        'Due Date': dueIso,
        Notes: 'Partial release already shipped',
      },
    ];
  } else {
    sheetName = 'Dispatches';
    fileName = `FlowLedger_Dispatch_Template_${today}.xlsx`;
    rows = [
      {
        'PO Number': samplePo?.poNumber || 'PO-1041',
        'Dispatch Date': today,
        'Qty Dispatched': samplePo ? Math.min(50, samplePo.remainingQty) : 50,
        'Source Location': 'Warehouse A · Rack 2',
        'Waybill / Ref': 'WB-9001',
        Reason: 'Partial Scheduled Release',
        Notes: 'Uploaded from dock manifest',
      },
    ];
  }

  const ws = XLSX.utils.json_to_sheet(rows);
  const keys = Object.keys(rows[0] || {});
  ws['!cols'] = keys.map((k) => ({ wch: Math.max(16, k.length + 6) }));
  XLSX.utils.book_append_sheet(wb, ws, sheetName);
  XLSX.writeFile(wb, fileName);
  return fileName;
}

function parseNumber(raw: unknown): number | null {
  if (typeof raw === 'number' && Number.isFinite(raw)) return raw;
  const cleaned = String(raw ?? '').replace(/,/g, '').trim();
  if (!cleaned) return null;
  const num = Number(cleaned);
  return Number.isFinite(num) ? num : null;
}

function parseDateIso(raw: unknown, fallback = ''): string | null {
  if (raw === null || raw === undefined || String(raw).trim() === '') {
    return fallback || null;
  }
  if (typeof raw === 'number' && raw > 20000 && raw < 80000) {
    // Excel serial date
    const parsed = XLSX.SSF.parse_date_code(raw);
    if (parsed && parsed.y && parsed.m && parsed.d) {
      return `${String(parsed.y).padStart(4, '0')}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
    }
  }
  const s = String(raw).trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const isoPrefix = s.match(/^(\d{4})[\/.](\d{1,2})[\/.](\d{1,2})/);
  if (isoPrefix) {
    return `${isoPrefix[1]}-${isoPrefix[2].padStart(2, '0')}-${isoPrefix[3].padStart(2, '0')}`;
  }
  const mdy = s.match(/^(\d{1,2})[\/\-](\d{1,2})[\/\-](\d{4})$/);
  if (mdy) {
    const a = Number(mdy[1]);
    const b = Number(mdy[2]);
    // If first part > 12, treat as DD/MM/YYYY; else MM/DD/YYYY
    const month = a > 12 ? b : a;
    const day = a > 12 ? a : b;
    if (month >= 1 && month <= 12 && day >= 1 && day <= 31) {
      return `${mdy[3]}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
    }
  }
  const dt = new Date(s);
  if (!Number.isNaN(dt.getTime())) {
    return `${dt.getFullYear()}-${String(dt.getMonth() + 1).padStart(2, '0')}-${String(dt.getDate()).padStart(2, '0')}`;
  }
  return null;
}

function parseCategory(raw: unknown, fallback: ItemCategory): ItemCategory {
  const s = String(raw ?? '').toLowerCase().trim();
  if (!s) return fallback;
  if (
    s.includes('online') ||
    s.includes('web') ||
    s.includes('store') ||
    s.includes('myntra') ||
    s.includes('roadster') ||
    s === 'based' ||
    s.includes('flipkart') ||
    s.includes('ajio') ||
    s.includes('nykaa') ||
    s.includes('meesho') ||
    s.includes('amazon') ||
    s.includes('shopify') ||
    s.includes('market') ||
    s.includes('ecom')
  ) {
    return ItemCategory.ONLINE_ITEM;
  }
  if (s.includes('raw') || s.includes('material') || s.includes('input')) {
    return ItemCategory.RAW_MATERIAL;
  }
  if (s.includes('wip') || s.includes('progress')) {
    return ItemCategory.WIP;
  }
  if (s.includes('finish') || s.includes('fg') || s.includes('good')) {
    return ItemCategory.FINISHED_GOOD;
  }
  return fallback;
}

export interface PreviewStockRow {
  rowNum: number;
  action: 'create' | 'update' | 'error';
  error?: string;
  sku: string;
  sellerSkuCode: string;
  name: string;
  category: ItemCategory;
  variantType: ItemVariantType;
  location: string;
  unit: string;
  currentQty?: number;
  newOnHand: number;
  qtyDelta: number;
  reservedQty?: number;
  reorderLevel: number;
  reason: string;
  note?: string;
  skuAutoGenerated?: boolean;
  existingItem?: InventoryItem;
}

export interface PreviewPORow {
  rowNum: number;
  action: 'create' | 'update' | 'error';
  error?: string;
  poNumber: string;
  partyName: string;
  sku: string;
  itemName: string;
  unit: string;
  orderedQty: number;
  dispatchedQty: number;
  remainingQty: number;
  status: POStatus;
  orderDate: string;
  dueDate: string;
  notes: string;
  existingPo?: PurchaseOrder;
  existingItem?: InventoryItem;
  willCreateItem: boolean;
}

export interface PreviewDispatchRow {
  rowNum: number;
  action: 'create' | 'error';
  error?: string;
  poNumber: string;
  dispatchDate: string;
  qtyDispatched: number;
  sourceLocation: string;
  referenceNo: string;
  reasonCode: string;
  notes: string;
  poId?: string;
  itemId?: string;
  remainingAfter?: number;
  poStatusAfter?: POStatus;
}

function getCell(row: Record<string, unknown>, mapping: Record<string, string>, key: string): unknown {
  const col = mapping[key];
  return col ? row[col] : '';
}

export function buildStockPreview(
  rows: Record<string, unknown>[],
  mapping: Record<string, string>,
  data: WorkspaceData,
  applyMode: StockApplyMode,
  defaultCategory: ItemCategory,
): PreviewStockRow[] {
  const bySku = new Map<string, InventoryItem>();
  const bySellerCode = new Map<string, InventoryItem>();
  const byName = new Map<string, InventoryItem>();
  for (const it of data.items) {
    bySku.set(it.sku.trim().toUpperCase(), it);
    const sellerKey = it.sellerSkuCode?.trim().toUpperCase();
    if (sellerKey && !bySellerCode.has(sellerKey)) {
      bySellerCode.set(sellerKey, it);
    }
    const nameKey = it.name.trim().toLowerCase();
    if (nameKey && !byName.has(nameKey)) {
      byName.set(nameKey, it);
    }
  }
  const seenSkuInFile = new Map<string, number>();

  return rows.map((row, idx) => {
    const rowNum = idx + 2;
    let rawSku = clampStr(String(getCell(row, mapping, 'sku') ?? ''), VALIDATION_BOUNDS.SKU_MAX).toUpperCase();
    const rawSellerCode = clampStr(
      String(getCell(row, mapping, 'sellerSkuCode') ?? ''),
      VALIDATION_BOUNDS.SELLER_SKU_CODE_MAX,
    ).toUpperCase();
    const rawQty = parseNumber(getCell(row, mapping, 'qty'));
    const rawReserved = parseNumber(getCell(row, mapping, 'reservedQty'));
    const rawName = clampStr(String(getCell(row, mapping, 'name') ?? ''), VALIDATION_BOUNDS.ITEM_NAME_MAX);
    const rawCat = getCell(row, mapping, 'category');
    const rawLoc = clampStr(String(getCell(row, mapping, 'location') ?? ''), VALIDATION_BOUNDS.LOCATION_MAX);
    const rawUnit = clampStr(String(getCell(row, mapping, 'unit') ?? ''), VALIDATION_BOUNDS.UNIT_MAX);
    const rawReorder = parseNumber(getCell(row, mapping, 'reorderLevel'));
    const reason = clampStr(
      String(getCell(row, mapping, 'reason') ?? '') || 'Spreadsheet stock upload',
      VALIDATION_BOUNDS.REASON_MAX,
    );

    const detectedVariant: ItemVariantType = detectMarketplaceVariant(
      rawSku,
      rawSellerCode,
      rawName,
    );
    const isMarketplaceSku =
      isMarketplaceOnlineItem({
        sku: rawSku,
        sellerSkuCode: rawSellerCode,
        name: rawName,
        location: rawLoc,
        category: defaultCategory,
        variantType: detectedVariant,
      }) ||
      rawLoc.toLowerCase().includes('myntra') ||
      rawSellerCode.startsWith('NY-') ||
      rawSellerCode.startsWith('NB-');
    const nextReserved =
      rawReserved !== null ? roundQty(Math.max(0, Math.min(VALIDATION_BOUNDS.MAX_QTY, rawReserved))) : undefined;

    let note = '';
    let skuAutoGenerated = false;

    if (!rawSku && rawSellerCode) {
      const matchedBySeller = bySellerCode.get(rawSellerCode);
      if (matchedBySeller) {
        rawSku = matchedBySeller.sku.trim().toUpperCase();
        note = 'Matched by sellerSkuCode';
      } else {
        rawSku = clampStr(rawSellerCode, VALIDATION_BOUNDS.SKU_MAX);
        note = 'Used sellerSkuCode as SKU';
      }
    }

    if (!rawSku && rawName) {
      const matchedByName = byName.get(rawName.trim().toLowerCase());
      if (matchedByName) {
        rawSku = matchedByName.sku.trim().toUpperCase();
        note = 'Matched SKU by item name';
      } else {
        const generated = normalizeGroupKey(rawName).slice(0, 24);
        if (generated) {
          rawSku = clampStr(generated, VALIDATION_BOUNDS.SKU_MAX);
          skuAutoGenerated = true;
          note = 'Auto-generated SKU';
        }
      }
    }

    if (!rawSku) {
      return {
        rowNum,
        action: 'error',
        error: 'Missing sellerSkuCode, SKU, and item name.',
        sku: '',
        sellerSkuCode: rawSellerCode,
        name: rawName,
        category: defaultCategory,
        variantType: detectedVariant,
        location: rawLoc,
        unit: rawUnit || 'pcs',
        newOnHand: 0,
        qtyDelta: 0,
        reservedQty: nextReserved,
        reorderLevel: 0,
        reason,
      };
    }

    if (rawQty === null) {
      return {
        rowNum,
        action: 'error',
        error: 'Missing or invalid quantity.',
        sku: rawSku,
        sellerSkuCode: rawSellerCode,
        name: rawName,
        category: defaultCategory,
        variantType: detectedVariant,
        location: rawLoc,
        unit: rawUnit || 'pcs',
        newOnHand: 0,
        qtyDelta: 0,
        reservedQty: nextReserved,
        reorderLevel: 0,
        reason,
        note,
        skuAutoGenerated,
      };
    }

    const existing =
      bySku.get(rawSku) || (rawSellerCode ? bySellerCode.get(rawSellerCode) : undefined);
    const effectiveSku = existing ? existing.sku.trim().toUpperCase() : rawSku;
    const runningBase = seenSkuInFile.has(effectiveSku)
      ? seenSkuInFile.get(effectiveSku)!
      : existing?.onHandQty ?? 0;

    if (existing) {
      const nextOnHand = roundQty(applyMode === 'set' ? rawQty : runningBase + rawQty);
      const effectiveSeller = rawSellerCode || existing.sellerSkuCode || '';
      const effectiveName =
        rawName ||
        (existing.name && existing.name.toUpperCase() !== existing.sku.toUpperCase()
          ? existing.name
          : effectiveSeller || existing.name);
      const effectiveVariant = detectMarketplaceVariant(
        effectiveSku,
        effectiveSeller,
        effectiveName,
        existing.variantType,
      );
      const shouldBeOnline =
        isMarketplaceSku ||
        effectiveVariant !== ItemVariantType.STANDARD ||
        existing.category === ItemCategory.ONLINE_ITEM;
      const effectiveCategory = parseCategory(
        rawCat,
        shouldBeOnline ? ItemCategory.ONLINE_ITEM : existing.category,
      );
      const effectiveLocation =
        rawLoc ||
        (effectiveCategory === ItemCategory.ONLINE_ITEM &&
        (!existing.location || existing.location === 'Main Warehouse')
          ? 'Marketplace · Online'
          : existing.location);
      if (effectiveSeller && effectiveSeller !== (existing.sellerSkuCode || '')) {
        note = note ? `${note} · Sets sellerSkuCode` : 'Sets sellerSkuCode';
      }
      if (effectiveCategory === ItemCategory.ONLINE_ITEM && existing.category !== ItemCategory.ONLINE_ITEM) {
        note = note ? `${note} · Moves to Online` : 'Moves to Online';
      }
      if (nextOnHand < 0 || nextOnHand > VALIDATION_BOUNDS.MAX_QTY) {
        return {
          rowNum,
          action: 'error',
          error: `Resulting stock (${formatNum(nextOnHand)}) is out of valid range.`,
          sku: effectiveSku,
          sellerSkuCode: effectiveSeller,
          name: effectiveName,
          category: effectiveCategory,
          variantType: effectiveVariant,
          location: effectiveLocation,
          unit: rawUnit || existing.unit,
          currentQty: runningBase,
          newOnHand: nextOnHand,
          qtyDelta: roundQty(nextOnHand - runningBase),
          reservedQty: nextReserved,
          reorderLevel: rawReorder !== null ? roundQty(Math.max(0, rawReorder)) : existing.reorderLevel,
          reason,
          note,
          skuAutoGenerated,
          existingItem: existing,
        };
      }
      seenSkuInFile.set(effectiveSku, nextOnHand);
      return {
        rowNum,
        action: 'update',
        sku: effectiveSku,
        sellerSkuCode: effectiveSeller,
        name: effectiveName,
        category: effectiveCategory,
        variantType: effectiveVariant,
        location: effectiveLocation,
        unit: rawUnit || existing.unit,
        currentQty: runningBase,
        newOnHand: nextOnHand,
        qtyDelta: roundQty(nextOnHand - runningBase),
        reservedQty: nextReserved,
        reorderLevel: rawReorder !== null ? roundQty(Math.max(0, rawReorder)) : existing.reorderLevel,
        reason,
        note,
        skuAutoGenerated,
        existingItem: existing,
      };
    }

    const fallbackCat = isMarketplaceSku ? ItemCategory.ONLINE_ITEM : defaultCategory;
    const category = parseCategory(rawCat, fallbackCat);
    const displayName = rawName || rawSellerCode || rawSku;
    const defaultReorder = isMarketplaceSku ? 5 : 50;
    const defaultLoc =
      category === ItemCategory.ONLINE_ITEM ? 'Marketplace · Online' : 'Main Warehouse';
    const nextOnHand = roundQty(rawQty);
    if (nextOnHand < 0 || nextOnHand > VALIDATION_BOUNDS.MAX_QTY) {
      return {
        rowNum,
        action: 'error',
        error: 'Opening stock for a new SKU must be 0 or greater.',
        sku: rawSku,
        sellerSkuCode: rawSellerCode,
        name: displayName,
        category,
        variantType: detectedVariant,
        location: rawLoc || defaultLoc,
        unit: rawUnit || 'pcs',
        newOnHand: nextOnHand,
        qtyDelta: nextOnHand,
        reservedQty: nextReserved,
        reorderLevel: rawReorder !== null ? roundQty(Math.max(0, rawReorder)) : defaultReorder,
        reason,
      };
    }

    if (seenSkuInFile.has(rawSku)) {
      return {
        rowNum,
        action: 'error',
        error: 'Duplicate new SKU in the same upload file.',
        sku: rawSku,
        sellerSkuCode: rawSellerCode,
        name: displayName,
        category,
        variantType: detectedVariant,
        location: rawLoc || defaultLoc,
        unit: rawUnit || 'pcs',
        newOnHand: nextOnHand,
        qtyDelta: nextOnHand,
        reservedQty: nextReserved,
        reorderLevel: rawReorder !== null ? roundQty(Math.max(0, rawReorder)) : defaultReorder,
        reason,
      };
    }

    seenSkuInFile.set(rawSku, nextOnHand);
    return {
      rowNum,
      action: 'create',
      sku: rawSku,
      sellerSkuCode: rawSellerCode,
      name: displayName,
      category,
      variantType: detectedVariant,
      location: rawLoc || defaultLoc,
      unit: rawUnit || 'pcs',
      currentQty: 0,
      newOnHand: nextOnHand,
      qtyDelta: nextOnHand,
      reservedQty: nextReserved,
      reorderLevel: rawReorder !== null ? roundQty(Math.max(0, rawReorder)) : defaultReorder,
      reason,
      note,
      skuAutoGenerated,
    };
  });
}

export function buildPOPreview(
  rows: Record<string, unknown>[],
  mapping: Record<string, string>,
  data: WorkspaceData,
  autoCreateMissingSku: boolean,
): PreviewPORow[] {
  const itemBySku = new Map<string, InventoryItem>();
  for (const it of data.items) {
    itemBySku.set(it.sku.trim().toUpperCase(), it);
  }
  const poByNum = new Map<string, PurchaseOrder>();
  for (const po of data.purchaseOrders) {
    poByNum.set(po.poNumber.trim().toUpperCase(), po);
  }
  const seenPo = new Set<string>();
  const today = todayIso();

  return rows.map((row, idx) => {
    const rowNum = idx + 2;
    const poNumber = clampStr(String(getCell(row, mapping, 'poNumber') ?? ''), VALIDATION_BOUNDS.PO_NUMBER_MAX).toUpperCase();
    const partyName = clampStr(String(getCell(row, mapping, 'partyName') ?? ''), VALIDATION_BOUNDS.PARTY_NAME_MAX);
    const sku = clampStr(String(getCell(row, mapping, 'sku') ?? ''), VALIDATION_BOUNDS.SKU_MAX).toUpperCase();
    const rawOrdered = parseNumber(getCell(row, mapping, 'orderedQty'));
    const rawDispatched = parseNumber(getCell(row, mapping, 'dispatchedQty'));
    const orderDate = parseDateIso(getCell(row, mapping, 'orderDate'), today);
    const dueDate = parseDateIso(getCell(row, mapping, 'dueDate'), orderDate || today);
    const unit = clampStr(String(getCell(row, mapping, 'unit') ?? ''), VALIDATION_BOUNDS.UNIT_MAX);
    const itemName = clampStr(String(getCell(row, mapping, 'itemName') ?? ''), VALIDATION_BOUNDS.ITEM_NAME_MAX);
    const notes = clampStr(String(getCell(row, mapping, 'notes') ?? ''), VALIDATION_BOUNDS.NOTES_MAX);

    const makeErr = (error: string): PreviewPORow => ({
      rowNum,
      action: 'error',
      error,
      poNumber,
      partyName,
      sku,
      itemName: itemName || sku,
      unit: unit || 'pcs',
      orderedQty: rawOrdered ?? 0,
      dispatchedQty: rawDispatched ?? 0,
      remainingQty: 0,
      status: POStatus.OPEN,
      orderDate: orderDate || today,
      dueDate: dueDate || today,
      notes,
      willCreateItem: false,
    });

    if (!poNumber) return makeErr('Missing PO number.');
    if (seenPo.has(poNumber)) return makeErr('Duplicate PO number in upload file.');
    seenPo.add(poNumber);

    if (!orderDate || !dueDate) return makeErr('Invalid order or due date format (use YYYY-MM-DD).');

    const existingPo = poByNum.get(poNumber);
    if (existingPo) {
      if (existingPo.status === POStatus.FULFILLED || existingPo.status === POStatus.CANCELLED) {
        return makeErr(`PO ${poNumber} is already ${existingPo.status} and cannot be modified.`);
      }
      const nextDispatched = rawDispatched !== null ? roundQty(Math.max(0, rawDispatched)) : existingPo.dispatchedQty;
      if (nextDispatched > existingPo.orderedQty + 0.0001) {
        return makeErr(`Dispatched qty (${formatNum(nextDispatched)}) exceeds ordered qty (${formatNum(existingPo.orderedQty)}).`);
      }
      const nextRemaining = roundQty(Math.max(0, existingPo.orderedQty - nextDispatched));
      const nextStatus =
        nextRemaining <= 0.0001
          ? POStatus.FULFILLED
          : nextDispatched > 0
            ? POStatus.PARTIAL
            : POStatus.OPEN;

      return {
        rowNum,
        action: 'update',
        poNumber,
        partyName: partyName || existingPo.partyName,
        sku: existingPo.sku,
        itemName: existingPo.itemName,
        unit: existingPo.unit,
        orderedQty: existingPo.orderedQty,
        dispatchedQty: nextDispatched,
        remainingQty: nextRemaining,
        status: nextStatus,
        orderDate: existingPo.orderDate,
        dueDate: dueDate || existingPo.dueDate,
        notes: notes || existingPo.notes,
        existingPo,
        existingItem: itemBySku.get(existingPo.sku.trim().toUpperCase()),
        willCreateItem: false,
      };
    }

    if (!partyName) return makeErr('Missing customer / party name.');
    if (!sku) return makeErr('Missing linked SKU code.');
    if (rawOrdered === null || rawOrdered <= 0) return makeErr('Ordered quantity must be greater than 0.');

    const existingItem = itemBySku.get(sku);
    if (existingItem && existingItem.category === ItemCategory.ONLINE_ITEM) {
      return makeErr(`${sku} is an Online Item and cannot be linked to a PO.`);
    }
    if (!existingItem && !autoCreateMissingSku) {
      return makeErr(`SKU ${sku} not found. Enable "Auto-create missing SKUs" or add it first.`);
    }

    const orderedQty = roundQty(rawOrdered);
    const dispatchedQty = roundQty(Math.max(0, rawDispatched ?? 0));
    if (dispatchedQty > orderedQty + 0.0001) {
      return makeErr(`Dispatched qty (${formatNum(dispatchedQty)}) exceeds ordered qty (${formatNum(orderedQty)}).`);
    }
    const remainingQty = roundQty(Math.max(0, orderedQty - dispatchedQty));
    const status =
      remainingQty <= 0.0001
        ? POStatus.FULFILLED
        : dispatchedQty > 0
          ? POStatus.PARTIAL
          : POStatus.OPEN;

    return {
      rowNum,
      action: 'create',
      poNumber,
      partyName,
      sku,
      itemName: existingItem?.name || itemName || sku,
      unit: existingItem?.unit || unit || 'pcs',
      orderedQty,
      dispatchedQty,
      remainingQty,
      status,
      orderDate,
      dueDate,
      notes,
      existingItem,
      willCreateItem: !existingItem,
    };
  });
}

export function buildDispatchPreview(
  rows: Record<string, unknown>[],
  mapping: Record<string, string>,
  data: WorkspaceData,
): PreviewDispatchRow[] {
  const poByNum = new Map<string, PurchaseOrder>();
  for (const po of data.purchaseOrders) {
    poByNum.set(po.poNumber.trim().toUpperCase(), po);
  }
  const runningRemaining = new Map<string, number>();

  return rows.map((row, idx) => {
    const rowNum = idx + 2;
    const poNumber = clampStr(String(getCell(row, mapping, 'poNumber') ?? ''), VALIDATION_BOUNDS.PO_NUMBER_MAX).toUpperCase();
    const qty = parseNumber(getCell(row, mapping, 'qtyDispatched'));
    const dispatchDate = parseDateIso(getCell(row, mapping, 'dispatchDate'), '');
    const sourceLocation = clampStr(String(getCell(row, mapping, 'sourceLocation') ?? ''), VALIDATION_BOUNDS.LOCATION_MAX);
    const referenceNo = clampStr(String(getCell(row, mapping, 'referenceNo') ?? ''), VALIDATION_BOUNDS.REF_NO_MAX);
    const reasonCode = clampStr(
      String(getCell(row, mapping, 'reasonCode') ?? '') || 'Bulk Upload Dispatch',
      VALIDATION_BOUNDS.REASON_MAX,
    );
    const notes = clampStr(String(getCell(row, mapping, 'notes') ?? ''), VALIDATION_BOUNDS.NOTES_MAX);

    const makeErr = (error: string): PreviewDispatchRow => ({
      rowNum,
      action: 'error',
      error,
      poNumber,
      dispatchDate: dispatchDate || '',
      qtyDispatched: qty ?? 0,
      sourceLocation,
      referenceNo,
      reasonCode,
      notes,
    });

    if (!poNumber) return makeErr('Missing PO number.');
    const po = poByNum.get(poNumber);
    if (!po) return makeErr(`PO ${poNumber} not found.`);
    if (po.status === POStatus.FULFILLED || po.status === POStatus.CANCELLED) {
      return makeErr(`PO ${poNumber} is already ${po.status}.`);
    }
    if (!dispatchDate) return makeErr('Missing or invalid dispatch date (use YYYY-MM-DD).');
    if (qty === null || qty <= 0) return makeErr('Dispatch quantity must be greater than 0.');

    const rounded = roundQty(qty);
    const prevRem = runningRemaining.has(po.id) ? runningRemaining.get(po.id)! : po.remainingQty;
    if (rounded > prevRem + 0.0001) {
      return makeErr(`Exceeds remaining PO balance (${formatNum(prevRem)} ${po.unit}).`);
    }
    const nextRem = roundQty(Math.max(0, prevRem - rounded));
    runningRemaining.set(po.id, nextRem);

    const item = data.items.find((i) => i.id === po.itemId);
    return {
      rowNum,
      action: 'create',
      poNumber: po.poNumber,
      dispatchDate,
      qtyDispatched: rounded,
      sourceLocation: sourceLocation || item?.location || 'Main Warehouse',
      referenceNo,
      reasonCode,
      notes,
      poId: po.id,
      itemId: po.itemId,
      remainingAfter: nextRem,
      poStatusAfter: nextRem <= 0.0001 ? POStatus.FULFILLED : POStatus.PARTIAL,
    };
  });
}

function getActor() {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const rawName = user.displayName || user.email?.split('@')[0] || 'Operator';
  return { uid: user.uid, name: clampStr(rawName, VALIDATION_BOUNDS.DISPLAY_NAME_MAX) };
}

function genId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

async function commitChunked(ops: Array<(batch: ReturnType<typeof writeBatch>) => void>, pathLabel: string) {
  // Each op closure performs up to 3 Firestore writes (create: item+po+timeline, update: po+timeline, dispatch: dispatch+timeline+po+item).
  // 150 ops * 3 writes = 450, safely below Firestore's 500-write batch limit.
  const CHUNK_OPS = 150;
  for (let i = 0; i < ops.length; i += CHUNK_OPS) {
    const batch = writeBatch(db);
    for (const apply of ops.slice(i, i + CHUNK_OPS)) {
      apply(batch);
    }
    try {
      await batch.commit();
    } catch (err) {
      handleFirestoreError(err, OperationType.WRITE, pathLabel);
    }
  }
}

export async function applyStockImport(
  preview: PreviewStockRow[],
  fileName: string,
  allItems: InventoryItem[] = [],
): Promise<{ created: number; updated: number }> {
  const { uid, name: actorName } = getActor();
  const valid = preview.filter((r) => r.action !== 'error');
  if (valid.length === 0) throw new Error('No valid rows to import.');

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const metaOps: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const today = todayIso();
  let created = 0;
  let updated = 0;

  // Consolidate multiple updates targeting the same existing SKU into one item update + all timeline events
  const finalByItemId = new Map<string, { item: InventoryItem; newOnHand: number; events: PreviewStockRow[] }>();

  for (const r of valid) {
    if (r.action === 'create') {
      const itemId = genId('itm');
      created++;
      const displayRef = r.sellerSkuCode || r.sku;
      ops.push((batch) => {
        batch.set(doc(db, 'items', itemId), {
          ownerId: uid,
          sku: r.sku,
          sellerSkuCode: r.sellerSkuCode || '',
          name: r.name,
          category: r.category,
          variantType: r.variantType ?? ItemVariantType.STANDARD,
          sharedStockGroup: '',
          location: r.location,
          unit: r.unit,
          onHandQty: r.newOnHand,
          reservedQty: r.reservedQty ?? 0,
          reorderLevel: r.reorderLevel,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
          updatedBy: actorName,
        });
        batch.set(doc(db, 'timelineEvents', genId('evt')), {
          ownerId: uid,
          eventDate: today,
          eventType: TimelineEventType.ITEM_CREATED,
          entityType: EntityType.ITEM,
          entityId: itemId,
          referenceCode: clampStr(displayRef, VALIDATION_BOUNDS.SKU_MAX),
          itemId,
          qtyDelta: r.newOnHand,
          balanceAfter: r.newOnHand,
          unit: r.unit,
          what: clampStr(`Imported ${displayRef} (${r.name}) — ${formatNum(r.newOnHand)} ${r.unit}`, VALIDATION_BOUNDS.WHAT_MAX),
          why: clampStr(r.reason, VALIDATION_BOUNDS.WHY_MAX),
          how: clampStr(`Bulk upload · ${fileName} · ${r.location}`, VALIDATION_BOUNDS.HOW_MAX),
          linkedFromId: '',
          linkedToId: itemId,
          actorName,
          createdAt: serverTimestamp(),
        });
      });
    } else if (r.action === 'update' && r.existingItem) {
      updated++;
      const entry = finalByItemId.get(r.existingItem.id) || {
        item: r.existingItem,
        newOnHand: r.newOnHand,
        events: [],
      };
      entry.newOnHand = r.newOnHand;
      entry.events.push(r);
      finalByItemId.set(r.existingItem.id, entry);
    }
  }

  // Propagate changes to linked Roadster/Based partners not explicitly in this upload
  const syncedPartnerUpdates = new Map<string, { item: InventoryItem; newOnHand: number }>();
  for (const [, entry] of finalByItemId.entries()) {
    const group = entry.item.sharedStockGroup?.trim();
    if (!group || allItems.length === 0) continue;
    const totalDelta = roundQty(entry.newOnHand - entry.item.onHandQty);
    if (totalDelta === 0) continue;
    for (const other of allItems) {
      if (other.id === entry.item.id || other.sharedStockGroup?.trim() !== group) continue;
      if (finalByItemId.has(other.id)) continue;
      const baseQty = syncedPartnerUpdates.get(other.id)?.newOnHand ?? other.onHandQty;
      syncedPartnerUpdates.set(other.id, {
        item: other,
        newOnHand: roundQty(Math.max(0, baseQty + totalDelta)),
      });
    }
  }

  for (const [itemId, entry] of finalByItemId.entries()) {
    const lastEv = entry.events[entry.events.length - 1];
    const nextReserved = lastEv?.reservedQty ?? entry.item.reservedQty;
    const latestSellerCode = [...entry.events]
      .reverse()
      .find((ev) => ev.sellerSkuCode && ev.sellerSkuCode !== (entry.item.sellerSkuCode || ''))
      ?.sellerSkuCode;
    const latestName = [...entry.events]
      .reverse()
      .find((ev) => ev.name && ev.name !== entry.item.name)
      ?.name;
    const latestVariant = [...entry.events]
      .reverse()
      .find((ev) => ev.variantType && ev.variantType !== (entry.item.variantType ?? ItemVariantType.STANDARD))
      ?.variantType;
    const latestCategory = [...entry.events]
      .reverse()
      .find((ev) => ev.category && ev.category !== entry.item.category)
      ?.category;
    const latestLocation = [...entry.events]
      .reverse()
      .find((ev) => ev.location && ev.location !== entry.item.location)
      ?.location;

    ops.push((batch) => {
      batch.update(doc(db, 'items', itemId), {
        onHandQty: entry.newOnHand,
        reservedQty: nextReserved,
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });
    });

    if (latestSellerCode || latestName || latestVariant || latestCategory || latestLocation) {
      // Must commit in a separate batch so Firestore never merges stock + metadata keys into one write
      const metaPatch: Record<string, unknown> = {
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      };
      if (latestSellerCode) metaPatch.sellerSkuCode = latestSellerCode;
      if (latestName) metaPatch.name = latestName;
      if (latestVariant) metaPatch.variantType = latestVariant;
      if (latestCategory) metaPatch.category = latestCategory;
      if (latestLocation) metaPatch.location = latestLocation;
      metaOps.push((batch) => {
        batch.update(doc(db, 'items', itemId), metaPatch);
      });
    }

    for (const ev of entry.events) {
      const sign = ev.qtyDelta >= 0 ? '+' : '';
      const displayRef = ev.sellerSkuCode || ev.sku;
      ops.push((batch) => {
        batch.set(doc(db, 'timelineEvents', genId('evt')), {
          ownerId: uid,
          eventDate: today,
          eventType: TimelineEventType.STOCK_ADJUST,
          entityType: EntityType.ITEM,
          entityId: itemId,
          referenceCode: clampStr(displayRef, VALIDATION_BOUNDS.SKU_MAX),
          itemId,
          qtyDelta: ev.qtyDelta,
          balanceAfter: ev.newOnHand,
          unit: entry.item.unit,
          what: clampStr(
            `${sign}${formatNum(ev.qtyDelta)} ${entry.item.unit} on ${displayRef} (${formatNum(ev.currentQty ?? entry.item.onHandQty)} → ${formatNum(ev.newOnHand)} ${entry.item.unit})`,
            VALIDATION_BOUNDS.WHAT_MAX,
          ),
          why: clampStr(ev.reason, VALIDATION_BOUNDS.WHY_MAX),
          how: clampStr(`Bulk upload · ${fileName} · By ${actorName}`, VALIDATION_BOUNDS.HOW_MAX),
          linkedFromId: itemId,
          linkedToId: itemId,
          actorName,
          createdAt: serverTimestamp(),
        });
      });
    }
  }

  for (const [partnerId, pEntry] of syncedPartnerUpdates.entries()) {
    ops.push((batch) => {
      batch.update(doc(db, 'items', partnerId), {
        onHandQty: pEntry.newOnHand,
        reservedQty: pEntry.item.reservedQty,
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });
    });
  }

  await commitChunked(ops, 'bulk_stock_import');
  if (metaOps.length > 0) {
    await commitChunked(metaOps, 'bulk_stock_metadata_sync');
  }
  return { created, updated };
}

export async function applyPOImport(
  preview: PreviewPORow[],
  fileName: string,
): Promise<{ created: number; updated: number }> {
  const { uid, name: actorName } = getActor();
  const valid = preview.filter((r) => r.action !== 'error');
  if (valid.length === 0) throw new Error('No valid PO rows to import.');

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
  const today = todayIso();
  const newItemIdsBySku = new Map<string, string>();
  const reserveDeltaByItemId = new Map<string, { base: number; delta: number }>();
  let created = 0;
  let updated = 0;

  for (const r of valid) {
    if (r.action === 'create') {
      created++;
      let itemId = r.existingItem?.id || newItemIdsBySku.get(r.sku);
      if (!itemId) {
        itemId = genId('itm');
        newItemIdsBySku.set(r.sku, itemId);
        const createdItemId = itemId;
        const initReserved = r.remainingQty;
        ops.push((batch) => {
          batch.set(doc(db, 'items', createdItemId), {
            ownerId: uid,
            sku: r.sku,
            name: r.itemName || r.sku,
            category: ItemCategory.FINISHED_GOOD,
            location: 'Main Warehouse',
            unit: r.unit,
            onHandQty: 0,
            reservedQty: 0,
            reorderLevel: 50,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            updatedBy: actorName,
          });
        });
        reserveDeltaByItemId.set(createdItemId, { base: 0, delta: initReserved });
      } else {
        const cur = reserveDeltaByItemId.get(itemId) || {
          base: r.existingItem?.reservedQty ?? 0,
          delta: 0,
        };
        cur.delta = roundQty(cur.delta + r.remainingQty);
        reserveDeltaByItemId.set(itemId, cur);
      }

      const poId = genId('po');
      const finalItemId = itemId;
      ops.push((batch) => {
        batch.set(doc(db, 'purchaseOrders', poId), {
          ownerId: uid,
          poNumber: r.poNumber,
          partyName: r.partyName,
          itemId: finalItemId,
          sku: r.sku,
          itemName: r.itemName,
          unit: r.unit,
          orderedQty: r.orderedQty,
          dispatchedQty: r.dispatchedQty,
          remainingQty: r.remainingQty,
          status: r.status,
          orderDate: r.orderDate,
          dueDate: r.dueDate,
          notes: r.notes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'timelineEvents', genId('evt')), {
          ownerId: uid,
          eventDate: r.orderDate,
          eventType: TimelineEventType.PO_CREATED,
          entityType: EntityType.PO,
          entityId: poId,
          referenceCode: r.poNumber,
          itemId: finalItemId,
          qtyDelta: r.orderedQty,
          balanceAfter: r.remainingQty,
          unit: r.unit,
          what: clampStr(
            `Imported ${r.poNumber} for ${r.partyName} — ${formatNum(r.orderedQty)} ${r.unit} (${formatNum(r.dispatchedQty)} gone, ${formatNum(r.remainingQty)} left)`,
            VALIDATION_BOUNDS.WHAT_MAX,
          ),
          why: clampStr(r.notes || `Bulk PO upload due ${r.dueDate}`, VALIDATION_BOUNDS.WHY_MAX),
          how: clampStr(`Bulk upload · ${fileName} · By ${actorName}`, VALIDATION_BOUNDS.HOW_MAX),
          linkedFromId: finalItemId,
          linkedToId: poId,
          actorName,
          createdAt: serverTimestamp(),
        });
      });
    } else if (r.action === 'update' && r.existingPo) {
      updated++;
      const po = r.existingPo;
      const diffRes = roundQty(r.remainingQty - po.remainingQty);
      if (r.existingItem && diffRes !== 0) {
        const cur = reserveDeltaByItemId.get(r.existingItem.id) || {
          base: r.existingItem.reservedQty,
          delta: 0,
        };
        cur.delta = roundQty(cur.delta + diffRes);
        reserveDeltaByItemId.set(r.existingItem.id, cur);
      }
      // Strict action keys matching firestore.rules Action: Log dispatch updating cumulative gone/left/status
      ops.push((batch) => {
        batch.update(doc(db, 'purchaseOrders', po.id), {
          dispatchedQty: r.dispatchedQty,
          remainingQty: r.remainingQty,
          status: r.status,
          updatedAt: serverTimestamp(),
        });
        batch.set(doc(db, 'timelineEvents', genId('evt')), {
          ownerId: uid,
          eventDate: today,
          eventType: TimelineEventType.DISPATCH,
          entityType: EntityType.PO,
          entityId: po.id,
          referenceCode: po.poNumber,
          itemId: po.itemId,
          qtyDelta: roundQty(po.dispatchedQty - r.dispatchedQty),
          balanceAfter: r.remainingQty,
          unit: po.unit,
          what: clampStr(
            `Updated ${po.poNumber} via upload — ${formatNum(r.dispatchedQty)} gone, ${formatNum(r.remainingQty)} left`,
            VALIDATION_BOUNDS.WHAT_MAX,
          ),
          why: clampStr(r.notes || 'PO fulfillment updated from spreadsheet', VALIDATION_BOUNDS.WHY_MAX),
          how: clampStr(`Bulk upload · ${fileName} · By ${actorName}`, VALIDATION_BOUNDS.HOW_MAX),
          linkedFromId: po.itemId,
          linkedToId: po.id,
          actorName,
          createdAt: serverTimestamp(),
        });
      });
    }
  }

  // Note: cannot update a newly created doc AND set it in the same batch; use separate commit for reservations
  await commitChunked(ops, 'bulk_po_import');

  if (reserveDeltaByItemId.size > 0) {
    const resOps: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];
    for (const [itemId, { base, delta }] of reserveDeltaByItemId.entries()) {
      const nextRes = roundQty(Math.max(0, base + delta));
      resOps.push((batch) => {
        batch.update(doc(db, 'items', itemId), {
          reservedQty: nextRes,
          updatedAt: serverTimestamp(),
          updatedBy: actorName,
        });
      });
    }
    await commitChunked(resOps, 'bulk_po_reserve_sync');
  }

  return { created, updated };
}

export async function applyDispatchImport(
  preview: PreviewDispatchRow[],
  data: WorkspaceData,
  fileName: string,
): Promise<{ posted: number }> {
  const { uid, name: actorName } = getActor();
  const valid = preview.filter((r) => r.action === 'create' && r.poId && r.itemId);
  if (valid.length === 0) throw new Error('No valid dispatch rows to post.');

  const poState = new Map<string, { po: PurchaseOrder; dispatched: number; remaining: number }>();
  const itemDelta = new Map<string, { item: InventoryItem; qtyOut: number }>();

  for (const r of valid) {
    const po = data.purchaseOrders.find((p) => p.id === r.poId);
    const item = data.items.find((i) => i.id === r.itemId);
    if (!po || !item) continue;

    const pEntry = poState.get(po.id) || {
      po,
      dispatched: po.dispatchedQty,
      remaining: po.remainingQty,
    };
    pEntry.dispatched = roundQty(pEntry.dispatched + r.qtyDispatched);
    pEntry.remaining = roundQty(Math.max(0, po.orderedQty - pEntry.dispatched));
    poState.set(po.id, pEntry);

    const iEntry = itemDelta.get(item.id) || { item, qtyOut: 0 };
    iEntry.qtyOut = roundQty(iEntry.qtyOut + r.qtyDispatched);
    itemDelta.set(item.id, iEntry);
  }

  const ops: Array<(batch: ReturnType<typeof writeBatch>) => void> = [];

  for (const r of valid) {
    const po = data.purchaseOrders.find((p) => p.id === r.poId);
    if (!po) continue;
    const dspId = genId('dsp');
    ops.push((batch) => {
      batch.set(doc(collection(db, 'dispatches'), dspId), {
        ownerId: uid,
        poId: po.id,
        poNumber: po.poNumber,
        itemId: po.itemId,
        sku: po.sku,
        itemName: po.itemName,
        unit: po.unit,
        dispatchDate: r.dispatchDate,
        qtyDispatched: r.qtyDispatched,
        sourceLocation: r.sourceLocation,
        referenceNo: r.referenceNo,
        reasonCode: r.reasonCode,
        notes: r.notes,
        loggedBy: actorName,
        createdAt: serverTimestamp(),
      });
      batch.set(doc(db, 'timelineEvents', genId('evt')), {
        ownerId: uid,
        eventDate: r.dispatchDate,
        eventType: TimelineEventType.DISPATCH,
        entityType: EntityType.DISPATCH,
        entityId: po.id,
        referenceCode: po.poNumber,
        itemId: po.itemId,
        qtyDelta: -r.qtyDispatched,
        balanceAfter: r.remainingAfter ?? 0,
        unit: po.unit,
        what: clampStr(
          `Dispatched ${formatNum(r.qtyDispatched)} ${po.unit} on ${po.poNumber} — ${formatNum(r.remainingAfter ?? 0)} left`,
          VALIDATION_BOUNDS.WHAT_MAX,
        ),
        why: clampStr(
          r.notes ? `${r.reasonCode} — ${r.notes}` : `${r.reasonCode} (${po.partyName})`,
          VALIDATION_BOUNDS.WHY_MAX,
        ),
        how: clampStr(
          `Bulk upload · ${fileName}${r.referenceNo ? ` · Ref ${r.referenceNo}` : ''}`,
          VALIDATION_BOUNDS.HOW_MAX,
        ),
        linkedFromId: po.itemId,
        linkedToId: po.id,
        actorName,
        createdAt: serverTimestamp(),
      });
    });
  }

  for (const [poId, entry] of poState.entries()) {
    const nextStatus = entry.remaining <= 0.0001 ? POStatus.FULFILLED : POStatus.PARTIAL;
    ops.push((batch) => {
      batch.update(doc(db, 'purchaseOrders', poId), {
        dispatchedQty: entry.dispatched,
        remainingQty: entry.remaining,
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
    });
  }

  for (const [itemId, entry] of itemDelta.entries()) {
    ops.push((batch) => {
      batch.update(doc(db, 'items', itemId), {
        onHandQty: roundQty(Math.max(0, entry.item.onHandQty - entry.qtyOut)),
        reservedQty: roundQty(Math.max(0, entry.item.reservedQty - entry.qtyOut)),
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });
    });
  }

  await commitChunked(ops, 'bulk_dispatch_import');
  return { posted: valid.length };
}
