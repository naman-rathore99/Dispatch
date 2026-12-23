import type { Request, Response } from 'express';
import { app } from '../server';

export const config = { maxDuration: 60 };

export default function handler(req: Request, res: Response) {
  return app(req, res);
}
