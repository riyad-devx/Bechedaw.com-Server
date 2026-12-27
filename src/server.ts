import app from './app';
import { env } from './config/env';
import { connectDB } from './config/db';

const port = env.port;

const startServer = async () => {
  try {
    await connectDB();
    console.log('Connected to MongoDB');
    app.listen(port, () => {
      console.log(`Server is running ${port}`);
    });
  } catch (err) {
    console.error('MongoDB connection failed:', err);
    process.exitCode = 1;
  }
};

void startServer();
