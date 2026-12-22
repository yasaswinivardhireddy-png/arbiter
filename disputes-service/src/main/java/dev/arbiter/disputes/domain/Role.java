package dev.arbiter.disputes.domain;

/** Who is acting. SYSTEM is the gateway's background triage worker. */
public enum Role {
    BUYER,
    MERCHANT,
    AGENT,
    SYSTEM
}
