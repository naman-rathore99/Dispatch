import type { IncomingMessage, ServerResponse } from 'node:http';
import { handleParseMatrixPdf, readJsonBody } from './_core.js';

export const config = { maxDuration: 60 };

export default async function handler(req: IncomingMessage, res: ServerResponse) {
  try {
    if (req.method !== 'POST') {
      res.statusCode = 405;
      res.setHeader('Content-Type', 'application/json');
      res.end(JSON.stringify({ error: 'Method not allowed. Use POST.' }));
      return;
    }
    const body = await readJsonBody(req);
    const result = await handleParseMatrixPdf(body);
    res.statusCode = result.status;
    res.setHeader('Content-Type', 'application/json');
    res.end(JSON.stringify(result.body));
  } catch (err) {
    res.statusCode = 500;
    res.setHeader('Content-Type', 'application/json');
    res.end(
      JSON.stringify({ error: err instanceof Error ? err.message : 'Unexpected server error.' }),
    );
  }
}
