import express from 'express';
import app from './app';
import { env } from './config/env';
import { connectDB } from './config/db';
import { validateAuthEnv } from './middleware/auth';

const port = env.port;

const startServer = async () => {
  try {
    validateAuthEnv();
    await connectDB();
    console.log('Connected to MongoDB');
    app.listen(port, () => {
      console.log(`Server is running ${port}`);
    });
  } catch (error) {
    console.error('Server startup failed:', error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  }
};

void startServer();
