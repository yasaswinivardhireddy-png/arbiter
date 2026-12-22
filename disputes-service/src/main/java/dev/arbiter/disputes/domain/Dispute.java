package dev.arbiter.disputes.domain;

import java.time.Instant;
import java.util.ArrayList;
import java.util.List;
import org.springframework.data.annotation.Id;
import org.springframework.data.mongodb.core.mapping.Document;

/**
 * A dispute case. Evidence, triage and the audit timeline are embedded: a case is always read and changed as a unit,
 * so a single-document update is atomic without multi-document transactions. version is bumped by every write and
 * served as the ETag for optimistic concurrency (If-Match).
 */
@Document("disputes")
public class Dispute {

    @Id
    private String id;
    private String transactionId;
    private String buyerId;
    private String merchantId;
    private long amountMinor;
    private String currency;
    private DisputeReason reason;
    private String description;
    private DisputeStatus status;
    private String idempotencyKey;
    private String requestHash;
    private Triage triage;
    private List<Evidence> evidence = new ArrayList<>();
    private List<TimelineEvent> timeline = new ArrayList<>();
    private long version;
    private Instant createdAt;
    private Instant updatedAt;
    private Instant respondBy;

    public String getId() { return id; }
    public void setId(String id) { this.id = id; }
    public String getTransactionId() { return transactionId; }
    public void setTransactionId(String transactionId) { this.transactionId = transactionId; }
    public String getBuyerId() { return buyerId; }
    public void setBuyerId(String buyerId) { this.buyerId = buyerId; }
    public String getMerchantId() { return merchantId; }
    public void setMerchantId(String merchantId) { this.merchantId = merchantId; }
    public long getAmountMinor() { return amountMinor; }
    public void setAmountMinor(long amountMinor) { this.amountMinor = amountMinor; }
    public String getCurrency() { return currency; }
    public void setCurrency(String currency) { this.currency = currency; }
    public DisputeReason getReason() { return reason; }
    public void setReason(DisputeReason reason) { this.reason = reason; }
    public String getDescription() { return description; }
    public void setDescription(String description) { this.description = description; }
    public DisputeStatus getStatus() { return status; }
    public void setStatus(DisputeStatus status) { this.status = status; }
    public String getIdempotencyKey() { return idempotencyKey; }
    public void setIdempotencyKey(String idempotencyKey) { this.idempotencyKey = idempotencyKey; }
    public String getRequestHash() { return requestHash; }
    public void setRequestHash(String requestHash) { this.requestHash = requestHash; }
    public Triage getTriage() { return triage; }
    public void setTriage(Triage triage) { this.triage = triage; }
    public List<Evidence> getEvidence() { return evidence; }
    public void setEvidence(List<Evidence> evidence) { this.evidence = evidence; }
    public List<TimelineEvent> getTimeline() { return timeline; }
    public void setTimeline(List<TimelineEvent> timeline) { this.timeline = timeline; }
    public long getVersion() { return version; }
    public void setVersion(long version) { this.version = version; }
    public Instant getCreatedAt() { return createdAt; }
    public void setCreatedAt(Instant createdAt) { this.createdAt = createdAt; }
    public Instant getUpdatedAt() { return updatedAt; }
    public void setUpdatedAt(Instant updatedAt) { this.updatedAt = updatedAt; }
    public Instant getRespondBy() { return respondBy; }
    public void setRespondBy(Instant respondBy) { this.respondBy = respondBy; }
}
