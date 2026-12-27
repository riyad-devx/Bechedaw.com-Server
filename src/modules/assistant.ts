import { Router } from 'express';
import { getDatabase } from '../config/db';
import { env } from '../config/env';

const router = Router();

type ChatMessage = { role: 'user' | 'assistant'; content: string };

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

router.post('/', async (req, res) => {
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
    const terms = latestMessage
      .toLowerCase()
      .match(/[\p{L}\p{N}]{3,}/gu)
      ?.filter((term) => !['the', 'and', 'for', 'with', 'from', 'what', 'where', 'show', 'find', 'looking'].includes(term))
      .slice(0, 6) ?? [];
    const db = await getDatabase();
    const listingFilter = terms.length
      ? {
          status: 'approved',
          $or: terms.flatMap((term) => {
            const safeTerm = new RegExp(escapeRegex(term), 'i');
            return [
              { title: { $regex: safeTerm } },
              { description: { $regex: safeTerm } },
              { location: { $regex: safeTerm } },
            ];
          }),
        }
      : { status: 'approved' };
    const rawListings = await db
      .collection('listings')
      .find(listingFilter)
      .sort({ isFeatured: -1, createdAt: -1 })
      .limit(6)
      .toArray();
    const listings = rawListings.map((listing) => ({
      id: String(listing._id),
      title: String(listing.title ?? ''),
      description: String(listing.description ?? '').slice(0, 300),
      price: Number(listing.price ?? 0),
      condition: String(listing.condition ?? ''),
      location: String(listing.location ?? ''),
    }));

    const systemPrompt = [
      'You are Bechedaw Assistant, a concise helper for a community marketplace for pre-owned goods.',
      'Answer platform questions about browsing, buying, selling, payments, and reviews.',
      'Product facts must come only from the supplied approved listing records.',
      'Never invent a product, price, seller, availability, or listing detail.',
      'If no supplied listing is a match, say that no matching approved listing was found.',
      'Do not claim a payment or order action was completed.',
      'Keep the answer brief. The application displays exact recommendations separately from these records.',
      `Approved listing records: ${JSON.stringify(listings)}`,
    ].join('\n');

    const response = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(env.geminiModel)}:generateContent?key=${encodeURIComponent(env.geminiApiKey)}`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'x-goog-api-key': env.geminiApiKey,
        },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: systemPrompt }] },
          contents: chat.map((message) => ({
            role: message.role === 'assistant' ? 'model' : 'user',
            parts: [{ text: message.content }],
          })),
          generationConfig: { temperature: 0.2, maxOutputTokens: 350 },
        }),
        signal: AbortSignal.timeout(15_000),
      },
    );
    if (!response.ok) {
      return res.status(502).json({ success: false, message: 'The assistant could not reply right now.' });
    }

    const result = (await response.json()) as {
      candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    };
    const reply = result.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
    if (!reply) {
      return res.status(502).json({ success: false, message: 'The assistant returned an empty response.' });
    }
    return res.json({ success: true, data: { reply, listings } });
  } catch {
    return res.status(502).json({ success: false, message: 'The assistant could not reply right now.' });
  }
});

export default router;
