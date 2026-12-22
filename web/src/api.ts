export type Role = 'BUYER' | 'MERCHANT' | 'AGENT';
export type Status = 'OPEN' | 'UNDER_REVIEW' | 'WAITING_FOR_SELLER' | 'RESOLVED_BUYER_FAVOR' | 'RESOLVED_SELLER_FAVOR' | 'WITHDRAWN';
export type Reason = 'ITEM_NOT_RECEIVED' | 'NOT_AS_DESCRIBED' | 'UNAUTHORIZED' | 'DUPLICATE_CHARGE' | 'OTHER';

export interface User {
  sub: string;
  role: Role;
  name: string;
  merchantId?: string;
}

export interface Session {
  token: string;
  user: User;
}

export interface Triage {
  category: Reason;
  priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT';
  suggestedAction: string;
  rationale: string;
  confidence: number;
  source: 'llm' | 'rules';
  model?: string;
  latencyMs: number;
  createdAt?: string;
}

export interface Evidence {
  type: string;
  note: string;
  submittedBy: string;
  role: string;
  at: string;
}

export interface TimelineEvent {
  type: string;
  actorId: string;
  role: string;
  from?: Status;
  to?: Status;
  note?: string;
  at: string;
}

export interface Dispute {
  id: string;
  transactionId: string;
  buyerId: string;
  merchantId: string;
  amountMinor: number;
  currency: string;
  reason: Reason;
  description: string;
  status: Status;
  triage?: Triage;
  evidence?: Evidence[];
  timeline?: TimelineEvent[];
  version: number;
  createdAt: string;
  updatedAt: string;
  respondBy: string;
}

export interface Bucket {
  count: number;
  amountMinor: number;
}

export interface Stats {
  byStatus: Array<Bucket & { status: Status }>;
  byReason: Array<Bucket & { reason: Reason }>;
  overdue: number;
}

export interface NewDispute {
  transactionId: string;
  merchantId: string;
  amountMinor: number;
  currency: string;
  reason: Reason;
  description: string;
}

export class ApiError extends Error {
  readonly status: number;
  readonly code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

let unauthorized: () => void = () => {};

/** Called when the gateway rejects the session token, so the app can sign the user out. */
export function onUnauthorized(handler: () => void) {
  unauthorized = handler;
}

async function call<T>(url: string, init: RequestInit & { token?: string } = {}): Promise<{ data: T; etag: string | null; status: number }> {
  const { token, ...rest } = init;
  const headers = new Headers(rest.headers);
  if (rest.body !== undefined) headers.set('content-type', 'application/json');
  if (token) headers.set('authorization', `Bearer ${token}`);
  const res = await fetch(url, { ...rest, headers });
  const text = await res.text();
  let body: unknown;
  try {
    body = text ? JSON.parse(text) : undefined;
  } catch {
    body = undefined;
  }
  if (!res.ok) {
    if (res.status === 401 && token) unauthorized();
    // Both the gateway and the Java service answer with RFC 9457 problem details plus a machine-readable code.
    const p = body as { code?: string; detail?: string } | undefined;
    throw new ApiError(res.status, p?.code ?? 'error', p?.detail ?? `Request failed (${res.status})`);
  }
  return { data: body as T, etag: res.headers.get('etag'), status: res.status };
}

const enc = encodeURIComponent;

export const api = {
  login: (email: string, password: string) =>
    call<Session>('/api/auth/login', { method: 'POST', body: JSON.stringify({ email, password }) }).then((r) => r.data),

  list: (token: string, params: { status?: string; cursor?: string; limit?: number } = {}) => {
    const q = new URLSearchParams();
    if (params.status) q.set('status', params.status);
    if (params.cursor) q.set('cursor', params.cursor);
    q.set('limit', String(params.limit ?? 20));
    return call<{ items: Dispute[]; nextCursor?: string }>(`/api/disputes?${q}`, { token }).then((r) => r.data);
  },

  stats: (token: string) => call<Stats>('/api/disputes/stats', { token }).then((r) => r.data),

  get: (token: string, id: string) => call<Dispute>(`/api/disputes/${enc(id)}`, { token }),

  /** The idempotency key is generated once per form submission, so double clicks and retries create one case. */
  create: (token: string, body: NewDispute, idempotencyKey: string) =>
    call<Dispute>('/api/disputes', { method: 'POST', token, headers: { 'idempotency-key': idempotencyKey }, body: JSON.stringify(body) }),

  /** `etag` is the version the user was looking at; if someone else changed the case first this fails with 412. */
  act: (token: string, id: string, etag: string, action: string, note?: string) =>
    call<Dispute>(`/api/disputes/${enc(id)}/actions`, { method: 'POST', token, headers: { 'if-match': etag }, body: JSON.stringify({ action, note }) }),

  evidence: (token: string, id: string, etag: string, type: string, note: string) =>
    call<Dispute>(`/api/disputes/${enc(id)}/evidence`, { method: 'POST', token, headers: { 'if-match': etag }, body: JSON.stringify({ type, note }) }),

  retriage: (token: string, id: string) => call<Dispute>(`/api/disputes/${enc(id)}/triage`, { method: 'POST', token }),
};
