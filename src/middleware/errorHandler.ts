import { NextFunction, Request, Response } from 'express';

export function errorHandler(err: any, _req: Request, _res: Response, _next: NextFunction) {
  console.error(err);
  _res.status(500).json({ success: false, message: 'Internal Server Error' });
}
