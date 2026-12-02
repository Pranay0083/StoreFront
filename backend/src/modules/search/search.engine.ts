import { config } from '../../core/config/env';
import { moduleLogger } from '../../core/logger';
import { meilisearchSearch } from './meilisearch.search';
import { mongoTextSearch } from './mongo-text.search';
import type { SearchProvider } from './search.provider';

const log = moduleLogger('search');

/** The search engine chosen by configuration: Meilisearch when MEILI_URL is set, otherwise Mongo text search. */
export function createSearchEngine(env = config(), options: { waitForTasks?: boolean } = {}): SearchProvider {
  const engine = env.MEILI_URL
    ? meilisearchSearch({ host: env.MEILI_URL, apiKey: env.MEILI_API_KEY, indexUid: env.MEILI_INDEX }, options.waitForTasks)
    : mongoTextSearch;
  log.debug({ engine: engine.name, requiresIndexing: engine.requiresIndexing }, 'Search: engine chosen');
  return engine;
}

let current: SearchProvider | undefined;

/** Stores the process's search engine once at startup, like config() and outbox(). */
export function setSearchEngine(engine: SearchProvider): void {
  current = engine;
}

export function searchEngine(): SearchProvider {
  if (!current) throw new Error('Search engine not set: call setSearchEngine() at startup');
  return current;
}
