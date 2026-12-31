import type { NextFunction, Request, Response } from 'express'
import crypto from 'crypto'
import { ObjectId } from 'mongodb'
import { getDatabase } from '../config/db'
import { env } from '../config/env'

type AuthUser = {
  id: string
  role?: string | null
  sellerStatus?: string | null
  isBanned?: boolean
}

declare global {
  // eslint-disable-next-line @typescript-eslint/no-namespace
  namespace Express {
    interface Request {
      user?: AuthUser
    }
  }
}

// ---------------------------------------------------------------------------
// JWKS cache (with short TTL) to avoid a remote fetch on every authenticated
// request. Vercel/serverless instances do not share memory, so this is a
// per-instance cache. A production deployment should back this with Redis/KV
// via RATE_LIMIT_STORE_URL if cross-instance consistency is required.
// ---------------------------------------------------------------------------
type CachedJwk = { jwk: Record<string, unknown>; expiresAt: number }
const jwksCache = new Map<string, CachedJwk>()
const JWKS_TTL_MS = 5 * 60 * 1000 // 5 minutes

async function fetchJwks(): Promise<{ keys?: Array<Record<string, unknown>> } | null> {
  try {
    const jwksUrl = new URL('/api/auth/jwks', env.betterAuthUrl)
    const response = await fetch(jwksUrl, { signal: AbortSignal.timeout(5000) })
    if (!response.ok) return null
    return (await response.json()) as { keys?: Array<Record<string, unknown>> }
  } catch {
    return null
  }
}

function getCachedJwk(kid: string): Record<string, unknown> | null {
  const entry = jwksCache.get(kid)
  if (!entry || Date.now() > entry.expiresAt) {
    jwksCache.delete(kid)
    return null
  }
  return entry.jwk
}

function setCachedJwk(kid: string, jwk: Record<string, unknown>): void {
  jwksCache.set(kid, { jwk, expiresAt: Date.now() + JWKS_TTL_MS })
}

async function resolveJwk(kid: string): Promise<Record<string, unknown> | null> {
  const cached = getCachedJwk(kid)
  if (cached) return cached

  const jwks = await fetchJwks()
  const key = jwks?.keys?.find((k) => k.kid === kid)
  if (!key || key.kty !== 'OKP' || key.crv !== 'Ed25519') return null
  setCachedJwk(kid, key)
  return key
}

export async function verifyAuthToken(
  token: string
): Promise<AuthUser | null> {
  try {
    const parts = token.split('.')
    if (parts.length !== 3) return null

    const [headerPart, payloadPart, signaturePart] = parts
    const header = JSON.parse(Buffer.from(headerPart, 'base64url').toString()) as {
      alg?: unknown
      kid?: unknown
    }
    // Reject alg: none and any non-EdDSA token up front.
    if (header.alg !== 'EdDSA' || typeof header.kid !== 'string') return null

    const jwk = await resolveJwk(header.kid)
    if (!jwk) return null

    const publicKey = crypto.createPublicKey({ key: jwk, format: 'jwk' })
    const valid = crypto.verify(
      null,
      Buffer.from(`${headerPart}.${payloadPart}`),
      publicKey,
      Buffer.from(signaturePart, 'base64url'),
    )
    if (!valid) return null

    const payload = JSON.parse(Buffer.from(payloadPart, 'base64url').toString()) as {
      sub?: unknown
      role?: unknown
      sellerStatus?: unknown
      iss?: unknown
      aud?: unknown
      exp?: unknown
      nbf?: unknown
    }
    const audience = Array.isArray(payload.aud) ? payload.aud : [payload.aud]
    const now = Math.floor(Date.now() / 1000)
    const validIssuer = typeof payload.iss === 'string' &&
      new URL(payload.iss).origin === new URL(env.betterAuthUrl).origin
    if (
      typeof payload.sub !== 'string' ||
      typeof payload.exp !== 'number' || payload.exp <= now ||
      (typeof payload.nbf === 'number' && payload.nbf > now) ||
      !validIssuer ||
      !audience.includes('bechedaw-server')
    ) return null

    // Role and status are always loaded authoritatively from MongoDB; client
    // supplied token claims are never trusted for authorization decisions.
    if (!ObjectId.isValid(payload.sub)) return null
    const account = await (await getDatabase()).collection('users').findOne(
      { _id: new ObjectId(payload.sub) },
      { projection: { role: 1, sellerStatus: 1, isBanned: 1 } },
    )
    if (!account) return null

    return {
      id: String(account._id),
      role: typeof account.role === 'string' ? account.role : null,
      sellerStatus: typeof account.sellerStatus === 'string' ? account.sellerStatus : null,
      isBanned: account.isBanned === true,
    }
  } catch {
    return null
  }
}

/**
 * Validates auth-critical environment configuration at startup.
 * Throws a descriptive error if required values are missing so the process
 * fails fast instead of failing silently on every request.
 */
export function validateAuthEnv(): void {
  const missing: string[] = []
  if (!env.betterAuthUrl) missing.push('BETTER_AUTH_URL')
  try {
    new URL(env.betterAuthUrl)
  } catch {
    missing.push('BETTER_AUTH_URL (must be a valid URL)')
  }
  if (!process.env.BETTER_AUTH_SECRET) missing.push('BETTER_AUTH_SECRET')
  if (missing.length > 0) {
    throw new Error(`Missing auth configuration: ${missing.join(', ')}`)
  }
}

function parseCookies(cookieHeader: string | undefined): Record<string, string> {
  const cookies: Record<string, string> = {}
  if (!cookieHeader) return cookies

  for (const part of cookieHeader.split(';')) {
    const index = part.indexOf('=')
    if (index === -1) continue
    const name = part.slice(0, index).trim()
    const value = part.slice(index + 1).trim()
    if (name) cookies[name] = value
  }
  return cookies
}

function getSessionCookie(req: Request): string | null {
  const cookies = parseCookies(req.headers.cookie)
  const raw =
    cookies['__Secure-better-auth.session_token'] ??
    cookies['better-auth.session_token']
  if (!raw) return null
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

// Verifies the Better Auth session cookie (signed token) directly against
// the existing "session" and "users" MongoDB collections.
async function verifySessionCookie(cookieValue: string): Promise<AuthUser | null> {
  try {
    const [token, signature] = cookieValue.split('.')
    if (!token || !signature) return null

    const secret = process.env.BETTER_AUTH_SECRET
    if (!secret) return null

    const expected = crypto
      .createHmac('sha256', secret)
      .update(token)
      .digest('base64')
    const actualBuf = Buffer.from(signature)
    const expectedBuf = Buffer.from(expected)
    if (
      actualBuf.length !== expectedBuf.length ||
      !crypto.timingSafeEqual(actualBuf, expectedBuf)
    ) {
      return null
    }

    const db = await getDatabase()
    const session = await db.collection('session').findOne({ token })
    if (!session) return null

    const expiresAt =
      session.expiresAt instanceof Date
        ? session.expiresAt
        : new Date(session.expiresAt)
    if (Number.isNaN(expiresAt.getTime()) || expiresAt.getTime() <= Date.now()) {
      return null
    }

    const rawUserId = session.userId
    let userFilter: Record<string, unknown> | null = null
    if (rawUserId instanceof ObjectId) {
      userFilter = { _id: rawUserId }
    } else if (typeof rawUserId === 'string' && ObjectId.isValid(rawUserId)) {
      userFilter = { _id: new ObjectId(rawUserId) }
    }
    if (!userFilter) return null

    const user = await db.collection('users').findOne(userFilter)
    if (!user) return null

    return {
      id: String(user._id),
      role: typeof user.role === 'string' ? user.role : null,
      sellerStatus:
        typeof user.sellerStatus === 'string' ? user.sellerStatus : null,
      isBanned: user.isBanned === true,
    }
  } catch {
    return null
  }
}

async function resolveRequestUser(req: Request): Promise<AuthUser | null> {
  const authHeader = req.headers.authorization
  if (authHeader && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice('Bearer '.length).trim()
    const jwtUser = await verifyAuthToken(token)
    if (jwtUser) return jwtUser
  }

  const sessionCookie = getSessionCookie(req)
  if (sessionCookie) {
    return verifySessionCookie(sessionCookie)
  }

  return null
}

export default function authMiddleware(
  req: Request,
  res: Response,
  next: NextFunction
) {
  void resolveRequestUser(req)
    .then((user) => {
      if (!user) {
        return res
          .status(401)
          .json({ success: false, message: 'Unauthorized' })
      }
      if (user.isBanned) {
        return res.status(403).json({ success: false, message: 'This account is not allowed to access the platform' })
      }
      req.user = user
      next()
    })
    .catch(() => {
      res.status(401).json({ success: false, message: 'Unauthorized' })
    })
}

// Populates req.user when a valid session exists but never blocks the request.
export function optionalAuthMiddleware(
  req: Request,
  _res: Response,
  next: NextFunction
) {
  void resolveRequestUser(req)
    .then((user) => {
      if (user && !user.isBanned) req.user = user
      next()
    })
    .catch(() => {
      next()
    })
}

// Requires an authenticated user whose role is "seller" and whose
// seller application has been approved. Run after authMiddleware or
// optionalAuthMiddleware has populated req.user.
export function requireApprovedSeller(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!req.user?.id) {
    return res
      .status(401)
      .json({ success: false, message: 'Authentication required' })
  }
  if (req.user.isBanned) {
    return res
      .status(403)
      .json({ success: false, message: 'This account is not allowed to access the platform' })
  }
  if (req.user.role !== 'seller' || req.user.sellerStatus !== 'approved') {
    return res
      .status(403)
      .json({ success: false, message: 'An approved seller account is required' })
  }
  next()
}

// Requires an authenticated user whose role is "admin". Run after
// authMiddleware has populated req.user.
export function requireAdmin(
  req: Request,
  res: Response,
  next: NextFunction
) {
  if (!req.user?.id) {
    return res
      .status(401)
      .json({ success: false, message: 'Authentication required' })
  }
  if (req.user.isBanned) {
    return res
      .status(403)
      .json({ success: false, message: 'This account is not allowed to access the platform' })
  }
  if (req.user.role !== 'admin') {
    return res.status(403).json({ success: false, message: 'Admin access required' })
  }
  next()
}
