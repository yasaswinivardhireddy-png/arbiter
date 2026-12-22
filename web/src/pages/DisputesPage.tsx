import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router';
import { api, type Dispute, type Stats, type Status } from '../api.ts';
import { useSession } from '../auth.tsx';
import { PriorityBadge, StatusBadge } from '../components/Badges.tsx';
import { ErrorNote, Loading } from '../components/Layout.tsx';
import { deadline, label, money } from '../format.ts';
import { useResource } from '../useResource.ts';

const FILTERS: Array<{ value: '' | Status; text: string }> = [
  { value: '', text: 'All' },
  { value: 'OPEN', text: 'Open' },
  { value: 'UNDER_REVIEW', text: 'Under review' },
  { value: 'WAITING_FOR_SELLER', text: 'Waiting for seller' },
  { value: 'RESOLVED_BUYER_FAVOR', text: 'Resolved · buyer' },
  { value: 'RESOLVED_SELLER_FAVOR', text: 'Resolved · seller' },
  { value: 'WITHDRAWN', text: 'Withdrawn' },
];

function StatsBar({ stats }: { stats: Stats }) {
  const count = (s: Status) => stats.byStatus.find((b) => b.status === s)?.count ?? 0;
  const tiles = [
    { name: 'Open', value: count('OPEN') },
    { name: 'Under review', value: count('UNDER_REVIEW') },
    { name: 'Waiting for seller', value: count('WAITING_FOR_SELLER') },
    { name: 'Overdue', value: stats.overdue, alert: stats.overdue > 0 },
  ];
  return (
    <ul className="stats" aria-label="Case load">
      {tiles.map((t) => (
        <li key={t.name} className={t.alert ? 'alert' : undefined}>
          <span className="stat-value">{t.value.toLocaleString()}</span>
          <span className="muted small">{t.name}</span>
        </li>
      ))}
    </ul>
  );
}

export default function DisputesPage() {
  const { token, user } = useSession();
  const [params, setParams] = useSearchParams();
  const status = (params.get('status') ?? '') as '' | Status;
  const stats = useResource(() => api.stats(token), [token]);
  const first = useResource(() => api.list(token, { status: status || undefined }), [token, status]);
  const [extra, setExtra] = useState<{ items: Dispute[]; cursor?: string; loading: boolean; error?: Error }>({ items: [], loading: false });

  // Changing the filter starts a fresh page sequence.
  useEffect(() => setExtra({ items: [], loading: false }), [status]);

  const items = [...(first.data?.items ?? []), ...extra.items];
  const cursor = extra.items.length ? extra.cursor : first.data?.nextCursor;

  async function more() {
    if (!cursor) return;
    setExtra((x) => ({ ...x, loading: true, error: undefined }));
    try {
      const page = await api.list(token, { status: status || undefined, cursor });
      setExtra((x) => ({ items: [...x.items, ...page.items], cursor: page.nextCursor, loading: false }));
    } catch (e) {
      setExtra((x) => ({ ...x, loading: false, error: e as Error }));
    }
  }

  return (
    <>
      <div className="page-head">
        <h1>{user.role === 'AGENT' ? 'Dispute queue' : user.role === 'MERCHANT' ? 'Disputes against your store' : 'Your disputes'}</h1>
        {user.role === 'BUYER' && (
          <Link className="button" to="/disputes/new">
            Open a dispute
          </Link>
        )}
      </div>
      {stats.data && <StatsBar stats={stats.data} />}

      <div className="filters" role="group" aria-label="Filter by status">
        {FILTERS.map((f) => (
          <button
            key={f.value}
            type="button"
            className={f.value === status ? 'chip active' : 'chip'}
            aria-pressed={f.value === status}
            onClick={() => setParams(f.value ? { status: f.value } : {})}
          >
            {f.text}
          </button>
        ))}
      </div>

      {first.error && <ErrorNote error={first.error} retry={first.reload} />}
      {first.loading && !first.data && <Loading what="disputes" />}
      {first.data && items.length === 0 && <p className="muted">No disputes here yet.</p>}

      {items.length > 0 && (
        <table className="cases">
          <thead>
            <tr>
              <th scope="col">Case</th>
              <th scope="col">Reason</th>
              <th scope="col" className="num">
                Amount
              </th>
              <th scope="col">Status</th>
              <th scope="col">Priority</th>
              <th scope="col">Seller response</th>
            </tr>
          </thead>
          <tbody>
            {items.map((d) => {
              const due = deadline(d.respondBy);
              const active = d.status === 'OPEN' || d.status === 'UNDER_REVIEW' || d.status === 'WAITING_FOR_SELLER';
              return (
                <tr key={d.id}>
                  <td>
                    <Link to={`/disputes/${d.id}`}>{d.transactionId}</Link>
                    <div className="muted small">{d.merchantId}</div>
                  </td>
                  <td>{label(d.reason)}</td>
                  <td className="num">{money(d.amountMinor, d.currency)}</td>
                  <td>
                    <StatusBadge status={d.status} />
                  </td>
                  <td>{d.triage ? <PriorityBadge priority={d.triage.priority} /> : <span className="muted small">triaging…</span>}</td>
                  <td className={active && due.overdue ? 'overdue' : undefined}>{active ? due.text : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
      {extra.error && <ErrorNote error={extra.error} retry={more} />}
      {cursor && (
        <button type="button" className="secondary more" onClick={more} disabled={extra.loading}>
          {extra.loading ? 'Loading…' : 'Load more'}
        </button>
      )}
    </>
  );
}
