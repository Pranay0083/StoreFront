import mongoose from 'mongoose';
import { beforeEach, describe, expect, it } from 'vitest';
import { useDatabase } from '../../../test/helpers/db';
import { gatewayPaymentFields } from './092-gateway-payment-fields';

const db = () => mongoose.connection.db!;

describe('092-gateway-payment-fields', () => {
  useDatabase();
  beforeEach(() => db().dropDatabase());

  it('renames the stored payment references and their indexes', async () => {
    const orders = db().collection('orders');
    await orders.createIndex({ 'payment.razorpayOrderId': 1 });
    await orders.createIndex({ 'payment.razorpayPaymentId': 1 }, { sparse: true });
    await orders.insertMany([
      { orderNumber: 'A', payment: { provider: 'razorpay', razorpayOrderId: 'order_1', razorpayPaymentId: 'pay_1', status: 'captured' } },
      { orderNumber: 'B', payment: { provider: 'demo', status: 'pending' } },
    ]);

    await gatewayPaymentFields.up(db());
    await gatewayPaymentFields.up(db());

    const rows = await orders.find({}, { sort: { orderNumber: 1 } }).toArray();
    expect(rows.map(r => r.payment)).toEqual([
      { provider: 'razorpay', gatewayOrderId: 'order_1', gatewayPaymentId: 'pay_1', status: 'captured' },
      { provider: 'demo', status: 'pending' },
    ]);
    const indexes = (await orders.indexes()).map(i => i.name);
    expect(indexes).toEqual(expect.arrayContaining(['payment.gatewayOrderId_1', 'payment.gatewayPaymentId_1']));
    expect(indexes).not.toContain('payment.razorpayOrderId_1');
    expect(indexes).not.toContain('payment.razorpayPaymentId_1');
  });
});
