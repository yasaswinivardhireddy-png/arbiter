package dev.arbiter.disputes.domain;

import java.time.Instant;

/**
 * Advisory triage attached to a case. It never changes the case status: an agent reads it and decides.
 * source is "llm" or "rules" (the deterministic fallback).
 */
public record Triage(
        String category,
        String priority,
        String suggestedAction,
        String rationale,
        double confidence,
        String source,
        String model,
        long latencyMs,
        Instant at) {
}
