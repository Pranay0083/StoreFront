import type { Migration } from '../migration';

export const gatewayPaymentFields: Migration = {
  id: '092-gateway-payment-fields',
  description: 'Store payment references under provider-neutral names (gatewayOrderId, gatewayPaymentId) and re-index them',
  async up(db) {
    const orders = db.collection('orders');
    await orders.updateMany(
      { 'payment.razorpayOrderId': { $exists: true } },
      { $rename: { 'payment.razorpayOrderId': 'payment.gatewayOrderId' } },
    );
    await orders.updateMany(
      { 'payment.razorpayPaymentId': { $exists: true } },
      { $rename: { 'payment.razorpayPaymentId': 'payment.gatewayPaymentId' } },
    );
    for (const name of ['payment.razorpayOrderId_1', 'payment.razorpayPaymentId_1']) {
      if (await orders.indexExists(name)) await orders.dropIndex(name);
    }
    await orders.createIndex({ 'payment.gatewayOrderId': 1 }, { sparse: true });
    await orders.createIndex({ 'payment.gatewayPaymentId': 1 }, { sparse: true });
  },
};
