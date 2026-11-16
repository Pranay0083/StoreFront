import { staffActor, type ProductInput, type ProductListQuery } from '@storefront/contracts';
import type { Request, Response } from 'express';
import { NotFoundError } from '../../core/errors';
import type { AuthedReq, IdParams, Req } from '../../core/http/types';
import type { Catalog } from './caching-catalog';
import type { ProductSearch } from './product-search';

export class CatalogController {
  constructor(
    private readonly catalog: Catalog,
    private readonly search: ProductSearch,
  ) {}

  suggest = async (req: Req<unknown, { q: string; limit: number }>, res: Response) => {
    res.json({ suggestions: await this.search.suggest(req.query.q, req.query.limit) });
  };

  list = async (req: Req<unknown, ProductListQuery>, res: Response) => {
    res.json(await this.catalog.list(req.query));
  };

  categories = async (_req: Request, res: Response) => {
    res.json(await this.catalog.categories());
  };

  getBySlug = async (req: Req<unknown, unknown, { slug: string }>, res: Response) => {
    const product = await this.catalog.findBySlug(req.params.slug);
    if (!product) throw new NotFoundError('Product not found');
    res.json(product);
  };

  create = async (req: AuthedReq<ProductInput>, res: Response) => {
    res.status(201).json(await this.catalog.create(req.body, staffActor(req.user.id)));
  };

  update = async (req: AuthedReq<Partial<ProductInput>, unknown, IdParams>, res: Response) => {
    res.json(await this.catalog.update(req.params.id, req.body, staffActor(req.user.id)));
  };

  remove = async (req: AuthedReq<unknown, unknown, IdParams>, res: Response) => {
    await this.catalog.delete(req.params.id, staffActor(req.user.id));
    res.json({ ok: true });
  };
}
