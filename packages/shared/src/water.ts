import { z } from 'zod';
import { applyBps, sumMinor } from './money';
import { codeSchema, idSchema, isoDateSchema } from './sync';

/* ------------------------------------------------------------------ *
 * Meter readings                                                      *
 * ------------------------------------------------------------------ */

export const READING_FLAGS = ['READ', 'NO_ACCESS', 'METER_DAMAGED', 'METER_REVERSED'] as const;
export type ReadingFlag = (typeof READING_FLAGS)[number];

/** Billing periods are calendar months written YYYY-MM. */
export const periodSchema = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'Expected YYYY-MM');

export const readingSchema = z
  .object({
    id: idSchema,
    accountCode: codeSchema,
    period: periodSchema,
    readOn: isoDateSchema,
    flag: z.enum(READING_FLAGS),
    /** Whole cubic metres shown on the register; null when the meter could not be read. */
    value: z.number().int().min(0).nullable(),
    /** Reader confirmed a suspicious value by reading the dial twice. */
    confirmed: z.boolean().default(false),
  })
  .refine((r) => (r.flag === 'READ' ? r.value !== null : r.value === null), {
    message: 'A value is required for READ and must be empty otherwise',
    path: ['value'],
  });
export type ReadingInput = z.infer<typeof readingSchema>;

export interface Consumption {
  m3: number;
  rollover: boolean;
}

/**
 * Consumption between two register values. A register that wrapped past its
 * last digit (e.g. 9 998 → 0 004 on a 4-digit dial) is a rollover, not a
 * negative reading. Anything else lower than the previous value is rejected.
 */
export function consumptionBetween(previous: number, current: number, dialDigits: number): Consumption {
  const capacity = 10 ** dialDigits;
  if (current > capacity - 1 || previous > capacity - 1) throw new RangeError(`Value exceeds a ${dialDigits}-digit dial`);
  if (current >= previous) return { m3: current - previous, rollover: false };
  // Only treat as rollover when the old value was in the top 10% of the dial.
  if (previous >= capacity * 0.9 && current < capacity * 0.1) return { m3: capacity - previous + current, rollover: true };
  throw new RangeError(`Reading ${current} is lower than the previous ${previous}`);
}

export type Anomaly = 'NONE' | 'ZERO_USE' | 'HIGH_USE' | 'LOW_USE';

/** Compare with the rolling average of the last billed months. */
export function classifyUsage(m3: number, averageM3: number): Anomaly {
  if (averageM3 <= 0) return 'NONE';
  if (m3 === 0) return 'ZERO_USE';
  if (m3 > Math.max(averageM3 * 3, averageM3 + 10)) return 'HIGH_USE';
  if (averageM3 >= 5 && m3 < averageM3 * 0.25) return 'LOW_USE';
  return 'NONE';
}

/** Exponentially weighted average (whole m3) used for estimates and anomaly checks. */
export function nextAverage(previousAverage: number, m3: number, months: number): number {
  if (months <= 0) return m3;
  return Math.round(previousAverage * 0.7 + m3 * 0.3);
}

/* ------------------------------------------------------------------ *
 * Tariffs and bills                                                   *
 * ------------------------------------------------------------------ */

export const CUSTOMER_CLASSES = ['DOMESTIC', 'COMMERCIAL', 'INSTITUTION', 'KIOSK'] as const;
export type CustomerClass = (typeof CUSTOMER_CLASSES)[number];

export interface Band {
  /** Upper bound in m3 for this band, null for the open-ended last band. */
  upTo: number | null;
  rate: number; // minor units per m3
}

export interface Tariff {
  customerClass: CustomerClass;
  fixedCharge: number;
  bands: Band[];
  /** Sewer surcharge in basis points of the volumetric charge (0 when not connected). */
  sewerBps: number;
  vatBps: number;
}

export function validateBands(bands: Band[]): string[] {
  const errors: string[] = [];
  if (!bands.length) errors.push('At least one band is required');
  let last = 0;
  bands.forEach((b, i) => {
    const isLast = i === bands.length - 1;
    if (isLast && b.upTo !== null) errors.push('The last band must be open-ended');
    if (!isLast && (b.upTo === null || b.upTo <= last)) errors.push(`Band ${i + 1} must end above ${last} m3`);
    if (b.rate < 0 || !Number.isInteger(b.rate)) errors.push(`Band ${i + 1} rate must be a whole minor amount`);
    if (b.upTo !== null) last = b.upTo;
  });
  return errors;
}

export interface BillLine {
  label: string;
  qty: number;
  rate: number;
  amount: number;
}

export interface BillCalc {
  lines: BillLine[];
  volumetric: number;
  sewer: number;
  vat: number;
  total: number;
}

/** Increasing-block tariff: each m3 is priced at the band it falls into. */
export function computeBill(t: Tariff, m3: number, sewerConnected: boolean): BillCalc {
  const lines: BillLine[] = [];
  let from = 0;
  for (const [i, b] of t.bands.entries()) {
    const top = b.upTo ?? Infinity;
    const qty = Math.max(0, Math.min(m3, top) - from);
    if (qty > 0) lines.push({ label: `Band ${i + 1} (${from}-${b.upTo ?? '+'} m3)`, qty, rate: b.rate, amount: qty * b.rate });
    from = top;
    if (m3 <= top) break;
  }
  const volumetric = sumMinor(lines.map((l) => l.amount));
  if (t.fixedCharge) lines.unshift({ label: 'Service charge', qty: 1, rate: t.fixedCharge, amount: t.fixedCharge });
  const sewer = sewerConnected ? applyBps(volumetric, t.sewerBps) : 0;
  if (sewer) lines.push({ label: 'Sewer surcharge', qty: 1, rate: sewer, amount: sewer });
  const net = volumetric + t.fixedCharge + sewer;
  const vat = applyBps(net, t.vatBps);
  if (vat) lines.push({ label: 'VAT', qty: 1, rate: vat, amount: vat });
  return { lines, volumetric, sewer, vat, total: net + vat };
}

/* ------------------------------------------------------------------ *
 * Receipting                                                          *
 * ------------------------------------------------------------------ */

export interface OpenBill {
  id: string;
  period: string;
  balance: number;
}

export interface Allocation {
  billId: string;
  amount: number;
}

/** Oldest bill first; anything left over becomes account credit. */
export function allocatePayment(amount: number, bills: OpenBill[]): { allocations: Allocation[]; credit: number } {
  if (!Number.isSafeInteger(amount) || amount <= 0) throw new RangeError('Payment must be a positive amount');
  let left = amount;
  const allocations: Allocation[] = [];
  for (const b of [...bills].sort((a, c) => a.period.localeCompare(c.period))) {
    if (left === 0) break;
    const take = Math.min(left, b.balance);
    if (take > 0) {
      allocations.push({ billId: b.id, amount: take });
      left -= take;
    }
  }
  return { allocations, credit: left };
}

export const PAYMENT_CHANNELS = ['CASH', 'MOBILE_MONEY', 'BANK_DEPOSIT'] as const;

export const paymentSchema = z.object({
  id: idSchema,
  accountCode: codeSchema,
  amount: z.number().int().positive(),
  channel: z.enum(PAYMENT_CHANNELS),
  /** Channel reference, e.g. a receipt book number. Never a phone number. */
  reference: z.string().regex(/^[A-Z0-9_-]{0,40}$/, 'Use an upper-case reference without personal data'),
  paidOn: isoDateSchema,
});
export type PaymentInput = z.infer<typeof paymentSchema>;

/* ------------------------------------------------------------------ *
 * Standpipe kiosks                                                    *
 * ------------------------------------------------------------------ */

export const kioskDaySchema = z.object({
  id: idSchema,
  kioskCode: codeSchema,
  day: isoDateSchema,
  /** Bulk meter on the standpipe, in litres. */
  openingLitres: z.number().int().min(0),
  closingLitres: z.number().int().min(0),
  /** Containers sold, by size in litres. */
  sales: z.array(z.object({ containerLitres: z.number().int().positive(), count: z.number().int().min(0) })).max(10),
  cashDeclared: z.number().int().min(0),
});
export type KioskDayInput = z.infer<typeof kioskDaySchema>;

export interface KioskClose {
  dispensed: number;
  sold: number;
  lossLitres: number;
  lossBps: number;
  cashExpected: number;
  variance: number;
  status: 'BALANCED' | 'SHORT' | 'OVER';
  lossAlert: boolean;
}

/**
 * Close a kiosk day: litres through the bulk meter against litres sold, and
 * cash expected at the kiosk price per litre against cash handed in.
 */
export function closeKioskDay(d: KioskDayInput, pricePerLitre: number, lossAlertBps = 1_000): KioskClose {
  if (d.closingLitres < d.openingLitres) throw new RangeError('Closing meter is lower than opening meter');
  const dispensed = d.closingLitres - d.openingLitres;
  const sold = sumMinor(d.sales.map((s) => s.containerLitres * s.count));
  const lossLitres = dispensed - sold;
  const lossBps = dispensed ? Math.round((lossLitres * 10_000) / dispensed) : 0;
  const cashExpected = sold * pricePerLitre;
  const variance = d.cashDeclared - cashExpected;
  return {
    dispensed,
    sold,
    lossLitres,
    lossBps,
    cashExpected,
    variance,
    status: variance === 0 ? 'BALANCED' : variance < 0 ? 'SHORT' : 'OVER',
    lossAlert: lossBps > lossAlertBps || lossLitres < 0,
  };
}

/* ------------------------------------------------------------------ *
 * Service requests                                                    *
 * ------------------------------------------------------------------ */

export const REQUEST_TYPES = ['NEW_CONNECTION', 'DISCONNECTION', 'RECONNECTION', 'METER_CHANGE'] as const;
export type RequestType = (typeof REQUEST_TYPES)[number];

export const REQUEST_FLOW: Record<RequestType, string[]> = {
  NEW_CONNECTION: ['SUBMITTED', 'SURVEYED', 'QUOTED', 'FEE_PAID', 'INSTALLED', 'CLOSED'],
  DISCONNECTION: ['SUBMITTED', 'SCHEDULED', 'DISCONNECTED', 'CLOSED'],
  RECONNECTION: ['SUBMITTED', 'CLEARED', 'RECONNECTED', 'CLOSED'],
  METER_CHANGE: ['SUBMITTED', 'SCHEDULED', 'REPLACED', 'CLOSED'],
};

export function nextStatus(type: RequestType, current: string): string | null {
  const flow = REQUEST_FLOW[type];
  const i = flow.indexOf(current);
  if (i < 0) throw new RangeError(`Unknown status ${current} for ${type}`);
  return flow[i + 1] ?? null;
}

/** Statuses that require extra checks before the request can move into them. */
export function guardTransition(type: RequestType, to: string, ctx: { arrears: number }): string | null {
  if (type === 'RECONNECTION' && to === 'CLEARED' && ctx.arrears > 0) return 'Arrears must be cleared before reconnection';
  return null;
}

export const requestOpenSchema = z.object({
  id: idSchema,
  type: z.enum(REQUEST_TYPES),
  zoneCode: codeSchema,
  /** Existing account, or a placeholder plot reference for new connections. */
  accountCode: codeSchema.nullable(),
  siteRef: z.string().regex(/^[A-Z0-9_-]{1,40}$/, 'Use a plot or site code such as PLOT_REF, never an address'),
  openedOn: isoDateSchema,
});
export type RequestOpenInput = z.infer<typeof requestOpenSchema>;

/* ------------------------------------------------------------------ *
 * Collections and water balance                                       *
 * ------------------------------------------------------------------ */

export function ageInDays(fromIso: string, toIso: string): number {
  return Math.floor((Date.parse(toIso) - Date.parse(fromIso)) / 86_400_000);
}

/** Accounts that may be put on the disconnection list. */
export function disconnectionCandidate(arrears: number, oldestDueOn: string | null, today: string, minArrears: number, graceDays: number): boolean {
  return arrears >= minArrears && oldestDueOn !== null && ageInDays(oldestDueOn, today) > graceDays;
}

/** Non-revenue water in basis points of the volume produced. */
export function nrwBps(producedM3: number, billedM3: number): number {
  if (producedM3 <= 0) return 0;
  return Math.round(((producedM3 - billedM3) * 10_000) / producedM3);
}
