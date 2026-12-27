import { MongoClient, type Db } from 'mongodb';
import { env } from './env';
import { ensureDatabaseSchema } from './schema';

let client: MongoClient | null = null;
let connectPromise: Promise<MongoClient> | null = null;

async function getClient(): Promise<MongoClient> {
  if (client) {
    return client;
  }
  if (!env.mongoUri) {
    throw new Error('MONGODB_URI is not set');
  }
  if (!connectPromise) {
    connectPromise = (async () => {
      const newClient = new MongoClient(env.mongoUri);
      await newClient.connect();
      client = newClient;
      return newClient;
    })().catch((error) => {
      connectPromise = null;
      throw error;
    });
  }
  return connectPromise;
}

export async function connectDB(): Promise<void> {
  const connected = await getClient();
  await ensureDatabaseSchema(connected.db('Bechedaw'));
}

export function getDB() {
  return client ? client.db('Bechedaw') : undefined;
}

// Returns the shared connection and database, connecting on first use.
export async function getDatabase(): Promise<Db> {
  return (await getClient()).db('Bechedaw');
}

export async function getMongoClient(): Promise<MongoClient> {
  return getClient();
}
