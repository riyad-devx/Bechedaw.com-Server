/**
 * Thin, server-only Stripe REST client using native fetch.
 *
 * The server intentionally does not depend on the `stripe` npm package, so
 * Stripe calls are made directly against https://api.stripe.com with Basic
 * auth (STRIPE_SECRET_KEY as username, empty password). All helpers here are
 * read-only or idempotent write operations and never log the secret key.
 */

export function getStripeSecretKey(): string | null {
  const value = process.env.STRIPE_SECRET_KEY;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function getStripeWebhookSecret(): string | null {
  const value = process.env.STRIPE_WEBHOOK_SECRET;
  return typeof value === 'string' && value.trim() ? value.trim() : null;
}

export function getStripeCurrency(): string {
  return (process.env.STRIPE_CURRENCY || 'bdt').toLowerCase();
}

export function stripeAuthHeader(secretKey: string): string {
  return `Basic ${Buffer.from(`${secretKey}:`).toString('base64')}`;
}

export const STRIPE_API_BASE = 'https://api.stripe.com/v1';
export const STRIPE_VERSION = '2026-12-16';

async function stripeFetch(
  path: string,
  { method = 'GET', body, idempotencyKey }: { method?: string; body?: URLSearchParams; idempotencyKey?: string } = {}
): Promise<Response> {
  const secretKey = getStripeSecretKey();
  if (!secretKey) {
    throw new Error('Stripe is not configured on the server');
  }
  const headers: Record<string, string> = {
    Authorization: stripeAuthHeader(secretKey),
    'Stripe-Version': STRIPE_VERSION,
  };
  if (body) {
    headers['Content-Type'] = 'application/x-www-form-urlencoded';
  }
  if (idempotencyKey) {
    headers['Idempotency-Key'] = idempotencyKey;
  }
  return fetch(`${STRIPE_API_BASE}${path}`, { method, headers, body });
}

/**
 * Retrieve a Checkout Session from Stripe to obtain its payment_intent.
 * Returns null when the session cannot be retrieved or has no payment intent.
 */
export async function getCheckoutSessionPaymentIntent(
  sessionId: string
): Promise<string | null> {
  try {
    const response = await stripeFetch(`/checkout/sessions/${encodeURIComponent(sessionId)}`);
    if (!response.ok) return null;
    const session = (await response.json()) as { payment_intent?: string | null };
    return typeof session.payment_intent === 'string' ? session.payment_intent : null;
  } catch {
    return null;
  }
}

/**
 * Create a Stripe Refund against a PaymentIntent.
 *
 * - amount is intentionally NOT accepted from the caller: the refund is for the
 *   full captured amount, determined by Stripe from the PaymentIntent.
 * - reason is fixed to 'requested_by_customer' (admin-initiated refund).
 * - idempotencyKey makes the call safe to retry.
 *
 * Returns the Stripe Refund object on success, or null on failure.
 */
export async function createRefund(
  paymentIntent: string,
  idempotencyKey: string
): Promise<{ id: string; amount: number; status: string; paymentIntent: string } | null> {
  try {
    const body = new URLSearchParams();
    body.set('payment_intent', paymentIntent);
    body.set('reason', 'requested_by_customer');

    const response = await stripeFetch('/refunds', {
      method: 'POST',
      body,
      idempotencyKey,
    });

    if (!response.ok) {
      console.error(
        `[stripe-refund] Stripe refund failed for paymentIntent ${paymentIntent}: HTTP ${response.status}`
      );
      return null;
    }

    const refund = (await response.json()) as {
      id?: string;
      amount?: number;
      status?: string;
      payment_intent?: string;
    };
    if (!refund.id || !refund.payment_intent) return null;

    return {
      id: refund.id,
      amount: typeof refund.amount === 'number' ? refund.amount : 0,
      status: typeof refund.status === 'string' ? refund.status : 'unknown',
      paymentIntent: refund.payment_intent,
    };
  } catch (error) {
    console.error(
      `[stripe-refund] Stripe refund error for paymentIntent ${paymentIntent}:`,
      error instanceof Error ? error.message : String(error)
    );
    return null;
  }
}
