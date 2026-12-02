import {
  ExperimentKeySchema,
  staffActor,
  type EvaluateQuery,
  type ExperimentInput,
  type ExperimentUpdate,
  type ExposureInput,
  type FlagInput,
  type FlagUpdate,
} from '@storefront/contracts';
import type { Response } from 'express';
import { z } from 'zod';
import { annotateAudit } from '../../core/http/audit-annotation';
import type { AuthedReq, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as experiments from './experiments.service';

const log = moduleLogger('experiments.http');

export const KeyParamsSchema = z.object({ key: ExperimentKeySchema });
type KeyParams = z.infer<typeof KeyParamsSchema>;

export const evaluate = async (req: Req<unknown, EvaluateQuery>, res: Response) => {
  log.debug({ userId: req.user?.id ?? null }, 'HTTP GET /experiments/evaluate: request received');
  res.set('Cache-Control', 'private, no-store');
  res.json(await experiments.evaluate(req.user, req.query.anonymousId));
};

export const exposure = async (req: Req<ExposureInput>, res: Response) => {
  log.debug({ experiment: req.body.experiment, userId: req.user?.id ?? null }, 'HTTP POST /experiments/exposures: request received');
  res.json({ recorded: await experiments.recordExposure(req.body.experiment, req.user, req.body.anonymousId) });
};

export const listFlags = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP GET /admin/flags: request received');
  res.json(await experiments.listFlags());
};

export const createFlag = async (req: AuthedReq<FlagInput>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.body.key }, 'HTTP POST /admin/flags: request received');
  const flag = await experiments.createFlag(req.body, staffActor(req.user.id));
  annotateAudit(res, { targets: [flag.key], changes: req.body });
  res.status(201).json(flag);
};

export const updateFlag = async (req: AuthedReq<FlagUpdate, unknown, KeyParams>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.params.key }, 'HTTP PUT /admin/flags/:key: request received');
  const flag = await experiments.updateFlag(req.params.key, req.body, staffActor(req.user.id));
  annotateAudit(res, { targets: [flag.key], changes: req.body });
  res.json(flag);
};

export const deleteFlag = async (req: AuthedReq<unknown, unknown, KeyParams>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.params.key }, 'HTTP DELETE /admin/flags/:key: request received');
  await experiments.deleteFlag(req.params.key);
  annotateAudit(res, { targets: [req.params.key], changes: { action: 'delete' } });
  res.json({ ok: true });
};

export const listExperiments = async (req: AuthedReq, res: Response) => {
  log.debug({ userId: req.user.id }, 'HTTP GET /admin/experiments: request received');
  res.json(await experiments.listExperiments());
};

export const getExperiment = async (req: AuthedReq<unknown, unknown, KeyParams>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.params.key }, 'HTTP GET /admin/experiments/:key: request received');
  res.json(await experiments.getExperiment(req.params.key));
};

export const createExperiment = async (req: AuthedReq<ExperimentInput>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.body.key }, 'HTTP POST /admin/experiments: request received');
  const experiment = await experiments.createExperiment(req.body, staffActor(req.user.id));
  annotateAudit(res, { targets: [experiment.key], changes: req.body });
  res.status(201).json(experiment);
};

export const updateExperiment = async (req: AuthedReq<ExperimentUpdate, unknown, KeyParams>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.params.key }, 'HTTP PUT /admin/experiments/:key: request received');
  const experiment = await experiments.updateExperiment(req.params.key, req.body, staffActor(req.user.id));
  annotateAudit(res, { targets: [experiment.key], changes: req.body });
  res.json(experiment);
};

export const deleteExperiment = async (req: AuthedReq<unknown, unknown, KeyParams>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.params.key }, 'HTTP DELETE /admin/experiments/:key: request received');
  await experiments.deleteExperiment(req.params.key);
  annotateAudit(res, { targets: [req.params.key], changes: { action: 'delete' } });
  res.json({ ok: true });
};

export const results = async (req: AuthedReq<unknown, unknown, KeyParams>, res: Response) => {
  log.debug({ userId: req.user.id, key: req.params.key }, 'HTTP GET /admin/experiments/:key/results: request received');
  res.json(await experiments.results(req.params.key));
};
