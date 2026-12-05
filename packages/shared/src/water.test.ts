import { describe, expect, it } from 'vitest';
import {
  allocatePayment, classifyUsage, closeKioskDay, computeBill, consumptionBetween, disconnectionCandidate,
  guardTransition, nextStatus, nrwBps, readingSchema, validateBands, type Tariff,
} from './water';

const DOMESTIC: Tariff = {
  customerClass: 'DOMESTIC',
  fixedCharge: 200,
  bands: [{ upTo: 6, rate: 50 }, { upTo: 20, rate: 120 }, { upTo: null, rate: 200 }],
  sewerBps: 3_000,
  vatBps: 1_600,
};

describe('consumption', () => {
  it('handles normal readings', () => {
    expect(consumptionBetween(120, 135, 5)).toEqual({ m3: 15, rollover: false });
  });
  it('detects a dial rollover', () => {
    expect(consumptionBetween(9_996, 4, 4)).toEqual({ m3: 8, rollover: true });
  });
  it('rejects a lower reading that is not a rollover', () => {
    expect(() => consumptionBetween(500, 480, 4)).toThrow(/lower/);
  });
  it('classifies usage against the average', () => {
    expect(classifyUsage(0, 12)).toBe('ZERO_USE');
    expect(classifyUsage(60, 12)).toBe('HIGH_USE');
    expect(classifyUsage(2, 12)).toBe('LOW_USE');
    expect(classifyUsage(13, 12)).toBe('NONE');
  });
  it('requires a value only for READ', () => {
    const base = { id: crypto.randomUUID(), accountCode: 'ACC_0001', period: '2026-11', readOn: '2026-11-28', confirmed: false };
    expect(readingSchema.safeParse({ ...base, flag: 'READ', value: null }).success).toBe(false);
    expect(readingSchema.safeParse({ ...base, flag: 'NO_ACCESS', value: null }).success).toBe(true);
  });
});

describe('tariff', () => {
  it('prices each band separately (lifeline first)', () => {
    const bill = computeBill(DOMESTIC, 25, true);
    // 6*50 + 14*120 + 5*200 = 300 + 1680 + 1000
    expect(bill.volumetric).toBe(2_980);
    expect(bill.sewer).toBe(894);
    expect(bill.total).toBe(2_980 + 200 + 894 + Math.round((2_980 + 200 + 894) * 0.16));
  });
  it('charges only the fixed fee for zero use', () => {
    expect(computeBill(DOMESTIC, 0, false).total).toBe(232);
  });
  it('validates band layout', () => {
    expect(validateBands(DOMESTIC.bands)).toEqual([]);
    expect(validateBands([{ upTo: 10, rate: 1 }])).toContain('The last band must be open-ended');
    expect(validateBands([{ upTo: 10, rate: 1 }, { upTo: 5, rate: 1 }, { upTo: null, rate: 1 }]).length).toBe(1);
  });
});

describe('receipting', () => {
  it('pays oldest bills first and keeps the rest as credit', () => {
    const r = allocatePayment(1_000, [
      { id: 'b2', period: '2026-10', balance: 500 },
      { id: 'b1', period: '2026-09', balance: 300 },
    ]);
    expect(r.allocations).toEqual([{ billId: 'b1', amount: 300 }, { billId: 'b2', amount: 500 }]);
    expect(r.credit).toBe(200);
  });
});

describe('kiosk day', () => {
  it('reconciles litres and cash', () => {
    const c = closeKioskDay(
      { id: crypto.randomUUID(), kioskCode: 'KIOSK_01', day: '2026-11-30', openingLitres: 10_000, closingLitres: 12_200, sales: [{ containerLitres: 20, count: 100 }], cashDeclared: 3_900 },
      2,
    );
    expect(c).toMatchObject({ dispensed: 2_200, sold: 2_000, lossLitres: 200, lossBps: 909, cashExpected: 4_000, variance: -100, status: 'SHORT', lossAlert: false });
  });
});

describe('service requests', () => {
  it('walks the flow and blocks reconnection with arrears', () => {
    expect(nextStatus('DISCONNECTION', 'SUBMITTED')).toBe('SCHEDULED');
    expect(nextStatus('DISCONNECTION', 'CLOSED')).toBeNull();
    expect(guardTransition('RECONNECTION', 'CLEARED', { arrears: 10 })).toMatch(/Arrears/);
    expect(guardTransition('RECONNECTION', 'CLEARED', { arrears: 0 })).toBeNull();
  });
});

describe('collections', () => {
  it('flags long overdue debt', () => {
    expect(disconnectionCandidate(5_000, '2026-09-01', '2026-11-30', 1_000, 60)).toBe(true);
    expect(disconnectionCandidate(5_000, '2026-11-01', '2026-11-30', 1_000, 60)).toBe(false);
  });
  it('computes non-revenue water', () => {
    expect(nrwBps(10_000, 6_500)).toBe(3_500);
  });
});
