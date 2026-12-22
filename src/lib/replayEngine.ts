import {
  POStatus,
  ProductionStatus,
  TimelineEventType,
  roundQty,
  type DispatchLog,
  type InventoryItem,
  type ProductionRun,
  type PurchaseOrder,
  type TimelineEvent,
  type WorkspaceData,
} from '../types/ledger';

export interface ReplaySnapshot {
  asOfDate: string;
  isLive: boolean;
  dates: string[];
  items: InventoryItem[];
  purchaseOrders: PurchaseOrder[];
  dispatches: DispatchLog[];
  productionRuns: ProductionRun[];
  eventsUpToDate: TimelineEvent[];
  eventsOnDate: TimelineEvent[];
  totals: {
    totalOrdered: number;
    totalGone: number;
    totalLeft: number;
    totalOnHand: number;
    totalOnlineQty: number;
    lowStockCount: number;
    activeProductionQty: number;
    overduePOCount: number;
  };
}

export function getTimelineDates(data: WorkspaceData): string[] {
  const dateSet = new Set<string>();
  data.timelineEvents.forEach((e) => dateSet.add(e.eventDate));
  data.dispatches.forEach((d) => dateSet.add(d.dispatchDate));
  data.purchaseOrders.forEach((p) => dateSet.add(p.orderDate));
  data.productionRuns.forEach((r) => dateSet.add(r.startDate));
  return Array.from(dateSet).sort();
}

/**
 * Pure historical snapshot reconstructor for the 3D Date Replay Scrubber.
 * Rolls forward PO dispatches, production outputs, and stock adjustments up to `asOfDate`.
 */
export function buildReplaySnapshot(
  data: WorkspaceData,
  asOfDate: string | null,
): ReplaySnapshot {
  const dates = getTimelineDates(data);
  const latestDate = dates.length > 0 ? dates[dates.length - 1] : '';
  const effectiveDate = asOfDate && asOfDate.length === 10 ? asOfDate : latestDate;
  const isLive = !asOfDate || !latestDate || effectiveDate >= latestDate;

  const eventsSorted = [...data.timelineEvents].sort((a, b) => {
    if (a.eventDate !== b.eventDate) return a.eventDate.localeCompare(b.eventDate);
    return (a.createdAt?.toMillis() ?? 0) - (b.createdAt?.toMillis() ?? 0);
  });

  const eventsUpToDate = isLive
    ? eventsSorted
    : eventsSorted.filter((e) => e.eventDate <= effectiveDate);
  const eventsOnDate = effectiveDate
    ? eventsSorted.filter((e) => e.eventDate === effectiveDate)
    : [];

  if (isLive) {
    return {
      asOfDate: effectiveDate,
      isLive: true,
      dates,
      items: data.items,
      purchaseOrders: data.purchaseOrders,
      dispatches: data.dispatches,
      productionRuns: data.productionRuns,
      eventsUpToDate,
      eventsOnDate,
      totals: computeTotals(data.items, data.purchaseOrders, data.productionRuns, effectiveDate),
    };
  }

  // Filter dispatches up to effectiveDate
  const dispatches = data.dispatches.filter((d) => d.dispatchDate <= effectiveDate);
  const dispatchedByPO = new Map<string, number>();
  for (const d of dispatches) {
    dispatchedByPO.set(d.poId, roundQty((dispatchedByPO.get(d.poId) ?? 0) + d.qtyDispatched));
  }

  // Reconstruct PO balances on effectiveDate
  const purchaseOrders: PurchaseOrder[] = data.purchaseOrders
    .filter((po) => po.orderDate <= effectiveDate)
    .map((po) => {
      const gone = Math.min(po.orderedQty, dispatchedByPO.get(po.id) ?? 0);
      const left = roundQty(Math.max(0, po.orderedQty - gone));
      let status = POStatus.OPEN;
      if (po.status === POStatus.CANCELLED) status = POStatus.CANCELLED;
      else if (left <= 0) status = POStatus.FULFILLED;
      else if (gone > 0) status = POStatus.PARTIAL;
      return { ...po, dispatchedQty: gone, remainingQty: left, status };
    });

  // Reconstruct item stock by walking backwards from current live onHandQty using future timeline events
  const deltaAfterDate = new Map<string, number>();
  for (const ev of eventsSorted) {
    if (ev.eventDate <= effectiveDate || !ev.itemId) continue;
    if (
      ev.eventType === TimelineEventType.DISPATCH ||
      ev.eventType === TimelineEventType.PRODUCTION_OUTPUT ||
      ev.eventType === TimelineEventType.STOCK_ADJUST
    ) {
      deltaAfterDate.set(ev.itemId, roundQty((deltaAfterDate.get(ev.itemId) ?? 0) + ev.qtyDelta));
    }
  }

  const itemCreatedDate = new Map<string, string>();
  for (const ev of eventsSorted) {
    if (ev.eventType === TimelineEventType.ITEM_CREATED && ev.itemId && !itemCreatedDate.has(ev.itemId)) {
      itemCreatedDate.set(ev.itemId, ev.eventDate);
    }
  }

  const items: InventoryItem[] = data.items
    .filter((item) => {
      const created = itemCreatedDate.get(item.id);
      return !created || created <= effectiveDate;
    })
    .map((item) => {
      const futureDelta = deltaAfterDate.get(item.id) ?? 0;
      const pastOnHand = roundQty(Math.max(0, item.onHandQty - futureDelta));
      return { ...item, onHandQty: pastOnHand };
    });

  // Reconstruct production runs on effectiveDate
  const prodOutputByRun = new Map<string, number>();
  for (const ev of eventsUpToDate) {
    if (ev.eventType === TimelineEventType.PRODUCTION_OUTPUT && ev.entityType === 'production') {
      prodOutputByRun.set(ev.entityId, roundQty((prodOutputByRun.get(ev.entityId) ?? 0) + ev.qtyDelta));
    }
  }

  const productionRuns: ProductionRun[] = data.productionRuns
    .filter((run) => run.startDate <= effectiveDate)
    .map((run) => {
      const produced = Math.min(run.producedQty, prodOutputByRun.get(run.id) ?? 0);
      let status = ProductionStatus.PLANNED;
      if (run.status === ProductionStatus.ON_HOLD) status = ProductionStatus.ON_HOLD;
      else if (produced >= run.targetQty) status = ProductionStatus.COMPLETED;
      else if (produced > 0) status = ProductionStatus.IN_PROGRESS;
      return { ...run, producedQty: produced, postedToStockQty: Math.min(produced, run.postedToStockQty), status };
    });

  return {
    asOfDate: effectiveDate,
    isLive: false,
    dates,
    items,
    purchaseOrders,
    dispatches,
    productionRuns,
    eventsUpToDate,
    eventsOnDate,
    totals: computeTotals(items, purchaseOrders, productionRuns, effectiveDate),
  };
}

function computeTotals(
  items: InventoryItem[],
  purchaseOrders: PurchaseOrder[],
  productionRuns: ProductionRun[],
  referenceDate: string,
) {
  let totalOrdered = 0;
  let totalGone = 0;
  let totalLeft = 0;
  let overduePOCount = 0;

  for (const po of purchaseOrders) {
    if (po.status === POStatus.CANCELLED) continue;
    totalOrdered += po.orderedQty;
    totalGone += po.dispatchedQty;
    totalLeft += po.remainingQty;
    if (po.remainingQty > 0 && referenceDate && po.dueDate < referenceDate) {
      overduePOCount += 1;
    }
  }

  let totalOnHand = 0;
  let totalOnlineQty = 0;
  let lowStockCount = 0;
  const countedOnlineGroups = new Set<string>();
  const countedFactoryGroups = new Set<string>();
  for (const item of items) {
    const groupKey = item.sharedStockGroup?.trim();
    if (item.category === 'online_item') {
      if (!groupKey || !countedOnlineGroups.has(groupKey)) {
        totalOnlineQty += item.onHandQty;
        if (groupKey) countedOnlineGroups.add(groupKey);
        if (item.onHandQty <= item.reorderLevel) lowStockCount += 1;
      }
    } else {
      if (!groupKey || !countedFactoryGroups.has(groupKey)) {
        totalOnHand += item.onHandQty;
        if (groupKey) countedFactoryGroups.add(groupKey);
        const avail = item.onHandQty - item.reservedQty;
        if (avail <= item.reorderLevel) {
          lowStockCount += 1;
        }
      }
    }
  }

  let activeProductionQty = 0;
  for (const run of productionRuns) {
    if (run.status === ProductionStatus.PLANNED || run.status === ProductionStatus.IN_PROGRESS) {
      activeProductionQty += Math.max(0, run.targetQty - run.producedQty);
    }
  }

  return {
    totalOrdered: roundQty(totalOrdered),
    totalGone: roundQty(totalGone),
    totalLeft: roundQty(totalLeft),
    totalOnHand: roundQty(totalOnHand),
    totalOnlineQty: roundQty(totalOnlineQty),
    lowStockCount,
    activeProductionQty: roundQty(activeProductionQty),
    overduePOCount,
  };
}
