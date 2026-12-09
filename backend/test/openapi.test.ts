import { describe, expect, it } from 'vitest';
import { API, useTestApp } from './helpers/app';

const t = useTestApp();

type Operation = {
  operationId: string;
  security?: unknown[];
  requestBody?: { content: Record<string, unknown> };
  parameters?: Array<{ name: string; in: string }>;
  'x-permissions'?: string[];
  responses: Record<string, { content?: Record<string, unknown> }>;
};

describe('OpenAPI', () => {
  it('describes operations with schemas, parameters and security', async () => {
    const res = await t.http().get(`${API}/openapi.json`).expect(200);
    const spec = res.body as { openapi: string; paths: Record<string, Record<string, Operation>>; components: Record<string, unknown> };
    expect(spec.openapi).toBe('3.1.0');

    const operations = Object.values(spec.paths).flatMap(p => Object.values(p));
    expect(new Set(operations.map(o => o.operationId)).size).toBe(operations.length);

    const createOrder = spec.paths['/orders'].post;
    expect(createOrder.requestBody!.content['application/json']).toBeTruthy();
    expect(createOrder.security).toEqual([{ bearerAuth: [] }, { cookieAuth: [] }]);

    const recs = spec.paths['/products/{id}/recommendations'].get;
    expect(recs.parameters).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ name: 'id', in: 'path' }),
        expect.objectContaining({ name: 'limit', in: 'query' }),
      ]),
    );
    expect(recs.security).toEqual([]);

    expect(spec.paths['/admin/promotions'].post['x-permissions']).toEqual(['promotions:write']);
    expect(spec.paths['/admin/imports'].post.requestBody!.content['multipart/form-data']).toBeTruthy();
    expect(spec.paths['/realtime/stream'].get.responses['2XX'].content!['text/event-stream']).toBeTruthy();
    expect(spec.paths['/pricing/quote'].post.security).toContainEqual({});
  });

  it('documents only operations the API actually serves', async () => {
    const spec = (await t.http().get(`${API}/openapi.json`).expect(200)).body as { paths: Record<string, Record<string, Operation>> };
    const operations = Object.entries(spec.paths).flatMap(([path, ops]) =>
      Object.entries(ops)
        // An unauthenticated stream would stay open; its presence is asserted above.
        .filter(([, op]) => !op.responses['2XX']?.content?.['text/event-stream'])
        .map(([method, op]) => ({ method, path: path.replace(/\{(\w+)\}/g, '64b7f0c2a1b2c3d4e5f60718'), op })),
    );
    expect(operations.length).toBeGreaterThan(50);
    for (const { method, path } of operations) {
      const res = await t.http()[method as 'get'](`${API}${path}`);
      expect(String(res.body?.error), `${method} ${path}`).not.toMatch(/^Route not found/);
    }
  });

  it('serves interactive docs with a CSP that allows only same-origin assets', async () => {
    await t.http().get(`${API}/docs`).expect(301).expect('location', `${API}/docs/`);
    const page = await t.http().get(`${API}/docs/`).expect(200);
    expect(page.text).toMatch(/swagger-ui/i);
    expect(page.headers['content-security-policy']).toMatch(/script-src 'self'/);
    const init = await t.http().get(`${API}/docs/swagger-ui-init.js`).expect(200);
    expect(init.text).toContain(`${API}/openapi.json`);
  });
});
