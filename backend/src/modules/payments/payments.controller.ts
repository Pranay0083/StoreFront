import type { Request, Response } from 'express';
import type { AuthedReq } from '../../core/http/types';
import { moduleLogger } from '../../core/logger';
import { paymentGateway } from './gateways/payment-gateway.factory';
import * as payments from './payments.service';
import type { VerifyPaymentInput, WebhookInput } from './payments.service';

const log = moduleLogger('payments.http');

export const publicConfig = (_req: Request, res: Response) => {
  log.debug('HTTP GET /payments/config: returning the public gateway config');
  res.json(paymentGateway().publicConfig());
};

export const create = async (req: AuthedReq<{ orderId: string }>, res: Response) => {
  log.debug({ userId: req.user.id, orderId: req.body.orderId }, 'HTTP POST /payments/create: request received');
  res.json(await payments.createPayment(req.body.orderId, req.user));
};

export const verify = async (req: AuthedReq<VerifyPaymentInput>, res: Response) => {
  log.debug({ userId: req.user.id, orderId: req.body.orderId }, 'HTTP POST /payments/verify: request received');
  res.json(await payments.verify(req.body, req.user));
};

export const demoConfirm = async (req: AuthedReq<{ orderId: string }>, res: Response) => {
  log.debug({ userId: req.user.id, orderId: req.body.orderId }, 'HTTP POST /payments/demo-confirm: request received');
  res.json(await payments.demoConfirm(req.body.orderId, req.user));
};

/** The signature is checked against the raw bytes the provider signed, not the parsed JSON. */
export const webhook = async (req: Request, res: Response) => {
  log.debug({ hasRawBody: !!req.rawBody }, 'HTTP POST /payments/webhook: request received');
  const result = await payments.handleWebhook({
    rawBody: req.rawBody,
    signature: req.header('x-razorpay-signature'),
    eventId: req.header('x-razorpay-event-id'),
    payload: (req.body ?? {}) as WebhookInput['payload'],
  });
  log.debug({ status: result.status }, 'HTTP POST /payments/webhook: responding 200');
  res.json(result);
};
