import { useEffect, useState, type FormEvent } from 'react';
import { Card, Empty, Field, Stat } from '../components/ui';
import { db } from '../db/local';
import { thisPeriod, useZone } from '../hooks/useZone';
import { apiGet } from '../sync/api';
import { syncManager } from '../sync/manager';

interface Balance { producedM3: number; billedM3: number; estimatedM3: number; kioskM3: number; nrwBps: number }
interface Candidate { accountCode: string; bookCode: string; arrears: number; oldestDueOn: string }

/** Server reports need a connection; everything else in the app works offline. */
export function Reports() {
  const { code, fmt, hasRole } = useZone();
  const [period, setPeriod] = useState(thisPeriod());
  const [balance, setBalance] = useState<Balance | null>(null);
  const [rows, setRows] = useState<Candidate[]>([]);
  const [error, setError] = useState('');
  const [produced, setProduced] = useState('');

  useEffect(() => {
    setError('');
    Promise.all([
      apiGet<Balance>(`/reports/water-balance?zone=${code}&period=${period}`).then(setBalance),
      apiGet<{ rows: Candidate[] }>(`/reports/disconnections?zone=${code}`).then((r) => setRows(r.rows)),
    ]).catch((e: Error) => setError(navigator.onLine ? e.message : 'Reports need a connection.'));
  }, [code, period]);

  const record = async (e: FormEvent) => {
    e.preventDefault();
    const data = { zoneCode: code, period, producedM3: Number(produced) };
    await db.transaction('rw', db.production, db.outbox, async () => {
      await db.production.put({ id: `${code}:${period}`, ...data });
      await syncManager.enqueue('zone', 'recordProduction', data);
    });
    setProduced('');
  };

  return (
    <>
      <Card title="Water balance" actions={<input type="month" value={period} onChange={(e) => setPeriod(e.target.value)} style={{ width: 'auto' }} />}>
        {error && <p className="error">{error}</p>}
        {balance && (
          <div className="grid">
            <Stat label="Produced" value={`${balance.producedM3} m³`} />
            <Stat label="Billed" value={`${balance.billedM3} m³`} />
            <Stat label="of which estimated" value={`${balance.estimatedM3} m³`} />
            <Stat label="Kiosks" value={`${balance.kioskM3} m³`} />
            <Stat label="Non-revenue" value={`${(balance.nrwBps / 100).toFixed(1)}%`} tone={balance.nrwBps > 3_000 ? 'danger' : balance.nrwBps > 2_000 ? 'warn' : 'ok'} />
          </div>
        )}
        {hasRole('SUPERVISOR') && (
          <form className="row" onSubmit={record} style={{ marginTop: '0.75rem' }}>
            <Field label="Bulk meter production (m³)"><input inputMode="numeric" value={produced} onChange={(e) => setProduced(e.target.value.replace(/\D/g, ''))} required /></Field>
            <button className="primary">Save</button>
          </form>
        )}
      </Card>
      <Card title="Disconnection list">
        {rows.length === 0 && <Empty>No account meets the disconnection rule.</Empty>}
        <table>
          <thead><tr><th>Account</th><th>Book</th><th>Oldest due</th><th className="num">Arrears</th></tr></thead>
          <tbody>{rows.map((r) => <tr key={r.accountCode}><td>{r.accountCode}</td><td>{r.bookCode}</td><td>{r.oldestDueOn}</td><td className="num">{fmt(r.arrears)}</td></tr>)}</tbody>
        </table>
      </Card>
    </>
  );
}
