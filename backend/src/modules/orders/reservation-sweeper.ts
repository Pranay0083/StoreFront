/** Releases stock held by unpaid orders once their payment window passes. */
export interface ReservationExpiryScheduler {
  start(): void;
  sweep(now?: Date): Promise<number>;
}
