import { useEffect, useState, type FormEvent } from 'react';
import { Link, useParams } from 'react-router';
import { api, ApiError, type Dispute } from '../api.ts';
import { availableActions, canAddEvidence } from '../actions.ts';
import { useSession } from '../auth.tsx';
import { StatusBadge, TriageCard } from '../components/Badges.tsx';
import { ErrorNote, Loading } from '../components/Layout.tsx';
import { Timeline } from '../components/Timeline.tsx';
import { deadline, label, money, when } from '../format.ts';
import { useResource } from '../useResource.ts';

const EVIDENCE_TYPES = ['TRACKING', 'RECEIPT', 'COMMUNICATION', 'PHOTO', 'REFUND_PROOF', 'OTHER'];

export default function DisputeDetailPage() {
  const { id = '' } = useParams();
  const { token, user } = useSession();
  const loaded = useResource(() => api.get(token, id), [token, id]);
  const [current, setCurrent] = useState<{ data: Dispute; etag: string } | null>(null);
  const [note, setNote] = useState('');
  const [evidence, setEvidence] = useState({ type: 'TRACKING', note: '' });
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ kind: 'error' | 'ok'; text: string } | null>(null);

  useEffect(() => {
    if (loaded.data) setCurrent({ data: loaded.data.data, etag: loaded.data.etag ?? `"${loaded.data.data.version}"` });
  }, [loaded.data]);

  // New cases are triaged in the background; poll briefly until the suggestion lands.
  const waitingForTriage = Boolean(current && !current.data.triage && ['OPEN', 'UNDER_REVIEW', 'WAITING_FOR_SELLER'].includes(current.data.status));
  const reload = loaded.reload;
  useEffect(() => {
    if (!waitingForTriage) return;
    const timer = setTimeout(reload, 1500);
    return () => clearTimeout(timer);
  }, [waitingForTriage, reload, loaded.data]);

  if (loaded.error && !current) return <ErrorNote error={loaded.error} retry={loaded.reload} />;
  if (!current) return <Loading what="the dispute" />;
  const d = current.data;

  async function run(name: string, op: () => Promise<{ data: Dispute; etag: string | null }>, ok: string) {
    setBusy(name);
    setMessage(null);
    try {
      const r = await op();
      setCurrent({ data: r.data, etag: r.etag ?? `"${r.data.version}"` });
      setMessage({ kind: 'ok', text: ok });
      return true;
    } catch (err) {
      if (err instanceof ApiError && (err.status === 412 || err.code === 'invalid_transition')) {
        setMessage({ kind: 'error', text: 'Someone else updated this dispute while you were looking at it. The latest version is shown; please check it and try again.' });
        loaded.reload();
      } else {
        setMessage({ kind: 'error', text: (err as Error).message });
      }
      return false;
    } finally {
      setBusy(null);
    }
  }

  const actions = availableActions(user.role, d.status);
  const due = deadline(d.respondBy);

  async function submitEvidence(e: FormEvent) {
    e.preventDefault();
    if (!evidence.note.trim()) return;
    if (await run('evidence', () => api.evidence(token, d.id, current!.etag, evidence.type, evidence.note.trim()), 'Evidence added.')) {
      setEvidence((x) => ({ ...x, note: '' }));
    }
  }

  return (
    <div className="detail">
      <Link to="/disputes" className="back">
        ← All disputes
      </Link>
      <div className="page-head">
        <h1>
          {label(d.reason)} · {money(d.amountMinor, d.currency)}
        </h1>
        <StatusBadge status={d.status} />
      </div>
      <p className="muted">
        Transaction {d.transactionId} · seller {d.merchantId} · opened {when(d.createdAt)}
        {['OPEN', 'UNDER_REVIEW', 'WAITING_FOR_SELLER'].includes(d.status) && <> · seller response {due.text}</>}
      </p>

      {message && (
        <div className={message.kind === 'error' ? 'error' : 'ok'} role={message.kind === 'error' ? 'alert' : 'status'}>
          {message.text}
        </div>
      )}

      <div className="grid">
        <div className="col">
          <section className="card" aria-labelledby="desc-h">
            <h2 id="desc-h">Buyer's description</h2>
            <p className="description">{d.description}</p>
          </section>

          {user.role === 'AGENT' || d.triage ? (
            <TriageCard
              triage={d.triage}
              busy={busy === 'triage'}
              onRetriage={user.role === 'AGENT' ? () => void run('triage', () => api.retriage(token, d.id), 'Triage refreshed.') : undefined}
            />
          ) : null}

          {actions.length > 0 && (
            <section className="card" aria-labelledby="act-h">
              <h2 id="act-h">Actions</h2>
              <label>
                Note (optional)
                <input value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
              </label>
              <div className="actions">
                {actions.map((a) => (
                  <button
                    key={a.action}
                    type="button"
                    className={a.tone === 'danger' ? 'danger' : a.tone === 'neutral' ? 'secondary' : undefined}
                    disabled={busy !== null}
                    onClick={async () => {
                      if (await run(a.action, () => api.act(token, d.id, current.etag, a.action, note.trim() || undefined), `${a.label}: done.`)) setNote('');
                    }}
                  >
                    {busy === a.action ? 'Working…' : a.label}
                    {d.triage?.suggestedAction === a.action && user.role === 'AGENT' && <span className="hint"> · suggested</span>}
                  </button>
                ))}
              </div>
            </section>
          )}

          {canAddEvidence(user.role, d.status) && (
            <form className="card" onSubmit={submitEvidence} aria-labelledby="ev-h">
              <h2 id="ev-h">Add evidence</h2>
              <div className="row">
                <label>
                  Type
                  <select value={evidence.type} onChange={(e) => setEvidence((x) => ({ ...x, type: e.target.value }))}>
                    {EVIDENCE_TYPES.map((t) => (
                      <option key={t} value={t}>
                        {label(t)}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="grow">
                  Details
                  <input value={evidence.note} maxLength={2000} onChange={(e) => setEvidence((x) => ({ ...x, note: e.target.value }))} required />
                </label>
              </div>
              <button type="submit" disabled={busy !== null}>
                {busy === 'evidence' ? 'Adding…' : 'Add evidence'}
              </button>
            </form>
          )}
        </div>

        <div className="col">
          {(d.evidence?.length ?? 0) > 0 && (
            <section className="card" aria-labelledby="evl-h">
              <h2 id="evl-h">Evidence</h2>
              <ul className="evidence">
                {d.evidence!.map((e, i) => (
                  <li key={`${e.at}-${i}`}>
                    <strong>{label(e.type)}</strong> <span className="muted small">from {e.role.toLowerCase()} · {when(e.at)}</span>
                    <div>{e.note}</div>
                  </li>
                ))}
              </ul>
            </section>
          )}
          <section className="card" aria-labelledby="tl-h">
            <h2 id="tl-h">Timeline</h2>
            <Timeline events={d.timeline ?? []} />
          </section>
        </div>
      </div>
    </div>
  );
}
