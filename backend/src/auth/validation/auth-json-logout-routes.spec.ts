import express from 'express';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import {
  createAuthJsonRoutesMiddleware,
  requiresStrictAuthJson,
} from './auth-json-routes.middleware.js';

const routes = [
  'prepare',
  'confirm',
  'execute',
  'status',
  'acknowledge',
  'preparation-status',
  'cancel-preparation',
];

describe('Dedicated logout strict JSON runtime', () => {
  function application() {
    const app = express();

    app.use(createAuthJsonRoutesMiddleware());

    app.use((req, res) => {
      res.status(200).json({
        reached: true,
        body: req.body,
      });
    });

    return app;
  }

  for (const route of routes) {
    const path = '/api/v1/auth/coordinated/logout/' + route;

    it(route + ': registers exact strict JSON route', () => {
      expect(requiresStrictAuthJson('POST', path)).toBe(true);
      expect(requiresStrictAuthJson('POST', path + '/')).toBe(true);
      expect(requiresStrictAuthJson('POST', path.toUpperCase())).toBe(true);
      expect(requiresStrictAuthJson('GET', path)).toBe(false);
      expect(requiresStrictAuthJson('POST', path + '-other')).toBe(false);
    });

    it(route + ': accepts valid JSON', async () => {
      const response = await request(application())
        .post(path)
        .send({ contextRevision: '1' });

      expect(response.status).toBe(200);
      expect(response.body).toEqual({
        reached: true,
        body: { contextRevision: '1' },
      });
    });

    it(route + ': rejects duplicate JSON fields', async () => {
      const response = await request(application())
        .post(path)
        .set('Content-Type', 'application/json')
        .send('{"contextRevision":"1","contextRevision":"2"}');

      expect(response.status).toBe(400);
      expect(response.body.reached).not.toBe(true);
    });

    it(route + ': rejects malformed JSON', async () => {
      const response = await request(application())
        .post(path)
        .set('Content-Type', 'application/json')
        .send('{"contextRevision":');

      expect(response.status).toBe(400);
      expect(response.body.reached).not.toBe(true);
    });

    it(route + ': rejects non-JSON content', async () => {
      const response = await request(application())
        .post(path)
        .set('Content-Type', 'text/plain')
        .send('contextRevision=1');

      expect([400, 415]).toContain(response.status);
      expect(response.body.reached).not.toBe(true);
    });
  }

  it('preserves the legacy logout route contract', () => {
    expect(requiresStrictAuthJson('POST', '/api/v1/auth/logout')).toBe(false);
  });
});
