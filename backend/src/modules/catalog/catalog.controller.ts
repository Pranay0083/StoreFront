import { staffActor, type ProductInput, type ProductListQuery } from '@storefront/contracts';
import type { Request, Response } from 'express';
import { NotFoundError } from '../../core/errors';
import type { AuthedReq, IdParams, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { searchEngine } from '../search/search.engine';
import * as cachedCatalog from './cached-catalog';

const log = moduleLogger('catalog.http');

export const suggest = async (req: Req<unknown, { q: string; limit: number }>, res: Response) => {
  log.debug({ q: req.query.q, limit: req.query.limit }, 'HTTP GET /products/suggest: request received');
  res.json({ suggestions: await searchEngine().suggest(req.query.q, req.query.limit) });
};

export const list = async (req: Req<unknown, ProductListQuery>, res: Response) => {
  log.debug({ query: req.query }, 'HTTP GET /products: request received');
  res.json(await cachedCatalog.list(req.query));
};

export const categories = async (_req: Request, res: Response) => {
  log.debug('HTTP GET /products/categories: request received');
  res.json(await cachedCatalog.categories());
};

export const getBySlug = async (req: Req<unknown, unknown, { slug: string }>, res: Response) => {
  log.debug({ slug: req.params.slug }, 'HTTP GET /products/:slug: request received');
  const product = await cachedCatalog.findBySlug(req.params.slug);
  if (!product) throw new NotFoundError('Product not found');
  res.json(product);
};

export const create = async (req: AuthedReq<ProductInput>, res: Response) => {
  log.debug({ userId: req.user.id, title: req.body.title }, 'HTTP POST /products: request received');
  res.status(201).json(await cachedCatalog.create(req.body, staffActor(req.user.id)));
};

export const update = async (req: AuthedReq<Partial<ProductInput>, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, productId: req.params.id, fields: Object.keys(req.body) }, 'HTTP PUT /products/:id: request received');
  res.json(await cachedCatalog.update(req.params.id, req.body, staffActor(req.user.id)));
};

export const remove = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ userId: req.user.id, productId: req.params.id }, 'HTTP DELETE /products/:id: request received');
  await cachedCatalog.remove(req.params.id, staffActor(req.user.id));
  res.json({ ok: true });
};
