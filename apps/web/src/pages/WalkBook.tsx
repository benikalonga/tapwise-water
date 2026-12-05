import { useLiveQuery } from 'dexie-react-hooks';
import { useMemo, useState, type FormEvent } from 'react';
import { useSearchParams } from 'react-router-dom';
import { READING_FLAGS, classifyUsage, computeBill, consumptionBetween, type ReadingFlag, type ReadingInput } from '@tapwise/shared';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db, type Account } from '../db/local';
import { thisPeriod, today, useZone } from '../hooks/useZone';
import { syncManager } from '../sync/manager';

const FLAG_LABEL: Record<ReadingFlag, string> = { READ: 'Read', NO_ACCESS: 'No access', METER_DAMAGED: 'Damaged meter', METER_REVERSED: 'Running backwards' };

export function WalkBook() {
  const { code, hasRole } = useZone();
  const [params, setParams] = useSearchParams();
  const period = thisPeriod();
  const accounts = useLiveQuery(() => db.accounts.where('zoneCode').equals(code).toArray(), [code], []);
  const readings = useLiveQuery(() => db.readings.where('[zoneCode+period]').equals([code, period]).toArray(), [code, period], []);
  const books = [...new Set(accounts.map((a) => a.bookCode))].sort();
  const book = params.get('book') ?? books[0] ?? '';
  const route = accounts.filter((a) => a.bookCode === book).sort((a, b) => a.walkOrder - b.walkOrder);
  const readCodes = new Set(readings.map((r) => r.accountCode));
  const [open, setOpen] = useState<string | null>(null);
  const next = route.find((a) => a.status === 'ACTIVE' && !readCodes.has(a.code));

  if (!hasRole('METER_READER', 'SUPERVISOR')) return <Card><Empty>Your roles do not include METER_READER.</Empty></Card>;
  return (
    <>
      <Card title={`Walk book ${period}`} actions={
        <select value={book} onChange={(e) => setParams({ book: e.target.value })} style={{ width: 'auto' }}>
          {books.map((b) => <option key={b}>{b}</option>)}
        </select>
      }>
        {next ? <p className="muted">Next stop: <strong>#{next.walkOrder} {next.code}</strong></p> : <p className="muted">Book complete.</p>}
      </Card>
      {route.map((a) => {
        const r = readings.find((x) => x.accountCode === a.code);
        return (
          <Card key={a.code}>
            <div className="stop" onClick={() => !r && a.status === 'ACTIVE' && setOpen(open === a.code ? null : a.code)}>
              <span className="badge">{a.walkOrder}</span>
              <div style={{ flex: 1 }}>
                <strong>{a.code}</strong> <span className="tag">{a.customerClass}</span>
                <p className="muted">last {String(a.lastValue).padStart(a.dialDigits, '0')} · avg {a.avgM3} m³</p>
              </div>
              {a.status === 'DISCONNECTED' ? <span className="tag tag-danger">disconnected</span>
                : r ? <span className={`tag ${r.anomaly === 'NONE' ? 'tag-ok' : 'tag-warn'}`}>{r.estimated ? 'estimated' : `${r.m3} m³`}{r.rollover ? ' ↺' : ''} <PendingTag pending={r._pending} /></span>
                : <span className="tag">to read</span>}
            </div>
            {open === a.code && <ReadingForm account={a} period={period} onDone={() => setOpen(null)} />}
          </Card>
        );
      })}
    </>
  );
}

function ReadingForm({ account, period, onDone }: { account: Account; period: string; onDone: () => void }) {
  const { fmt } = useZone();
  const tariff = useLiveQuery(() => db.tariffs.get(account.customerClass), [account.customerClass]);
  const [flag, setFlag] = useState<ReadingFlag>('READ');
  const [value, setValue] = useState('');
  const [confirmed, setConfirmed] = useState(false);

  const preview = useMemo(() => {
    if (flag !== 'READ') return { m3: account.avgM3, estimated: true as const };
    if (value === '') return null;
    try {
      const c = consumptionBetween(account.lastValue, Number(value), account.dialDigits);
      return { ...c, anomaly: classifyUsage(c.m3, account.avgM3), estimated: false as const };
    } catch (e) {
      return { error: (e as Error).message };
    }
  }, [flag, value, account]);

  const bill = preview?.m3 !== undefined && tariff ? computeBill(tariff, preview.m3, account.sewerConnected) : null;
  const needsConfirm = preview && 'anomaly' in preview && preview.anomaly === 'HIGH_USE';
  const canSave = preview && !('error' in preview) && (!needsConfirm || confirmed);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!canSave || !preview || 'error' in preview) return;
    const input: ReadingInput = { id: crypto.randomUUID(), accountCode: account.code, period, readOn: today(), flag, value: flag === 'READ' ? Number(value) : null, confirmed };
    await db.transaction('rw', db.readings, db.outbox, async () => {
      await db.readings.put({ ...input, zoneCode: account.zoneCode, m3: preview.m3, rollover: 'rollover' in preview && preview.rollover, estimated: preview.estimated, anomaly: 'anomaly' in preview ? preview.anomaly : 'NONE', _pending: 1 });
      await syncManager.enqueue('reading', 'capture', input, { table: 'readings', id: input.id });
    });
    onDone();
  };

  return (
    <form className="form sheet" onSubmit={submit}>
      <div className="seg">
        {READING_FLAGS.map((f) => (
          <button type="button" key={f} className={flag === f ? 'on' : ''} onClick={() => setFlag(f)}>{FLAG_LABEL[f]}</button>
        ))}
      </div>
      {flag === 'READ' && (
        <Field label={`Register (${account.dialDigits} digits)`}>
          <input className="dial" inputMode="numeric" pattern="\d*" maxLength={account.dialDigits} value={value} onChange={(e) => { setValue(e.target.value.replace(/\D/g, '')); setConfirmed(false); }} autoFocus />
        </Field>
      )}
      {preview && 'error' in preview && <p className="error">{preview.error}</p>}
      {preview && 'm3' in preview && (
        <p className="muted">
          {preview.estimated ? `Estimated at ${preview.m3} m³ (average)` : `${preview.m3} m³ used`}
          {'rollover' in preview && preview.rollover && ' · dial rolled over'}
          {'anomaly' in preview && preview.anomaly !== 'NONE' && <span className="tag tag-warn"> {preview.anomaly.replace('_', ' ').toLowerCase()}</span>}
          {bill && <> · bill about <strong>{fmt(bill.total)}</strong></>}
        </p>
      )}
      {needsConfirm && (
        <label className="check"><input type="checkbox" checked={confirmed} onChange={(e) => setConfirmed(e.target.checked)} /> I re-read the dial and the value is correct</label>
      )}
      <button className="primary" disabled={!canSave}>Save reading</button>
    </form>
  );
}
