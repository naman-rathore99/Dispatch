import 'dotenv/config';
import express from 'express';
import type { Request, Response } from 'express';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PORT = Number(process.env.PORT || 3000);
const IS_PROD = process.env.NODE_ENV === 'production';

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

const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: { headers: { 'User-Agent': 'aistudio-build' } },
});

const GEMINI_MODELS = ['gemini-3.5-flash-lite', 'gemini-helium'] as const;

async function createGeminiInteraction(params: Record<string, unknown>): Promise<{ output_text?: string }> {
  let lastErr: unknown = new Error('No Gemini model available.');
  for (const model of GEMINI_MODELS) {
    try {
      const request = { ...params, model } as unknown as Parameters<typeof ai.interactions.create>[0];
      const result = await ai.interactions.create(request);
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
      description: 'Every distinct PO / size-matrix table found in the PDF, in reading order.',
      items: {
        type: 'object',
        properties: {
          partyName: {
            type: 'string',
            description: 'Company / buyer / party name for this table if printed (or the sheet heading company), else empty string.',
          },
          poNumber: {
            type: 'string',
            description: 'PO number or label printed beside this table (e.g. 67, Priority). Keep it separate per table; never reuse another table PO for a different company.',
          },
          articleName: {
            type: 'string',
            description: 'Article / design / style name before the color (e.g. Titanium PLM). Empty string if the table only names a color.',
          },
          color: {
            type: 'string',
            description: 'Color / variant for this table (e.g. Black, Night Watch, Brown).',
          },
          sizes: {
            type: 'array',
            description: 'Size header labels in exact left-to-right order (e.g. ["6","7","8","9","10"] or ["36","37",...]).',
            items: { type: 'string' },
          },
          requiredQty: {
            type: 'array',
            description: 'Required quantity row aligned 1:1 with sizes. Use 0 when blank.',
            items: { type: 'number' },
          },
          bills: {
            type: 'array',
            description: 'Every dispatch/bill row of this table. Each row is a separate entry.',
            items: {
              type: 'object',
              properties: {
                srNo: { type: 'number', description: 'Sr. No. printed on the row, or 0 if missing.' },
                billNo: { type: 'string', description: 'Bill No. / invoice number printed on the row.' },
                dispatchDate: {
                  type: 'string',
                  description: 'Dispatch date normalized to YYYY-MM-DD (e.g. 10-10-2026 -> 2026-10-10). Empty string if blank.',
                },
                qtyBySize: {
                  type: 'array',
                  description: 'Quantities aligned 1:1 with sizes for this bill row. Use 0 for blank cells.',
                  items: { type: 'number' },
                },
                notes: { type: 'string', description: 'Any note printed on this row, else empty string.' },
              },
              required: ['srNo', 'billNo', 'dispatchDate', 'qtyBySize', 'notes'],
            },
          },
        },
        required: ['partyName', 'poNumber', 'articleName', 'color', 'sizes', 'requiredQty', 'bills'],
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

const app = express();
app.use(express.json({ limit: '16mb' }));

app.post('/api/scan-dispatch', async (req: Request, res: Response) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: 'GEMINI_API_KEY is not configured. Check your Settings > Secrets panel.',
    });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  let mimeType = String(body.mimeType || '').toLowerCase().trim();
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
  let data = String(body.data || '').trim();

  // Strip optional data URL prefix safely
  const dataUrlMatch = data.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    if (!mimeType) mimeType = dataUrlMatch[1].toLowerCase().trim();
    if (mimeType === 'image/jpg') mimeType = 'image/jpeg';
    data = dataUrlMatch[2].trim();
  }

  if (!ALLOWED_MIME_TYPES.has(mimeType)) {
    res.status(400).json({
      error: 'Unsupported file type. Upload a JPG, PNG, WebP, HEIC image or PDF invoice.',
    });
    return;
  }

  if (!data || data.length > MAX_BASE64_LENGTH) {
    res.status(400).json({
      error: 'File is empty or exceeds the 10 MB scan limit.',
    });
    return;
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
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: DISPATCH_SCHEMA,
      },
    });

    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      res.status(502).json({
        error: 'Could not extract structured data from this document. Try a clearer photo.',
      });
      return;
    }

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const invoice = sanitizeInvoice(parsed);
    res.json({ invoice });
  } catch (err: unknown) {
    const statusRaw = (err as { status?: number })?.status;
    const msg = err instanceof Error ? err.message : 'Failed to scan invoice document.';
    console.error('scan-dispatch error:', msg);
    if (statusRaw === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
      res.status(429).json({
        error: 'Scan quota temporarily reached. Wait a moment or check your billing tier in Settings > Secrets.',
      });
      return;
    }
    if (statusRaw === 403 || statusRaw === 401 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
      res.status(403).json({
        error: 'API key error. Please check your key in Settings > Secrets.',
      });
      return;
    }
    res.status(500).json({ error: msg });
  }
});

app.post('/api/parse-matrix-pdf', async (req: Request, res: Response) => {
  if (!process.env.GEMINI_API_KEY) {
    res.status(503).json({
      error: 'PDF reading is not configured. Add GEMINI_API_KEY in your deployment environment secrets.',
    });
    return;
  }

  const body = (req.body || {}) as Record<string, unknown>;
  let mimeType = String(body.mimeType || 'application/pdf').toLowerCase().trim();
  let data = String(body.data || '').trim();
  const fileName = cleanStr(body.fileName, 120);

  const dataUrlMatch = data.match(/^data:([^;]+);base64,(.+)$/s);
  if (dataUrlMatch) {
    if (!mimeType) mimeType = dataUrlMatch[1].toLowerCase().trim();
    data = dataUrlMatch[2].trim();
  }

  if (mimeType !== 'application/pdf') {
    res.status(400).json({ error: 'Only PDF files are supported by this endpoint.' });
    return;
  }
  if (!data || data.length > MAX_BASE64_LENGTH) {
    res.status(400).json({ error: 'PDF is empty or exceeds the 10 MB upload limit.' });
    return;
  }

  try {
    const interaction = await createGeminiInteraction({
      store: false,
      system_instruction:
        'You are a precise reader of factory dispatch size-matrix sheets. Read the PDF into separate PO tables without merging distinct companies, POs, colors, or articles. Side-by-side tables share a horizontal band and must be extracted as separate tables. Stacked tables (one below another) are also separate tables. For each table, read the title line to split Article and Color, and read the PO number/label printed on the right side of that same table. Never borrow a PO number or company from another table. Read sizes left-to-right from the size row, the Required row immediately below it, and each bill row. Align every quantity array exactly to the sizes array. Normalize dates like "10-10-2026" or "10/10/26" to YYYY-MM-DD; use today only if a row has no date and leave empty string if uncertain. Skip empty placeholder rows that have no bill number and zero quantities. Ignore Balance / Actual Balance summary rows. Keep numbers exact.',
      input: [
        {
          type: 'document' as const,
          mime_type: 'application/pdf' as const,
          data,
        },
        {
          type: 'text' as const,
          text: `Read this dispatch size-matrix PDF${fileName ? ` (file: ${fileName})` : ''} and extract every separate PO table into JSON matching the schema. Use the file name as a party hint only when a company/party is not printed. Each distinct PO must be its own table entry.`,
        },
      ],
      generation_config: {
        thinking_level: 'low',
      },
      response_format: {
        type: 'text',
        mime_type: 'application/json',
        schema: MATRIX_PDF_SCHEMA,
      },
    });

    const jsonText = interaction.output_text?.trim();
    if (!jsonText) {
      res.status(502).json({
        error: 'Could not read any size-matrix tables from this PDF. Try a clearer PDF or upload Excel/CSV.',
      });
      return;
    }

    const parsed = JSON.parse(jsonText) as Record<string, unknown>;
    const rawTables = Array.isArray(parsed.tables) ? parsed.tables : [];
    const tables = rawTables
      .filter((t): t is Record<string, unknown> => Boolean(t && typeof t === 'object'))
      .slice(0, 100)
      .map((raw) => {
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
            };
          })
          .filter((b) => b.billNo.length > 0 || b.rowTotal > 0);

        return {
          partyName: cleanStr(raw.partyName, 100),
          poNumber: cleanStr(raw.poNumber, 40),
          articleName: cleanStr(raw.articleName, 100),
          color: cleanStr(raw.color, 60),
          sizes,
          requiredQty,
          bills,
        };
      })
      .filter((t) => t.sizes.length > 0 && Boolean(t.color || t.poNumber || t.bills.length > 0));

    if (tables.length === 0) {
      res.status(422).json({
        error: 'No PO size-matrix tables were detected in this PDF. Make sure each table has Size columns and dispatch rows.',
      });
      return;
    }

    res.json({ tables });
  } catch (err: unknown) {
    const statusRaw = (err as { status?: number })?.status;
    const msg = err instanceof Error ? err.message : 'Failed to read matrix PDF.';
    console.error('parse-matrix-pdf error:', msg);
    if (statusRaw === 429 || msg.includes('RESOURCE_EXHAUSTED')) {
      res.status(429).json({
        error: 'PDF reading quota temporarily reached. Wait a moment and try again.',
      });
      return;
    }
    if (statusRaw === 403 || statusRaw === 401 || msg.includes('API_KEY_INVALID') || msg.includes('PERMISSION_DENIED')) {
      res.status(403).json({ error: 'AI service key error. Check GEMINI_API_KEY in deployment secrets.' });
      return;
    }
    res.status(500).json({ error: msg });
  }
});

async function startServer() {
  if (!IS_PROD) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (_req, res) => {
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`FlowLedger server running on http://localhost:${PORT}`);
  });
}

export { app };

if (!process.env.VERCEL) {
  startServer().catch((err) => {
    console.error('Failed to start server:', err);
    process.exit(1);
  });
}
