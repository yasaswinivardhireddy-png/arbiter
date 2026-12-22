import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { AppRoutes } from './App.tsx';
import { AuthProvider } from './auth.tsx';
import type { Dispute, Session } from './api.ts';

const agent: Session = { token: 't-agent', user: { sub: 'agent-kim', role: 'AGENT', name: 'Kim' } };
const buyer: Session = { token: 't-buyer', user: { sub: 'buyer-ana', role: 'BUYER', name: 'Ana' } };

const dispute: Dispute = {
  id: 'dsp_1',
  transactionId: 'txn-42',
  buyerId: 'buyer-ana',
  merchantId: 'm-lumen',
  amountMinor: 189900,
  currency: 'USD',
  reason: 'ITEM_NOT_RECEIVED',
  description: 'Headphones never arrived.',
  status: 'UNDER_REVIEW',
  triage: { category: 'ITEM_NOT_RECEIVED', priority: 'HIGH', suggestedAction: 'REQUEST_EVIDENCE', rationale: 'No delivery scan for 3 weeks.', confidence: 0.82, source: 'llm', model: 'openai-compatible:gpt-4o-mini', latencyMs: 640 },
  evidence: [],
  timeline: [{ type: 'CREATED', actorId: 'buyer-ana', role: 'BUYER', to: 'OPEN', at: '2026-01-01T10:00:00Z' }],
  version: 3,
  createdAt: '2026-01-01T10:00:00Z',
  updatedAt: '2026-01-01T10:00:00Z',
  respondBy: '2099-01-01T00:00:00Z',
};

type Handler = (url: string, init: RequestInit) => { status: number; body?: unknown; headers?: Record<string, string> };

function stubFetch(handler: Handler) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init: RequestInit = {}) => {
    calls.push({ url, init });
    const r = handler(url, init);
    return new Response(r.body === undefined ? null : JSON.stringify(r.body), { status: r.status, headers: { 'content-type': 'application/json', ...r.headers } });
  }));
  return calls;
}

function renderAt(path: string, session?: Session) {
  if (session) sessionStorage.setItem('arbiter.session', JSON.stringify(session));
  return render(
    <MemoryRouter initialEntries={[path]}>
      <AuthProvider>
        <AppRoutes />
      </AuthProvider>
    </MemoryRouter>,
  );
}

describe('pages', () => {
  it('redirects to login and signs in', async () => {
    const calls = stubFetch((url) =>
      url === '/api/auth/login' ? { status: 200, body: buyer } : url.startsWith('/api/disputes/stats') ? { status: 200, body: { byStatus: [], byReason: [], overdue: 0 } } : { status: 200, body: { items: [] } },
    );
    renderAt('/disputes');
    await userEvent.type(await screen.findByLabelText('Email'), 'ana@buyer.test');
    await userEvent.type(screen.getByLabelText('Password'), 'pw');
    await userEvent.click(screen.getByRole('button', { name: 'Sign in' }));
    expect(await screen.findByRole('heading', { name: 'Your disputes' })).toBeInTheDocument();
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({ email: 'ana@buyer.test', password: 'pw' });
  });

  it('lists disputes with stats and paginates with the cursor', async () => {
    const calls = stubFetch((url) => {
      if (url.startsWith('/api/disputes/stats')) return { status: 200, body: { byStatus: [{ status: 'OPEN', count: 7, amountMinor: 1 }], byReason: [], overdue: 2 } };
      if (url.includes('cursor=c1')) return { status: 200, body: { items: [{ ...dispute, id: 'dsp_2', transactionId: 'txn-43' }] } };
      return { status: 200, body: { items: [dispute], nextCursor: 'c1' } };
    });
    renderAt('/disputes', agent);
    expect(await screen.findByRole('link', { name: 'txn-42' })).toBeInTheDocument();
    expect(screen.getByText('$1,899.00')).toBeInTheDocument();
    expect(screen.getByText('Overdue').previousSibling).toHaveTextContent('2');
    await userEvent.click(screen.getByRole('button', { name: 'Load more' }));
    expect(await screen.findByRole('link', { name: 'txn-43' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Load more' })).not.toBeInTheDocument();
    expect(calls.some((c) => c.url.includes('cursor=c1'))).toBe(true);
  });

  it('shows AI triage as advice and sends the ETag with agent actions', async () => {
    const calls = stubFetch((url, init) => {
      if (init.method === 'POST' && url.endsWith('/actions')) return { status: 200, body: { ...dispute, status: 'WAITING_FOR_SELLER', version: 4 }, headers: { etag: '"4"' } };
      return { status: 200, body: dispute, headers: { etag: '"3"' } };
    });
    renderAt('/disputes/dsp_1', agent);
    expect(await screen.findByText('No delivery scan for 3 weeks.')).toBeInTheDocument();
    expect(screen.getByTestId('triage-source')).toHaveTextContent('advisory only');
    const suggested = screen.getByRole('button', { name: /Request evidence from seller/ });
    expect(suggested).toHaveTextContent('suggested');
    expect(screen.getByRole('button', { name: /Resolve for seller/ })).not.toHaveTextContent('suggested');
    await userEvent.click(suggested);
    expect(await screen.findByText(/done\./)).toBeInTheDocument();
    const act = calls.find((c) => c.url.endsWith('/actions'))!;
    expect(new Headers(act.init.headers).get('if-match')).toBe('"3"');
    expect(screen.queryByRole('button', { name: /Resolve for buyer/ })).not.toBeInTheDocument();
  });

  it('explains a concurrent edit (412) and reloads the latest version', async () => {
    let gets = 0;
    stubFetch((url, init) => {
      if (init.method === 'POST') return { status: 412, body: { code: 'version_mismatch', detail: 'stale' } };
      gets++;
      return { status: 200, body: { ...dispute, version: 2 + gets }, headers: { etag: `"${2 + gets}"` } };
    });
    renderAt('/disputes/dsp_1', agent);
    await userEvent.click(await screen.findByRole('button', { name: /Resolve for seller/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Someone else updated this dispute');
    await waitFor(() => expect(gets).toBe(2));
  });

  it('new dispute form validates and reuses one idempotency key per submission', async () => {
    const calls = stubFetch((url, init) => {
      if (init.method === 'POST') return { status: 503, body: { code: 'upstream_unavailable', detail: 'Disputes service is unavailable' } };
      return { status: 200, body: { items: [] } };
    });
    renderAt('/disputes/new', buyer);
    await userEvent.click(await screen.findByRole('button', { name: 'Submit dispute' }));
    expect(screen.getByText(/Enter an amount/)).toBeInTheDocument();
    expect(calls.filter((c) => c.init.method === 'POST')).toHaveLength(0);

    await userEvent.type(screen.getByLabelText('Transaction ID'), 'txn-9');
    await userEvent.type(screen.getByLabelText('Amount'), '49.99');
    await userEvent.type(screen.getByLabelText('What happened?'), 'The parcel never arrived at my address.');
    await userEvent.click(screen.getByRole('button', { name: 'Submit dispute' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('unavailable');
    await userEvent.click(screen.getByRole('button', { name: 'Submit dispute' }));
    await waitFor(() => expect(calls.filter((c) => c.init.method === 'POST')).toHaveLength(2));
    const [a, b] = calls.filter((c) => c.init.method === 'POST').map((c) => new Headers(c.init.headers).get('idempotency-key'));
    expect(a).toBeTruthy();
    expect(a).toBe(b);
    const body = JSON.parse(String(calls.find((c) => c.init.method === 'POST')!.init.body));
    expect(body).toMatchObject({ transactionId: 'txn-9', amountMinor: 4999, merchantId: 'm-lumen', reason: 'ITEM_NOT_RECEIVED' });
  });
});
