import express from 'express';
import cors from 'cors';
import { logger } from './middleware/logger';
import { errorHandler } from './middleware/errorHandler';
import apiRoutes from './routes';

const app = express();

const corsOrigins = process.env.CORS_ORIGIN
  ? process.env.CORS_ORIGIN.split(',')
      .map((origin) => origin.trim())
      .filter(Boolean)
  : [/^http:\/\/localhost:\d+$/, /^http:\/\/127\.0\.0\.1:\d+$/];

app.use(
  cors({
    origin: corsOrigins,
    credentials: true,
  })
);

// Stripe webhook signature verification requires the exact raw request body.
app.use('/payment/webhook', express.raw({ type: 'application/json' }));

app.use(express.json());
app.use(logger);

// API routes without the /api prefix
app.use('', apiRoutes);

app.get('/', (_req, res) => {
  res.json({ status: 'server is running' });
});

app.use(errorHandler);

export default app;
