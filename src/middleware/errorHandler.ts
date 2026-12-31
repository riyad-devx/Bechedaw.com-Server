import { NextFunction, Request, Response } from 'express';

/**
 * Centralized safe error responder.
 *
 * Logs the full error server-side (for debugging) but never leaks stack traces,
 * database internals, Stripe/Gemini error details, or secrets to the client.
 * Legitimate 4xx responses are produced by route handlers before reaching here;
 * this helper is reserved for genuine 500 failures.
 */
export function serverError(
  res: Response,
  err: unknown,
  defaultMessage = 'Internal Server Error'
): Response {
  const timestamp = new Date().toISOString();
  const message = err instanceof Error ? err.message : String(err);
  const stack = err instanceof Error ? err.stack : undefined;
  console.error(
    `[server-error] ${timestamp} message=${message}` +
      (stack ? `\n${stack}` : '')
  );
  return res.status(500).json({ success: false, message: defaultMessage });
}

export function errorHandler(err: any, _req: Request, _res: Response, _next: NextFunction) {
  return serverError(_res, err, 'Internal Server Error');
}
