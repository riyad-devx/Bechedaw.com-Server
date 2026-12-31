import { Router } from 'express';
import { getDatabase } from '../config/db';
import { env } from '../config/env';
import { checkRateLimit } from '../middleware/rateLimit';

const router = Router();

// Assistant rate limits (public endpoint). Keyed by client IP so a single
// client cannot exhaust the Gemini quota. Values are per fixed window.
const ASSISTANT_RATE_LIMIT = { limit: 30, windowMs: 60 * 60 * 1000 }; // 30 requests per hour per IP

type ChatMessage = { role: 'user' | 'assistant'; content: string };

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const STOPWORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'what', 'where', 'when', 'how', 'can', 'you',
  'show', 'find', 'looking', 'want', 'need', 'give', 'tell', 'about', 'have', 'has',
  'under', 'below', 'less', 'than', 'over', 'above', 'max', 'min', 'price', 'budget',
  'taka', 'bdt', 'any', 'some', 'please', 'help', 'available', 'item', 'items',
  'product', 'products', 'listing', 'listings', 'good', 'best', 'cheap', 'suggest',
  'recommend', 'buy', 'sell', 'bechedaw',
]);

function extractMaxBudget(text: string): number | null {
  const match = text.match(/(?:under|below|max|maximum|upto|up to|less than|within|budget)\s*(?:৳|tk|bdt)?\s*([\d,]+)\s*(k)?/i);
  if (!match) return null;
  const raw = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(raw) || raw <= 0) return null;
  return match[2] ? raw * 1000 : raw;
}

function extractMinBudget(text: string): number | null {
  const match = text.match(/(?:over|above|min|minimum|more than|at least)\s*(?:৳|tk|bdt)?\s*([\d,]+)\s*(k)?/i);
  if (!match) return null;
  const raw = Number(match[1].replace(/,/g, ''));
  if (!Number.isFinite(raw) || raw < 0) return null;
  return match[2] ? raw * 1000 : raw;
}

function extractCondition(text: string): string | null {
  const lower = text.toLowerCase();
  if (lower.includes('like-new') || lower.includes('like new')) return 'like-new';
  if (lower.includes('refurbished')) return 'refurbished';
  if (/\bused\b/.test(lower)) return 'used';
  if (/\bnew\b/.test(lower)) return 'new';
  return null;
}

// Fallback Gemini model used when the configured model is temporarily
// unavailable (e.g. HTTP 503 high demand). Same provider, no extra config.
const GEMINI_FALLBACK_MODELS = ['gemini-3.5-flash-lite'];

type AssistantListing = {
  id: string;
  title: string;
  description: string;
  price: number;
  condition: string;
  location: string;
  category: string;
};

async function generateGeminiReply(
  systemPrompt: string,
  chat: ChatMessage[],
  configuredModel: string,
  apiKey: string,
): Promise<string | null> {
  const models = [
    configuredModel,
    ...GEMINI_FALLBACK_MODELS.filter((model) => model !== configuredModel),
  ];

  for (const model of models) {
    try {
      const response = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'x-goog-api-key': apiKey,
          },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: systemPrompt }] },
            contents: chat.map((message) => ({
              role: message.role === 'assistant' ? 'model' : 'user',
              parts: [{ text: message.content }],
            })),
            generationConfig: { temperature: 0.2, maxOutputTokens: 350 },
          }),
          signal: AbortSignal.timeout(8_000),
        },
      );

      if (response.ok) {
        const result = (await response.json()) as {
          candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
        };
        const reply = result.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (reply) return reply;
      }
      // Any failure (unavailable model, 5xx, 429, network error) falls through
      // to the next model in the list.
    } catch {
      // Network error or timeout: try the next model.
    }
  }

  return null;
}

// Deterministic, database-grounded reply used only if Gemini is unreachable,
// so the assistant still answers honestly instead of returning an error.
function buildFallbackReply(
  listings: AssistantListing[],
  categoryNames: string[],
): string {
  if (listings.length > 0) {
    const lines = listings
      .slice(0, 3)
      .map(
        (listing) =>
          `• ${listing.title} — ৳${listing.price.toLocaleString('en-US')} (${listing.location})`,
      )
      .join('\n');
    return `Here are some approved listings that match your request:\n${lines}`;
  }

  const suggestions = categoryNames.slice(0, 3).join(', ');
  return suggestions
    ? `I couldn't find a matching approved listing. Try browsing categories like ${suggestions}.`
    : "I couldn't find a matching approved listing. Try browsing our categories or a different price range.";
}

router.post('/', async (req, res) => {
  // Rate limit by client IP (public endpoint). Distributed via MongoDB.
  const clientIp =
    (typeof req.headers['x-forwarded-for'] === 'string'
      ? req.headers['x-forwarded-for'].split(',')[0]?.trim()
      : null) || req.socket?.remoteAddress || 'unknown';
  const rateLimit = await checkRateLimit(`assistant:${clientIp}`, ASSISTANT_RATE_LIMIT);
  if (!rateLimit.allowed) {
    const retryAfter = Math.max(Math.ceil((rateLimit.reset - Date.now()) / 1000), 1);
    res.set('Retry-After', String(retryAfter));
    return res.status(429).json({
      success: false,
      message: 'Assistant rate limit exceeded. Please try again later.',
    });
  }

  const messages = (req.body as { messages?: unknown } | undefined)?.messages;
  if (
    !Array.isArray(messages) ||
    messages.length < 1 ||
    messages.length > 8 ||
    messages.some(
      (message) =>
        !message ||
        typeof message !== 'object' ||
        !['user', 'assistant'].includes((message as ChatMessage).role) ||
        typeof (message as ChatMessage).content !== 'string' ||
        (message as ChatMessage).content.length > 500,
    ) ||
    messages[messages.length - 1]?.role !== 'user'
  ) {
    return res.status(400).json({ success: false, message: 'Send a short chat message to continue.' });
  }

  if (!env.geminiApiKey || !env.geminiModel) {
    return res.status(503).json({ success: false, message: 'The Bechedaw Assistant is not configured yet.' });
  }

  try {
    const chat = messages as ChatMessage[];
    const latestMessage = chat[chat.length - 1].content.trim();
    const lowerMessage = latestMessage.toLowerCase();
    const terms = lowerMessage
      .match(/[\p{L}\p{N}]{3,}/gu)
      ?.filter((term) => !STOPWORDS.has(term) && !/^\d+$/.test(term))
      .slice(0, 6) ?? [];

    const db = await getDatabase();
    const activeCategories = await db
      .collection('categories')
      .find({ isActive: { $ne: false } })
      .sort({ name: 1 })
      .toArray();

    const categoryNameById = new Map<string, string>();
    const matchedCategoryIds = [];
    for (const cat of activeCategories) {
      const idStr = String(cat._id);
      const name = String(cat.name ?? '').trim();
      if (name) {
        categoryNameById.set(idStr, name);
        const catLower = name.toLowerCase();
        if (lowerMessage.includes(catLower) || terms.some((t) => catLower.includes(t))) {
          matchedCategoryIds.push(cat._id);
        }
      }
    }

    const maxPrice = extractMaxBudget(latestMessage);
    const minPrice = extractMinBudget(latestMessage);
    const condition = extractCondition(latestMessage);

    const hasProductIntent =
      terms.length > 0 ||
      matchedCategoryIds.length > 0 ||
      maxPrice !== null ||
      minPrice !== null ||
      condition !== null;

    // Both 'approved' and 'active' are publicly purchasable statuses, matching
    // the public listing browse endpoint.
    const listingFilter: Record<string, unknown> = {
      status: { $in: ['approved', 'active'] },
    };
    if (condition) listingFilter.condition = condition;
    if (maxPrice !== null || minPrice !== null) {
      const priceQuery: Record<string, number> = {};
      if (minPrice !== null) priceQuery.$gte = minPrice;
      if (maxPrice !== null) priceQuery.$lte = maxPrice;
      if (priceQuery.$gte === undefined || priceQuery.$lte === undefined || priceQuery.$gte <= priceQuery.$lte) {
        listingFilter.price = priceQuery;
      }
    }

    const searchClauses: Array<Record<string, unknown>> = [];
    if (matchedCategoryIds.length > 0) {
      searchClauses.push({ categoryId: { $in: matchedCategoryIds } });
    }
    for (const term of terms) {
      const safeTerm = new RegExp(escapeRegex(term), 'i');
      searchClauses.push(
        { title: { $regex: safeTerm } },
        { description: { $regex: safeTerm } },
        { location: { $regex: safeTerm } },
      );
    }
    if (searchClauses.length > 0) {
      listingFilter.$or = searchClauses;
    }

    const rawListings = hasProductIntent
      ? await db
          .collection('listings')
          .find(listingFilter)
          .sort({ isFeatured: -1, createdAt: -1 })
          .limit(6)
          .toArray()
      : [];

    // If strict filter returned nothing, keep listings empty so the assistant
    // answers honestly instead of pretending matching items exist.
    const listings: AssistantListing[] = rawListings.map((listing) => ({
      id: String(listing._id),
      title: String(listing.title ?? ''),
      description: String(listing.description ?? '').slice(0, 300),
      price: Number(listing.price ?? 0),
      condition: String(listing.condition ?? ''),
      location: String(listing.location ?? ''),
      category: categoryNameById.get(String(listing.categoryId ?? '')) ?? '',
    }));

    const categoryNames = Array.from(categoryNameById.values());
    const systemPrompt = [
      'You are Bechedaw Assistant, a helpful, concise AI shopping assistant for Bechedaw.com, a community marketplace for pre-owned goods in Bangladesh.',
      'Answer platform questions accurately based on how Bechedaw.com works:',
      '- Buying: Browse approved listings, filter by category/condition/location/price, open a listing, add to wishlist or click Buy Now to pay via Stripe Checkout.',
      '- Selling: Register with the Seller role (or apply via Become a Seller in the User Dashboard). Sellers remain pending until an Admin approves them. Approved sellers create listings, which Admins review before going live.',
      '- Payments & Orders: Checkout uses Stripe Checkout; orders are confirmed only after server-side payment verification. Sellers mark paid confirmed orders as shipped; buyers mark shipped orders as delivered.',
      '- Reviews: Buyers can review delivered orders once (1–5 stars and a comment).',
      'Product facts must come strictly from the supplied approved listing records below.',
      'Never invent a product, price, seller, category, availability, or listing detail.',
      'Never expose private user data or claim a payment/order action was completed.',
      'If no supplied listing matches the user request, honestly say no matching approved listing was found and suggest browsing available categories.',
      'Keep answers brief and helpful. Exact listing cards are displayed separately below your message.',
      `Active categories: ${JSON.stringify(categoryNames)}`,
      `Approved listing records: ${JSON.stringify(listings)}`,
    ].join('\n');

    const reply =
      (await generateGeminiReply(
        systemPrompt,
        chat,
        env.geminiModel,
        env.geminiApiKey,
      )) ?? buildFallbackReply(listings, categoryNames);

    return res.json({ success: true, data: { reply, listings } });
  } catch {
    return res.status(502).json({ success: false, message: 'The assistant could not reply right now.' });
  }
});

export default router;
