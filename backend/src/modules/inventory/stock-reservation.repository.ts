import { Types } from 'mongoose';
import type { StockLine } from '../../core/events/domain-events';
import { moduleLogger } from '../../core/logger';
import type { Session } from '../../core/persistence/transaction';
import { StockReservationModel, type ReservationStatus, type StockReservationRecord } from './stock-reservation.model';

const log = moduleLogger('inventory.reservations');

export async function create(reservation: { orderId: string; items: StockLine[]; expiresAt: Date }, session: Session): Promise<void> {
  log.debug(
    { orderId: reservation.orderId, items: reservation.items.length, expiresAt: reservation.expiresAt },
    'DB stockreservations.create: holding stock for the order',
  );
  await StockReservationModel.create([reservation], { session });
  log.debug({ orderId: reservation.orderId }, 'DB stockreservations.create: done');
}

export async function findByOrder(orderId: string, session?: Session): Promise<StockReservationRecord | null> {
  log.debug({ orderId }, 'DB stockreservations.findOne: loading the order’s reservation');
  const reservation = await StockReservationModel.findOne({ orderId })
    .session(session ?? null)
    .lean<StockReservationRecord>();
  log.debug({ orderId, found: !!reservation, status: reservation?.status }, 'DB stockreservations.findOne: done');
  return reservation;
}

/** Compare-and-set on the reservation status; returns the reservation only if this caller won the transition. */
export async function transition(
  orderId: string,
  from: ReservationStatus,
  to: ReservationStatus,
  session: Session,
): Promise<StockReservationRecord | null> {
  log.debug({ orderId, from, to }, 'DB stockreservations.findOneAndUpdate: moving the reservation if it is still in the expected status');
  const reservation = await StockReservationModel.findOneAndUpdate(
    { orderId, status: from },
    { $set: { status: to } },
    { session, new: true },
  ).lean<StockReservationRecord>();
  log.debug({ orderId, from, to, won: !!reservation }, 'DB stockreservations.findOneAndUpdate: done');
  return reservation;
}

/** Records returned units on a sold reservation; compare-and-set on its status so concurrent returns cannot both apply. */
export async function recordReturns(
  orderId: string,
  from: ReservationStatus,
  items: Array<StockLine & { returnedQty: number }>,
  to: ReservationStatus,
  session: Session,
): Promise<boolean> {
  log.debug({ orderId, from, to }, 'DB stockreservations.updateOne: recording returned units');
  const res = await StockReservationModel.updateOne(
    { orderId, status: from },
    { $set: { status: to, items: items.map(i => ({ ...i, productId: new Types.ObjectId(i.productId) })) } },
    { session },
  );
  log.debug({ orderId, applied: res.modifiedCount === 1 }, 'DB stockreservations.updateOne: done');
  return res.modifiedCount === 1;
}

export async function expiredOrderIds(now: Date, limit: number): Promise<string[]> {
  log.debug({ now, limit }, 'DB stockreservations.find: looking for active reservations past their expiry');
  const rows = await StockReservationModel.find({ status: 'active', expiresAt: { $lte: now } }, { orderId: 1 })
    .sort({ expiresAt: 1 })
    .limit(limit)
    .lean<Array<{ orderId: Types.ObjectId }>>();
  log.debug({ count: rows.length }, 'DB stockreservations.find: done');
  return rows.map(r => String(r.orderId));
}
