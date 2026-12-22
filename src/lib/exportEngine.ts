import * as XLSX from 'xlsx';
import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  CATEGORY_LABELS,
  EVENT_TYPE_LABELS,
  ItemCategory,
  ItemVariantType,
  PO_STATUS_LABELS,
  PRODUCTION_STATUS_LABELS,
  VARIANT_LABELS,
  formatNum,
  todayIso,
  type DispatchLog,
  type InventoryItem,
  type ProductionRun,
  type PurchaseOrder,
  type TimelineEvent,
  type WorkspaceData,
} from '../types/ledger';

export type ExportScope =
  | 'full'
  | 'timeline'
  | 'pos'
  | 'dispatches'
  | 'inventory'
  | 'online'
  | 'production'
  | 'single_po';

export interface ExportOptions {
  scope: ExportScope;
  dateFrom?: string;
  dateTo?: string;
  statusFilter?: string;
  poId?: string;
  titleOverride?: string;
}

function fileStamp(): string {
  return todayIso();
}

function filterData(data: WorkspaceData, opts: ExportOptions) {
  const from = opts.dateFrom?.trim() || '';
  const to = opts.dateTo?.trim() || '';
  const st = opts.statusFilter && opts.statusFilter !== 'all' ? opts.statusFilter : '';

  const purchaseOrders = data.purchaseOrders.filter((po) => {
    if (opts.scope === 'single_po' && opts.poId && po.id !== opts.poId) return false;
    if (from && po.orderDate < from && po.dueDate < from) return false;
    if (to && po.orderDate > to) return false;
    if (st && po.status !== st) return false;
    return true;
  });

  const poIds = new Set(purchaseOrders.map((p) => p.id));

  const dispatches = data.dispatches.filter((d) => {
    if (opts.scope === 'single_po' && opts.poId && d.poId !== opts.poId) return false;
    if (from && d.dispatchDate < from) return false;
    if (to && d.dispatchDate > to) return false;
    if (st && !poIds.has(d.poId)) return false;
    return true;
  });

  const productionRuns = data.productionRuns.filter((r) => {
    if (from && r.startDate < from && r.targetDate < from) return false;
    if (to && r.startDate > to) return false;
    if (st && r.status !== st) return false;
    return true;
  });

  const items = data.items;
  const factoryItems = data.items.filter((i) => i.category !== ItemCategory.ONLINE_ITEM);
  const onlineItems = data.items.filter((i) => i.category === ItemCategory.ONLINE_ITEM);

  const timelineEvents = data.timelineEvents.filter((e) => {
    if (opts.scope === 'single_po' && opts.poId) {
      const targetPo = data.purchaseOrders.find((p) => p.id === opts.poId);
      if (targetPo && e.entityId !== targetPo.id && e.linkedToId !== targetPo.id && e.referenceCode !== targetPo.poNumber) {
        return false;
      }
    }
    if (from && e.eventDate < from) return false;
    if (to && e.eventDate > to) return false;
    return true;
  });

  return { purchaseOrders, dispatches, productionRuns, items, factoryItems, onlineItems, timelineEvents };
}

function autoSizeSheet(rows: Record<string, unknown>[], ws: XLSX.WorkSheet) {
  if (rows.length === 0) return;
  const keys = Object.keys(rows[0]);
  ws['!cols'] = keys.map((k) => {
    const maxCell = rows.reduce((max, r) => Math.max(max, String(r[k] ?? '').length), k.length);
    return { wch: Math.min(46, Math.max(12, maxCell + 3)) };
  });
}

function poRows(list: PurchaseOrder[]) {
  return list.map((p) => ({
    'PO Number': p.poNumber,
    'Party / Customer': p.partyName,
    SKU: p.sku,
    Item: p.itemName,
    Ordered: p.orderedQty,
    'Qty Gone (Dispatched)': p.dispatchedQty,
    'Remaining (Left)': p.remainingQty,
    Unit: p.unit,
    'Fulfilled %': p.orderedQty > 0 ? Math.round((p.dispatchedQty / p.orderedQty) * 100) : 0,
    Status: PO_STATUS_LABELS[p.status],
    'Order Date': p.orderDate,
    'Due Date': p.dueDate,
    Notes: p.notes,
  }));
}

function dispatchRows(list: DispatchLog[]) {
  return list.map((d) => ({
    Date: d.dispatchDate,
    'PO Number': d.poNumber,
    SKU: d.sku,
    Item: d.itemName,
    'Qty Dispatched': d.qtyDispatched,
    Unit: d.unit,
    'Source Location': d.sourceLocation,
    'Waybill / Ref': d.referenceNo,
    'Why (Reason)': d.reasonCode,
    Notes: d.notes,
    'Logged By': d.loggedBy,
  }));
}

function inventoryRows(list: InventoryItem[]) {
  return list.map((i) => ({
    sellerSkuCode: i.sellerSkuCode || '',
    SKU: i.sku,
    Name: i.name,
    Category: CATEGORY_LABELS[i.category],
    'Type (Roadster/Based)': VARIANT_LABELS[i.variantType ?? ItemVariantType.STANDARD],
    'Shared Pool Group': i.sharedStockGroup || '',
    Location: i.location,
    'On Hand': i.onHandQty,
    Reserved: i.reservedQty,
    Available: Math.round((i.onHandQty - i.reservedQty) * 100) / 100,
    'Reorder Level': i.reorderLevel,
    Unit: i.unit,
    'Stock State': i.onHandQty - i.reservedQty <= i.reorderLevel ? 'Low Stock' : 'Nominal',
    'Updated By': i.updatedBy,
  }));
}

function productionRows(list: ProductionRun[]) {
  return list.map((r) => ({
    'Batch Code': r.batchCode,
    SKU: r.sku,
    Item: r.itemName,
    Line: r.lineName,
    Target: r.targetQty,
    Produced: r.producedQty,
    Scrap: r.scrapQty,
    'Posted to Stock': r.postedToStockQty,
    Unit: r.unit,
    'Progress %': r.targetQty > 0 ? Math.round((r.producedQty / r.targetQty) * 100) : 0,
    Status: PRODUCTION_STATUS_LABELS[r.status],
    'Start Date': r.startDate,
    'Target Date': r.targetDate,
    Notes: r.notes,
  }));
}

function timelineRows(list: TimelineEvent[]) {
  return list.map((e) => ({
    Date: e.eventDate,
    Type: EVENT_TYPE_LABELS[e.eventType],
    Reference: e.referenceCode,
    'Qty Delta': e.qtyDelta,
    'Balance After': e.balanceAfter,
    Unit: e.unit,
    WHAT: e.what,
    WHY: e.why,
    HOW: e.how,
    Operator: e.actorName,
  }));
}

export function exportExcelWorkbook(data: WorkspaceData, opts: ExportOptions): string {
  const f = filterData(data, opts);
  const wb = XLSX.utils.book_new();

  const appendSheet = (name: string, rows: Record<string, unknown>[]) => {
    const safeRows = rows.length > 0 ? rows : [{ Notice: 'No records matched the selected filter.' }];
    const ws = XLSX.utils.json_to_sheet(safeRows);
    autoSizeSheet(safeRows, ws);
    XLSX.utils.book_append_sheet(wb, ws, name.slice(0, 31));
  };

  if (opts.scope === 'full' || opts.scope === 'single_po') {
    const totalOrdered = f.purchaseOrders.reduce((s, p) => s + p.orderedQty, 0);
    const totalGone = f.purchaseOrders.reduce((s, p) => s + p.dispatchedQty, 0);
    const totalLeft = f.purchaseOrders.reduce((s, p) => s + p.remainingQty, 0);
    const sumUnique = (list: InventoryItem[]) => {
      const seen = new Set<string>();
      return list.reduce((s, i) => {
        const g = i.sharedStockGroup?.trim();
        if (g && seen.has(g)) return s;
        if (g) seen.add(g);
        return s + i.onHandQty;
      }, 0);
    };
    const totalOnHand = sumUnique(f.factoryItems);
    const totalOnline = sumUnique(f.onlineItems);
    const totalProd = f.productionRuns.reduce((s, r) => s + r.producedQty, 0);
    appendSheet('Summary', [
      { Metric: 'Report Generated', Value: new Date().toLocaleString() },
      { Metric: 'Report Scope', Value: opts.scope === 'single_po' ? (f.purchaseOrders[0]?.poNumber || 'Single PO') : 'Full Operations Workbook' },
      { Metric: 'Date Range', Value: opts.dateFrom || opts.dateTo ? `${opts.dateFrom || 'Start'} to ${opts.dateTo || 'Latest'}` : 'All Dates' },
      { Metric: 'Total PO Ordered Qty', Value: Math.round(totalOrdered * 100) / 100 },
      { Metric: 'Total Dispatched (Gone)', Value: Math.round(totalGone * 100) / 100 },
      { Metric: 'Total Remaining (Left)', Value: Math.round(totalLeft * 100) / 100 },
      { Metric: 'PO / Factory Inventory On Hand', Value: Math.round(totalOnHand * 100) / 100 },
      { Metric: 'Online Items Inventory On Hand', Value: Math.round(totalOnline * 100) / 100 },
      { Metric: 'Total Production Output', Value: Math.round(totalProd * 100) / 100 },
      { Metric: 'Timeline Events Included', Value: f.timelineEvents.length },
    ]);
  }

  if (opts.scope === 'full' || opts.scope === 'pos' || opts.scope === 'single_po') {
    appendSheet('Purchase Orders', poRows(f.purchaseOrders));
  }
  if (opts.scope === 'full' || opts.scope === 'dispatches' || opts.scope === 'single_po') {
    appendSheet('Dispatch History', dispatchRows(f.dispatches));
  }
  if (opts.scope === 'full' || opts.scope === 'inventory') {
    appendSheet('PO & Factory Inventory', inventoryRows(f.factoryItems));
  }
  if (opts.scope === 'full' || opts.scope === 'online') {
    appendSheet('Online Items Inventory', inventoryRows(f.onlineItems));
  }
  if (opts.scope === 'full' || opts.scope === 'production') {
    appendSheet('Production Runs', productionRows(f.productionRuns));
  }
  if (opts.scope === 'full' || opts.scope === 'timeline' || opts.scope === 'single_po') {
    appendSheet('Timeline What-Why-How', timelineRows(f.timelineEvents));
  }

  const label =
    opts.scope === 'single_po'
      ? f.purchaseOrders[0]?.poNumber || 'PO_Statement'
      : opts.scope === 'full'
        ? 'Full_Operations'
        : opts.scope;
  const filename = `FlowLedger_${label}_${fileStamp()}.xlsx`.replace(/[^a-zA-Z0-9._-]/g, '_');
  XLSX.writeFile(wb, filename);
  return filename;
}

export function exportPdfReport(data: WorkspaceData, opts: ExportOptions): string {
  const f = filterData(data, opts);
  const doc = new jsPDF({ orientation: 'landscape', unit: 'pt', format: 'a4' });
  const pageWidth = doc.internal.pageSize.getWidth();
  const margin = 36;

  const titleMap: Record<ExportScope, string> = {
    full: 'FlowLedger — Full Operations Report',
    timeline: 'FlowLedger — What · Why · How Timeline Report',
    pos: 'FlowLedger — Purchase Orders Ledger',
    dispatches: 'FlowLedger — Dated Dispatch History',
    inventory: 'FlowLedger — PO & Factory Inventory Report',
    online: 'FlowLedger — Online Items Inventory Report',
    production: 'FlowLedger — Production Output Report',
    single_po: `FlowLedger — PO Statement (${f.purchaseOrders[0]?.poNumber || 'Selected PO'})`,
  };

  const title = opts.titleOverride || titleMap[opts.scope];

  // Clean header banner
  doc.setFillColor(15, 23, 42);
  doc.rect(0, 0, pageWidth, 64, 'F');
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(16);
  doc.text(title, margin, 32);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9);
  doc.setTextColor(203, 213, 225);
  const rangeText = opts.dateFrom || opts.dateTo ? `${opts.dateFrom || 'Start'} to ${opts.dateTo || 'Latest'}` : 'All Dates';
  doc.text(`Generated: ${new Date().toLocaleString()}   ·   Range: ${rangeText}`, margin, 48);

  let y = 86;

  // Compact KPI summary strip
  const totalOrdered = f.purchaseOrders.reduce((s, p) => s + p.orderedQty, 0);
  const totalGone = f.purchaseOrders.reduce((s, p) => s + p.dispatchedQty, 0);
  const totalLeft = f.purchaseOrders.reduce((s, p) => s + p.remainingQty, 0);
  const totalOnHand = f.factoryItems.reduce((s, i) => s + i.onHandQty, 0);
  const totalOnline = f.onlineItems.reduce((s, i) => s + i.onHandQty, 0);

  const kpis = [
    { label: 'PO ORDERED', value: formatNum(totalOrdered) },
    { label: 'QTY GONE', value: formatNum(totalGone) },
    { label: 'QTY LEFT', value: formatNum(totalLeft) },
    { label: 'PO STOCK', value: formatNum(totalOnHand) },
    { label: 'ONLINE STOCK', value: formatNum(totalOnline) },
  ];

  const boxW = (pageWidth - margin * 2 - 4 * 10) / 5;
  kpis.forEach((k, idx) => {
    const bx = margin + idx * (boxW + 10);
    doc.setDrawColor(226, 232, 240);
    doc.setFillColor(248, 250, 252);
    doc.roundedRect(bx, y, boxW, 42, 4, 4, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.setTextColor(100, 116, 139);
    doc.text(k.label, bx + 10, y + 15);
    doc.setFontSize(13);
    doc.setTextColor(15, 23, 42);
    doc.text(k.value, bx + 10, y + 32);
  });

  y += 60;

  const drawSection = (heading: string, head: string[][], body: (string | number)[][], rightCols: number[] = []) => {
    if (y > doc.internal.pageSize.getHeight() - 100) {
      doc.addPage();
      y = 42;
    }
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(15, 23, 42);
    doc.text(heading, margin, y);
    y += 8;

    const columnStyles: Record<number, { halign: 'right' }> = {};
    rightCols.forEach((c) => {
      columnStyles[c] = { halign: 'right' };
    });

    autoTable(doc, {
      startY: y,
      head,
      body: body.length > 0 ? body : [['No records matched the selected filters.']],
      margin: { left: margin, right: margin },
      styles: {
        font: 'helvetica',
        fontSize: 8,
        cellPadding: 5,
        textColor: [30, 41, 59],
        lineColor: [226, 232, 240],
        lineWidth: 0.4,
      },
      headStyles: {
        fillColor: [29, 78, 216],
        textColor: [255, 255, 255],
        fontStyle: 'bold',
      },
      alternateRowStyles: {
        fillColor: [248, 250, 252],
      },
      columnStyles,
    });

    const lastY = (doc as unknown as { lastAutoTable?: { finalY: number } }).lastAutoTable?.finalY ?? y + 40;
    y = lastY + 22;
  };

  if (opts.scope === 'full' || opts.scope === 'pos' || opts.scope === 'single_po') {
    drawSection(
      'Purchase Orders (Ordered · Gone · Left)',
      [['PO #', 'Customer / Party', 'SKU', 'Ordered', 'Gone', 'Left', 'Unit', 'Status', 'Order Date', 'Due Date']],
      f.purchaseOrders.map((p) => [
        p.poNumber,
        p.partyName,
        p.sku,
        formatNum(p.orderedQty),
        formatNum(p.dispatchedQty),
        formatNum(p.remainingQty),
        p.unit,
        PO_STATUS_LABELS[p.status],
        p.orderDate,
        p.dueDate,
      ]),
      [3, 4, 5],
    );
  }

  if (opts.scope === 'full' || opts.scope === 'dispatches' || opts.scope === 'single_po') {
    drawSection(
      'Dated Dispatch History',
      [['Date', 'PO #', 'SKU', 'Qty Gone', 'Unit', 'From Location', 'Waybill / Ref', 'Reason (Why)', 'Logged By']],
      f.dispatches.map((d) => [
        d.dispatchDate,
        d.poNumber,
        d.sku,
        formatNum(d.qtyDispatched),
        d.unit,
        d.sourceLocation,
        d.referenceNo || '—',
        d.reasonCode,
        d.loggedBy,
      ]),
      [3],
    );
  }

  if (opts.scope === 'full' || opts.scope === 'inventory') {
    drawSection(
      'PO & Factory Inventory Levels',
      [['sellerSkuCode', 'SKU', 'Name', 'Category', 'Location', 'On Hand', 'Reserved', 'Available', 'Unit', 'State']],
      f.factoryItems.map((i) => {
        const avail = i.onHandQty - i.reservedQty;
        return [
          i.sellerSkuCode || '—',
          i.sku,
          i.name,
          CATEGORY_LABELS[i.category],
          i.location,
          formatNum(i.onHandQty),
          formatNum(i.reservedQty),
          formatNum(avail),
          i.unit,
          avail <= i.reorderLevel ? 'Low Stock' : 'Nominal',
        ];
      }),
      [5, 6, 7],
    );
  }

  if (opts.scope === 'full' || opts.scope === 'online') {
    drawSection(
      'Online Items Inventory (Independent of POs)',
      [['sellerSkuCode', 'SKU', 'Item Name', 'Channel / Store', 'On Hand', 'Reorder', 'Unit', 'State']],
      f.onlineItems.map((i) => {
        return [
          i.sellerSkuCode || '—',
          i.sku,
          i.name,
          i.location,
          formatNum(i.onHandQty),
          formatNum(i.reorderLevel),
          i.unit,
          i.onHandQty <= i.reorderLevel ? 'Low Stock' : 'In Stock',
        ];
      }),
      [4, 5],
    );
  }

  if (opts.scope === 'full' || opts.scope === 'production') {
    drawSection(
      'Production Runs',
      [['Batch', 'SKU', 'Line', 'Target', 'Produced', 'Scrap', 'Posted', 'Unit', 'Status', 'Target Date']],
      f.productionRuns.map((r) => [
        r.batchCode,
        r.sku,
        r.lineName,
        formatNum(r.targetQty),
        formatNum(r.producedQty),
        formatNum(r.scrapQty),
        formatNum(r.postedToStockQty),
        r.unit,
        PRODUCTION_STATUS_LABELS[r.status],
        r.targetDate,
      ]),
      [3, 4, 5, 6],
    );
  }

  if (opts.scope === 'full' || opts.scope === 'timeline' || opts.scope === 'single_po') {
    drawSection(
      'What · Why · How Chronological Timeline',
      [['Date', 'Event', 'Ref', 'WHAT', 'WHY', 'HOW']],
      f.timelineEvents.map((e) => [
        e.eventDate,
        EVENT_TYPE_LABELS[e.eventType],
        e.referenceCode,
        e.what,
        e.why,
        e.how,
      ]),
    );
  }

  // Footer page numbering
  const totalPages = doc.getNumberOfPages();
  for (let i = 1; i <= totalPages; i++) {
    doc.setPage(i);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(148, 163, 184);
    doc.text(
      `FlowLedger Operations Report · Page ${i} of ${totalPages}`,
      pageWidth - margin,
      doc.internal.pageSize.getHeight() - 18,
      { align: 'right' },
    );
  }

  const label =
    opts.scope === 'single_po'
      ? f.purchaseOrders[0]?.poNumber || 'PO_Statement'
      : opts.scope === 'full'
        ? 'Full_Operations'
        : opts.scope;
  const filename = `FlowLedger_${label}_${fileStamp()}.pdf`.replace(/[^a-zA-Z0-9._-]/g, '_');
  doc.save(filename);
  return filename;
}
