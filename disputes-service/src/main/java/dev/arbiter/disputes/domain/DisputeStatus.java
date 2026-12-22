package dev.arbiter.disputes.domain;

public enum DisputeStatus {
    OPEN,
    UNDER_REVIEW,
    WAITING_FOR_SELLER,
    RESOLVED_BUYER_FAVOR,
    RESOLVED_SELLER_FAVOR,
    WITHDRAWN;

    public boolean isTerminal() {
        return this == RESOLVED_BUYER_FAVOR || this == RESOLVED_SELLER_FAVOR || this == WITHDRAWN;
    }
}
