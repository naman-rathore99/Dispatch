import type { Timestamp } from 'firebase/firestore';

// Shared validation bounds synced verbatim with firebase-blueprint.json and firestore.rules
export const VALIDATION_BOUNDS = {
  ID_MAX: 128,
  ID_REGEX: /^[a-zA-Z0-9_-]+$/,
  DATE_REGEX: /^\d{4}-\d{2}-\d{2}$/,
  DISPLAY_NAME_MAX: 80,
  SKU_MAX: 40,
  PO_NUMBER_MAX: 40,
  BATCH_CODE_MAX: 40,
  ITEM_NAME_MAX: 100,
  PARTY_NAME_MAX: 100,
  LOCATION_MAX: 60,
  LINE_NAME_MAX: 60,
  UNIT_MAX: 20,
  REF_NO_MAX: 60,
  REASON_MAX: 60,
  SHARED_GROUP_MAX: 60,
  SELLER_SKU_CODE_MAX: 60,
  COLOR_MAX: 60,
  BILL_NO_MAX: 40,
  SIZE_MAX: 16,
  SOURCE_FILE_MAX: 120,
  ENTRY_NOTES_MAX: 300,
  NOTES_MAX: 400,
  WHAT_MAX: 220,
  WHY_MAX: 260,
  HOW_MAX: 260,
  MAX_QTY: 100000000,
} as const;

export enum ItemCategory {
  RAW_MATERIAL = 'raw_material',
  WIP = 'wip',
  FINISHED_GOOD = 'finished_good',
  ONLINE_ITEM = 'online_item',
}

export enum ItemVariantType {
  STANDARD = '',
  ROADSTER = 'roadster',
  BASED = 'based',
}

export enum POStatus {
  OPEN = 'open',
  PARTIAL = 'partial',
  FULFILLED = 'fulfilled',
  CANCELLED = 'cancelled',
}

export enum ProductionStatus {
  PLANNED = 'planned',
  IN_PROGRESS = 'in_progress',
  COMPLETED = 'completed',
  ON_HOLD = 'on_hold',
}

export enum TimelineEventType {
  PO_CREATED = 'po_created',
  DISPATCH = 'dispatch',
  PRODUCTION_START = 'production_start',
  PRODUCTION_OUTPUT = 'production_output',
  STOCK_ADJUST = 'stock_adjust',
  ITEM_CREATED = 'item_created',
}

export enum EntityType {
  ITEM = 'item',
  PO = 'po',
  DISPATCH = 'dispatch',
  PRODUCTION = 'production',
}

export type NavView =
  | 'stage'
  | 'timeline'
  | 'pos'
  | 'inventory'
  | 'production'
  | 'upload'
  | 'export';

export interface InventoryItem {
  id: string;
  ownerId: string;
  sku: string;
  name: string;
  category: ItemCategory;
  location: string;
  unit: string;
  onHandQty: number;
  reservedQty: number;
  reorderLevel: number;
  variantType?: ItemVariantType;
  sharedStockGroup?: string;
  sellerSkuCode?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
  updatedBy: string;
}

export interface PurchaseOrder {
  id: string;
  ownerId: string;
  poNumber: string;
  partyName: string;
  itemId: string;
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
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DispatchLog {
  id: string;
  ownerId: string;
  poId: string;
  poNumber: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  dispatchDate: string;
  qtyDispatched: number;
  sourceLocation: string;
  referenceNo: string;
  reasonCode: string;
  notes: string;
  loggedBy: string;
  createdAt?: Timestamp;
}

export interface ProductionRun {
  id: string;
  ownerId: string;
  batchCode: string;
  itemId: string;
  sku: string;
  itemName: string;
  unit: string;
  lineName: string;
  targetQty: number;
  producedQty: number;
  scrapQty: number;
  postedToStockQty: number;
  status: ProductionStatus;
  startDate: string;
  targetDate: string;
  notes: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface TimelineEvent {
  id: string;
  ownerId: string;
  eventDate: string;
  eventType: TimelineEventType;
  entityType: EntityType;
  entityId: string;
  referenceCode: string;
  itemId: string;
  qtyDelta: number;
  balanceAfter: number;
  unit: string;
  what: string;
  why: string;
  how: string;
  linkedFromId: string;
  linkedToId: string;
  actorName: string;
  createdAt?: Timestamp;
}

export type ProductionSheetStatus = 'active' | 'completed';

export interface ProductionSheet {
  id: string;
  ownerId: string;
  poNumber: string;
  articleName?: string;
  color: string;
  partyName: string;
  sizes: string[];
  requiredBySize: Record<string, number>;
  sentBySize: Record<string, number>;
  requiredTotal: number;
  dispatchedTotal: number;
  netBalance: number;
  pendingBalance: number;
  extraTotal: number;
  entryCount: number;
  status: ProductionSheetStatus;
  notes: string;
  sourceFile: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface ProductionSheetEntry {
  id: string;
  ownerId: string;
  sheetId: string;
  srNo: number;
  billNo: string;
  dispatchDate: string;
  qtyBySize: Record<string, number>;
  rowTotal: number;
  notes: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface SheetMetrics {
  requiredTotal: number;
  sentBySize: Record<string, number>;
  balanceBySize: Record<string, number>;
  dispatchedTotal: number;
  netBalance: number;
  pendingBalance: number;
  extraTotal: number;
}

export function computeSheetMetrics(
  sizes: string[],
  requiredBySize: Record<string, number>,
  entries: Array<{ qtyBySize: Record<string, number> }>,
): SheetMetrics {
  const sentBySize: Record<string, number> = {};
  const balanceBySize: Record<string, number> = {};
  let requiredTotal = 0;
  let dispatchedTotal = 0;
  let pendingBalance = 0;
  let extraTotal = 0;

  for (const sz of sizes) {
    const req = roundQty(Math.max(0, Number(requiredBySize[sz] || 0)));
    requiredTotal = roundQty(requiredTotal + req);
    let sent = 0;
    for (const e of entries) {
      const q = Number(e.qtyBySize?.[sz] || 0);
      if (Number.isFinite(q) && q > 0) sent += q;
    }
    sent = roundQty(sent);
    sentBySize[sz] = sent;
    dispatchedTotal = roundQty(dispatchedTotal + sent);
    const bal = roundQty(req - sent);
    balanceBySize[sz] = bal;
    if (bal > 0) pendingBalance = roundQty(pendingBalance + bal);
    if (bal < 0) extraTotal = roundQty(extraTotal + Math.abs(bal));
  }

  return {
    requiredTotal,
    sentBySize,
    balanceBySize,
    dispatchedTotal,
    netBalance: roundQty(requiredTotal - dispatchedTotal),
    pendingBalance,
    extraTotal,
  };
}

export interface WorkspaceData {
  items: InventoryItem[];
  purchaseOrders: PurchaseOrder[];
  dispatches: DispatchLog[];
  productionRuns: ProductionRun[];
  timelineEvents: TimelineEvent[];
}

export interface SelectedEntity {
  type: 'item' | 'po' | 'production';
  id: string;
}

export type ActiveModal =
  | null
  | { type: 'quick_update'; itemId?: string }
  | { type: 'new_item'; defaultCategory?: ItemCategory; defaultSku?: string }
  | { type: 'adjust_stock'; itemId: string }
  | { type: 'new_po'; itemId?: string }
  | { type: 'log_dispatch'; poId?: string }
  | { type: 'new_production'; itemId?: string }
  | { type: 'log_output'; runId: string };

export const CATEGORY_LABELS: Record<ItemCategory, string> = {
  [ItemCategory.RAW_MATERIAL]: 'Raw Material',
  [ItemCategory.WIP]: 'Work in Progress',
  [ItemCategory.FINISHED_GOOD]: 'Finished Good',
  [ItemCategory.ONLINE_ITEM]: 'Online Item',
};

export const VARIANT_LABELS: Record<ItemVariantType, string> = {
  [ItemVariantType.STANDARD]: 'Standard',
  [ItemVariantType.ROADSTER]: 'Roadster',
  [ItemVariantType.BASED]: 'Based',
};

export const PO_STATUS_LABELS: Record<POStatus, string> = {
  [POStatus.OPEN]: 'Open',
  [POStatus.PARTIAL]: 'Partial',
  [POStatus.FULFILLED]: 'Fulfilled',
  [POStatus.CANCELLED]: 'Cancelled',
};

export const PRODUCTION_STATUS_LABELS: Record<ProductionStatus, string> = {
  [ProductionStatus.PLANNED]: 'Planned',
  [ProductionStatus.IN_PROGRESS]: 'In Progress',
  [ProductionStatus.COMPLETED]: 'Completed',
  [ProductionStatus.ON_HOLD]: 'On Hold',
};

export const EVENT_TYPE_LABELS: Record<TimelineEventType, string> = {
  [TimelineEventType.PO_CREATED]: 'PO Created',
  [TimelineEventType.DISPATCH]: 'Dispatch',
  [TimelineEventType.PRODUCTION_START]: 'Run Started',
  [TimelineEventType.PRODUCTION_OUTPUT]: 'Output Posted',
  [TimelineEventType.STOCK_ADJUST]: 'Stock Adjust',
  [TimelineEventType.ITEM_CREATED]: 'SKU Added',
};

export const DISPATCH_REASONS = [
  'Customer PO Fulfillment',
  'Partial Scheduled Release',
  'Urgent Expedite Shipment',
  'Balance Clearance',
  'Replacement / Claim Shipment',
] as const;

export const ADJUST_REASONS = [
  'Customer Order / Sold (−)',
  'Customer Return (+)',
  'Supplier Delivery Receipt',
  'Cycle Count Variance',
  'Raw Material Consumption',
  'Damaged / QC Rejection',
  'Warehouse Transfer',
] as const;

export function normalizeGroupKey(raw: string): string {
  return raw
    .trim()
    .toUpperCase()
    .replace(/[^A-Z0-9_-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, VALIDATION_BOUNDS.SHARED_GROUP_MAX);
}

export function getLinkedPartners<T extends { id: string; sharedStockGroup?: string }>(
  item: T,
  allItems: T[],
): T[] {
  const key = item.sharedStockGroup?.trim();
  if (!key) return [];
  return allItems.filter((other) => other.id !== item.id && other.sharedStockGroup?.trim() === key);
}

export function detectMarketplaceVariant(
  sku?: string,
  sellerSkuCode?: string,
  name?: string,
  currentVariant?: ItemVariantType,
): ItemVariantType {
  if (currentVariant === ItemVariantType.ROADSTER || currentVariant === ItemVariantType.BASED) {
    return currentVariant;
  }
  const s = (sku || '').trim().toUpperCase();
  const sc = (sellerSkuCode || '').trim().toUpperCase();
  const n = (name || '').trim().toUpperCase();
  if (s.startsWith('RDST') || s.startsWith('RD-')) {
    return ItemVariantType.ROADSTER;
  }
  if (s.startsWith('BASD') || s.startsWith('BS-')) {
    return ItemVariantType.BASED;
  }
  if (sc.startsWith('NY-') || /\bROADSTER\b/.test(n)) {
    return ItemVariantType.ROADSTER;
  }
  if (sc.startsWith('NB-') || (/(?:^|[\s(\[])BASED(?:$|[\s)\]])/.test(n) && !/-BASED\b/.test(n))) {
    return ItemVariantType.BASED;
  }
  return ItemVariantType.STANDARD;
}

export function isMarketplaceOnlineItem(item: {
  sku?: string;
  sellerSkuCode?: string;
  name?: string;
  location?: string;
  category?: ItemCategory;
  variantType?: ItemVariantType;
}): boolean {
  if (item.category === ItemCategory.ONLINE_ITEM) return true;
  const v = detectMarketplaceVariant(item.sku, item.sellerSkuCode, item.name, item.variantType);
  if (v === ItemVariantType.ROADSTER || v === ItemVariantType.BASED) return true;
  const loc = (item.location || '').toUpperCase();
  if (loc.includes('MYNTRA') || loc.includes('MARKETPLACE') || loc.includes('ONLINE')) return true;
  return false;
}

export function todayIso(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatNum(n: number): string {
  return new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(n);
}

export function roundQty(n: number): number {
  return Math.round(n * 100) / 100;
}

export function clampStr(str: string, max: number): string {
  return str.trim().slice(0, max);
}

/**
 * Standalone dispatch bills have no PO required target (requiredTotal === 0),
 * keeping them cleanly separate from PO Size-Matrix tracking sheets.
 */
export function isDispatchOnlySheet(sheet: Pick<ProductionSheet, 'requiredTotal'>): boolean {
  return Number(sheet.requiredTotal || 0) <= 0;
}

/**
 * Canonical grouping key for standalone dispatch bills so PO/Bill variations
 * like "PO 001", "PO-001", "PO#001", and "001" always merge into one bill.
 */
export function dispatchGroupKey(poNumber: string, partyName?: string): string {
  const normPo = (poNumber || '')
    .trim()
    .toUpperCase()
    .replace(/^PO[\s#\-_:]*/i, '')
    .replace(/[\s#\-_:]+/g, '');
  const normParty =
    (partyName || '').trim().toUpperCase().replace(/\s+/g, ' ') || 'UNASSIGNED PARTY';
  return `${normPo}|${normParty}`;
}

export interface ParsedDispatchMeta {
  eWayBillNo: string;
  packages: string;
  rateText: string;
  amountText: string;
  taxText: string;
  totalText: string;
  supplierName: string;
  hsnCode: string;
  poDate: string;
  description: string;
}

export function parseDispatchMeta(notes: string): ParsedDispatchMeta {
  const empty: ParsedDispatchMeta = {
    eWayBillNo: '',
    packages: '',
    rateText: '',
    amountText: '',
    taxText: '',
    totalText: '',
    supplierName: '',
    hsnCode: '',
    poDate: '',
    description: '',
  };
  if (!notes) return empty;
  const parts = notes.split(/\s*·\s*/).map((p) => p.trim()).filter(Boolean);
  for (const p of parts) {
    if (/^e-?way(\s*bill)?\s*:/i.test(p)) {
      empty.eWayBillNo = p.replace(/^e-?way(\s*bill)?\s*:\s*/i, '').trim();
    } else if (/pkts|packets|ctns|cartons|boxes|bags/i.test(p)) {
      empty.packages = p;
    } else if (/^rate[\s:=]+/i.test(p)) {
      empty.rateText = p.replace(/^rate[\s:=]+/i, '').trim();
    } else if (/^(amt|amount)[\s:=]+/i.test(p)) {
      empty.amountText = p.replace(/^(amt|amount)[\s:=]+/i, '').trim();
    } else if (/^(gst|tax)[\s:=]+/i.test(p)) {
      empty.taxText = p.replace(/^(gst|tax)[\s:=]+/i, '').trim();
    } else if (/^(grand\s*)?total[\s:=]+/i.test(p)) {
      empty.totalText = p.replace(/^(grand\s*)?total[\s:=]+/i, '').trim();
    } else if (/^hsn[\s:=]+/i.test(p)) {
      empty.hsnCode = p.replace(/^hsn[\s:=]+/i, '').trim();
    } else if (/^po\s*date\s*:/i.test(p)) {
      empty.poDate = p.replace(/^po\s*date\s*:\s*/i, '').trim();
    } else if (/^bill\s+/i.test(p)) {
      continue;
    } else if (/(pvt\.?\s*ltd|llp|inc|impex|exports|enterprises|traders|industries|co\.|corp)/i.test(p)) {
      empty.supplierName = p;
    } else if (!empty.description) {
      empty.description = p;
    }
  }
  return empty;
}

