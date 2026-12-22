package dev.arbiter.disputes.domain;

import java.time.Instant;

public record Evidence(String type, String note, String submittedBy, Role role, Instant at) {
}
