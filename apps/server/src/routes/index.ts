import { Router } from 'express';
import { z } from 'zod';
import { codeSchema, disconnectionCandidate, nrwBps, periodSchema } from '@tapwise/shared';
import { pool } from '../db/pool';
import { ah, ctxOf } from '../http/context';
import { DomainError } from '../errors';

export const domainRouter = Router();

function zoneParam(req: { query: unknown }, scopes: string[]) {
  const q = z.object({ zone: codeSchema, period: periodSchema.optional() }).parse(req.query);
  if (!scopes.includes(q.zone)) throw new DomainError(`Not scoped to zone ${q.zone}`, 'FORBIDDEN');
  return q;
}

/** Water balance: produced vs billed volume and non-revenue water for one month. */
domainRouter.get(
  '/reports/water-balance',
  ah(async (req, res) => {
    const { zone, period } = zoneParam(req, ctxOf(res).scopes);
    const p = period ?? new Date().toISOString().slice(0, 7);
    const [prod] = await pool.query('SELECT produced_m3 FROM zone_production WHERE zone_code = ? AND period = ?', [zone, p]);
    const [billed] = await pool.query(
      'SELECT CAST(COALESCE(SUM(m3), 0) AS SIGNED) AS m3, CAST(COALESCE(SUM(CASE WHEN estimated THEN m3 END), 0) AS SIGNED) AS est FROM bills WHERE zone_code = ? AND period = ?',
      [zone, p],
    );
    const [kiosk] = await pool.query(
      `SELECT CAST(COALESCE(SUM(JSON_VALUE(d.result, '$.sold')), 0) AS SIGNED) AS litres FROM kiosk_days d JOIN kiosks k ON k.code = d.kiosk_code
       WHERE k.zone_code = ? AND DATE_FORMAT(d.day, '%Y-%m') = ?`,
      [zone, p],
    );
    const produced = Number(prod?.produced_m3 ?? 0);
    const billedM3 = Number(billed.m3) + Math.round(Number(kiosk.litres) / 1000);
    res.json({ zone, period: p, producedM3: produced, billedM3, estimatedM3: Number(billed.est), kioskM3: Math.round(Number(kiosk.litres) / 1000), nrwBps: nrwBps(produced, billedM3) });
  }),
);

/** Accounts whose debt is old enough to schedule a disconnection. */
domainRouter.get(
  '/reports/disconnections',
  ah(async (req, res) => {
    const { zone } = zoneParam(req, ctxOf(res).scopes);
    const { minArrears, graceDays } = z
      .object({ minArrears: z.coerce.number().int().min(0).default(1_000), graceDays: z.coerce.number().int().min(0).default(60) })
      .parse(req.query);
    const today = new Date().toISOString().slice(0, 10);
    const rows: Array<{ code: string; book_code: string; arrears: number; oldest: string | null }> = await pool.query(
      `SELECT a.code, a.book_code, CAST(SUM(b.total - b.paid) AS SIGNED) AS arrears, MIN(b.due_on) AS oldest
       FROM accounts a JOIN bills b ON b.account_code = a.code AND b.paid < b.total
       WHERE a.zone_code = ? AND a.status = 'ACTIVE' GROUP BY a.code, a.book_code ORDER BY arrears DESC`,
      [zone],
    );
    res.json({
      rows: rows
        .filter((r) => disconnectionCandidate(Number(r.arrears), r.oldest, today, minArrears, graceDays))
        .map((r) => ({ accountCode: r.code, bookCode: r.book_code, arrears: Number(r.arrears), oldestDueOn: r.oldest })),
    });
  }),
);

/** Collections by channel for a cashier's day-end. */
domainRouter.get(
  '/reports/collections',
  ah(async (req, res) => {
    const { zone } = zoneParam(req, ctxOf(res).scopes);
    const { day } = z.object({ day: z.string().regex(/^\d{4}-\d{2}-\d{2}$/) }).parse(req.query);
    const rows = await pool.query(
      'SELECT channel, received_by, COUNT(*) AS receipts, CAST(SUM(amount) AS SIGNED) AS total FROM payments WHERE zone_code = ? AND paid_on = ? GROUP BY channel, received_by',
      [zone, day],
    );
    res.json({ rows });
  }),
);
