package dev.arbiter.disputes.domain;

import java.time.Instant;

public record TimelineEvent(String type, String actorId, Role role, DisputeStatus from, DisputeStatus to, String note,
                            Instant at) {
}
