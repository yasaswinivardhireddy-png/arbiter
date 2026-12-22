package dev.arbiter.disputes.domain;

/** The authenticated caller, forwarded by the gateway. merchantId is set only for merchant users. */
public record Actor(String id, Role role, String merchantId) {

    public boolean canSee(Dispute d) {
        return switch (role) {
            case AGENT, SYSTEM -> true;
            case BUYER -> d.getBuyerId().equals(id);
            case MERCHANT -> d.getMerchantId().equals(merchantId);
        };
    }
}
