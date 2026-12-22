import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  onSnapshot,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  EntityType,
  ItemCategory,
  ItemVariantType,
  POStatus,
  ProductionStatus,
  TimelineEventType,
  VALIDATION_BOUNDS,
  VARIANT_LABELS,
  clampStr,
  detectMarketplaceVariant,
  formatNum,
  isMarketplaceOnlineItem,
  normalizeGroupKey,
  roundQty,
  todayIso,
  type DispatchLog,
  type InventoryItem,
  type ProductionRun,
  type PurchaseOrder,
  type TimelineEvent,
  type WorkspaceData,
} from '../types/ledger';

function genId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function getActor(): { uid: string; name: string } {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  const rawName = user.displayName || user.email?.split('@')[0] || 'Operator';
  return { uid: user.uid, name: clampStr(rawName, VALIDATION_BOUNDS.DISPLAY_NAME_MAX) };
}

export async function ensureUserProfile(): Promise<void> {
  const user = auth.currentUser;
  if (!user) return;
  const displayName = clampStr(
    user.displayName || user.email?.split('@')[0] || 'Operator',
    VALIDATION_BOUNDS.DISPLAY_NAME_MAX,
  );
  const path = `users/${user.uid}`;
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'users', user.uid);
      const snap = await tx.get(ref);
      if (!snap.exists()) {
        tx.set(ref, {
          uid: user.uid,
          displayName,
          role: 'owner',
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      } else if (snap.data().displayName !== displayName) {
        tx.update(ref, {
          displayName,
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, path);
  }
}

export function subscribeWorkspace(
  uid: string,
  onData: (partial: Partial<WorkspaceData>, ready: boolean) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  const loaded = new Set<string>();
  const checkReady = () => loaded.size >= 5;

  const wrapErr = (col: string) => (err: unknown) => {
    try {
      handleFirestoreError(err, OperationType.LIST, col);
    } catch (wrapped) {
      onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
    }
  };

  const unsubs: Unsubscribe[] = [];

  unsubs.push(
    onSnapshot(
      query(collection(db, 'items'), where('ownerId', '==', uid), limit(1000)),
      (snap) => {
        loaded.add('items');
        const items = snap.docs
          .map((d) => {
            const raw = d.data() as Omit<InventoryItem, 'id'> & { skuSellerCode?: string };
            const sellerSkuCode = raw.sellerSkuCode || raw.skuSellerCode || '';
            const detectedVariant = detectMarketplaceVariant(
              raw.sku,
              sellerSkuCode,
              raw.name,
              raw.variantType,
            );
            const isOnline = isMarketplaceOnlineItem({
              sku: raw.sku,
              sellerSkuCode,
              name: raw.name,
              location: raw.location,
              category: raw.category,
              variantType: detectedVariant,
            });
            const normalizedCategory = isOnline ? ItemCategory.ONLINE_ITEM : raw.category;
            const normalizedLocation =
              isOnline && (!raw.location || raw.location === 'Main Warehouse')
                ? 'Marketplace · Online'
                : raw.location;
            return {
              id: d.id,
              ...raw,
              sellerSkuCode,
              variantType: detectedVariant,
              category: normalizedCategory,
              location: normalizedLocation,
            };
          })
          .sort((a, b) => (a.sellerSkuCode || a.sku).localeCompare(b.sellerSkuCode || b.sku));
        onData({ items }, checkReady());
      },
      wrapErr('items'),
    ),
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'purchaseOrders'), where('ownerId', '==', uid), limit(200)),
      (snap) => {
        loaded.add('purchaseOrders');
        const purchaseOrders = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<PurchaseOrder, 'id'>) }))
          .sort((a, b) => b.orderDate.localeCompare(a.orderDate));
        onData({ purchaseOrders }, checkReady());
      },
      wrapErr('purchaseOrders'),
    ),
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'dispatches'), where('ownerId', '==', uid), limit(500)),
      (snap) => {
        loaded.add('dispatches');
        const dispatches = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<DispatchLog, 'id'>) }))
          .sort((a, b) => b.dispatchDate.localeCompare(a.dispatchDate));
        onData({ dispatches }, checkReady());
      },
      wrapErr('dispatches'),
    ),
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'productionRuns'), where('ownerId', '==', uid), limit(200)),
      (snap) => {
        loaded.add('productionRuns');
        const productionRuns = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<ProductionRun, 'id'>) }))
          .sort((a, b) => b.startDate.localeCompare(a.startDate));
        onData({ productionRuns }, checkReady());
      },
      wrapErr('productionRuns'),
    ),
  );

  unsubs.push(
    onSnapshot(
      query(collection(db, 'timelineEvents'), where('ownerId', '==', uid), limit(500)),
      (snap) => {
        loaded.add('timelineEvents');
        const timelineEvents = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<TimelineEvent, 'id'>) }))
          .sort((a, b) => {
            if (a.eventDate !== b.eventDate) return b.eventDate.localeCompare(a.eventDate);
            return (b.createdAt?.toMillis() ?? 0) - (a.createdAt?.toMillis() ?? 0);
          });
        onData({ timelineEvents }, checkReady());
      },
      wrapErr('timelineEvents'),
    ),
  );

  return () => {
    unsubs.forEach((u) => u());
  };
}

async function findLinkedPartnerIds(
  uid: string,
  sourceItemId: string,
  sharedStockGroup?: string,
): Promise<string[]> {
  const key = sharedStockGroup?.trim();
  if (!key) return [];
  const snap = await getDocs(
    query(
      collection(db, 'items'),
      where('ownerId', '==', uid),
      where('sharedStockGroup', '==', key),
      limit(20),
    ),
  );
  return snap.docs.map((d) => d.id).filter((id) => id !== sourceItemId);
}

export interface CreateItemInput {
  sku: string;
  name: string;
  category: ItemCategory;
  location: string;
  unit: string;
  onHandQty: number;
  reorderLevel: number;
  why: string;
  how: string;
  eventDate?: string;
  variantType?: ItemVariantType;
  sharedStockGroup?: string;
  sellerSkuCode?: string;
}

export async function createItem(input: CreateItemInput): Promise<string> {
  const { uid, name: actorName } = getActor();
  const itemId = genId('itm');
  const eventId = genId('evt');
  const onHand = roundQty(Math.max(0, input.onHandQty));
  const reorder = roundQty(Math.max(0, input.reorderLevel));
  const sku = clampStr(input.sku.toUpperCase(), VALIDATION_BOUNDS.SKU_MAX);
  const itemName = clampStr(input.name, VALIDATION_BOUNDS.ITEM_NAME_MAX);
  const location = clampStr(input.location, VALIDATION_BOUNDS.LOCATION_MAX);
  const unit = clampStr(input.unit || 'pcs', VALIDATION_BOUNDS.UNIT_MAX);
  const eventDate = input.eventDate || todayIso();
  const sharedStockGroup = input.sharedStockGroup ? normalizeGroupKey(input.sharedStockGroup) : '';
  const sellerSkuCode = clampStr((input.sellerSkuCode || '').toUpperCase(), VALIDATION_BOUNDS.SELLER_SKU_CODE_MAX);
  const variantType = detectMarketplaceVariant(sku, sellerSkuCode, itemName, input.variantType);
  const isOnline = isMarketplaceOnlineItem({
    sku,
    sellerSkuCode,
    name: itemName,
    location,
    category: input.category,
    variantType,
  });
  const effectiveCategory = isOnline ? ItemCategory.ONLINE_ITEM : input.category;
  const effectiveLocation =
    isOnline && (!location || location === 'Main Warehouse')
      ? 'Marketplace · Online'
      : location;

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'items', itemId), {
      ownerId: uid,
      sku,
      name: itemName,
      category: effectiveCategory,
      location: effectiveLocation,
      unit,
      onHandQty: onHand,
      reservedQty: 0,
      reorderLevel: reorder,
      variantType,
      sharedStockGroup,
      sellerSkuCode,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
      updatedBy: actorName,
    });
    const variantNote = variantType ? ` [${VARIANT_LABELS[variantType]}]` : '';
    batch.set(doc(db, 'timelineEvents', eventId), {
      ownerId: uid,
      eventDate,
      eventType: TimelineEventType.ITEM_CREATED,
      entityType: EntityType.ITEM,
      entityId: itemId,
      referenceCode: sku,
      itemId,
      qtyDelta: onHand,
      balanceAfter: onHand,
      unit,
      what: clampStr(`Registered ${sku}${variantNote} (${itemName}) with ${formatNum(onHand)} ${unit}`, VALIDATION_BOUNDS.WHAT_MAX),
      why: clampStr(input.why || 'Catalog onboarding & opening stock count', VALIDATION_BOUNDS.WHY_MAX),
      how: clampStr(input.how || `Stored at ${location} · Logged by ${actorName}`, VALIDATION_BOUNDS.HOW_MAX),
      linkedFromId: '',
      linkedToId: itemId,
      actorName,
      createdAt: serverTimestamp(),
    });
    await batch.commit();
    return itemId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `items/${itemId}`);
  }
}

export interface CreatePairedItemInput {
  name: string;
  roadsterSku: string;
  basedSku: string;
  roadsterSellerCode?: string;
  basedSellerCode?: string;
  category: ItemCategory;
  location: string;
  unit: string;
  onHandQty: number;
  reorderLevel: number;
  why?: string;
  how?: string;
  eventDate?: string;
}

export async function createPairedRoadsterBasedItems(
  input: CreatePairedItemInput,
): Promise<{ roadsterId: string; basedId: string; sharedStockGroup: string }> {
  const { uid, name: actorName } = getActor();
  const roadsterId = genId('itm');
  const basedId = genId('itm');
  const onHand = roundQty(Math.max(0, input.onHandQty));
  const reorder = roundQty(Math.max(0, input.reorderLevel));
  const itemName = clampStr(input.name, VALIDATION_BOUNDS.ITEM_NAME_MAX);
  const roadsterSku = clampStr(input.roadsterSku.toUpperCase(), VALIDATION_BOUNDS.SKU_MAX);
  const basedSku = clampStr(input.basedSku.toUpperCase(), VALIDATION_BOUNDS.SKU_MAX);
  const roadsterSellerCode = clampStr((input.roadsterSellerCode || '').toUpperCase(), VALIDATION_BOUNDS.SELLER_SKU_CODE_MAX);
  const basedSellerCode = clampStr((input.basedSellerCode || '').toUpperCase(), VALIDATION_BOUNDS.SELLER_SKU_CODE_MAX);
  const location = clampStr(input.location || 'Website · Direct Store', VALIDATION_BOUNDS.LOCATION_MAX);
  const unit = clampStr(input.unit || 'pcs', VALIDATION_BOUNDS.UNIT_MAX);
  const eventDate = input.eventDate || todayIso();
  const baseSlug = normalizeGroupKey(itemName) || normalizeGroupKey(roadsterSku) || 'PAIR';
  const sharedStockGroup = clampStr(
    `${baseSlug.slice(0, 46)}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
    VALIDATION_BOUNDS.SHARED_GROUP_MAX,
  );
  const ts = serverTimestamp();

  try {
    const batch = writeBatch(db);
    batch.set(doc(db, 'items', roadsterId), {
      ownerId: uid,
      sku: roadsterSku,
      name: itemName,
      category: input.category,
      location,
      unit,
      onHandQty: onHand,
      reservedQty: 0,
      reorderLevel: reorder,
      variantType: ItemVariantType.ROADSTER,
      sharedStockGroup,
      sellerSkuCode: roadsterSellerCode,
      createdAt: ts,
      updatedAt: ts,
      updatedBy: actorName,
    });
    batch.set(doc(db, 'items', basedId), {
      ownerId: uid,
      sku: basedSku,
      name: itemName,
      category: input.category,
      location,
      unit,
      onHandQty: onHand,
      reservedQty: 0,
      reorderLevel: reorder,
      variantType: ItemVariantType.BASED,
      sharedStockGroup,
      sellerSkuCode: basedSellerCode,
      createdAt: ts,
      updatedAt: ts,
      updatedBy: actorName,
    });
    batch.set(doc(db, 'timelineEvents', genId('evt')), {
      ownerId: uid,
      eventDate,
      eventType: TimelineEventType.ITEM_CREATED,
      entityType: EntityType.ITEM,
      entityId: roadsterId,
      referenceCode: roadsterSku,
      itemId: roadsterId,
      qtyDelta: onHand,
      balanceAfter: onHand,
      unit,
      what: clampStr(
        `Created paired stock: ${itemName} — Roadster (${roadsterSku}) & Based (${basedSku}) sharing ${formatNum(onHand)} ${unit}`,
        VALIDATION_BOUNDS.WHAT_MAX,
      ),
      why: clampStr(input.why || 'Linked Roadster & Based listings sharing one stock pool', VALIDATION_BOUNDS.WHY_MAX),
      how: clampStr(input.how || `Synced group ${sharedStockGroup} · By ${actorName}`, VALIDATION_BOUNDS.HOW_MAX),
      linkedFromId: roadsterId,
      linkedToId: basedId,
      actorName,
      createdAt: ts,
    });
    await batch.commit();
    return { roadsterId, basedId, sharedStockGroup };
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `items/${roadsterId}`);
  }
}

export async function linkItemPair(
  itemIdA: string,
  itemIdB: string,
  typeA: ItemVariantType,
  typeB: ItemVariantType,
  syncQtyTo: 'a' | 'b' = 'a',
): Promise<string> {
  const { uid, name: actorName } = getActor();
  if (itemIdA === itemIdB) throw new Error('Choose two different items to link.');
  const ts = serverTimestamp();

  try {
    let groupKey = '';
    await runTransaction(db, async (tx) => {
      const refA = doc(db, 'items', itemIdA);
      const refB = doc(db, 'items', itemIdB);
      const [snapA, snapB] = await Promise.all([tx.get(refA), tx.get(refB)]);
      if (!snapA.exists() || !snapB.exists()) throw new Error('One or both items were not found.');
      const a = snapA.data() as Omit<InventoryItem, 'id'>;
      const b = snapB.data() as Omit<InventoryItem, 'id'>;

      groupKey =
        a.sharedStockGroup?.trim() ||
        b.sharedStockGroup?.trim() ||
        clampStr(
          `${normalizeGroupKey(a.name).slice(0, 46) || 'PAIR'}-${Date.now().toString(36).slice(-4).toUpperCase()}`,
          VALIDATION_BOUNDS.SHARED_GROUP_MAX,
        );

      const sharedQty = syncQtyTo === 'b' ? b.onHandQty : a.onHandQty;

      tx.update(refA, {
        variantType: typeA,
        sharedStockGroup: groupKey,
        updatedAt: ts,
        updatedBy: actorName,
      });
      tx.update(refB, {
        variantType: typeB,
        sharedStockGroup: groupKey,
        updatedAt: ts,
        updatedBy: actorName,
      });
      // Wait: Firestore rules separate stock qty updates from metadata updates!
      // If qty differs, we sync qty in a follow-up update right after linking.
      if (a.onHandQty !== b.onHandQty) {
        tx.set(doc(db, 'timelineEvents', genId('evt')), {
          ownerId: uid,
          eventDate: todayIso(),
          eventType: TimelineEventType.STOCK_ADJUST,
          entityType: EntityType.ITEM,
          entityId: itemIdA,
          referenceCode: a.sku,
          itemId: itemIdA,
          qtyDelta: 0,
          balanceAfter: sharedQty,
          unit: a.unit,
          what: clampStr(
            `Linked ${a.sku} (${VARIANT_LABELS[typeA]}) ↔ ${b.sku} (${VARIANT_LABELS[typeB]}) on shared stock (${formatNum(sharedQty)} ${a.unit})`,
            VALIDATION_BOUNDS.WHAT_MAX,
          ),
          why: 'Shared inventory pool paired so +/- updates sync automatically',
          how: `Group ${groupKey} · By ${actorName}`,
          linkedFromId: itemIdA,
          linkedToId: itemIdB,
          actorName,
          createdAt: ts,
        });
      }
    });

    // Separate atomic stock sync update to satisfy action-based rules allowlist
    await runTransaction(db, async (tx) => {
      const refA = doc(db, 'items', itemIdA);
      const refB = doc(db, 'items', itemIdB);
      const [snapA, snapB] = await Promise.all([tx.get(refA), tx.get(refB)]);
      if (!snapA.exists() || !snapB.exists()) return;
      const a = snapA.data() as Omit<InventoryItem, 'id'>;
      const b = snapB.data() as Omit<InventoryItem, 'id'>;
      const sharedQty = syncQtyTo === 'b' ? b.onHandQty : a.onHandQty;
      if (a.onHandQty !== sharedQty) {
        tx.update(refA, { onHandQty: sharedQty, updatedAt: serverTimestamp(), updatedBy: actorName });
      }
      if (b.onHandQty !== sharedQty) {
        tx.update(refB, { onHandQty: sharedQty, updatedAt: serverTimestamp(), updatedBy: actorName });
      }
    });

    return groupKey;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `items/${itemIdA}`);
  }
}

export async function unlinkItemFromGroup(itemId: string): Promise<void> {
  const { name: actorName } = getActor();
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'items', itemId);
      const snap = await tx.get(ref);
      if (!snap.exists()) return;
      tx.update(ref, {
        sharedStockGroup: '',
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `items/${itemId}`);
  }
}

export async function updateItemSellerCode(itemId: string, rawCode: string): Promise<void> {
  const { name: actorName } = getActor();
  const sellerSkuCode = clampStr(rawCode.trim().toUpperCase(), VALIDATION_BOUNDS.SELLER_SKU_CODE_MAX);
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'items', itemId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Item not found.');
      tx.update(ref, {
        sellerSkuCode,
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `items/${itemId}`);
  }
}

/**
 * Permanently reclassifies existing Based / Roadster / Myntra marketplace items
 * that were previously saved under factory categories (e.g. finished_good) to online_item.
 * Writes metadata-only fields strictly matching firestore.rules allowlist.
 */
export async function syncMisclassifiedOnlineItems(): Promise<number> {
  const { uid, name: actorName } = getActor();
  try {
    const snap = await getDocs(
      query(collection(db, 'items'), where('ownerId', '==', uid), limit(1000)),
    );
    const toFix: Array<{
      ref: ReturnType<typeof doc>;
      category: ItemCategory;
      variantType: ItemVariantType;
      location: string;
    }> = [];

    for (const d of snap.docs) {
      const raw = d.data() as Omit<InventoryItem, 'id'> & { skuSellerCode?: string };
      const sellerSkuCode = raw.sellerSkuCode || raw.skuSellerCode || '';
      const detectedVariant = detectMarketplaceVariant(
        raw.sku,
        sellerSkuCode,
        raw.name,
        raw.variantType,
      );
      const shouldBeOnline = isMarketplaceOnlineItem({
        sku: raw.sku,
        sellerSkuCode,
        name: raw.name,
        location: raw.location,
        category: raw.category,
        variantType: detectedVariant,
      });
      if (!shouldBeOnline) continue;

      const nextLocation =
        !raw.location || raw.location === 'Main Warehouse'
          ? 'Marketplace · Online'
          : raw.location;
      const needsCat = raw.category !== ItemCategory.ONLINE_ITEM;
      const needsVar = (raw.variantType ?? ItemVariantType.STANDARD) !== detectedVariant;
      const needsLoc = nextLocation !== raw.location;
      if (needsCat || needsVar || needsLoc) {
        toFix.push({
          ref: doc(db, 'items', d.id),
          category: ItemCategory.ONLINE_ITEM,
          variantType: detectedVariant,
          location: nextLocation,
        });
      }
    }

    if (toFix.length === 0) return 0;

    const CHUNK = 400;
    for (let i = 0; i < toFix.length; i += CHUNK) {
      const batch = writeBatch(db);
      for (const fix of toFix.slice(i, i + CHUNK)) {
        batch.update(fix.ref, {
          category: fix.category,
          variantType: fix.variantType,
          location: fix.location,
          updatedAt: serverTimestamp(),
          updatedBy: actorName,
        });
      }
      await batch.commit();
    }
    return toFix.length;
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, 'items/sync_online_classification');
  }
}

export interface AdjustStockInput {
  itemId: string;
  deltaQty: number;
  eventDate: string;
  reasonCode: string;
  notes: string;
  locationRef: string;
  knownPartnerIds?: string[];
  sharedStockGroup?: string;
}

export async function adjustItemStock(input: AdjustStockInput): Promise<{ syncedSkus: string[]; newBalance: number }> {
  const { uid, name: actorName } = getActor();
  const eventId = genId('evt');
  const delta = roundQty(input.deltaQty);

  const partnerIds =
    input.knownPartnerIds && input.knownPartnerIds.length > 0
      ? input.knownPartnerIds.filter((id) => id !== input.itemId)
      : await findLinkedPartnerIds(uid, input.itemId, input.sharedStockGroup);

  let syncedSkus: string[] = [];
  let resultBalance = 0;

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'items', input.itemId);
      const partnerRefs = partnerIds.map((id) => doc(db, 'items', id));
      const [snap, ...partnerSnaps] = await Promise.all([
        tx.get(ref),
        ...partnerRefs.map((r) => tx.get(r)),
      ]);
      if (!snap.exists()) throw new Error('Inventory item not found.');
      const item = snap.data() as Omit<InventoryItem, 'id'>;
      const newOnHand = roundQty(item.onHandQty + delta);
      if (newOnHand < 0) {
        throw new Error(
          `Adjustment would bring ${item.sku} below 0 (available: ${formatNum(item.onHandQty)} ${item.unit}).`,
        );
      }

      const validPartners: Array<{ ref: ReturnType<typeof doc>; data: Omit<InventoryItem, 'id'>; nextQty: number }> = [];
      for (let idx = 0; idx < partnerSnaps.length; idx++) {
        const pSnap = partnerSnaps[idx];
        if (!pSnap.exists()) continue;
        const pData = pSnap.data() as Omit<InventoryItem, 'id'>;
        if (
          !item.sharedStockGroup ||
          pData.sharedStockGroup !== item.sharedStockGroup
        ) {
          continue;
        }
        const pNext = roundQty(pData.onHandQty + delta);
        if (pNext < 0) {
          throw new Error(
            `Adjustment would bring linked ${pData.sku} below 0 (available: ${formatNum(pData.onHandQty)} ${pData.unit}).`,
          );
        }
        validPartners.push({ ref: partnerRefs[idx], data: pData, nextQty: pNext });
      }

      const ts = serverTimestamp();
      tx.update(ref, {
        onHandQty: newOnHand,
        updatedAt: ts,
        updatedBy: actorName,
      });

      for (const p of validPartners) {
        tx.update(p.ref, {
          onHandQty: p.nextQty,
          updatedAt: ts,
          updatedBy: actorName,
        });
      }

      syncedSkus = validPartners.map((p) => p.data.sku);
      resultBalance = newOnHand;

      const sign = delta >= 0 ? '+' : '';
      const selfLabel = item.variantType ? ` (${VARIANT_LABELS[item.variantType]})` : '';
      const syncSuffix =
        validPartners.length > 0
          ? ` · Auto-synced ${validPartners
              .map((p) => `${p.data.sku}${p.data.variantType ? ` (${VARIANT_LABELS[p.data.variantType]})` : ''}`)
              .join(', ')}`
          : '';

      tx.set(doc(db, 'timelineEvents', eventId), {
        ownerId: uid,
        eventDate: input.eventDate || todayIso(),
        eventType: TimelineEventType.STOCK_ADJUST,
        entityType: EntityType.ITEM,
        entityId: input.itemId,
        referenceCode: item.sku,
        itemId: input.itemId,
        qtyDelta: delta,
        balanceAfter: newOnHand,
        unit: item.unit,
        what: clampStr(
          `${sign}${formatNum(delta)} ${item.unit} on ${item.sku}${selfLabel} (${formatNum(item.onHandQty)} → ${formatNum(newOnHand)} ${item.unit})${syncSuffix}`,
          VALIDATION_BOUNDS.WHAT_MAX,
        ),
        why: clampStr(
          input.notes ? `${input.reasonCode} — ${input.notes}` : input.reasonCode,
          VALIDATION_BOUNDS.WHY_MAX,
        ),
        how: clampStr(
          `${input.locationRef || item.location}${validPartners.length > 0 ? ' · Shared pool sync' : ''} · By ${actorName}`,
          VALIDATION_BOUNDS.HOW_MAX,
        ),
        linkedFromId: input.itemId,
        linkedToId: validPartners.length > 0 ? partnerIds[0] : input.itemId,
        actorName,
        createdAt: ts,
      });
    });

    return { syncedSkus, newBalance: resultBalance };
  } catch (err) {
    if (err instanceof Error && err.message.includes('below 0')) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `items/${input.itemId}`);
  }
}

export interface CreatePOInput {
  poNumber: string;
  partyName: string;
  itemId: string;
  orderedQty: number;
  orderDate: string;
  dueDate: string;
  notes: string;
  why: string;
  how: string;
}

export async function createPurchaseOrder(input: CreatePOInput): Promise<string> {
  const { uid, name: actorName } = getActor();
  const poId = genId('po');
  const eventId = genId('evt');
  const orderedQty = roundQty(input.orderedQty);
  if (orderedQty <= 0) throw new Error('Ordered quantity must be greater than 0.');

  const poNumber = clampStr(input.poNumber.toUpperCase(), VALIDATION_BOUNDS.PO_NUMBER_MAX);
  const partyName = clampStr(input.partyName, VALIDATION_BOUNDS.PARTY_NAME_MAX);
  const notes = clampStr(input.notes, VALIDATION_BOUNDS.NOTES_MAX);

  try {
    await runTransaction(db, async (tx) => {
      const itemRef = doc(db, 'items', input.itemId);
      const itemSnap = await tx.get(itemRef);
      if (!itemSnap.exists()) throw new Error('Selected inventory SKU does not exist.');
      const item = itemSnap.data() as Omit<InventoryItem, 'id'>;
      const newReserved = roundQty(item.reservedQty + orderedQty);

      tx.set(doc(db, 'purchaseOrders', poId), {
        ownerId: uid,
        poNumber,
        partyName,
        itemId: input.itemId,
        sku: item.sku,
        itemName: item.name,
        unit: item.unit,
        orderedQty,
        dispatchedQty: 0,
        remainingQty: orderedQty,
        status: POStatus.OPEN,
        orderDate: input.orderDate,
        dueDate: input.dueDate,
        notes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.update(itemRef, {
        reservedQty: newReserved,
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });

      tx.set(doc(db, 'timelineEvents', eventId), {
        ownerId: uid,
        eventDate: input.orderDate,
        eventType: TimelineEventType.PO_CREATED,
        entityType: EntityType.PO,
        entityId: poId,
        referenceCode: poNumber,
        itemId: input.itemId,
        qtyDelta: orderedQty,
        balanceAfter: orderedQty,
        unit: item.unit,
        what: clampStr(
          `Opened ${poNumber} for ${partyName} — ${formatNum(orderedQty)} ${item.unit} of ${item.sku}`,
          VALIDATION_BOUNDS.WHAT_MAX,
        ),
        why: clampStr(input.why || notes || `Customer order due ${input.dueDate}`, VALIDATION_BOUNDS.WHY_MAX),
        how: clampStr(
          input.how || `Reserved against ${item.location} · Entered by ${actorName}`,
          VALIDATION_BOUNDS.HOW_MAX,
        ),
        linkedFromId: input.itemId,
        linkedToId: poId,
        actorName,
        createdAt: serverTimestamp(),
      });
    });
    return poId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `purchaseOrders/${poId}`);
  }
}

export interface LogDispatchInput {
  poId: string;
  dispatchDate: string;
  qtyDispatched: number;
  sourceLocation: string;
  referenceNo: string;
  reasonCode: string;
  notes: string;
  knownPartnerIds?: string[];
}

export async function logDispatch(input: LogDispatchInput): Promise<string> {
  const { uid, name: actorName } = getActor();
  const dispatchId = genId('dsp');
  const eventId = genId('evt');
  const qty = roundQty(input.qtyDispatched);
  if (qty <= 0) throw new Error('Dispatch quantity must be greater than 0.');

  try {
    await runTransaction(db, async (tx) => {
      const poRef = doc(db, 'purchaseOrders', input.poId);
      const poSnap = await tx.get(poRef);
      if (!poSnap.exists()) throw new Error('Purchase order not found.');
      const po = poSnap.data() as Omit<PurchaseOrder, 'id'>;

      if (po.status === POStatus.FULFILLED || po.status === POStatus.CANCELLED) {
        throw new Error(`${po.poNumber} is already ${po.status} and cannot receive new dispatches.`);
      }
      if (qty > po.remainingQty + 0.0001) {
        throw new Error(
          `Cannot dispatch ${formatNum(qty)} ${po.unit}: only ${formatNum(po.remainingQty)} ${po.unit} left on ${po.poNumber}.`,
        );
      }

      const itemRef = doc(db, 'items', po.itemId);
      const partnerIds = (input.knownPartnerIds ?? []).filter((id) => id !== po.itemId);
      const partnerRefs = partnerIds.map((id) => doc(db, 'items', id));
      const [itemSnap, ...partnerSnaps] = await Promise.all([
        tx.get(itemRef),
        ...partnerRefs.map((r) => tx.get(r)),
      ]);
      if (!itemSnap.exists()) throw new Error('Linked inventory SKU not found.');
      const item = itemSnap.data() as Omit<InventoryItem, 'id'>;

      const newDispatched = roundQty(po.dispatchedQty + qty);
      const newRemaining = roundQty(Math.max(0, po.orderedQty - newDispatched));
      const newStatus = newRemaining <= 0.0001 ? POStatus.FULFILLED : POStatus.PARTIAL;
      const newOnHand = roundQty(Math.max(0, item.onHandQty - qty));
      const newReserved = roundQty(Math.max(0, item.reservedQty - qty));
      const srcLoc = clampStr(input.sourceLocation || item.location, VALIDATION_BOUNDS.LOCATION_MAX);
      const refNo = clampStr(input.referenceNo, VALIDATION_BOUNDS.REF_NO_MAX);
      const reason = clampStr(input.reasonCode || 'Customer PO Fulfillment', VALIDATION_BOUNDS.REASON_MAX);
      const notes = clampStr(input.notes, VALIDATION_BOUNDS.NOTES_MAX);

      tx.set(doc(db, 'dispatches', dispatchId), {
        ownerId: uid,
        poId: input.poId,
        poNumber: po.poNumber,
        itemId: po.itemId,
        sku: po.sku,
        itemName: po.itemName,
        unit: po.unit,
        dispatchDate: input.dispatchDate,
        qtyDispatched: qty,
        sourceLocation: srcLoc,
        referenceNo: refNo,
        reasonCode: reason,
        notes,
        loggedBy: actorName,
        createdAt: serverTimestamp(),
      });

      tx.update(poRef, {
        dispatchedQty: newDispatched,
        remainingQty: newRemaining,
        status: newStatus,
        updatedAt: serverTimestamp(),
      });

      tx.update(itemRef, {
        onHandQty: newOnHand,
        reservedQty: newReserved,
        updatedAt: serverTimestamp(),
        updatedBy: actorName,
      });

      if (item.sharedStockGroup) {
        for (let idx = 0; idx < partnerSnaps.length; idx++) {
          const pSnap = partnerSnaps[idx];
          if (!pSnap.exists()) continue;
          const pData = pSnap.data() as Omit<InventoryItem, 'id'>;
          if (pData.sharedStockGroup !== item.sharedStockGroup) continue;
          tx.update(partnerRefs[idx], {
            onHandQty: roundQty(Math.max(0, pData.onHandQty - qty)),
            updatedAt: serverTimestamp(),
            updatedBy: actorName,
          });
        }
      }

      tx.set(doc(db, 'timelineEvents', eventId), {
        ownerId: uid,
        eventDate: input.dispatchDate,
        eventType: TimelineEventType.DISPATCH,
        entityType: EntityType.DISPATCH,
        entityId: input.poId,
        referenceCode: po.poNumber,
        itemId: po.itemId,
        qtyDelta: -qty,
        balanceAfter: newRemaining,
        unit: po.unit,
        what: clampStr(
          `Dispatched ${formatNum(qty)} ${po.unit} on ${po.poNumber} — ${formatNum(newDispatched)} gone, ${formatNum(newRemaining)} left`,
          VALIDATION_BOUNDS.WHAT_MAX,
        ),
        why: clampStr(
          notes ? `${reason} (${po.partyName}) — ${notes}` : `${reason} for ${po.partyName}`,
          VALIDATION_BOUNDS.WHY_MAX,
        ),
        how: clampStr(
          `From ${srcLoc}${refNo ? ` · Ref ${refNo}` : ''} · By ${actorName}`,
          VALIDATION_BOUNDS.HOW_MAX,
        ),
        linkedFromId: po.itemId,
        linkedToId: input.poId,
        actorName,
        createdAt: serverTimestamp(),
      });
    });
    return dispatchId;
  } catch (err) {
    if (
      err instanceof Error &&
      (err.message.includes('Cannot dispatch') || err.message.includes('already'))
    ) {
      throw err;
    }
    handleFirestoreError(err, OperationType.WRITE, `dispatches/${dispatchId}`);
  }
}

export interface CreateProductionInput {
  batchCode: string;
  itemId: string;
  lineName: string;
  targetQty: number;
  startDate: string;
  targetDate: string;
  notes: string;
  why: string;
}

export async function createProductionRun(input: CreateProductionInput): Promise<string> {
  const { uid, name: actorName } = getActor();
  const runId = genId('run');
  const eventId = genId('evt');
  const targetQty = roundQty(input.targetQty);
  if (targetQty <= 0) throw new Error('Target quantity must be greater than 0.');

  const batchCode = clampStr(input.batchCode.toUpperCase(), VALIDATION_BOUNDS.BATCH_CODE_MAX);
  const lineName = clampStr(input.lineName, VALIDATION_BOUNDS.LINE_NAME_MAX);
  const notes = clampStr(input.notes, VALIDATION_BOUNDS.NOTES_MAX);

  try {
    await runTransaction(db, async (tx) => {
      const itemRef = doc(db, 'items', input.itemId);
      const itemSnap = await tx.get(itemRef);
      if (!itemSnap.exists()) throw new Error('Target SKU not found.');
      const item = itemSnap.data() as Omit<InventoryItem, 'id'>;

      tx.set(doc(db, 'productionRuns', runId), {
        ownerId: uid,
        batchCode,
        itemId: input.itemId,
        sku: item.sku,
        itemName: item.name,
        unit: item.unit,
        lineName,
        targetQty,
        producedQty: 0,
        scrapQty: 0,
        postedToStockQty: 0,
        status: ProductionStatus.IN_PROGRESS,
        startDate: input.startDate,
        targetDate: input.targetDate,
        notes,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      tx.set(doc(db, 'timelineEvents', eventId), {
        ownerId: uid,
        eventDate: input.startDate,
        eventType: TimelineEventType.PRODUCTION_START,
        entityType: EntityType.PRODUCTION,
        entityId: runId,
        referenceCode: batchCode,
        itemId: input.itemId,
        qtyDelta: 0,
        balanceAfter: targetQty,
        unit: item.unit,
        what: clampStr(
          `Scheduled ${batchCode} for ${formatNum(targetQty)} ${item.unit} of ${item.sku}`,
          VALIDATION_BOUNDS.WHAT_MAX,
        ),
        why: clampStr(
          input.why || notes || `Production replenishment target due ${input.targetDate}`,
          VALIDATION_BOUNDS.WHY_MAX,
        ),
        how: clampStr(`${lineName} · Started by ${actorName}`, VALIDATION_BOUNDS.HOW_MAX),
        linkedFromId: runId,
        linkedToId: input.itemId,
        actorName,
        createdAt: serverTimestamp(),
      });
    });
    return runId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `productionRuns/${runId}`);
  }
}

export interface LogProductionOutputInput {
  runId: string;
  eventDate: string;
  goodQty: number;
  scrapQty: number;
  postToStock: boolean;
  markCompleted: boolean;
  why: string;
  howNote: string;
  knownPartnerIds?: string[];
}

export async function logProductionOutput(input: LogProductionOutputInput): Promise<void> {
  const { uid, name: actorName } = getActor();
  const eventId = genId('evt');
  const goodQty = roundQty(Math.max(0, input.goodQty));
  const scrapQty = roundQty(Math.max(0, input.scrapQty));
  if (goodQty <= 0 && scrapQty <= 0 && !input.markCompleted) {
    throw new Error('Enter produced good quantity or scrap quantity.');
  }

  try {
    await runTransaction(db, async (tx) => {
      const runRef = doc(db, 'productionRuns', input.runId);
      const runSnap = await tx.get(runRef);
      if (!runSnap.exists()) throw new Error('Production run not found.');
      const run = runSnap.data() as Omit<ProductionRun, 'id'>;
      if (run.status === ProductionStatus.COMPLETED) {
        throw new Error(`${run.batchCode} is already completed.`);
      }

      const itemRef = doc(db, 'items', run.itemId);
      const partnerIds = (input.knownPartnerIds ?? []).filter((id) => id !== run.itemId);
      const partnerRefs = partnerIds.map((id) => doc(db, 'items', id));
      const [itemSnap, ...partnerSnaps] = await Promise.all([
        tx.get(itemRef),
        ...partnerRefs.map((r) => tx.get(r)),
      ]);
      if (!itemSnap.exists()) throw new Error('Linked inventory SKU not found.');
      const item = itemSnap.data() as Omit<InventoryItem, 'id'>;

      const newProduced = roundQty(run.producedQty + goodQty);
      const newScrap = roundQty(run.scrapQty + scrapQty);
      const postedDelta = input.postToStock ? goodQty : 0;
      const newPosted = roundQty(run.postedToStockQty + postedDelta);
      const nextStatus =
        input.markCompleted || newProduced >= run.targetQty
          ? ProductionStatus.COMPLETED
          : ProductionStatus.IN_PROGRESS;

      tx.update(runRef, {
        producedQty: newProduced,
        scrapQty: newScrap,
        postedToStockQty: newPosted,
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });

      const newOnHand = roundQty(item.onHandQty + postedDelta);
      if (postedDelta > 0) {
        tx.update(itemRef, {
          onHandQty: newOnHand,
          updatedAt: serverTimestamp(),
          updatedBy: actorName,
        });
        if (item.sharedStockGroup) {
          for (let idx = 0; idx < partnerSnaps.length; idx++) {
            const pSnap = partnerSnaps[idx];
            if (!pSnap.exists()) continue;
            const pData = pSnap.data() as Omit<InventoryItem, 'id'>;
            if (pData.sharedStockGroup !== item.sharedStockGroup) continue;
            tx.update(partnerRefs[idx], {
              onHandQty: roundQty(pData.onHandQty + postedDelta),
              updatedAt: serverTimestamp(),
              updatedBy: actorName,
            });
          }
        }
      }

      tx.set(doc(db, 'timelineEvents', eventId), {
        ownerId: uid,
        eventDate: input.eventDate || todayIso(),
        eventType: TimelineEventType.PRODUCTION_OUTPUT,
        entityType: EntityType.PRODUCTION,
        entityId: input.runId,
        referenceCode: run.batchCode,
        itemId: run.itemId,
        qtyDelta: postedDelta,
        balanceAfter: postedDelta > 0 ? newOnHand : newProduced,
        unit: run.unit,
        what: clampStr(
          `Logged +${formatNum(goodQty)} ${run.unit} good${scrapQty > 0 ? `, ${formatNum(scrapQty)} scrap` : ''} on ${run.batchCode} (${formatNum(newProduced)}/${formatNum(run.targetQty)})`,
          VALIDATION_BOUNDS.WHAT_MAX,
        ),
        why: clampStr(
          input.why || (nextStatus === ProductionStatus.COMPLETED ? 'Batch completed & posted to stock' : 'Daily shift production output'),
          VALIDATION_BOUNDS.WHY_MAX,
        ),
        how: clampStr(
          `${run.lineName}${postedDelta > 0 ? ` → ${item.location}` : ' (pending stock-in)'}${input.howNote ? ` · ${input.howNote}` : ''} · By ${actorName}`,
          VALIDATION_BOUNDS.HOW_MAX,
        ),
        linkedFromId: input.runId,
        linkedToId: run.itemId,
        actorName,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    if (err instanceof Error && err.message.includes('already completed')) throw err;
    handleFirestoreError(err, OperationType.UPDATE, `productionRuns/${input.runId}`);
  }
}

export async function deleteRecord(
  col: 'items' | 'purchaseOrders' | 'productionRuns' | 'dispatches' | 'timelineEvents',
  id: string,
): Promise<void> {
  try {
    await deleteDoc(doc(db, col, id));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `${col}/${id}`);
  }
}

export async function cancelPurchaseOrder(poId: string): Promise<void> {
  const { uid, name: actorName } = getActor();
  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'purchaseOrders', poId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('PO not found.');
      const po = snap.data() as Omit<PurchaseOrder, 'id'>;
      if (po.status === POStatus.FULFILLED || po.status === POStatus.CANCELLED) return;
      const itemRef = doc(db, 'items', po.itemId);
      const itemSnap = await tx.get(itemRef);
      tx.update(ref, { status: POStatus.CANCELLED, updatedAt: serverTimestamp() });
      if (itemSnap.exists()) {
        const item = itemSnap.data() as Omit<InventoryItem, 'id'>;
        tx.update(itemRef, {
          reservedQty: roundQty(Math.max(0, item.reservedQty - po.remainingQty)),
          updatedAt: serverTimestamp(),
          updatedBy: actorName,
        });
      }
      const evtId = genId('evt');
      tx.set(doc(db, 'timelineEvents', evtId), {
        ownerId: uid,
        eventDate: todayIso(),
        eventType: TimelineEventType.STOCK_ADJUST,
        entityType: EntityType.PO,
        entityId: poId,
        referenceCode: po.poNumber,
        itemId: po.itemId,
        qtyDelta: 0,
        balanceAfter: po.remainingQty,
        unit: po.unit,
        what: `Cancelled ${po.poNumber} and released ${formatNum(po.remainingQty)} ${po.unit} reservation`,
        why: 'Order cancelled by workspace operator',
        how: `Status locked · By ${actorName}`,
        linkedFromId: poId,
        linkedToId: po.itemId,
        actorName,
        createdAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `purchaseOrders/${poId}`);
  }
}

/**
 * Explicitly user-triggered sample data loader demonstrating the 3D flow stage,
 * multi-date partial dispatches, production-to-inventory linkage, and What/Why/How timeline.
 */
export async function loadSampleOperations(): Promise<void> {
  const { uid, name: actorName } = getActor();
  const baseDate = new Date();
  const daysAgo = (n: number) => {
    const d = new Date(baseDate);
    d.setDate(d.getDate() - n);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  };
  const daysAhead = (n: number) => daysAgo(-n);

  const batch = writeBatch(db);
  const ts = serverTimestamp();

  // Fixed prefix IDs for clean relational links within the batch
  const iRaw1 = genId('itm');
  const iRaw2 = genId('itm');
  const iFg1 = genId('itm');
  const iFg2 = genId('itm');
  const iFg3 = genId('itm');

  const iOnl1 = genId('itm');
  const iOnl2 = genId('itm');
  const iRoadster = genId('itm');
  const iBased = genId('itm');

  const itemsSeed: Array<{
    id: string;
    sku: string;
    name: string;
    category: ItemCategory;
    location: string;
    unit: string;
    onHandQty: number;
    reservedQty: number;
    reorderLevel: number;
    date: string;
    variantType?: ItemVariantType;
    sharedStockGroup?: string;
  }> = [
    {
      id: iRaw1,
      sku: 'RM-ALU-06',
      name: '6061 Aluminum Billet Sheet',
      category: ItemCategory.RAW_MATERIAL,
      location: 'Raw Bay A1',
      unit: 'kg',
      onHandQty: 1420,
      reservedQty: 0,
      reorderLevel: 500,
      date: daysAgo(12),
    },
    {
      id: iRaw2,
      sku: 'RM-SEAL-12',
      name: 'EPDM Pressure Seal Ring',
      category: ItemCategory.RAW_MATERIAL,
      location: 'Raw Bay B3',
      unit: 'pcs',
      onHandQty: 680,
      reservedQty: 0,
      reorderLevel: 400,
      date: daysAgo(12),
    },
    {
      id: iFg1,
      sku: 'FG-VLV-200',
      name: 'Precision Valve Housing V2',
      category: ItemCategory.FINISHED_GOOD,
      location: 'Warehouse A · Rack 2',
      unit: 'pcs',
      onHandQty: 520,
      reservedQty: 180,
      reorderLevel: 200,
      date: daysAgo(11),
    },
    {
      id: iFg2,
      sku: 'FG-MAN-08',
      name: '8-Port Manifold Assembly',
      category: ItemCategory.FINISHED_GOOD,
      location: 'Warehouse A · Rack 5',
      unit: 'pcs',
      onHandQty: 140,
      reservedQty: 160,
      reorderLevel: 150,
      date: daysAgo(11),
    },
    {
      id: iFg3,
      sku: 'FG-BRK-45',
      name: 'Anodized Mount Bracket',
      category: ItemCategory.FINISHED_GOOD,
      location: 'Warehouse B · Bay 1',
      unit: 'pcs',
      onHandQty: 890,
      reservedQty: 0,
      reorderLevel: 250,
      date: daysAgo(11),
    },
    {
      id: iOnl1,
      sku: 'ONL-CASE-BK',
      name: 'Matte Protective Phone Case',
      category: ItemCategory.ONLINE_ITEM,
      location: 'Website · Direct Store',
      unit: 'pcs',
      onHandQty: 430,
      reservedQty: 0,
      reorderLevel: 120,
      date: daysAgo(10),
    },
    {
      id: iOnl2,
      sku: 'ONL-STAND-AL',
      name: 'Aluminum Laptop Desk Riser',
      category: ItemCategory.ONLINE_ITEM,
      location: 'Amazon · FBA',
      unit: 'pcs',
      onHandQty: 85,
      reservedQty: 0,
      reorderLevel: 100,
      date: daysAgo(10),
    },
    {
      id: iRoadster,
      sku: 'RD-TEE-BLK',
      name: 'Classic Cotton Tee (Black)',
      category: ItemCategory.ONLINE_ITEM,
      location: 'Shared Pool · Online',
      unit: 'pcs',
      onHandQty: 60,
      reservedQty: 0,
      reorderLevel: 15,
      variantType: ItemVariantType.ROADSTER,
      sharedStockGroup: 'CLASSIC-COTTON-TEE-BLK',
      date: daysAgo(9),
    },
    {
      id: iBased,
      sku: 'BS-TEE-BLK',
      name: 'Classic Cotton Tee (Black)',
      category: ItemCategory.ONLINE_ITEM,
      location: 'Shared Pool · Online',
      unit: 'pcs',
      onHandQty: 60,
      reservedQty: 0,
      reorderLevel: 15,
      variantType: ItemVariantType.BASED,
      sharedStockGroup: 'CLASSIC-COTTON-TEE-BLK',
      date: daysAgo(9),
    },
  ];

  for (const it of itemsSeed) {
    batch.set(doc(db, 'items', it.id), {
      ownerId: uid,
      sku: it.sku,
      name: it.name,
      category: it.category,
      location: it.location,
      unit: it.unit,
      onHandQty: it.onHandQty,
      reservedQty: it.reservedQty,
      reorderLevel: it.reorderLevel,
      variantType: it.variantType ?? ItemVariantType.STANDARD,
      sharedStockGroup: it.sharedStockGroup ?? '',
      createdAt: ts,
      updatedAt: ts,
      updatedBy: actorName,
    });
    batch.set(doc(db, 'timelineEvents', genId('evt')), {
      ownerId: uid,
      eventDate: it.date,
      eventType: TimelineEventType.ITEM_CREATED,
      entityType: EntityType.ITEM,
      entityId: it.id,
      referenceCode: it.sku,
      itemId: it.id,
      qtyDelta: it.onHandQty,
      balanceAfter: it.onHandQty,
      unit: it.unit,
      what: `Opening stock for ${it.sku} (${it.name}) — ${formatNum(it.onHandQty)} ${it.unit}`,
      why: 'Initial warehouse balance baseline',
      how: `Audited at ${it.location} · By ${actorName}`,
      linkedFromId: '',
      linkedToId: it.id,
      actorName,
      createdAt: ts,
    });
  }

  // Production runs
  const r1 = genId('run');
  const r2 = genId('run');
  const r3 = genId('run');

  const runsSeed = [
    {
      id: r1,
      batchCode: 'BCH-2401',
      itemId: iFg1,
      sku: 'FG-VLV-200',
      itemName: 'Precision Valve Housing V2',
      unit: 'pcs',
      lineName: 'CNC Line 1',
      targetQty: 400,
      producedQty: 400,
      scrapQty: 12,
      postedToStockQty: 400,
      status: ProductionStatus.COMPLETED,
      startDate: daysAgo(10),
      targetDate: daysAgo(6),
      notes: 'Completed ahead of Northstar PO dispatch window.',
    },
    {
      id: r2,
      batchCode: 'BCH-2402',
      itemId: iFg2,
      sku: 'FG-MAN-08',
      itemName: '8-Port Manifold Assembly',
      unit: 'pcs',
      lineName: 'Assembly Line B',
      targetQty: 300,
      producedQty: 160,
      scrapQty: 6,
      postedToStockQty: 160,
      status: ProductionStatus.IN_PROGRESS,
      startDate: daysAgo(5),
      targetDate: daysAhead(3),
      notes: 'Replenishing low stock for PO-1042 balance shipment.',
    },
    {
      id: r3,
      batchCode: 'BCH-2403',
      itemId: iFg3,
      sku: 'FG-BRK-45',
      itemName: 'Anodized Mount Bracket',
      unit: 'pcs',
      lineName: 'CNC Line 2',
      targetQty: 500,
      producedQty: 220,
      scrapQty: 4,
      postedToStockQty: 220,
      status: ProductionStatus.IN_PROGRESS,
      startDate: daysAgo(3),
      targetDate: daysAhead(5),
      notes: 'Batch run supporting Q4 contract orders.',
    },
  ];

  for (const r of runsSeed) {
    batch.set(doc(db, 'productionRuns', r.id), {
      ownerId: uid,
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
      createdAt: ts,
      updatedAt: ts,
    });
    batch.set(doc(db, 'timelineEvents', genId('evt')), {
      ownerId: uid,
      eventDate: r.startDate,
      eventType: TimelineEventType.PRODUCTION_START,
      entityType: EntityType.PRODUCTION,
      entityId: r.id,
      referenceCode: r.batchCode,
      itemId: r.itemId,
      qtyDelta: 0,
      balanceAfter: r.targetQty,
      unit: r.unit,
      what: `Started ${r.batchCode} targeting ${formatNum(r.targetQty)} ${r.unit} of ${r.sku}`,
      why: r.notes,
      how: `Assigned to ${r.lineName} · By ${actorName}`,
      linkedFromId: iRaw1,
      linkedToId: r.id,
      actorName,
      createdAt: ts,
    });
    batch.set(doc(db, 'timelineEvents', genId('evt')), {
      ownerId: uid,
      eventDate: daysAgo(r.id === r1 ? 7 : r.id === r2 ? 2 : 1),
      eventType: TimelineEventType.PRODUCTION_OUTPUT,
      entityType: EntityType.PRODUCTION,
      entityId: r.id,
      referenceCode: r.batchCode,
      itemId: r.itemId,
      qtyDelta: r.producedQty,
      balanceAfter: r.producedQty,
      unit: r.unit,
      what: `Posted +${formatNum(r.producedQty)} ${r.unit} good (${formatNum(r.scrapQty)} scrap) from ${r.batchCode}`,
      why: 'Daily shift output transferred to finished stock',
      how: `${r.lineName} → Warehouse Rack · QC passed`,
      linkedFromId: r.id,
      linkedToId: r.itemId,
      actorName,
      createdAt: ts,
    });
  }

  // Purchase Orders
  const p1 = genId('po');
  const p2 = genId('po');
  const p3 = genId('po');

  const posSeed = [
    {
      id: p1,
      poNumber: 'PO-1041',
      partyName: 'Northstar Fluid Systems',
      itemId: iFg1,
      sku: 'FG-VLV-200',
      itemName: 'Precision Valve Housing V2',
      unit: 'pcs',
      orderedQty: 600,
      dispatchedQty: 420,
      remainingQty: 180,
      status: POStatus.PARTIAL,
      orderDate: daysAgo(9),
      dueDate: daysAhead(4),
      notes: 'Staggered weekly drops requested by receiving dock.',
    },
    {
      id: p2,
      poNumber: 'PO-1042',
      partyName: 'Kestrel Automation',
      itemId: iFg2,
      sku: 'FG-MAN-08',
      itemName: '8-Port Manifold Assembly',
      unit: 'pcs',
      orderedQty: 260,
      dispatchedQty: 100,
      remainingQty: 160,
      status: POStatus.PARTIAL,
      orderDate: daysAgo(8),
      dueDate: daysAgo(1),
      notes: 'Balance awaiting Assembly Line B completion.',
    },
    {
      id: p3,
      poNumber: 'PO-1043',
      partyName: 'Meridian Robotics',
      itemId: iFg3,
      sku: 'FG-BRK-45',
      itemName: 'Anodized Mount Bracket',
      unit: 'pcs',
      orderedQty: 300,
      dispatchedQty: 300,
      remainingQty: 0,
      status: POStatus.FULFILLED,
      orderDate: daysAgo(7),
      dueDate: daysAgo(2),
      notes: 'Delivered in full on single pallet shipment.',
    },
  ];

  for (const p of posSeed) {
    batch.set(doc(db, 'purchaseOrders', p.id), {
      ownerId: uid,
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
      createdAt: ts,
      updatedAt: ts,
    });
    batch.set(doc(db, 'timelineEvents', genId('evt')), {
      ownerId: uid,
      eventDate: p.orderDate,
      eventType: TimelineEventType.PO_CREATED,
      entityType: EntityType.PO,
      entityId: p.id,
      referenceCode: p.poNumber,
      itemId: p.itemId,
      qtyDelta: p.orderedQty,
      balanceAfter: p.orderedQty,
      unit: p.unit,
      what: `Opened ${p.poNumber} for ${p.partyName} — ${formatNum(p.orderedQty)} ${p.unit} of ${p.sku}`,
      why: p.notes,
      how: `Due ${p.dueDate} · Stock reserved from ${p.sku}`,
      linkedFromId: p.itemId,
      linkedToId: p.id,
      actorName,
      createdAt: ts,
    });
  }

  // Dispatches across multiple dates
  const dispatchesSeed = [
    {
      poId: p1,
      poNumber: 'PO-1041',
      itemId: iFg1,
      sku: 'FG-VLV-200',
      itemName: 'Precision Valve Housing V2',
      unit: 'pcs',
      date: daysAgo(6),
      qty: 200,
      leftAfter: 400,
      src: 'Warehouse A · Rack 2',
      ref: 'WB-8810',
      reason: 'Partial Scheduled Release',
      note: 'First pallet release (Northstar dock 3)',
    },
    {
      poId: p1,
      poNumber: 'PO-1041',
      itemId: iFg1,
      sku: 'FG-VLV-200',
      itemName: 'Precision Valve Housing V2',
      unit: 'pcs',
      date: daysAgo(2),
      qty: 220,
      leftAfter: 180,
      src: 'Warehouse A · Rack 2',
      ref: 'WB-8842',
      reason: 'Partial Scheduled Release',
      note: 'Second wave shipped via freight line',
    },
    {
      poId: p2,
      poNumber: 'PO-1042',
      itemId: iFg2,
      sku: 'FG-MAN-08',
      itemName: '8-Port Manifold Assembly',
      unit: 'pcs',
      date: daysAgo(4),
      qty: 100,
      leftAfter: 160,
      src: 'Warehouse A · Rack 5',
      ref: 'WB-8829',
      reason: 'Urgent Expedite Shipment',
      note: 'Partial air-freight drop to keep client line running',
    },
    {
      poId: p3,
      poNumber: 'PO-1043',
      itemId: iFg3,
      sku: 'FG-BRK-45',
      itemName: 'Anodized Mount Bracket',
      unit: 'pcs',
      date: daysAgo(3),
      qty: 300,
      leftAfter: 0,
      src: 'Warehouse B · Bay 1',
      ref: 'WB-8834',
      reason: 'Customer PO Fulfillment',
      note: 'Full order cleared on single truck',
    },
  ];

  for (const d of dispatchesSeed) {
    batch.set(doc(db, 'dispatches', genId('dsp')), {
      ownerId: uid,
      poId: d.poId,
      poNumber: d.poNumber,
      itemId: d.itemId,
      sku: d.sku,
      itemName: d.itemName,
      unit: d.unit,
      dispatchDate: d.date,
      qtyDispatched: d.qty,
      sourceLocation: d.src,
      referenceNo: d.ref,
      reasonCode: d.reason,
      notes: d.note,
      loggedBy: actorName,
      createdAt: ts,
    });
    batch.set(doc(db, 'timelineEvents', genId('evt')), {
      ownerId: uid,
      eventDate: d.date,
      eventType: TimelineEventType.DISPATCH,
      entityType: EntityType.DISPATCH,
      entityId: d.poId,
      referenceCode: d.poNumber,
      itemId: d.itemId,
      qtyDelta: -d.qty,
      balanceAfter: d.leftAfter,
      unit: d.unit,
      what: `Dispatched ${formatNum(d.qty)} ${d.unit} on ${d.poNumber} — ${formatNum(d.leftAfter)} left`,
      why: `${d.reason} — ${d.note}`,
      how: `From ${d.src} · Waybill ${d.ref} · By ${actorName}`,
      linkedFromId: d.itemId,
      linkedToId: d.poId,
      actorName,
      createdAt: ts,
    });
  }

  try {
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, 'sample_operations_batch');
  }
}

export async function clearWorkspaceData(): Promise<void> {
  const { uid } = getActor();
  const cols = ['timelineEvents', 'dispatches', 'productionRuns', 'purchaseOrders', 'items'] as const;
  try {
    const sheetsSnap = await getDocs(
      query(collection(db, 'productionSheets'), where('ownerId', '==', uid), limit(200)),
    );
    for (const sDoc of sheetsSnap.docs) {
      const eSnap = await getDocs(
        query(collection(db, 'productionSheets', sDoc.id, 'entries'), where('ownerId', '==', uid), limit(400)),
      );
      if (!eSnap.empty) {
        const eBatch = writeBatch(db);
        eSnap.docs.forEach((d) => eBatch.delete(d.ref));
        await eBatch.commit();
      }
      await deleteDoc(sDoc.ref);
    }
    for (const col of cols) {
      const snap = await getDocs(query(collection(db, col), where('ownerId', '==', uid), limit(400)));
      if (snap.empty) continue;
      const batch = writeBatch(db);
      snap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, 'clear_workspace');
  }
}

export { setDoc };
