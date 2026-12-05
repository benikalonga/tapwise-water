import { useLiveQuery } from 'dexie-react-hooks';
import { useState, type FormEvent } from 'react';
import { PAYMENT_CHANNELS, allocatePayment, toMinor, type PaymentInput } from '@tapwise/shared';
import { Card, Empty, Field, PendingTag } from '../components/ui';
import { db } from '../db/local';
import { today, useZone } from '../hooks/useZone';
import { syncManager } from '../sync/manager';

export function Receipt() {
  const { code, zone, fmt, hasRole } = useZone();
  const [account, setAccount] = useState('');
  const [amount, setAmount] = useState('');
  const [channel, setChannel] = useState<(typeof PAYMENT_CHANNELS)[number]>('CASH');
  const [reference, setReference] = useState('');
  const accounts = useLiveQuery(() => db.accounts.where('zoneCode').equals(code).sortBy('code'), [code], []);
  const bills = useLiveQuery(() => (account ? db.bills.where('accountCode').equals(account).toArray() : []), [account], []);
  const recent = useLiveQuery(() => db.payments.where('[zoneCode+paidOn]').equals([code, today()]).toArray(), [code], []);
  const open = bills.filter((b) => b.paid < b.total).map((b) => ({ id: b.id, period: b.period, balance: b.total - b.paid }));

  let minor = 0;
  let plan: ReturnType<typeof allocatePayment> | null = null;
  try {
    minor = amount ? toMinor(amount, zone?.currency ?? 'USD') : 0;
    if (minor > 0) plan = allocatePayment(minor, open);
  } catch {
    plan = null;
  }

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!plan) return;
    const input: PaymentInput = { id: crypto.randomUUID(), accountCode: account, amount: minor, channel, reference: reference.toUpperCase(), paidOn: today() };
    await db.transaction('rw', db.payments, db.outbox, async () => {
      await db.payments.put({ ...input, zoneCode: code, _pending: 1 });
      await syncManager.enqueue('payment', 'receipt', input, { table: 'payments', id: input.id });
    });
    setAmount('');
    setReference('');
  };

  if (!hasRole('CASHIER', 'SUPERVISOR')) return <Card><Empty>Your roles do not include CASHIER.</Empty></Card>;
  const total = recent.reduce((s, p) => s + p.amount, 0);
  return (
    <>
      <Card title="Take a payment">
        <form className="form" onSubmit={submit}>
          <Field label="Account">
            <select value={account} onChange={(e) => setAccount(e.target.value)} required>
              <option value="">Choose…</option>
              {accounts.map((a) => <option key={a.code} value={a.code}>{a.code} · owes {fmt(a.arrears)}</option>)}
            </select>
          </Field>
          {account && (
            <ul className="list">
              {open.length === 0 && <Empty>No open bills. A payment becomes credit.</Empty>}
              {open.map((b) => <li key={b.id}><span>{b.period}</span><span className="num">{fmt(b.balance)}</span></li>)}
            </ul>
          )}
          <Field label="Amount"><input inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} required /></Field>
          <Field label="Channel">
            <div className="seg">
              {PAYMENT_CHANNELS.map((c) => <button type="button" key={c} className={channel === c ? 'on' : ''} onClick={() => setChannel(c)}>{c.replace('_', ' ').toLowerCase()}</button>)}
            </div>
          </Field>
          <Field label="Reference" hint="Receipt book or transaction code. Never a phone number."><input value={reference} onChange={(e) => setReference(e.target.value)} pattern="[A-Za-z0-9_-]{0,40}" /></Field>
          {plan && (
            <p className="muted">
              {plan.allocations.map((a) => `${open.find((b) => b.id === a.billId)?.period}: ${fmt(a.amount)}`).join(' · ')}
              {plan.credit > 0 && ` · credit ${fmt(plan.credit)}`}
            </p>
          )}
          <button className="primary" disabled={!account || !plan}>Receipt {plan ? fmt(minor) : ''}</button>
        </form>
      </Card>
      <Card title={`Today · ${fmt(total)}`}>
        {recent.length === 0 && <Empty>No receipts yet today.</Empty>}
        <ul className="list">
          {recent.map((p) => <li key={p.id}><span>{p.accountCode} <span className="tag">{p.channel}</span> <PendingTag pending={p._pending} /></span><span className="num">{fmt(p.amount)}</span></li>)}
        </ul>
      </Card>
    </>
  );
}
