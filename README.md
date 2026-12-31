# Bechedaw.com Server

This repository contains the Express REST API for the Bechedaw.com community marketplace. The Next.js Client is maintained separately at `D:\project\full-project\Bechedaw.com`.

## Stack and modules

- Node.js, Express, TypeScript, and MongoDB Native Driver.
- Better Auth JWT and session-cookie verification.
- User, category, listing, order, payment, review, seller application, seller review, and admin route modules.
- Gemini-backed Assistant endpoint at `POST /assistant`, with listing candidates loaded from approved MongoDB records. Rate-limited per client IP.

The logical collections are `users`, `categories`, `listings`, `orders`, `payments`, `reviews`, `sellerApplications`, and `notifications` (in-app notifications, the eighth collection).

## Setup

Copy `.env.example` to `.env` and configure the values. `MONGODB_URI` must point to a safe development database for local work. The Server must use the same Better Auth secret as the Client. Set `GEMINI_API_KEY` and `GEMINI_MODEL` on the Server to enable Assistant responses. For listing checkout and webhook verification, also set `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` on the Server; `STRIPE_CURRENCY` defaults to `bdt`. For non-local Client origins, set `CORS_ORIGIN` to a comma-separated list of allowed origins, e.g. `https://bechedaw-com-seven.vercel.app,https://bechedaw-com-riyad20.vercel.app`.

The Assistant (`POST /assistant`), notifications, and admin refund endpoints are rate-limited or protected as described in the code.

```powershell
npm install
npm run dev
```

The API listens on port 5000 by default. Build with `npm run build` and start compiled output with `npm start`.

Do not run this Server against production data for test workflows. The startup schema check can create collections, validators, and indexes.
