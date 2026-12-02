import type { AgentEvent, ChatInput } from '@storefront/contracts';
import type { Response } from 'express';
import { AppError } from '../../core/errors';
import type { IdParams, Req } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import * as actions from './actions/pending-action.service';
import type { UsageQuery } from './agent.schemas';
import * as agent from './agent.service';
import { LLMAbortedError } from './llm/llm.types';
import * as usage from './usage/agent-usage.service';

const log = moduleLogger('agent.http');

export const chat = async (req: Req<ChatInput>, res: Response) => {
  log.debug({ sessionId: req.body.sessionId, userId: req.user?.id ?? null }, 'HTTP POST /agent/chat: request received');
  res.json(await agent.chat(req.body, req.user ?? null));
};

/** Server-Sent Events over POST: `token`, `tool`, `action`, then `done` (or `error`). */
export const stream = async (req: Req<ChatInput>, res: Response) => {
  log.debug({ sessionId: req.body.sessionId, userId: req.user?.id ?? null }, 'HTTP POST /agent/chat/stream: opening the event stream');
  const abort = new AbortController();
  res.on('close', () => {
    if (!res.writableEnded) abort.abort();
  });
  res.status(200);
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders();
  const send = (event: string, data: unknown) => {
    if (!res.writableEnded) res.write(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);
  };
  try {
    const result = await agent.chat(req.body, req.user ?? null, {
      signal: abort.signal,
      onEvent: (e: AgentEvent) => send(e.type, e),
    });
    send('done', result);
    log.debug({ sessionId: req.body.sessionId, actions: result.actions.length }, 'HTTP POST /agent/chat/stream: sent done');
  } catch (err) {
    // A cancelled request means the client has gone; there is nobody to send an error to.
    if (!(err instanceof LLMAbortedError)) {
      if (!(err instanceof AppError)) log.error({ err }, 'Agent stream failed');
      send('error', {
        error: err instanceof AppError ? err.message : 'Something went wrong, please try again.',
        status: err instanceof AppError ? err.status : 500,
      });
    } else {
      log.debug({ sessionId: req.body.sessionId }, 'HTTP POST /agent/chat/stream: client disconnected, stream cancelled');
    }
  } finally {
    res.end();
  }
};

export const history = async (req: Req<unknown, { sessionId: string }>, res: Response) => {
  log.debug({ sessionId: req.query.sessionId }, 'HTTP GET /agent/history: request received');
  res.json({ messages: await agent.history(req.query.sessionId) });
};

export const confirm = async (req: Req<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ actionId: req.params.id, userId: req.user!.id }, 'HTTP POST /agent/actions/:id/confirm: request received');
  res.json({ action: await actions.confirm(req.params.id, req.user!) });
};

export const decline = async (req: Req<unknown, unknown, IdParams>, res: Response) => {
  log.debug({ actionId: req.params.id, userId: req.user!.id }, 'HTTP POST /agent/actions/:id/decline: request received');
  res.json({ action: await actions.decline(req.params.id, req.user!) });
};

export const usageSummary = async (req: Req<unknown, UsageQuery>, res: Response) => {
  log.debug({ days: req.query.days }, 'HTTP GET /admin/agent/usage: request received');
  res.json(await usage.summary(req.query.days));
};
