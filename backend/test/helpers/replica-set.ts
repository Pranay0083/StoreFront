import { MongoMemoryReplSet } from 'mongodb-memory-server';

/** A throwaway single-node replica set: the API's transactions need one. */
export const startReplicaSet = () => MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
