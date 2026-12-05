import { useLiveQuery } from 'dexie-react-hooks';
import { Link } from 'react-router-dom';
import { Card, Empty, Stat } from '../components/ui';
import { db } from '../db/local';
import { thisPeriod, useZone } from '../hooks/useZone';

export function Home() {
  const { code, zone, fmt } = useZone();
  const period = thisPeriod();
  const data = useLiveQuery(async () => {
    const accounts = await db.accounts.where('zoneCode').equals(code).toArray();
    const readings = await db.readings.where('[zoneCode+period]').equals([code, period]).toArray();
    const requests = (await db.requests.where('zoneCode').equals(code).toArray()).filter((r) => r.status !== 'CLOSED');
    const books = [...new Set(accounts.map((a) => a.bookCode))].sort();
    return { accounts, readings, requests, books };
  }, [code, period]);
  if (!zone || !data) return <Card><Empty>Zone {code} is not on this device yet. Connect once to download it.</Empty></Card>;
  const { accounts, readings, requests, books } = data;
  const arrears = accounts.reduce((s, a) => s + a.arrears, 0);
  const disconnected = accounts.filter((a) => a.status === 'DISCONNECTED').length;
  const anomalies = readings.filter((r) => r.anomaly !== 'NONE').length;
  const done = (book: string) => readings.filter((r) => accounts.find((a) => a.code === r.accountCode)?.bookCode === book).length;
  return (
    <>
      <section className="hero">
        <span>Readings for {period}</span>
        <strong>{readings.length} / {accounts.filter((a) => a.status === 'ACTIVE').length}</strong>
        <div className="meter"><i style={{ width: `${(readings.length / Math.max(1, accounts.length)) * 100}%` }} /></div>
      </section>
      <div className="grid">
        <Stat label="Accounts" value={accounts.length} />
        <Stat label="Arrears" value={fmt(arrears)} tone={arrears ? 'warn' : 'ok'} />
        <Stat label="Disconnected" value={disconnected} tone={disconnected ? 'danger' : undefined} />
        <Stat label="Usage alerts" value={anomalies} tone={anomalies ? 'warn' : undefined} />
        <Stat label="Open requests" value={requests.length} />
      </div>
      <Card title="Walk books">
        <ul className="list">
          {books.map((b) => {
            const total = accounts.filter((a) => a.bookCode === b && a.status === 'ACTIVE').length;
            return (
              <li key={b}>
                <span><strong>{b}</strong> <span className="muted">{done(b)} of {total} read</span></span>
                <Link to={`/walk?book=${b}`}><button className="primary">Walk</button></Link>
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
