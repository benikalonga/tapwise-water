import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { REQUEST_FLOW, REQUEST_TYPES, nextStatus, type RequestOpenInput, type RequestType } from '@tapwise/shared';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db, type ServiceRequest } from '../db/local';
import { today, useZone } from '../hooks/useZone';
import { syncManager } from '../sync/manager';

export function Requests() {
  const { code, hasRole } = useZone();
  const requests = useLiveQuery(() => db.requests.where('zoneCode').equals(code).reverse().sortBy('openedOn'), [code], []);
  const accounts = useLiveQuery(() => db.accounts.where('zoneCode').equals(code).sortBy('code'), [code], []);
  const [type, setType] = useState<RequestType>('NEW_CONNECTION');
  const [account, setAccount] = useState('');
  const [siteRef, setSiteRef] = useState('PLOT_REF');
  const [showClosed, setShowClosed] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    const input: RequestOpenInput = { id: crypto.randomUUID(), type, zoneCode: code, accountCode: type === 'NEW_CONNECTION' ? null : account, siteRef: (type === 'NEW_CONNECTION' ? siteRef : account).toUpperCase(), openedOn: today() };
    await db.transaction('rw', db.requests, db.outbox, async () => {
      await db.requests.put({ ...input, status: 'SUBMITTED', history: [], _pending: 1 });
      await syncManager.enqueue('request', 'open', input, { table: 'requests', id: input.id });
    });
  };

  const advance = async (r: ServiceRequest) => {
    const to = nextStatus(r.type, r.status);
    if (!to) return;
    await db.transaction('rw', db.requests, db.outbox, async () => {
      await db.requests.update(r.id, { status: to, _pending: 1 });
      await syncManager.enqueue('request', 'advance', { id: r.id, from: r.status, on: today() });
    });
  };

  const list = requests.filter((r) => showClosed || r.status !== 'CLOSED');
  return (
    <>
      {hasRole('SUPERVISOR', 'CASHIER') && (
        <Card title="New request">
          <form className="form" onSubmit={submit}>
            <Field label="Type">
              <select value={type} onChange={(e) => setType(e.target.value as RequestType)}>{REQUEST_TYPES.map((t) => <option key={t}>{t}</option>)}</select>
            </Field>
            {type === 'NEW_CONNECTION' ? (
              <Field label="Plot or site code" hint="A survey reference such as PLOT_REF. Do not type an address.">
                <input value={siteRef} onChange={(e) => setSiteRef(e.target.value.toUpperCase())} pattern="[A-Z0-9_-]{1,40}" required />
              </Field>
            ) : (
              <Field label="Account">
                <select value={account} onChange={(e) => setAccount(e.target.value)} required>
                  <option value="">Choose…</option>
                  {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · {a.status.toLowerCase()}</option>)}
                </select>
              </Field>
            )}
            <button className="primary">Open request</button>
          </form>
        </Card>
      )}
      <Card title="Requests" actions={<label className="check"><input type="checkbox" checked={showClosed} onChange={(e) => setShowClosed(e.target.checked)} /> closed</label>}>
        {list.length === 0 && <Empty>No requests.</Empty>}
        <ul className="list">
          {list.map((r) => {
            const flow = REQUEST_FLOW[r.type];
            const to = nextStatus(r.type, r.status);
            return (
              <li key={r.id}>
                <div style={{ flex: 1 }}>
                  <strong>{r.type.replace('_', ' ').toLowerCase()}</strong> <span className="muted">{r.accountCode ?? r.siteRef} · {r.openedOn}</span> <PendingTag pending={r._pending} />
                  <div className="steps">{flow.map((s) => <i key={s} className={flow.indexOf(s) <= flow.indexOf(r.status) ? 'done' : ''} title={s} />)}</div>
                  <span className="muted">{r.status}</span>
                </div>
                {to && hasRole('SUPERVISOR') && <button onClick={() => void advance(r)}>→ {to.toLowerCase()}</button>}
              </li>
            );
          })}
        </ul>
      </Card>
    </>
  );
}
