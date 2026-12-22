import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  type Timestamp,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  ItemCategory,
  ItemVariantType,
  TimelineEventType,
  VALIDATION_BOUNDS,
  clampStr,
  type DispatchLog,
  type InventoryItem,
  type ProductionRun,
  type ProductionSheet,
  type PurchaseOrder,
  type TimelineEvent,
  type WorkspaceData,
} from '../types/ledger';

export interface ShareOptions {
  title: string;
  includeFactory: boolean;
  includeOnline: boolean;
  includeProduction: boolean;
}

export interface SharedSnapshotDoc {
  id: string;
  ownerId: string;
  title: string;
  active: boolean;
  includeFactory: boolean;
  includeOnline: boolean;
  includeProduction: boolean;
  itemCount: number;
  poCount: number;
  eventCount: number;
  snapshot: WorkspaceData & { productionSheets?: ProductionSheet[] };
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

function generateShareToken(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
  return `shr_${hex}`;
}

export function isValidShareId(id: string): boolean {
  return (
    typeof id === 'string' &&
    id.length >= 24 &&
    id.length <= VALIDATION_BOUNDS.ID_MAX &&
    VALIDATION_BOUNDS.ID_REGEX.test(id)
  );
}

export function buildShareUrl(shareId: string): string {
  if (!isValidShareId(shareId)) return '';
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('share', shareId);
  return url.toString();
}

/**
 * Strips ownerId and Firestore Timestamp instances to produce a compact,
 * PII-free JSON-safe snapshot respecting the owner's selected sections.
 */
export function serializeWorkspaceSnapshot(
  data: WorkspaceData,
  opts: Pick<ShareOptions, 'includeFactory' | 'includeOnline' | 'includeProduction'>,
  productionSheets: ProductionSheet[] = [],
): WorkspaceData & { productionSheets: ProductionSheet[] } {
  const factoryItemIds = new Set(
    data.items.filter((i) => i.category !== ItemCategory.ONLINE_ITEM).map((i) => i.id),
  );
  const onlineItemIds = new Set(
    data.items.filter((i) => i.category === ItemCategory.ONLINE_ITEM).map((i) => i.id),
  );

  const items: InventoryItem[] = data.items
    .filter((i) => {
      if (i.category === ItemCategory.ONLINE_ITEM) return opts.includeOnline;
      return opts.includeFactory;
    })
    .slice(0, 1000)
    .map((i) => ({
      id: i.id,
      ownerId: '',
      sku: i.sku,
      name: i.name,
      category: i.category,
      location: i.location,
      unit: i.unit,
      onHandQty: i.onHandQty,
      reservedQty: i.reservedQty,
      reorderLevel: i.reorderLevel,
      variantType: i.variantType ?? ItemVariantType.STANDARD,
      sharedStockGroup: i.sharedStockGroup ?? '',
      sellerSkuCode: i.sellerSkuCode ?? '',
      updatedBy: i.updatedBy,
    }));

  const purchaseOrders: PurchaseOrder[] = (opts.includeFactory ? data.purchaseOrders : [])
    .slice(0, 300)
    .map((p) => ({
      id: p.id,
      ownerId: '',
      poNumber: p.poNumber,
      partyName: p.partyName,
      itemId: p.itemId,
      sku: p.sku,
      itemName: p.itemName,
      unit: p.unit,
      orderedQty: p.orderedQty,
      dispatchedQty: p.dispatchedQty,
      remainingQty: p.remainingQty,
      status: p.status,
      orderDate: p.orderDate,
      dueDate: p.dueDate,
      notes: p.notes,
    }));

  const dispatches: DispatchLog[] = (opts.includeFactory ? data.dispatches : [])
    .slice(0, 600)
    .map((d) => ({
      id: d.id,
      ownerId: '',
      poId: d.poId,
      poNumber: d.poNumber,
      itemId: d.itemId,
      sku: d.sku,
      itemName: d.itemName,
      unit: d.unit,
      dispatchDate: d.dispatchDate,
      qtyDispatched: d.qtyDispatched,
      sourceLocation: d.sourceLocation,
      referenceNo: d.referenceNo,
      reasonCode: d.reasonCode,
      notes: d.notes,
      loggedBy: d.loggedBy,
    }));

  const productionRuns: ProductionRun[] = (opts.includeProduction ? data.productionRuns : [])
    .slice(0, 300)
    .map((r) => ({
      id: r.id,
      ownerId: '',
      batchCode: r.batchCode,
      itemId: r.itemId,
      sku: r.sku,
      itemName: r.itemName,
      unit: r.unit,
      lineName: r.lineName,
      targetQty: r.targetQty,
      producedQty: r.producedQty,
      scrapQty: r.scrapQty,
      postedToStockQty: r.postedToStockQty,
      status: r.status,
      startDate: r.startDate,
      targetDate: r.targetDate,
      notes: r.notes,
    }));

  const timelineEvents: TimelineEvent[] = data.timelineEvents
    .filter((ev) => {
      if (
        ev.eventType === TimelineEventType.PO_CREATED ||
        ev.eventType === TimelineEventType.DISPATCH
      ) {
        return opts.includeFactory;
      }
      if (
        ev.eventType === TimelineEventType.PRODUCTION_START ||
        ev.eventType === TimelineEventType.PRODUCTION_OUTPUT
      ) {
        return opts.includeProduction;
      }
      if (ev.itemId && onlineItemIds.has(ev.itemId)) return opts.includeOnline;
      if (ev.itemId && factoryItemIds.has(ev.itemId)) return opts.includeFactory;
      return opts.includeFactory || opts.includeOnline || opts.includeProduction;
    })
    .slice(0, 600)
    .map((ev) => ({
      id: ev.id,
      ownerId: '',
      eventDate: ev.eventDate,
      eventType: ev.eventType,
      entityType: ev.entityType,
      entityId: ev.entityId,
      referenceCode: ev.referenceCode,
      itemId: ev.itemId,
      qtyDelta: ev.qtyDelta,
      balanceAfter: ev.balanceAfter,
      unit: ev.unit,
      what: ev.what,
      why: ev.why,
      how: ev.how,
      linkedFromId: ev.linkedFromId,
      linkedToId: ev.linkedToId,
      actorName: ev.actorName,
    }));

  const serializedSheets: ProductionSheet[] = (opts.includeFactory ? productionSheets : [])
    .slice(0, 300)
    .map((s) => ({
      id: s.id,
      ownerId: '',
      poNumber: s.poNumber ?? '',
      articleName: s.articleName ?? '',
      color: s.color ?? '',
      partyName: s.partyName ?? '',
      sizes: Array.isArray(s.sizes) ? s.sizes : [],
      requiredBySize: s.requiredBySize ?? {},
      sentBySize: s.sentBySize ?? {},
      requiredTotal: Number(s.requiredTotal || 0),
      dispatchedTotal: Number(s.dispatchedTotal || 0),
      netBalance: Number(s.netBalance || 0),
      pendingBalance: Number(s.pendingBalance || 0),
      extraTotal: Number(s.extraTotal || 0),
      entryCount: Number(s.entryCount || 0),
      status: s.status ?? 'active',
      notes: s.notes ?? '',
      sourceFile: s.sourceFile ?? '',
    }));

  return {
    items,
    purchaseOrders,
    dispatches,
    productionRuns,
    timelineEvents,
    productionSheets: serializedSheets,
  };
}

function assertSnapshotFits(snapshot: WorkspaceData) {
  const approxBytes = new Blob([JSON.stringify(snapshot)]).size;
  if (approxBytes > 900_000) {
    throw new Error(
      'This snapshot is too large for a single share link (over 900 KB). Try excluding a section.',
    );
  }
}

export async function createShareLink(
  data: WorkspaceData,
  opts: ShareOptions,
  productionSheets: ProductionSheet[] = [],
): Promise<{ shareId: string; url: string }> {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const shareId = generateShareToken();
  const title = clampStr(opts.title || 'Operations View', 100);
  const snapshot = serializeWorkspaceSnapshot(data, opts, productionSheets);
  assertSnapshotFits(snapshot);

  try {
    await setDoc(doc(db, 'sharedSnapshots', shareId), {
      ownerId: user.uid,
      title,
      active: true,
      includeFactory: opts.includeFactory,
      includeOnline: opts.includeOnline,
      includeProduction: opts.includeProduction,
      itemCount: snapshot.items.length,
      poCount: snapshot.purchaseOrders.length,
      eventCount: snapshot.timelineEvents.length,
      snapshot,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    return { shareId, url: buildShareUrl(shareId) };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `sharedSnapshots/${shareId}`);
  }
}

export async function refreshShareLink(
  share: SharedSnapshotDoc,
  data: WorkspaceData,
  productionSheets: ProductionSheet[] = [],
): Promise<void> {
  const snapshot = serializeWorkspaceSnapshot(
    data,
    {
      includeFactory: share.includeFactory,
      includeOnline: share.includeOnline,
      includeProduction: share.includeProduction,
    },
    productionSheets,
  );
  assertSnapshotFits(snapshot);

  try {
    await updateDoc(doc(db, 'sharedSnapshots', share.id), {
      title: clampStr(share.title, 100),
      active: share.active,
      includeFactory: share.includeFactory,
      includeOnline: share.includeOnline,
      includeProduction: share.includeProduction,
      itemCount: snapshot.items.length,
      poCount: snapshot.purchaseOrders.length,
      eventCount: snapshot.timelineEvents.length,
      snapshot,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `sharedSnapshots/${share.id}`);
  }
}

export async function setShareLinkActive(
  shareId: string,
  title: string,
  active: boolean,
): Promise<void> {
  try {
    await updateDoc(doc(db, 'sharedSnapshots', shareId), {
      title: clampStr(title, 100),
      active,
      updatedAt: serverTimestamp(),
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `sharedSnapshots/${shareId}`);
  }
}

export async function deleteShareLink(shareId: string): Promise<void> {
  try {
    await deleteDoc(doc(db, 'sharedSnapshots', shareId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `sharedSnapshots/${shareId}`);
  }
}

export function subscribeOwnerShareLinks(
  uid: string,
  onLinks: (links: SharedSnapshotDoc[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const q = query(collection(db, 'sharedSnapshots'), where('ownerId', '==', uid), limit(30));
  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<SharedSnapshotDoc, 'id'>) }))
        .sort((a, b) => (b.updatedAt?.toMillis() ?? 0) - (a.updatedAt?.toMillis() ?? 0));
      onLinks(list);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'sharedSnapshots');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function fetchSharedSnapshot(shareId: string): Promise<SharedSnapshotDoc | null> {
  if (!isValidShareId(shareId)) return null;
  try {
    const snap = await getDoc(doc(db, 'sharedSnapshots', shareId));
    if (!snap.exists()) return null;
    const raw = snap.data() as Omit<SharedSnapshotDoc, 'id'>;
    if (!raw.active && auth.currentUser?.uid !== raw.ownerId) {
      return null;
    }
    return {
      id: snap.id,
      ...raw,
      snapshot: {
        items: Array.isArray(raw.snapshot?.items) ? raw.snapshot.items : [],
        purchaseOrders: Array.isArray(raw.snapshot?.purchaseOrders)
          ? raw.snapshot.purchaseOrders
          : [],
        dispatches: Array.isArray(raw.snapshot?.dispatches) ? raw.snapshot.dispatches : [],
        productionRuns: Array.isArray(raw.snapshot?.productionRuns)
          ? raw.snapshot.productionRuns
          : [],
        timelineEvents: Array.isArray(raw.snapshot?.timelineEvents)
          ? raw.snapshot.timelineEvents
          : [],
        productionSheets: Array.isArray(raw.snapshot?.productionSheets)
          ? raw.snapshot.productionSheets
          : [],
      },
    };
  } catch {
    return null;
  }
}
