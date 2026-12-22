package dev.arbiter.disputes.api;

import com.fasterxml.jackson.annotation.JsonInclude;
import dev.arbiter.disputes.domain.Dispute;
import dev.arbiter.disputes.domain.DisputeReason;
import dev.arbiter.disputes.domain.DisputeStatus;
import dev.arbiter.disputes.domain.Evidence;
import dev.arbiter.disputes.domain.TimelineEvent;
import dev.arbiter.disputes.domain.Triage;
import java.time.Instant;
import java.util.List;

/** The public shape of a dispute. Idempotency bookkeeping stays internal; list views omit evidence and timeline. */
@JsonInclude(JsonInclude.Include.NON_NULL)
public record DisputeView(
        String id,
        String transactionId,
        String buyerId,
        String merchantId,
        long amountMinor,
        String currency,
        DisputeReason reason,
        String description,
        DisputeStatus status,
        Triage triage,
        List<Evidence> evidence,
        List<TimelineEvent> timeline,
        long version,
        Instant createdAt,
        Instant updatedAt,
        Instant respondBy) {

    static DisputeView of(Dispute d) {
        return new DisputeView(d.getId(), d.getTransactionId(), d.getBuyerId(), d.getMerchantId(), d.getAmountMinor(),
                d.getCurrency(), d.getReason(), d.getDescription(), d.getStatus(), d.getTriage(), d.getEvidence(),
                d.getTimeline(), d.getVersion(), d.getCreatedAt(), d.getUpdatedAt(), d.getRespondBy());
    }

    static DisputeView summary(Dispute d) {
        return new DisputeView(d.getId(), d.getTransactionId(), d.getBuyerId(), d.getMerchantId(), d.getAmountMinor(),
                d.getCurrency(), d.getReason(), d.getDescription(), d.getStatus(), d.getTriage(), null, null,
                d.getVersion(), d.getCreatedAt(), d.getUpdatedAt(), d.getRespondBy());
    }
}
