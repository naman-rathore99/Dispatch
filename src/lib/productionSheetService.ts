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
  where,
  writeBatch,
  type Unsubscribe,
} from 'firebase/firestore';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  VALIDATION_BOUNDS,
  clampStr,
  computeSheetMetrics,
  roundQty,
  todayIso,
  type ProductionSheet,
  type ProductionSheetEntry,
  type ProductionSheetStatus,
} from '../types/ledger';

function genId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 9);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}

function getUid(): string {
  const user = auth.currentUser;
  if (!user) throw new Error('Please sign in first.');
  return user.uid;
}

export function sanitizeSizes(rawSizes: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const s of rawSizes) {
    const clean = clampStr(String(s ?? ''), VALIDATION_BOUNDS.SIZE_MAX);
    if (!clean) continue;
    const key = clean.toUpperCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
    if (out.length >= 30) break;
  }
  return out;
}

export function sanitizeQtyMap(sizes: string[], raw: Record<string, number | string>): Record<string, number> {
  const map: Record<string, number> = {};
  for (const sz of sizes) {
    const n = Number(raw[sz] ?? 0);
    if (Number.isFinite(n) && n > 0) {
      map[sz] = roundQty(Math.min(VALIDATION_BOUNDS.MAX_QTY, n));
    } else {
      map[sz] = 0;
    }
  }
  return map;
}

export function subscribeProductionSheets(
  uid: string,
  onData: (sheets: ProductionSheet[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(collection(db, 'productionSheets'), where('ownerId', '==', uid), limit(500)),
    (snap) => {
      const sheets = snap.docs
        .map((d) => {
          const raw = d.data() as Omit<ProductionSheet, 'id'>;
          return {
            id: d.id,
            ...raw,
            articleName: raw.articleName || '',
          };
        })
        .sort((a, b) => {
          const partyCmp = (a.partyName || '').localeCompare(b.partyName || '');
          if (partyCmp !== 0) return partyCmp;
          const artCmp = (a.articleName || '').localeCompare(b.articleName || '');
          if (artCmp !== 0) return artCmp;
          const poCmp = b.poNumber.localeCompare(a.poNumber, undefined, { numeric: true });
          if (poCmp !== 0) return poCmp;
          return a.color.localeCompare(b.color);
        });
      onData(sheets);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, 'productionSheets');
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export function subscribeSheetEntries(
  uid: string,
  sheetId: string,
  onData: (entries: ProductionSheetEntry[]) => void,
  onError: (err: Error) => void,
): Unsubscribe {
  return onSnapshot(
    query(
      collection(db, 'productionSheets', sheetId, 'entries'),
      where('ownerId', '==', uid),
      limit(1000),
    ),
    (snap) => {
      const entries = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<ProductionSheetEntry, 'id'>) }))
        .sort((a, b) => {
          if (a.srNo !== b.srNo) return a.srNo - b.srNo;
          if (a.dispatchDate !== b.dispatchDate) return a.dispatchDate.localeCompare(b.dispatchDate);
          return a.billNo.localeCompare(b.billNo, undefined, { numeric: true });
        });
      onData(entries);
    },
    (err) => {
      try {
        handleFirestoreError(err, OperationType.LIST, `productionSheets/${sheetId}/entries`);
      } catch (wrapped) {
        onError(wrapped instanceof Error ? wrapped : new Error(String(wrapped)));
      }
    },
  );
}

export async function fetchEntriesForSheets(
  uid: string,
  sheetIds: string[],
): Promise<Record<string, ProductionSheetEntry[]>> {
  const results: Record<string, ProductionSheetEntry[]> = {};
  await Promise.all(
    sheetIds.map(async (sheetId) => {
      const snap = await getDocs(
        query(
          collection(db, 'productionSheets', sheetId, 'entries'),
          where('ownerId', '==', uid),
          limit(1000),
        ),
      );
      results[sheetId] = snap.docs
        .map((d) => ({ id: d.id, ...(d.data() as Omit<ProductionSheetEntry, 'id'>) }))
        .sort((a, b) => {
          if (a.srNo !== b.srNo) return a.srNo - b.srNo;
          if (a.dispatchDate !== b.dispatchDate) return a.dispatchDate.localeCompare(b.dispatchDate);
          return a.billNo.localeCompare(b.billNo, undefined, { numeric: true });
        });
    }),
  );
  return results;
}

export interface CreateSheetPayload {
  poNumber: string;
  articleName?: string;
  color: string;
  partyName?: string;
  sizes: string[];
  requiredBySize: Record<string, number>;
  notes?: string;
  sourceFile?: string;
  entries?: Array<{
    srNo?: number;
    billNo: string;
    dispatchDate: string;
    qtyBySize: Record<string, number>;
    notes?: string;
  }>;
}

export async function createProductionSheetWithEntries(payload: CreateSheetPayload): Promise<string> {
  const uid = getUid();
  const sizes = sanitizeSizes(payload.sizes);
  if (sizes.length === 0) throw new Error('Add at least one size column.');

  const poNumber = clampStr(payload.poNumber, VALIDATION_BOUNDS.PO_NUMBER_MAX);
  const articleName = clampStr(payload.articleName || '', VALIDATION_BOUNDS.ITEM_NAME_MAX);
  const color = clampStr(payload.color, VALIDATION_BOUNDS.COLOR_MAX);
  if (!poNumber || !color) throw new Error('PO number and color are required.');

  const requiredBySize = sanitizeQtyMap(sizes, payload.requiredBySize);
  const rawEntries = payload.entries ?? [];
  const normalizedEntries = rawEntries.map((e, idx) => {
    const qtyBySize = sanitizeQtyMap(sizes, e.qtyBySize);
    const rowTotal = roundQty(sizes.reduce((sum, sz) => sum + (qtyBySize[sz] || 0), 0));
    return {
      srNo: e.srNo && e.srNo > 0 ? Math.min(10000, Math.round(e.srNo)) : idx + 1,
      billNo: clampStr(e.billNo || String(idx + 1), VALIDATION_BOUNDS.BILL_NO_MAX),
      dispatchDate: /^\d{4}-\d{2}-\d{2}$/.test(e.dispatchDate) ? e.dispatchDate : todayIso(),
      qtyBySize,
      rowTotal,
      notes: clampStr(e.notes || '', VALIDATION_BOUNDS.ENTRY_NOTES_MAX),
    };
  });

  const metrics = computeSheetMetrics(sizes, requiredBySize, normalizedEntries);
  const sheetId = genId('psh');
  const status: ProductionSheetStatus =
    normalizedEntries.length > 0 && metrics.pendingBalance <= 0.0001 && metrics.requiredTotal > 0
      ? 'completed'
      : 'active';

  try {
    const ts = serverTimestamp();
    const batch = writeBatch(db);
    batch.set(doc(db, 'productionSheets', sheetId), {
      ownerId: uid,
      poNumber,
      articleName,
      color,
      partyName: clampStr(payload.partyName || '', VALIDATION_BOUNDS.PARTY_NAME_MAX),
      sizes,
      requiredBySize,
      sentBySize: metrics.sentBySize,
      requiredTotal: metrics.requiredTotal,
      dispatchedTotal: metrics.dispatchedTotal,
      netBalance: metrics.netBalance,
      pendingBalance: metrics.pendingBalance,
      extraTotal: metrics.extraTotal,
      entryCount: normalizedEntries.length,
      status,
      notes: clampStr(payload.notes || '', VALIDATION_BOUNDS.NOTES_MAX),
      sourceFile: clampStr(payload.sourceFile || '', VALIDATION_BOUNDS.SOURCE_FILE_MAX),
      createdAt: ts,
      updatedAt: ts,
    });

    const firstChunk = normalizedEntries.slice(0, 400);
    for (const e of firstChunk) {
      const entryId = genId('pse');
      batch.set(doc(db, 'productionSheets', sheetId, 'entries', entryId), {
        ownerId: uid,
        sheetId,
        srNo: e.srNo,
        billNo: e.billNo,
        dispatchDate: e.dispatchDate,
        qtyBySize: e.qtyBySize,
        rowTotal: e.rowTotal,
        notes: e.notes,
        createdAt: ts,
        updatedAt: ts,
      });
    }
    await batch.commit();

    // Commit any extra entries in follow-up chunks (safety for very large sheets)
    for (let i = 400; i < normalizedEntries.length; i += 400) {
      const extraBatch = writeBatch(db);
      for (const e of normalizedEntries.slice(i, i + 400)) {
        const entryId = genId('pse');
        extraBatch.set(doc(db, 'productionSheets', sheetId, 'entries', entryId), {
          ownerId: uid,
          sheetId,
          srNo: e.srNo,
          billNo: e.billNo,
          dispatchDate: e.dispatchDate,
          qtyBySize: e.qtyBySize,
          rowTotal: e.rowTotal,
          notes: e.notes,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      await extraBatch.commit();
    }

    return sheetId;
  } catch (err) {
    handleFirestoreError(err, OperationType.CREATE, `productionSheets/${sheetId}`);
  }
}

export async function addSheetEntry(
  sheet: ProductionSheet,
  input: { billNo: string; dispatchDate: string; qtyBySize: Record<string, number>; notes?: string },
): Promise<string> {
  const uid = getUid();
  const billNo = clampStr(input.billNo, VALIDATION_BOUNDS.BILL_NO_MAX);
  if (!billNo) throw new Error('Bill No. is required.');
  const dispatchDate = /^\d{4}-\d{2}-\d{2}$/.test(input.dispatchDate) ? input.dispatchDate : todayIso();
  const incomingKeys = Object.keys(input.qtyBySize).filter((k) => Number(input.qtyBySize[k]) > 0);
  const mergedSizes = sanitizeSizes([...sheet.sizes, ...incomingKeys]);
  const hasNewSizes = mergedSizes.length > sheet.sizes.length;
  const mergedRequired: Record<string, number> = sanitizeQtyMap(mergedSizes, sheet.requiredBySize);
  const qtyBySize = sanitizeQtyMap(mergedSizes, input.qtyBySize);
  const rowTotal = roundQty(mergedSizes.reduce((sum, sz) => sum + (qtyBySize[sz] || 0), 0));
  if (rowTotal <= 0) throw new Error('Enter a quantity for at least one size.');

  const entryId = genId('pse');
  try {
    const existingSnap = await getDocs(
      query(
        collection(db, 'productionSheets', sheet.id, 'entries'),
        where('ownerId', '==', uid),
        limit(1000),
      ),
    );
    const existingEntries = existingSnap.docs.map(
      (d) => d.data() as Omit<ProductionSheetEntry, 'id'>,
    );
    const maxSr = existingEntries.reduce((m, e) => Math.max(m, e.srNo || 0), 0);
    const nextSr = Math.min(10000, maxSr + 1);
    const allEntries = [...existingEntries, { qtyBySize }];
    const metrics = computeSheetMetrics(mergedSizes, mergedRequired, allEntries);
    const nextStatus: ProductionSheetStatus =
      metrics.pendingBalance <= 0.0001 && metrics.requiredTotal > 0 ? 'completed' : 'active';

    const batch = writeBatch(db);
    batch.set(doc(db, 'productionSheets', sheet.id, 'entries', entryId), {
      ownerId: uid,
      sheetId: sheet.id,
      srNo: nextSr,
      billNo,
      dispatchDate,
      qtyBySize,
      rowTotal,
      notes: clampStr(input.notes || '', VALIDATION_BOUNDS.ENTRY_NOTES_MAX),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
    const sheetUpdate: Record<string, unknown> = {
      sentBySize: metrics.sentBySize,
      dispatchedTotal: metrics.dispatchedTotal,
      netBalance: metrics.netBalance,
      pendingBalance: metrics.pendingBalance,
      extraTotal: metrics.extraTotal,
      entryCount: allEntries.length,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    };
    if (hasNewSizes) {
      sheetUpdate.sizes = mergedSizes;
      sheetUpdate.requiredBySize = mergedRequired;
    }
    batch.update(doc(db, 'productionSheets', sheet.id), sheetUpdate);
    await batch.commit();
    return entryId;
  } catch (err) {
    handleFirestoreError(err, OperationType.WRITE, `productionSheets/${sheet.id}/entries/${entryId}`);
  }
}

export async function deleteSheetEntry(sheet: ProductionSheet, entryId: string): Promise<void> {
  const uid = getUid();
  try {
    const existingSnap = await getDocs(
      query(
        collection(db, 'productionSheets', sheet.id, 'entries'),
        where('ownerId', '==', uid),
        limit(1000),
      ),
    );
    const remaining = existingSnap.docs
      .filter((d) => d.id !== entryId)
      .map((d) => d.data() as Omit<ProductionSheetEntry, 'id'>);

    const metrics = computeSheetMetrics(sheet.sizes, sheet.requiredBySize, remaining);
    const nextStatus: ProductionSheetStatus =
      remaining.length > 0 && metrics.pendingBalance <= 0.0001 && metrics.requiredTotal > 0
        ? 'completed'
        : 'active';

    const batch = writeBatch(db);
    batch.delete(doc(db, 'productionSheets', sheet.id, 'entries', entryId));
    batch.update(doc(db, 'productionSheets', sheet.id), {
      sentBySize: metrics.sentBySize,
      dispatchedTotal: metrics.dispatchedTotal,
      netBalance: metrics.netBalance,
      pendingBalance: metrics.pendingBalance,
      extraTotal: metrics.extraTotal,
      entryCount: remaining.length,
      status: nextStatus,
      updatedAt: serverTimestamp(),
    });
    await batch.commit();
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `productionSheets/${sheet.id}/entries/${entryId}`);
  }
}

export async function updateSheetRequired(
  sheetId: string,
  updates: {
    poNumber: string;
    articleName?: string;
    color: string;
    partyName: string;
    sizes: string[];
    requiredBySize: Record<string, number>;
    notes: string;
  },
  currentEntries: ProductionSheetEntry[],
): Promise<void> {
  const sizes = sanitizeSizes(updates.sizes);
  if (sizes.length === 0) throw new Error('Keep at least one size column.');
  const requiredBySize = sanitizeQtyMap(sizes, updates.requiredBySize);
  const metrics = computeSheetMetrics(sizes, requiredBySize, currentEntries);
  const nextStatus: ProductionSheetStatus =
    currentEntries.length > 0 && metrics.pendingBalance <= 0.0001 && metrics.requiredTotal > 0
      ? 'completed'
      : 'active';

  try {
    await runTransaction(db, async (tx) => {
      const ref = doc(db, 'productionSheets', sheetId);
      const snap = await tx.get(ref);
      if (!snap.exists()) throw new Error('Production sheet not found.');
      tx.update(ref, {
        poNumber: clampStr(updates.poNumber, VALIDATION_BOUNDS.PO_NUMBER_MAX),
        articleName: clampStr(updates.articleName || '', VALIDATION_BOUNDS.ITEM_NAME_MAX),
        color: clampStr(updates.color, VALIDATION_BOUNDS.COLOR_MAX),
        partyName: clampStr(updates.partyName, VALIDATION_BOUNDS.PARTY_NAME_MAX),
        sizes,
        requiredBySize,
        requiredTotal: metrics.requiredTotal,
        netBalance: metrics.netBalance,
        pendingBalance: metrics.pendingBalance,
        extraTotal: metrics.extraTotal,
        status: nextStatus,
        notes: clampStr(updates.notes, VALIDATION_BOUNDS.NOTES_MAX),
        updatedAt: serverTimestamp(),
      });
    });
  } catch (err) {
    handleFirestoreError(err, OperationType.UPDATE, `productionSheets/${sheetId}`);
  }
}

export async function deleteProductionSheet(sheetId: string): Promise<void> {
  const uid = getUid();
  try {
    const entriesSnap = await getDocs(
      query(
        collection(db, 'productionSheets', sheetId, 'entries'),
        where('ownerId', '==', uid),
        limit(1000),
      ),
    );
    if (!entriesSnap.empty) {
      const batch = writeBatch(db);
      entriesSnap.docs.forEach((d) => batch.delete(d.ref));
      await batch.commit();
    }
    await deleteDoc(doc(db, 'productionSheets', sheetId));
  } catch (err) {
    handleFirestoreError(err, OperationType.DELETE, `productionSheets/${sheetId}`);
  }
}
