import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { closeKioskDay, toMinor, type KioskDayInput } from '@tapwise/shared';
import { Card, Empty, Field, PendingTag, Stat } from '../components/ui';
import { db } from '../db/local';
import { today, useZone } from '../hooks/useZone';
import { syncManager } from '../sync/manager';

const SIZES = [20, 10, 5];

export function Kiosk() {
  const { code, zone, fmt, hasRole } = useZone();
  const kiosks = useLiveQuery(() => db.kiosks.where('zoneCode').equals(code).toArray(), [code], []);
  const [kioskCode, setKiosk] = useState('');
  const kiosk = kiosks.find((k) => k.code === (kioskCode || kiosks[0]?.code));
  const days = useLiveQuery(() => (kiosk ? db.kioskDays.where('kioskCode').equals(kiosk.code).reverse().sortBy('day') : []), [kiosk?.code], []);
  const [closing, setClosing] = useState('');
  const [counts, setCounts] = useState<Record<number, string>>({});
  const [cash, setCash] = useState('');

  if (!hasRole('KIOSK_OPERATOR', 'SUPERVISOR')) return <Card><Empty>Your roles do not include KIOSK_OPERATOR.</Empty></Card>;
  if (!kiosk) return <Card><Empty>No kiosk in this zone.</Empty></Card>;

  const opening = kiosk.lastClosingLitres;
  let input: KioskDayInput | null = null;
  let result: ReturnType<typeof closeKioskDay> | null = null;
  try {
    input = {
      id: crypto.randomUUID(), kioskCode: kiosk.code, day: today(), openingLitres: opening, closingLitres: Number(closing),
      sales: SIZES.map((s) => ({ containerLitres: s, count: Number(counts[s] || 0) })), cashDeclared: cash ? toMinor(cash, zone?.currency ?? 'USD') : 0,
    };
    if (closing) result = closeKioskDay(input, kiosk.pricePerLitre);
  } catch {
    result = null;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!input || !result) return;
    const row = { ...input, id: crypto.randomUUID() };
    await db.transaction('rw', db.kioskDays, db.kiosks, db.outbox, async () => {
      await db.kioskDays.put({ ...row, zoneCode: code, ...result, _pending: 1 });
      await db.kiosks.update(kiosk.code, { lastClosingLitres: row.closingLitres });
      await syncManager.enqueue('kiosk', 'closeDay', row, { table: 'kioskDays', id: row.id });
    });
    setClosing(''); setCounts({}); setCash('');
  };

  return (
    <>
      <Card title="Close the day" actions={kiosks.length > 1 && (
        <select value={kiosk.code} onChange={(e) => setKiosk(e.target.value)} style={{ width: 'auto' }}>{kiosks.map((k) => <option key={k.code}>{k.code}</option>)}</select>
      )}>
        <form className="form" onSubmit={submit}>
          <p className="muted">Opening bulk meter <strong>{opening.toLocaleString()} L</strong> · price {fmt(kiosk.pricePerLitre)} per litre</p>
          <Field label="Closing bulk meter (litres)"><input inputMode="numeric" value={closing} onChange={(e) => setClosing(e.target.value.replace(/\D/g, ''))} required /></Field>
          <div className="grid">
            {SIZES.map((s) => (
              <Field key={s} label={`${s} L containers`}><input inputMode="numeric" value={counts[s] ?? ''} onChange={(e) => setCounts({ ...counts, [s]: e.target.value.replace(/\D/g, '') })} /></Field>
            ))}
          </div>
          <Field label="Cash handed in"><input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} required /></Field>
          {result && (
            <div className="grid">
              <Stat label="Dispensed" value={`${result.dispensed} L`} />
              <Stat label="Sold" value={`${result.sold} L`} />
              <Stat label="Loss" value={`${(result.lossBps / 100).toFixed(1)}%`} tone={result.lossAlert ? 'danger' : 'ok'} />
              <Stat label="Cash" value={fmt(result.variance)} tone={result.status === 'BALANCED' ? 'ok' : 'warn'} />
            </div>
          )}
          <button className="primary" disabled={!result}>Close day</button>
        </form>
      </Card>
      <Card title="Past days">
        {days.length === 0 && <Empty>No closed days yet.</Empty>}
        <ul className="list">
          {days.map((d) => (
            <li key={d.id}>
              <span>{d.day} <PendingTag pending={d._pending} /></span>
              <span className="muted">{d.sold} L · loss {((d.lossBps ?? 0) / 100).toFixed(1)}% · <span className={d.status === 'BALANCED' ? 'tag tag-ok' : 'tag tag-warn'}>{d.status}</span></span>
            </li>
          ))}
        </ul>
      </Card>
    </>
  );
}
