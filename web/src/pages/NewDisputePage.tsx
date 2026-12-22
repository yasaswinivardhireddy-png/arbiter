import { useRef, useState, type FormEvent } from 'react';
import { useNavigate } from 'react-router';
import { api, ApiError, type Reason } from '../api.ts';
import { useSession } from '../auth.tsx';
import { label, toMinor } from '../format.ts';

const REASONS: Reason[] = ['ITEM_NOT_RECEIVED', 'NOT_AS_DESCRIBED', 'UNAUTHORIZED', 'DUPLICATE_CHARGE', 'OTHER'];
const MERCHANTS = [
  { id: 'm-lumen', name: 'Lumen Electronics' },
  { id: 'm-fern', name: 'Fern & Co' },
];

export function validate(f: { transactionId: string; amount: string; description: string }): Record<string, string> {
  const errors: Record<string, string> = {};
  if (!/^[A-Za-z0-9_-]{1,64}$/.test(f.transactionId.trim())) errors.transactionId = 'Use the transaction ID from your receipt (letters, digits, - or _).';
  if (toMinor(f.amount) === null) errors.amount = 'Enter an amount like 49.99.';
  if (f.description.trim().length < 10) errors.description = 'Tell us what happened (at least 10 characters).';
  else if (f.description.length > 4000) errors.description = 'Keep it under 4,000 characters.';
  return errors;
}

export default function NewDisputePage() {
  const { token } = useSession();
  const navigate = useNavigate();
  const [form, setForm] = useState({ transactionId: '', merchantId: 'm-lumen', amount: '', currency: 'USD', reason: 'ITEM_NOT_RECEIVED' as Reason, description: '' });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [failure, setFailure] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  // One key per intended dispute: resubmitting after a network error replays instead of duplicating.
  const key = useRef(crypto.randomUUID());

  const set = (k: keyof typeof form) => (e: { target: { value: string } }) => {
    setForm((f) => ({ ...f, [k]: e.target.value }));
    key.current = crypto.randomUUID();
  };

  async function submit(e: FormEvent) {
    e.preventDefault();
    const found = validate(form);
    setErrors(found);
    if (Object.keys(found).length) return;
    setBusy(true);
    setFailure(null);
    try {
      const { data } = await api.create(
        token,
        { transactionId: form.transactionId.trim(), merchantId: form.merchantId, amountMinor: toMinor(form.amount)!, currency: form.currency, reason: form.reason, description: form.description.trim() },
        key.current,
      );
      navigate(`/disputes/${data.id}`);
    } catch (err) {
      setFailure(err instanceof ApiError && err.code === 'dispute_exists' ? 'There is already a dispute for this transaction.' : (err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const field = (name: string) => ({ id: name, 'aria-invalid': Boolean(errors[name]), 'aria-describedby': errors[name] ? `${name}-err` : undefined });
  // Errors sit outside the <label> so they are announced as a description, not appended to the field's name.
  const err = (name: string) => errors[name] && <span id={`${name}-err`} className="field-error">{errors[name]}</span>;

  return (
    <form className="card form" onSubmit={submit} noValidate aria-labelledby="new-h">
      <h1 id="new-h">Open a dispute</h1>
      <div className="field">
        <label htmlFor="transactionId">Transaction ID</label>
        <input value={form.transactionId} onChange={set('transactionId')} {...field('transactionId')} />
        {err('transactionId')}
      </div>
      <div className="row">
        <label>
          Seller
          <select value={form.merchantId} onChange={set('merchantId')}>
            {MERCHANTS.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name}
              </option>
            ))}
          </select>
        </label>
        <div className="field">
          <label htmlFor="amount">Amount</label>
          <input inputMode="decimal" value={form.amount} onChange={set('amount')} {...field('amount')} />
          {err('amount')}
        </div>
        <label>
          Currency
          <select value={form.currency} onChange={set('currency')}>
            {['USD', 'EUR', 'GBP', 'INR'].map((c) => (
              <option key={c}>{c}</option>
            ))}
          </select>
        </label>
      </div>
      <label>
        Reason
        <select value={form.reason} onChange={set('reason')}>
          {REASONS.map((r) => (
            <option key={r} value={r}>
              {label(r)}
            </option>
          ))}
        </select>
      </label>
      <div className="field">
        <label htmlFor="description">What happened?</label>
        <textarea rows={6} value={form.description} onChange={set('description')} {...field('description')} />
        {err('description')}
      </div>
      <p className="muted small">Card numbers, emails and phone numbers are removed before any AI model sees your description.</p>
      {failure && (
        <div className="error" role="alert">
          {failure}
        </div>
      )}
      <button type="submit" disabled={busy}>
        {busy ? 'Submitting…' : 'Submit dispute'}
      </button>
    </form>
  );
}
