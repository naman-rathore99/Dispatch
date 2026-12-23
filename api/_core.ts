import { GoogleGenAI } from '@google/genai';
import type { IncomingMessage } from 'node:http';

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
  'image/heic',
  'image/heif',
  'application/pdf',
]);

const MAX_BASE64_LENGTH = 14_000_000; // ~10 MB raw file
const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;

let aiClient: GoogleGenAI | null = null;

function getAi(): GoogleGenAI {
  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) throw new Error('GEMINI_API_KEY is not configured.');
  if (!aiClient) {
    aiClient = new GoogleGenAI({
      apiKey,
      httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
    });
  }
  return aiClient;
}

interface ApiResult {
  status: number;
  body: Record<string, unknown>;
}

async function createGeminiInteraction(params: Record<string, unknown>): Promise<{ output_text?: string }> {
  let lastErr: unknown = new Error('No Gemini model available.');
  for (const model of GEMINI_MODELS) {
    try {
      const request = { ...params, model } as unknown as Parameters<GoogleGenAI['interactions']['create']>[0];
      const result = await getAi().interactions.create(request);
      return result as unknown as { output_text?: string };
    } catch (err) {
      lastErr = err;
      const status = (err as { status?: number })?.status;
      const msg = err instanceof Error ? err.message : '';
      const retryable =
        status === 404 ||
        status === 429 ||
        status === 503 ||
        /high demand|no longer available|not found|RESOURCE_EXHAUSTED|UNAVAILABLE/i.test(msg);
      if (!retryable) throw err;
      console.warn(`Gemini model ${model} unavailable (${status || 'error'}); trying next model.`);
    }
  }
  throw lastErr;
}

interface ScannedSizeQty {
  size: string;
  qty: number;
}

interface ScannedLineItem {
  description: string;
  design: string;
  color: string;
  hsnCode: string;
  qty: number;
  unit: string;
  rate: number;
  amount: number;
  sizeBreakdown: ScannedSizeQty[];
}

interface ScannedDispatchInvoice {
  supplierName: string;
  partyName: string;
  invoiceNo: string;
  eWayBillNo: string;
  dispatchDate: string;
  poNumber: string;
  poDate: string;
  packages: string;
  dispatchedThrough: string;
  destination: string;
  taxableValue: number;
  taxAmount: number;
  grandTotal: number;
  lineItems: ScannedLineItem[];
}

const DISPATCH_SCHEMA = {
  type: 'object',
  properties: {
    supplierName: { type: 'string', description: 'Seller / Supplier company name issuing the invoice.' },
    partyName: { type: 'string', description: 'Buyer / Consignee / Ship-To company or party name.' },
    invoiceNo: { type: 'string', description: 'Invoice number or bill/challan number (e.g. 2026-27/Dec/318).' },
    eWayBillNo: { type: 'string', description: 'e-Way bill number if present, else empty string.' },
    dispatchDate: { type: 'string', description: 'Invoice / dispatch date normalized to YYYY-MM-DD (e.g. 22-Dec-26 -> 2026-12-22).' },
    poNumber: { type: 'string', description: 'Buyer Order No. / PO number if present (e.g. PO-001).' },
    poDate: { type: 'string', description: 'Buyer Order / PO date normalized to YYYY-MM-DD if present, else empty string.' },
    packages: { type: 'string', description: 'Number of packets/cartons/bundles if present (e.g. 11 Pkts).' },
    dispatchedThrough: { type: 'string', description: 'Transporter / dispatched through field if present.' },
    destination: { type: 'string', description: 'Destination city/address if present.' },
    taxableValue: { type: 'number', description: 'Subtotal before tax.' },
    taxAmount: { type: 'number', description: 'Total tax (GST/IGST/CGST+SGST).' },
    grandTotal: { type: 'number', description: 'Final invoice amount including tax and round-off.' },
    lineItems: {
      type: 'array',
      description: 'Each goods line item listed on the invoice or dispatch challan.',
      items: {
        type: 'object',
        properties: {
          description: { type: 'string', description: 'Product category/name (e.g. Knitted Shoe Upper).' },
          design: { type: 'string', description: 'Design/Article/Style code (e.g. 95-RUN, Amaze, Bliss).' },
          color: { type: 'string', description: 'Color / Colour name (e.g. Black, Mix, Night Watch).' },
          hsnCode: { type: 'string', description: 'HSN/SAC code if listed.' },
          qty: { type: 'number', description: 'Line item total quantity (numeric).' },
          unit: { type: 'string', description: 'Unit of measure (e.g. PRS, PCS).' },
          rate: { type: 'number', description: 'Rate per unit (numeric).' },
          amount: { type: 'number', description: 'Line item taxable amount (numeric).' },
          sizeBreakdown: {
            type: 'array',
            description: 'Exact size-to-quantity pairs printed inside this line item. Leave empty array if no size split is printed.',
            items: {
              type: 'object',
              properties: {
                size: { type: 'string', description: 'Size label exactly as printed (e.g. 4, 5, 6, 39, M).' },
                qty: { type: 'number', description: 'Quantity for that size (numeric).' },
              },
              required: ['size', 'qty'],
            },
          },
        },
        required: ['description', 'design', 'color', 'hsnCode', 'qty', 'unit', 'rate', 'amount', 'sizeBreakdown'],
      },
    },
  },
  required: [
    'supplierName',
    'partyName',
    'invoiceNo',
    'eWayBillNo',
    'dispatchDate',
    'poNumber',
    'poDate',
    'packages',
    'dispatchedThrough',
    'destination',
    'taxableValue',
    'taxAmount',
    'grandTotal',
    'lineItems',
  ],
};

const MATRIX_PDF_SCHEMA = {
  type: 'object',
  properties: {
    tables: {
      type: 'array',
      description: 'Every distinct table found in the PDF, in reading order. Tables can be: PO size-matrices (Party -> PO -> Color with size columns), dispatch bills/invoices (line items with size breakdowns), stock reports, purchase orders, or any structured tabular data.',
      items: {
        type: 'object',
        properties: {
          tableType: {
            type: 'string',
            enum: ['size_matrix', 'dispatch_bill', 'stock_report', 'purchase_order', 'other'],
            description: 'Type of table detected.',
          },
          partyName: {
            type: 'string',
            description: 'Company / buyer / party / supplier name for this table if printed, else empty string.',
          },
          poNumber: {
            type: 'string',
            description: 'PO number, invoice number, reference number, or label printed on this table. Empty if not found.',
          },
          articleName: {
            type: 'string',
            description: 'Article / design / style / product name. Empty if not applicable.',
          },
          color: {
            type: 'string',
            description: 'Color / variant / size category for this table. Empty if not applicable.',
          },
          sizes: {
            type: 'array',
            description: 'Column header labels in exact left-to-right order (e.g. size labels ["6","7","8"], dates, or other column names). Empty if no column headers.',
            items: { type: 'string' },
          },
          requiredQty: {
            type: 'array',
            description: 'First data row (e.g. required quantities) aligned 1:1 with sizes/columns. Use 0 when blank. Empty if not a size-matrix table.',
            items: { type: 'number' },
          },
          bills: {
            type: 'array',
            description: 'Data rows of this table. Each row is a separate entry (bill row, line item, stock entry, etc.).',
            items: {
              type: 'object',
              properties: {
                srNo: { type: 'number', description: 'Row number / Sr. No. printed, or 0 if missing.' },
                billNo: { type: 'string', description: 'Bill No. / invoice number / reference printed on the row.' },
                dispatchDate: {
                  type: 'string',
                  description: 'Date on this row normalized to YYYY-MM-DD. Empty if blank or not a date column.',
                },
                qtyBySize: {
                  type: 'array',
                  description: 'Quantities aligned 1:1 with sizes/columns for this row. Use 0 for blank cells. Empty if not a size-matrix row.',
                  items: { type: 'number' },
                },
                itemName: { type: 'string', description: 'Product/item description on this row.' },
                design: { type: 'string', description: 'Design/Article/Style code on this row.' },
                color: { type: 'string', description: 'Color on this row.' },
                hsnCode: { type: 'string', description: 'HSN/SAC code on this row.' },
                qty: { type: 'number', description: 'Total quantity for this row.' },
                unit: { type: 'string', description: 'Unit of measure (PRS, PCS, etc.).' },
                rate: { type: 'number', description: 'Rate per unit.' },
                amount: { type: 'number', description: 'Line amount.' },
                notes: { type: 'string', description: 'Any note printed on this row.' },
              },
              required: ['srNo', 'billNo', 'dispatchDate', 'qtyBySize', 'notes', 'itemName', 'design', 'color', 'hsnCode', 'qty', 'unit', 'rate', 'amount'],
            },
          },
        },
        required: ['tableType', 'partyName', 'poNumber', 'articleName', 'color', 'sizes', 'requiredQty', 'bills'],
      },
    },
  },
  required: ['tables'],
};

function cleanStr(val: unknown, maxLen: number): string {
  return String(val ?? '').trim().slice(0, maxLen);
}

function cleanNum(val: unknown): number {
  const n = typeof val === 'number' ? val : Number(String(val ?? '').replace(/,/g, '').trim());
  if (!Number.isFinite(n) || n < 0) return 0;
  return Math.round(n * 1000) / 1000;
}

function cleanDate(val: unknown): string {
  const s = String(val ?? '').trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  return '';
}

function sanitizeInvoice(raw: Record<string, unknown>): ScannedDispatchInvoice {
  const rawItems = Array.isArray(raw.lineItems) ? raw.lineItems : [];
  const lineItems: ScannedLineItem[] = rawItems.slice(0, 50).map((item) => {
    const obj = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const rawSizes = Array.isArray(obj.sizeBreakdown) ? obj.sizeBreakdown : [];
    const sizeBreakdown: ScannedSizeQty[] = rawSizes
      .slice(0, 30)
      .map((sz) => {
        const so = (sz && typeof sz === 'object' ? sz : {}) as Record<string, unknown>;
        return {
          size: cleanStr(so.size, 16),
          qty: cleanNum(so.qty),
        };
      })
      .filter((s) => s.size.length > 0 && s.qty >= 0);

    return {
      description: cleanStr(obj.description, 120),
      design: cleanStr(obj.design, 80),
      color: cleanStr(obj.color, 60),
      hsnCode: cleanStr(obj.hsnCode, 20),
      qty: cleanNum(obj.qty),
      unit: cleanStr(obj.unit || 'PRS', 16),
      rate: cleanNum(obj.rate),
      amount: cleanNum(obj.amount),
      sizeBreakdown,
    };
  });

  return {
    supplierName: cleanStr(raw.supplierName, 120),
    partyName: cleanStr(raw.partyName, 100),
    invoiceNo: cleanStr(raw.invoiceNo, 40),
    eWayBillNo: cleanStr(raw.eWayBillNo, 40),
    dispatchDate: cleanDate(raw.dispatchDate),
    poNumber: cleanStr(raw.poNumber, 40),
    poDate: cleanDate(raw.poDate),
    packages: cleanStr(raw.packages, 40),
    dispatchedThrough: cleanStr(raw.dispatchedThrough, 80),
    destination: cleanStr(raw.destination, 80),
    taxableValue: cleanNum(raw.taxableValue),
    taxAmount: cleanNum(raw.taxAmount),
    grandTotal: cleanNum(raw.grandTotal),
    lineItems,
  };
}
export async function readJsonBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const anyReq = req as IncomingMessage & { body?: unknown };
  if (anyReq.body !== undefined) {
    if (typeof anyReq.body === 'string') {
      try {
        return JSON.parse(anyReq.body) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    if (Buffer.isBuffer(anyReq.body)) {
      try {
        return JSON.parse(anyReq.body.toString('utf8')) as Record<string, unknown>;
      } catch {
        return {};
      }
    }
    if (typeof anyReq.body === 'object' && anyReq.body !== null) {
      return anyReq.body as Record<string, unknown>;
    }
  }
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk)));
  }
  const raw = Buffer.concat(chunks).toString('utf8').trim();
  if (!raw) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return {};
  }
}

export async function handleScanDispatch(body: Record<string, unknown>): Promise<ApiResult> {
  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      body: { error: 'GEMINI_API_KEY is not configured. Check your Settings > Secrets panel.' },
    };
  }

  let mimeType = String(body.mimeType || '').toLowerCase().trim();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
  let data = String(body.data || '').trim();

  const dataUrlMatch = data.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    if (!mimeType) mimeType = dataUrlMatch[1].toLowerCase().trim();
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    data = dataUrlMatch[2].trim();
  }

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    return {
      status: 400,
      body: { error: 'Unsupported file type. Upload a JPG, PNG, WebP, HEIC image or PDF invoice.' },
    };
  }
  if (!data || data.length > MAX_BASE64_LENGTH) {
    return { status: 400, body: { error: 'File is empty or exceeds the 10 MB scan limit.' } };
  }

  const isPdf = mimeType === 'application/pdf';
  const contentBlock = isPdf
    ? { type: 'document' as const, mime_type: mimeType, data }
    : { type: 'image' as const, mime_type: mimeType, data };

  try {
    const interaction = await createGeminiInteraction({
      store: false,
      system_instruction:
        'You are a precise Indian factory dispatch & GST tax invoice reader. Extract every field accurately from the image or PDF. Match sizes strictly positionally to the quantities directly underneath them (e.g., "Size: 4 5 6 7 8" over "Qty: 331 551 523 390 300" means 4->331, 5->551, 6->523, 7->390, 8->300). Convert 2-digit dates like "22-Dec-26" or "22-12-2026" to YYYY-MM-DD ("2026-12-22"). Never invent missing numbers; use 0 or empty string when absent.',
      input: [
        contentBlock,
        {
          type: 'text',
          text: 'Extract all dispatch invoice details, line items, rates, amounts, packages, e-Way Bill No., PO number, and exact size-to-quantity breakdowns into JSON matching the schema.',
        },
      ],
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DISPATCH_SCHEMA,
      },
    });

    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      return {
        status: 502,
        body: { error: 'Could not extract structured data from this document. Try a clearer photo.' },
      };
    }
    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    return { status: 200, body: { invoice: sanitizeInvoice(parsed) } };
  } catch (err: unknown) {
    const statusRaw = (err as { status?: number })?.status;
    const msg = err instanceof Error ? err.message : 'Failed to scan invoice document.';
    console.error('scan-dispatch error:', msg);
    if (statusRaw === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
      return {
        status: 429,
        body: { error: 'Scan quota temporarily reached. Wait a moment or check your billing tier in Settings > Secrets.' },
      };
    }
    if (statusRaw === 403 || statusRaw === 401 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
      return { status: 403, body: { error: 'API key error. Please check your key in Settings > Secrets.' } };
    }
    return { status: 500, body: { error: msg } };
  }
}

export async function handleParseMatrixPdf(body: Record<string, unknown>): Promise<ApiResult> {
  if (!process.env.GEMINI_API_KEY) {
    return {
      status: 503,
      body: { error: 'PDF reading is not configured. Add GEMINI_API_KEY in your deployment environment secrets.' },
    };
  }

  let mimeType = String(body.mimeType || 'application/pdf').toLowerCase().trim();
  let data = String(body.data || '').trim();
  const fileName = cleanStr(body.fileName, 120);

  const dataUrlMatch = data.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    if (!mimeType) mimeType = dataUrlMatch[1].toLowerCase().trim();
    data = dataUrlMatch[2].trim();
  }

  if (mimeType !== 'application/pdf') {
    return { status: 400, body: { error: 'Only PDF files are supported by this endpoint.' } };
  }
  if (!data || data.length > MAX_BASE64_LENGTH) {
    return { status: 400, body: { error: 'PDF is empty or exceeds the 10 MB upload limit.' } };
  }

  try {
    const interaction = await createGeminiInteraction({
      store: false,
      system_instruction:
        'You are a precise reader of production and dispatch documents. Extract ALL tabular data from the PDF as separate tables. Each table may represent: a PO size-matrix (with size columns and required/dispatched quantities), a dispatch bill/invoice (with line items and size breakdowns), a stock report, or any structured table. For EACH distinct table found: identify the party/company name, PO/reference number, article/design name, color/variant. Read column headers (sizes, dates, or other labels) left-to-right. Read all data rows aligning quantities to columns. Normalize dates to YYYY-MM-DD. Skip summary/total rows. Keep numbers exact. Output every table separately - do not merge tables from different parties, POs, or articles.',
      input: [
        { type: 'document' as const, mime_type: 'application/pdf' as const, data },
        {
          type: 'text' as const,
          text: `Read this PDF${fileName ? ` (file: ${fileName})` : ''} and extract every distinct table into JSON matching the schema. Tables may be: PO size-matrices (Party → PO → Color with size columns), dispatch bills/invoices (line items with size breakdowns), stock reports, or any tabular data. Each distinct table = one output entry. Use file name as party hint only when company not printed.`,
        },
      ],
      generation_config: { thinking_level: 'low' },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: MATRIX_PDF_SCHEMA,
      },
    });

    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      return {
        status: 502,
        body: { error: 'Could not read any tables from this PDF. Try a clearer PDF or upload Excel/CSV.' },
      };
    }

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const rawTables = Array.isArray(parsed.tables) ? parsed.tables : [];
    const tables = rawTables
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .slice(0, 100)
      .map((raw) => {
        const tableType = cleanStr(raw.tableType, 30) || 'size_matrix';
        const rawSizes = Array.isArray(raw.sizes) ? raw.sizes : [];
        const seenSizes = new Set<string>();
        const sizes: string[] = [];
        for (const s of rawSizes) {
          const label = cleanStr(s, 16);
          if (!label) continue;
          const key = label.toUpperCase();
          if (seenSizes.has(key)) continue;
          seenSizes.add(key);
          sizes.push(label);
          if (sizes.length >= 30) break;
        }

        const rawReq = Array.isArray(raw.requiredQty) ? raw.requiredQty : [];
        const requiredQty = sizes.map((_s, i) => cleanNum(rawReq[i]));

        const rawBills = Array.isArray(raw.bills) ? raw.bills : [];
        const bills = rawBills
          .slice(0, 1000)
          .filter((b): b is Record<string, unknown> => Boolean(b && typeof b === 'object'))
          .map((b, idx) => {
            const rawQty = Array.isArray(b.qtyBySize) ? b.qtyBySize : [];
            const qtyBySize = sizes.map((_s, i) => cleanNum(rawQty[i]));
            const rowTotal = Math.round(qtyBySize.reduce((sum, q) => sum + q, 0) * 1000) / 1000;
            const dateRaw = cleanStr(b.dispatchDate, 10);
            return {
              srNo: Math.min(10000, Math.max(0, Math.round(cleanNum(b.srNo)) || idx + 1)),
              billNo: cleanStr(b.billNo, 40),
              dispatchDate: /^\d{4}-\d{2}-\d{2}$/.test(dateRaw) ? dateRaw : '',
              qtyBySize,
              rowTotal,
              notes: cleanStr(b.notes, 300),
              itemName: cleanStr(b.itemName, 120),
              design: cleanStr(b.design, 80),
              color: cleanStr(b.color, 60),
              hsnCode: cleanStr(b.hsnCode, 20),
              qty: cleanNum(b.qty),
              unit: cleanStr(b.unit || 'PRS', 16),
              rate: cleanNum(b.rate),
              amount: cleanNum(b.amount),
            };
          })
          .filter((b) => b.billNo.length > 0 || b.rowTotal > 0 || b.qty > 0);

        return {
          tableType,
          partyName: cleanStr(raw.partyName, 100),
          poNumber: cleanStr(raw.poNumber, 40),
          articleName: cleanStr(raw.articleName, 100),
          color: cleanStr(raw.color, 60),
          sizes,
          requiredQty,
          bills,
        };
      })
      .filter((t) => t.sizes.length > 0 || t.bills.length > 0);

    if (tables.length === 0) {
      return {
        status: 422,
        body: { error: 'No tables were detected in this PDF. Make sure the PDF contains tabular data with column headers and data rows.' },
      };
    }
    return { status: 200, body: { tables } };
  } catch (err: unknown) {
    const statusRaw = (err as { status?: number })?.status;
    const msg = err instanceof Error ? err.message : 'Failed to read matrix PDF.';
    console.error('parse-matrix-pdf error:', msg);
    if (statusRaw === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
      return { status: 429, body: { error: 'PDF reading quota temporarily reached. Wait a moment and try again.' } };
    }
    if (statusRaw === 403 || statusRaw === 401 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
      return { status: 403, body: { error: 'AI service key error. Check GEMINI_API_KEY in deployment secrets.' } };
    }
    return { status: 500, body: { error: msg } };
  }
}
