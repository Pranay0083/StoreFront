import '../../core/config/dotenv';
import mongoose from 'mongoose';
import { loadEnv, setConfig } from '../../core/config/env';
import { reindexAll } from './search-indexer';
import { createSearchEngine } from './search.engine';

/** `npm run search:reindex`: (re)creates the search index settings and indexes every product in batches. */
try {
  const env = loadEnv();
  setConfig(env);
  await mongoose.connect(env.MONGO_URL, { dbName: env.DB_NAME });
  const engine = createSearchEngine(env, { waitForTasks: true });
  const started = Date.now();
  const indexed = await reindexAll(500, engine);
  console.log(`[search] ${engine.name}: indexed ${indexed} products in ${Date.now() - started}ms`);
  await mongoose.disconnect();
} catch (err) {
  console.error('[search] Reindex failed\n', err instanceof Error ? err.message : err);
  process.exit(1);
}
