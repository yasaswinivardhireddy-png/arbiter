import { describe, expect, it } from 'vitest';
import { availableActions, canAddEvidence } from './actions.ts';
import { deadline, money, toMinor } from './format.ts';
import { validate } from './pages/NewDisputePage.tsx';

describe('role and state rules', () => {
  it('offers each role only the actions the server would accept', () => {
    expect(availableActions('AGENT', 'UNDER_REVIEW').map((a) => a.action)).toEqual(['REQUEST_EVIDENCE', 'RESOLVE_FOR_BUYER', 'RESOLVE_FOR_SELLER']);
    expect(availableActions('BUYER', 'OPEN').map((a) => a.action)).toEqual(['ESCALATE', 'WITHDRAW']);
    expect(availableActions('MERCHANT', 'WAITING_FOR_SELLER').map((a) => a.action)).toEqual(['ACCEPT_LIABILITY']);
    expect(availableActions('AGENT', 'RESOLVED_BUYER_FAVOR')).toEqual([]);
    expect(availableActions('MERCHANT', 'UNDER_REVIEW').some((a) => a.action.startsWith('RESOLVE'))).toBe(false);
  });

  it('only parties to an active case can add evidence', () => {
    expect(canAddEvidence('MERCHANT', 'WAITING_FOR_SELLER')).toBe(true);
    expect(canAddEvidence('AGENT', 'UNDER_REVIEW')).toBe(false);
    expect(canAddEvidence('BUYER', 'WITHDRAWN')).toBe(false);
  });
});

describe('formatting', () => {
  it('parses money into minor units without float drift', () => {
    expect(toMinor('19.99')).toBe(1999);
    expect(toMinor('0.1')).toBe(10);
    expect(toMinor('1000')).toBe(100000);
    expect(toMinor('0')).toBeNull();
    expect(toMinor('1.999')).toBeNull();
    expect(toMinor('-5')).toBeNull();
    expect(toMinor('abc')).toBeNull();
  });

  it('formats currency and deadlines', () => {
    expect(money(189900, 'USD')).toBe('$1,899.00');
    const now = Date.parse('2026-01-10T00:00:00Z');
    expect(deadline('2026-01-13T00:00:00Z', now)).toEqual({ text: 'in 3 days', overdue: false });
    expect(deadline('2026-01-08T00:00:00Z', now)).toEqual({ text: '2 days overdue', overdue: true });
  });

  it('validates the new dispute form', () => {
    expect(validate({ transactionId: 'txn 1', amount: 'x', description: 'short' })).toEqual({
      transactionId: expect.any(String),
      amount: expect.any(String),
      description: expect.any(String),
    });
    expect(validate({ transactionId: 'txn-1', amount: '49.99', description: 'It never arrived at all' })).toEqual({});
  });
});
