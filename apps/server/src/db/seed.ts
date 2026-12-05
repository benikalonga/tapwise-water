import { emit } from '../sync/engine';
import { pool, withTx } from './pool';

/**
 * Placeholder reference data: one zone, two walk books, 24 accounts, one kiosk.
 * No names, addresses or phone numbers exist anywhere in the schema.
 */
const ZONE = { code: 'ZONE_A', name: 'ZONE_NAME', currency: 'USD' };
const TARIFFS = [
  { customerClass: 'DOMESTIC', fixedCharge: 150, bands: [{ upTo: 6, rate: 40 }, { upTo: 20, rate: 95 }, { upTo: null, rate: 160 }], sewerBps: 2_500, vatBps: 1_600 },
  { customerClass: 'COMMERCIAL', fixedCharge: 500, bands: [{ upTo: 50, rate: 140 }, { upTo: null, rate: 180 }], sewerBps: 3_000, vatBps: 1_600 },
  { customerClass: 'INSTITUTION', fixedCharge: 400, bands: [{ upTo: null, rate: 120 }], sewerBps: 3_000, vatBps: 0 },
  { customerClass: 'KIOSK', fixedCharge: 0, bands: [{ upTo: null, rate: 35 }], sewerBps: 0, vatBps: 0 },
];
const CLASSES = ['DOMESTIC', 'DOMESTIC', 'DOMESTIC', 'COMMERCIAL', 'DOMESTIC', 'INSTITUTION'];

async function main(): Promise<void> {
  await withTx(async (conn) => {
    await conn.query('INSERT IGNORE INTO zones (code, name, currency) VALUES (?, ?, ?)', [ZONE.code, ZONE.name, ZONE.currency]);
    await emit(conn, [{ entity: 'zone', id: ZONE.code, scope: ZONE.code, data: { id: ZONE.code, ...ZONE } }]);
    for (const t of TARIFFS) {
      await conn.query('INSERT IGNORE INTO tariffs (customer_class, fixed_charge, bands, sewer_bps, vat_bps) VALUES (?, ?, ?, ?, ?)', [t.customerClass, t.fixedCharge, JSON.stringify(t.bands), t.sewerBps, t.vatBps]);
      await emit(conn, [{ entity: 'tariff', id: t.customerClass, scope: null, data: { id: t.customerClass, ...t } }]);
    }
    for (let i = 1; i <= 24; i++) {
      const code = `ACC_${String(i).padStart(4, '0')}`;
      const book = i <= 12 ? 'BOOK_A1' : 'BOOK_A2';
      const cls = CLASSES[i % CLASSES.length]!;
      const digits = i === 7 ? 4 : 5;
      const last = i === 7 ? 9_990 : 100 + i * 37;
      const avg = cls === 'DOMESTIC' ? 12 : 45;
      await conn.query(
        'INSERT IGNORE INTO accounts (code, zone_code, book_code, walk_order, customer_class, sewer_connected, dial_digits, register_value, last_period, avg_m3, billed_months) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [code, ZONE.code, book, ((i - 1) % 12) + 1, cls, i % 2, digits, last, '2026-10', avg, 6],
      );
      await emit(conn, [{
        entity: 'account', id: code, scope: ZONE.code,
        data: { id: code, code, zoneCode: ZONE.code, bookCode: book, walkOrder: ((i - 1) % 12) + 1, customerClass: cls, sewerConnected: i % 2 === 1, dialDigits: digits, lastValue: last, lastPeriod: '2026-10', avgM3: avg, billedMonths: 6, credit: 0, status: 'ACTIVE', arrears: 0, oldestDueOn: null },
      }]);
    }
    await conn.query('INSERT IGNORE INTO kiosks (code, zone_code, price_per_litre, last_closing_litres) VALUES (?, ?, ?, ?)', ['KIOSK_01', ZONE.code, 2, 250_000]);
    await emit(conn, [{ entity: 'kiosk', id: 'KIOSK_01', scope: ZONE.code, data: { id: 'KIOSK_01', code: 'KIOSK_01', zoneCode: ZONE.code, pricePerLitre: 2, lastClosingLitres: 250_000 } }]);
  });
  console.log('Seed complete.');
  await pool.end();
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
