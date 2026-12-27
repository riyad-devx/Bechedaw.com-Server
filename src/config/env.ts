import dotenv from 'dotenv';

dotenv.config();

export const env = {
  port: Number(process.env.PORT ?? 5000),
  mongoUri: process.env.MONGODB_URI ?? '',
  betterAuthUrl: process.env.BETTER_AUTH_URL ?? 'http://localhost:3000',
  geminiApiKey: process.env.GEMINI_API_KEY ?? '',
  geminiModel: process.env.GEMINI_MODEL ?? '',
  nodeEnv: process.env.NODE_ENV ?? 'development',
};
