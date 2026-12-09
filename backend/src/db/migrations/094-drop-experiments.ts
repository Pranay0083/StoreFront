import type { Migration } from '../migration';

const COLLECTIONS = ['feature_flags', 'experiments', 'experiment_assignments', 'experiment_conversions'];

export const dropExperiments: Migration = {
  id: '094-drop-experiments',
  description: 'Drop the feature-flag and A/B-test collections; the experiments feature was removed',
  async up(db) {
    const existing = new Set((await db.listCollections({}, { nameOnly: true }).toArray()).map(c => c.name));
    for (const name of COLLECTIONS) if (existing.has(name)) await db.collection(name).drop();
  },
};
