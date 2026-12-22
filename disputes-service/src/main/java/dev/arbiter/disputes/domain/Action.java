package dev.arbiter.disputes.domain;

import static dev.arbiter.disputes.domain.DisputeStatus.OPEN;
import static dev.arbiter.disputes.domain.DisputeStatus.RESOLVED_BUYER_FAVOR;
import static dev.arbiter.disputes.domain.DisputeStatus.RESOLVED_SELLER_FAVOR;
import static dev.arbiter.disputes.domain.DisputeStatus.UNDER_REVIEW;
import static dev.arbiter.disputes.domain.DisputeStatus.WAITING_FOR_SELLER;
import static dev.arbiter.disputes.domain.DisputeStatus.WITHDRAWN;

import java.util.EnumSet;
import java.util.Set;

/**
 * The dispute state machine: each action lists the states it may start from, the state it leads to and the roles
 * allowed to take it. Anything not listed here is rejected, including any action an AI triage model might suggest.
 */
public enum Action {
    ESCALATE(EnumSet.of(OPEN), UNDER_REVIEW, EnumSet.of(Role.BUYER, Role.AGENT)),
    ACCEPT_LIABILITY(EnumSet.of(OPEN, UNDER_REVIEW, WAITING_FOR_SELLER), RESOLVED_BUYER_FAVOR, EnumSet.of(Role.MERCHANT)),
    REQUEST_EVIDENCE(EnumSet.of(UNDER_REVIEW), WAITING_FOR_SELLER, EnumSet.of(Role.AGENT)),
    RESOLVE_FOR_BUYER(EnumSet.of(UNDER_REVIEW), RESOLVED_BUYER_FAVOR, EnumSet.of(Role.AGENT)),
    RESOLVE_FOR_SELLER(EnumSet.of(UNDER_REVIEW), RESOLVED_SELLER_FAVOR, EnumSet.of(Role.AGENT)),
    WITHDRAW(EnumSet.of(OPEN, UNDER_REVIEW, WAITING_FOR_SELLER), WITHDRAWN, EnumSet.of(Role.BUYER));

    private final Set<DisputeStatus> from;
    private final DisputeStatus to;
    private final Set<Role> roles;

    Action(Set<DisputeStatus> from, DisputeStatus to, Set<Role> roles) {
        this.from = from;
        this.to = to;
        this.roles = roles;
    }

    public Set<DisputeStatus> from() {
        return from;
    }

    public DisputeStatus to() {
        return to;
    }

    public boolean allowedFor(Role role) {
        return roles.contains(role);
    }

    public boolean canStartFrom(DisputeStatus status) {
        return from.contains(status);
    }
}
