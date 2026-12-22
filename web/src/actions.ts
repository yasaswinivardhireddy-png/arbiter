import type { Role, Status } from './api.ts';

export interface ActionDef {
  action: string;
  label: string;
  from: Status[];
  roles: Role[];
  tone: 'primary' | 'danger' | 'neutral';
}

/**
 * Mirrors the state machine in the disputes service so the console only offers buttons that can succeed.
 * The server stays the authority: it re-checks role and status on every request.
 */
export const ACTIONS: ActionDef[] = [
  { action: 'ESCALATE', label: 'Escalate to review', from: ['OPEN'], roles: ['BUYER', 'AGENT'], tone: 'primary' },
  { action: 'REQUEST_EVIDENCE', label: 'Request evidence from seller', from: ['UNDER_REVIEW'], roles: ['AGENT'], tone: 'neutral' },
  { action: 'RESOLVE_FOR_BUYER', label: 'Resolve for buyer', from: ['UNDER_REVIEW'], roles: ['AGENT'], tone: 'primary' },
  { action: 'RESOLVE_FOR_SELLER', label: 'Resolve for seller', from: ['UNDER_REVIEW'], roles: ['AGENT'], tone: 'neutral' },
  { action: 'ACCEPT_LIABILITY', label: 'Accept liability & refund', from: ['OPEN', 'UNDER_REVIEW', 'WAITING_FOR_SELLER'], roles: ['MERCHANT'], tone: 'primary' },
  { action: 'WITHDRAW', label: 'Withdraw dispute', from: ['OPEN', 'UNDER_REVIEW', 'WAITING_FOR_SELLER'], roles: ['BUYER'], tone: 'danger' },
];

export const ACTIVE: Status[] = ['OPEN', 'UNDER_REVIEW', 'WAITING_FOR_SELLER'];

export function availableActions(role: Role, status: Status): ActionDef[] {
  return ACTIONS.filter((a) => a.roles.includes(role) && a.from.includes(status));
}

export function canAddEvidence(role: Role, status: Status): boolean {
  return (role === 'BUYER' || role === 'MERCHANT') && ACTIVE.includes(status);
}
