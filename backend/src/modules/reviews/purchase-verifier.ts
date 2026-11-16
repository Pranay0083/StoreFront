/** What reviews needs from orders: whether the customer has received the product. */
export interface PurchaseVerifier {
  hasReceived(userId: string, productId: string): Promise<boolean>;
}
