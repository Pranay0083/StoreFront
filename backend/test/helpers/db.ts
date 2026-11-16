import mongoose from 'mongoose';
import { afterAll, beforeAll } from 'vitest';

/** Connects to this test file's own database (see setup-env.ts) and drops it afterwards. */
export function useDatabase(): void {
  beforeAll(() => mongoose.connect(process.env.MONGO_URL!, { dbName: process.env.DB_NAME!, autoIndex: false }));
  afterAll(async () => {
    await mongoose.connection.dropDatabase();
    await mongoose.disconnect();
  });
}
