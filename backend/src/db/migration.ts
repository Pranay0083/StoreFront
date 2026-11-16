import type { mongo } from 'mongoose';

/**
 * Migrations create every index a deployed database has; schemas declare the same set, which is
 * what tests build from (test/migrations.test.ts keeps the two identical). Migrations name
 * collections literally, not through models, so an applied migration keeps meaning what it meant.
 */
export interface Migration {
  /** Sortable, never-reused identifier, e.g. `001-ensure-indexes`. */
  id: string;
  description: string;
  up(db: mongo.Db): Promise<void>;
}
