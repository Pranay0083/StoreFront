import {
  EvaluateQuerySchema,
  ExperimentInputSchema,
  ExperimentUpdateSchema,
  ExposureInputSchema,
  FlagInputSchema,
  FlagUpdateSchema,
} from '@storefront/contracts';
import { Router } from 'express';
import { handler } from '../../core/http/handler';
import { validate } from '../../core/http/validate';
import { optionalAuth, requirePermission } from '../auth/auth.guards';
import * as controller from './experiments.controller';
import { KeyParamsSchema } from './experiments.controller';

export function experimentsRoutes(): Router {
  const router = Router();
  router.get('/evaluate', optionalAuth, validate({ query: EvaluateQuerySchema }), handler(controller.evaluate));
  router.post('/exposures', optionalAuth, validate({ body: ExposureInputSchema }), handler(controller.exposure));
  return router;
}

export function adminFlagsRoutes(): Router {
  const router = Router();
  router.use(requirePermission('experiments:manage'));
  router.get('/', handler(controller.listFlags));
  router.post('/', validate({ body: FlagInputSchema }), handler(controller.createFlag));
  router.put('/:key', validate({ params: KeyParamsSchema, body: FlagUpdateSchema }), handler(controller.updateFlag));
  router.delete('/:key', validate({ params: KeyParamsSchema }), handler(controller.deleteFlag));
  return router;
}

export function adminExperimentsRoutes(): Router {
  const router = Router();
  router.use(requirePermission('experiments:manage'));
  router.get('/', handler(controller.listExperiments));
  router.post('/', validate({ body: ExperimentInputSchema }), handler(controller.createExperiment));
  router.get('/:key', validate({ params: KeyParamsSchema }), handler(controller.getExperiment));
  router.get('/:key/results', validate({ params: KeyParamsSchema }), handler(controller.results));
  router.put('/:key', validate({ params: KeyParamsSchema, body: ExperimentUpdateSchema }), handler(controller.updateExperiment));
  router.delete('/:key', validate({ params: KeyParamsSchema }), handler(controller.deleteExperiment));
  return router;
}
