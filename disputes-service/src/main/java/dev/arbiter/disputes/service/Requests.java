package dev.arbiter.disputes.service;

import dev.arbiter.disputes.domain.DisputeReason;
import jakarta.validation.constraints.Max;
import jakarta.validation.constraints.Min;
import jakarta.validation.constraints.NotBlank;
import jakarta.validation.constraints.NotNull;
import jakarta.validation.constraints.Pattern;
import jakarta.validation.constraints.Size;

public final class Requests {

    private Requests() {
    }

    public record CreateDispute(
            @NotBlank @Size(max = 64) @Pattern(regexp = "[A-Za-z0-9_-]+") String transactionId,
            @NotBlank @Size(max = 64) @Pattern(regexp = "[A-Za-z0-9_-]+") String merchantId,
            @Min(1) @Max(1_000_000_000L) long amountMinor,
            @NotBlank @Pattern(regexp = "[A-Z]{3}") String currency,
            @NotNull DisputeReason reason,
            @NotBlank @Size(max = 4000) String description) {
    }

    public record TakeAction(@NotBlank String action, @Size(max = 1000) String note) {
    }

    public record AddEvidence(
            @NotBlank @Pattern(regexp = "TRACKING|RECEIPT|COMMUNICATION|PHOTO|REFUND_PROOF|OTHER") String type,
            @NotBlank @Size(max = 2000) String note) {
    }

    public record SetTriage(
            @NotBlank @Pattern(regexp = "ITEM_NOT_RECEIVED|NOT_AS_DESCRIBED|UNAUTHORIZED|DUPLICATE_CHARGE|OTHER")
            String category,
            @NotBlank @Pattern(regexp = "LOW|MEDIUM|HIGH|URGENT") String priority,
            @NotBlank @Pattern(regexp = "ESCALATE|REQUEST_EVIDENCE|RESOLVE_FOR_BUYER|RESOLVE_FOR_SELLER|NONE")
            String suggestedAction,
            @NotBlank @Size(max = 1000) String rationale,
            @Min(0) @Max(1) double confidence,
            @NotBlank @Pattern(regexp = "llm|rules") String source,
            @Size(max = 100) String model,
            @Min(0) long latencyMs) {
    }
}
