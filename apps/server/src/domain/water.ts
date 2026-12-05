import { z } from 'zod';
import {
  allocatePayment, classifyUsage, closeKioskDay, codeSchema, computeBill, consumptionBetween, guardTransition, idSchema,
  kioskDaySchema, nextAverage, nextStatus, paymentSchema, periodSchema, readingSchema, requestOpenSchema,
  type Anomaly, type RequestType, type Tariff,
} from '@tapwise/shared';
import { parseJson, type Conn } from '../db/pool';
import { ConflictError, DomainError, NotFoundError, invariant } from '../errors';
import type { RequestContext } from '../http/context';
import type { Change, CommandRegistry } from '../sync/engine';

export const ROLES = { READER: 'METER_READER', CASHIER: 'CASHIER', KIOSK: 'KIOSK_OPERATOR', SUPERVISOR: 'SUPERVISOR' } as const;
const DUE_DAYS = 21;

function requireRole(ctx: RequestContext, ...roles: string[]): void {
  if (!roles.some((r) => ctx.roles.includes(r))) throw new DomainError(`Requires role ${roles.join(' or ')}`, 'FORBIDDEN');
}

function requireZone(ctx: RequestContext, zone: string): void {
  if (!ctx.scopes.includes(zone)) throw new DomainError(`Device is not scoped to zone ${zone}`, 'FORBIDDEN');
}

const addDays = (iso: string, days: number) => new Date(Date.parse(iso) + days * 86_400_000).toISOString().slice(0, 10);

async function lockAccount(conn: Conn, code: string, ctx: RequestContext) {
  const [a] = await conn.query('SELECT * FROM accounts WHERE code = ? FOR UPDATE', [code]);
  if (!a) throw new NotFoundError(`Account ${code}`);
  requireZone(ctx, a.zone_code);
  return a;
}

async function tariffFor(conn: Conn, cls: string): Promise<Tariff> {
  const [t] = await conn.query('SELECT * FROM tariffs WHERE customer_class = ?', [cls]);
  if (!t) throw new DomainError(`No tariff configured for ${cls}`);
  return { customerClass: t.customer_class, fixedCharge: Number(t.fixed_charge), bands: parseJson(t.bands), sewerBps: Number(t.sewer_bps), vatBps: Number(t.vat_bps) };
}

async function accountChange(conn: Conn, code: string): Promise<Change> {
  const [a] = await conn.query('SELECT * FROM accounts WHERE code = ?', [code]);
  const [arr] = await conn.query('SELECT CAST(COALESCE(SUM(total - paid), 0) AS SIGNED) AS due, MIN(CASE WHEN total > paid THEN due_on END) AS oldest FROM bills WHERE account_code = ?', [code]);
  return {
    entity: 'account', id: code, scope: a.zone_code,
    data: {
      id: code, code, zoneCode: a.zone_code, bookCode: a.book_code, walkOrder: Number(a.walk_order), customerClass: a.customer_class,
      sewerConnected: !!a.sewer_connected, dialDigits: Number(a.dial_digits), lastValue: Number(a.register_value), lastPeriod: a.last_period,
      avgM3: Number(a.avg_m3), billedMonths: Number(a.billed_months), credit: Number(a.credit), status: a.status,
      arrears: Number(arr.due), oldestDueOn: arr.oldest ?? null,
    },
  };
}

async function billChange(conn: Conn, id: string): Promise<Change> {
  const [b] = await conn.query('SELECT * FROM bills WHERE id = ?', [id]);
  return {
    entity: 'bill', id, scope: b.zone_code,
    data: { id, accountCode: b.account_code, zoneCode: b.zone_code, period: b.period, m3: Number(b.m3), estimated: !!b.estimated, lines: parseJson(b.line_items), total: Number(b.total), paid: Number(b.paid), dueOn: b.due_on },
  };
}

async function requestChange(conn: Conn, id: string): Promise<Change> {
  const [r] = await conn.query('SELECT * FROM service_requests WHERE id = ?', [id]);
  return { entity: 'request', id, scope: r.zone_code, data: { id, type: r.type, zoneCode: r.zone_code, accountCode: r.account_code, siteRef: r.site_ref, status: r.status, openedOn: r.opened_on, history: parseJson(r.history) } };
}

const advanceSchema = z.object({ id: idSchema, from: z.string(), on: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) });
const productionSchema = z.object({ zoneCode: codeSchema, period: periodSchema, producedM3: z.number().int().positive() });

export const waterCommands: CommandRegistry = {
  /**
   * One reading per account and period. The bill is issued in the same transaction,
   * so a reader's walk book turns into bills as soon as the device syncs.
   */
  async 'reading.capture'(conn, raw, ctx) {
    requireRole(ctx, ROLES.READER, ROLES.SUPERVISOR);
    const r = readingSchema.parse(raw);
    const a = await lockAccount(conn, r.accountCode, ctx);
    invariant(a.status === 'ACTIVE', `${r.accountCode} is disconnected`);
    invariant(!a.last_period || r.period > a.last_period, `${r.accountCode} already has a reading for ${a.last_period}`);

    let m3: number;
    let rollover = false;
    let estimated = false;
    let anomaly: Anomaly = 'NONE';
    if (r.flag === 'READ') {
      try {
        ({ m3, rollover } = consumptionBetween(Number(a.register_value), r.value!, Number(a.dial_digits)));
      } catch (e) {
        throw new DomainError((e as Error).message);
      }
      anomaly = classifyUsage(m3, Number(a.avg_m3));
      invariant(anomaly !== 'HIGH_USE' || r.confirmed, `High use (${m3} m3 vs ${a.avg_m3} average): re-read the dial and confirm`);
    } else {
      m3 = Number(a.avg_m3);
      estimated = true;
    }

    await conn.query('INSERT INTO readings (id, account_code, period, read_on, flag, value, m3, rollover, estimated, anomaly, read_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      r.id, r.accountCode, r.period, r.readOn, r.flag, r.value, m3, rollover, estimated, anomaly, ctx.actorId,
    ]);

    const calc = computeBill(await tariffFor(conn, a.customer_class), m3, !!a.sewer_connected);
    const credit = Math.min(Number(a.credit), calc.total);
    const billId = r.id; // one bill per reading: reuse the client id so retries stay idempotent
    await conn.query('INSERT INTO bills (id, account_code, zone_code, period, m3, estimated, line_items, total, paid, due_on) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      billId, r.accountCode, a.zone_code, r.period, m3, estimated, JSON.stringify(calc.lines), calc.total, credit, addDays(r.readOn, DUE_DAYS),
    ]);
    // Estimates do not move the register or the average.
    const billed = Number(a.billed_months);
    await conn.query('UPDATE accounts SET register_value = ?, last_period = ?, avg_m3 = ?, billed_months = ?, credit = credit - ? WHERE code = ?', [
      estimated ? a.register_value : r.value, r.period, estimated ? a.avg_m3 : nextAverage(Number(a.avg_m3), m3, billed), estimated ? billed : billed + 1, credit, r.accountCode,
    ]);

    const changes: Change[] = [
      { entity: 'reading', id: r.id, scope: a.zone_code, data: { ...r, zoneCode: a.zone_code, m3, rollover, estimated, anomaly, readBy: ctx.actorId } },
      await billChange(conn, billId),
    ];
    if (r.flag === 'METER_REVERSED' || r.flag === 'METER_DAMAGED') {
      const reqId = crypto.randomUUID();
      await conn.query('INSERT INTO service_requests (id, type, zone_code, account_code, site_ref, status, opened_on, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
        reqId, 'METER_CHANGE', a.zone_code, r.accountCode, r.accountCode, 'SUBMITTED', r.readOn, JSON.stringify([{ status: 'SUBMITTED', on: r.readOn, by: ctx.actorId }]),
      ]);
      changes.push(await requestChange(conn, reqId));
    }
    changes.push(await accountChange(conn, r.accountCode));
    return changes;
  },

  /** Receipt a payment and settle the oldest bills first. */
  async 'payment.receipt'(conn, raw, ctx) {
    requireRole(ctx, ROLES.CASHIER, ROLES.SUPERVISOR);
    const p = paymentSchema.parse(raw);
    const a = await lockAccount(conn, p.accountCode, ctx);
    const open = (await conn.query('SELECT id, period, total - paid AS balance FROM bills WHERE account_code = ? AND paid < total ORDER BY period FOR UPDATE', [p.accountCode]))
      .map((b: { id: string; period: string; balance: number }) => ({ id: b.id, period: b.period, balance: Number(b.balance) }));
    const { allocations, credit } = allocatePayment(p.amount, open);
    const changes: Change[] = [];
    for (const al of allocations) {
      await conn.query('UPDATE bills SET paid = paid + ? WHERE id = ?', [al.amount, al.billId]);
      changes.push(await billChange(conn, al.billId));
    }
    if (credit) await conn.query('UPDATE accounts SET credit = credit + ? WHERE code = ?', [credit, p.accountCode]);
    await conn.query('INSERT INTO payments (id, account_code, zone_code, amount, channel, reference, paid_on, allocations, credit_added, received_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      p.id, p.accountCode, a.zone_code, p.amount, p.channel, p.reference, p.paidOn, JSON.stringify(allocations), credit, ctx.actorId,
    ]);
    changes.push({ entity: 'payment', id: p.id, scope: a.zone_code, data: { ...p, zoneCode: a.zone_code, allocations, creditAdded: credit, receivedBy: ctx.actorId } });
    changes.push(await accountChange(conn, p.accountCode));
    return changes;
  },

  /** End-of-day close of a standpipe kiosk: litres and cash reconciliation. */
  async 'kiosk.closeDay'(conn, raw, ctx) {
    requireRole(ctx, ROLES.KIOSK, ROLES.SUPERVISOR);
    const d = kioskDaySchema.parse(raw);
    const [k] = await conn.query('SELECT * FROM kiosks WHERE code = ? FOR UPDATE', [d.kioskCode]);
    if (!k) throw new NotFoundError(`Kiosk ${d.kioskCode}`);
    requireZone(ctx, k.zone_code);
    if (Number(k.last_closing_litres) !== d.openingLitres) {
      throw new ConflictError(`Opening meter must equal the last closing meter (${k.last_closing_litres} L)`, { lastClosingLitres: Number(k.last_closing_litres) });
    }
    let result;
    try {
      result = closeKioskDay(d, Number(k.price_per_litre));
    } catch (e) {
      throw new DomainError((e as Error).message);
    }
    await conn.query('INSERT INTO kiosk_days (id, kiosk_code, day, opening_litres, closing_litres, sales, cash_declared, result, closed_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [
      d.id, d.kioskCode, d.day, d.openingLitres, d.closingLitres, JSON.stringify(d.sales), d.cashDeclared, JSON.stringify(result), ctx.actorId,
    ]);
    await conn.query('UPDATE kiosks SET last_closing_litres = ? WHERE code = ?', [d.closingLitres, d.kioskCode]);
    return [
      { entity: 'kioskDay', id: d.id, scope: k.zone_code, data: { ...d, zoneCode: k.zone_code, ...result, closedBy: ctx.actorId } },
      { entity: 'kiosk', id: d.kioskCode, scope: k.zone_code, data: { id: d.kioskCode, code: d.kioskCode, zoneCode: k.zone_code, pricePerLitre: Number(k.price_per_litre), lastClosingLitres: d.closingLitres } },
    ];
  },

  async 'request.open'(conn, raw, ctx) {
    requireRole(ctx, ROLES.SUPERVISOR, ROLES.CASHIER);
    const d = requestOpenSchema.parse(raw);
    requireZone(ctx, d.zoneCode);
    if (d.type !== 'NEW_CONNECTION') {
      invariant(d.accountCode, `${d.type} needs an account`);
      const a = await lockAccount(conn, d.accountCode, ctx);
      if (d.type === 'RECONNECTION') invariant(a.status === 'DISCONNECTED', 'Account is already connected');
      if (d.type === 'DISCONNECTION') invariant(a.status === 'ACTIVE', 'Account is already disconnected');
      const [open] = await conn.query("SELECT id FROM service_requests WHERE account_code = ? AND type = ? AND status <> 'CLOSED'", [d.accountCode, d.type]);
      invariant(!open, `An open ${d.type} request already exists for ${d.accountCode}`);
    }
    await conn.query('INSERT INTO service_requests (id, type, zone_code, account_code, site_ref, status, opened_on, history) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      d.id, d.type, d.zoneCode, d.accountCode, d.siteRef, 'SUBMITTED', d.openedOn, JSON.stringify([{ status: 'SUBMITTED', on: d.openedOn, by: ctx.actorId }]),
    ]);
    return [await requestChange(conn, d.id)];
  },

  /** Move a request one step forward. `from` protects against two devices advancing the same step. */
  async 'request.advance'(conn, raw, ctx) {
    requireRole(ctx, ROLES.SUPERVISOR);
    const d = advanceSchema.parse(raw);
    const [r] = await conn.query('SELECT * FROM service_requests WHERE id = ? FOR UPDATE', [d.id]);
    if (!r) throw new NotFoundError('Request');
    requireZone(ctx, r.zone_code);
    if (r.status !== d.from) throw new ConflictError(`Request is already ${r.status}`, { status: r.status });
    const to = nextStatus(r.type as RequestType, r.status);
    invariant(to, 'Request is already closed');
    const changes: Change[] = [];
    if (r.account_code) {
      const a = await lockAccount(conn, r.account_code, ctx);
      const [arr] = await conn.query('SELECT CAST(COALESCE(SUM(total - paid), 0) AS SIGNED) AS due FROM bills WHERE account_code = ?', [r.account_code]);
      const blocked = guardTransition(r.type as RequestType, to, { arrears: Number(arr.due) });
      invariant(!blocked, blocked ?? '');
      if (to === 'DISCONNECTED' || to === 'RECONNECTED') {
        await conn.query('UPDATE accounts SET status = ? WHERE code = ?', [to === 'DISCONNECTED' ? 'DISCONNECTED' : 'ACTIVE', a.code]);
        changes.push(await accountChange(conn, a.code));
      }
    }
    const history = [...parseJson<unknown[]>(r.history), { status: to, on: d.on, by: ctx.actorId }];
    await conn.query('UPDATE service_requests SET status = ?, history = ? WHERE id = ?', [to, JSON.stringify(history), d.id]);
    changes.unshift(await requestChange(conn, d.id));
    return changes;
  },

  /** Bulk-meter production for the zone, used in the water balance. */
  async 'zone.recordProduction'(conn, raw, ctx) {
    requireRole(ctx, ROLES.SUPERVISOR);
    const d = productionSchema.parse(raw);
    requireZone(ctx, d.zoneCode);
    await conn.query('INSERT INTO zone_production (zone_code, period, produced_m3, recorded_by) VALUES (?, ?, ?, ?) ON DUPLICATE KEY UPDATE produced_m3 = VALUES(produced_m3), recorded_by = VALUES(recorded_by)', [
      d.zoneCode, d.period, d.producedM3, ctx.actorId,
    ]);
    const id = `${d.zoneCode}:${d.period}`;
    return [{ entity: 'production', id, scope: d.zoneCode, data: { id, ...d } }];
  },
};
