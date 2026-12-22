package dev.arbiter.disputes.service;

import static org.springframework.data.mongodb.core.aggregation.Aggregation.count;
import static org.springframework.data.mongodb.core.aggregation.Aggregation.facet;
import static org.springframework.data.mongodb.core.aggregation.Aggregation.group;
import static org.springframework.data.mongodb.core.aggregation.Aggregation.match;
import static org.springframework.data.mongodb.core.aggregation.Aggregation.newAggregation;
import static org.springframework.data.mongodb.core.query.Criteria.where;

import dev.arbiter.disputes.domain.Action;
import dev.arbiter.disputes.domain.Actor;
import dev.arbiter.disputes.domain.Dispute;
import dev.arbiter.disputes.domain.DisputeStatus;
import dev.arbiter.disputes.domain.Evidence;
import dev.arbiter.disputes.domain.Role;
import dev.arbiter.disputes.domain.TimelineEvent;
import dev.arbiter.disputes.domain.Triage;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.time.Clock;
import java.time.Duration;
import java.time.Instant;
import java.time.temporal.ChronoUnit;
import java.util.ArrayList;
import java.util.Base64;
import java.util.EnumSet;
import java.util.HexFormat;
import java.util.List;
import java.util.Map;
import java.util.UUID;
import org.bson.Document;
import org.springframework.dao.DuplicateKeyException;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.FindAndModifyOptions;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;
import org.springframework.data.mongodb.core.query.Update;
import org.springframework.http.HttpStatus;
import org.springframework.stereotype.Service;

@Service
public class DisputeService {

    /** Time the merchant has to respond before the case is overdue. */
    static final Duration RESPONSE_WINDOW = Duration.ofDays(10);
    private static final EnumSet<DisputeStatus> ACTIVE =
            EnumSet.of(DisputeStatus.OPEN, DisputeStatus.UNDER_REVIEW, DisputeStatus.WAITING_FOR_SELLER);

    private final MongoTemplate mongo;
    private final Clock clock;

    public DisputeService(MongoTemplate mongo, Clock clock) {
        this.mongo = mongo;
        this.clock = clock;
    }

    public record Created(Dispute dispute, boolean replayed) {
    }

    public record Page(List<Dispute> items, String nextCursor) {
    }

    /**
     * Opens a case. Exactly-once under retries: the (buyerId, idempotencyKey) and transactionId unique indexes make the
     * insert itself the arbiter, so concurrent duplicates cannot both succeed and no read-then-write race exists.
     */
    public Created create(Actor actor, Requests.CreateDispute req, String idempotencyKey) {
        if (actor.role() != Role.BUYER) {
            throw ApiException.forbidden("Only buyers can open disputes");
        }
        String hash = requestHash(req);
        Instant now = now();
        Dispute d = new Dispute();
        d.setId("dsp_" + UUID.randomUUID().toString().replace("-", "").substring(0, 20));
        d.setTransactionId(req.transactionId());
        d.setBuyerId(actor.id());
        d.setMerchantId(req.merchantId());
        d.setAmountMinor(req.amountMinor());
        d.setCurrency(req.currency());
        d.setReason(req.reason());
        d.setDescription(req.description());
        d.setStatus(DisputeStatus.OPEN);
        d.setIdempotencyKey(idempotencyKey);
        d.setRequestHash(hash);
        d.setCreatedAt(now);
        d.setUpdatedAt(now);
        d.setRespondBy(now.plus(RESPONSE_WINDOW));
        d.getTimeline().add(new TimelineEvent("OPENED", actor.id(), actor.role(), null, DisputeStatus.OPEN, null, now));
        try {
            return new Created(mongo.insert(d), false);
        } catch (DuplicateKeyException e) {
            if (idempotencyKey != null) {
                Dispute prior = mongo.findOne(Query.query(where("buyerId").is(actor.id())
                        .and("idempotencyKey").is(idempotencyKey)), Dispute.class);
                if (prior != null) {
                    if (!prior.getRequestHash().equals(hash)) {
                        throw new ApiException(HttpStatus.UNPROCESSABLE_ENTITY, "idempotency_key_reused",
                                "Idempotency-Key was already used with a different request body");
                    }
                    return new Created(prior, true);
                }
            }
            Dispute existing = mongo.findOne(Query.query(where("transactionId").is(req.transactionId())),
                    Dispute.class);
            throw new ApiException(HttpStatus.CONFLICT, "dispute_exists",
                    "A dispute already exists for this transaction" + (existing != null && actor.canSee(existing)
                            ? ": " + existing.getId() : ""));
        }
    }

    public Dispute get(Actor actor, String id) {
        Dispute d = mongo.findById(id, Dispute.class);
        // Cases the caller may not see are reported as missing so IDs cannot be probed.
        if (d == null || !actor.canSee(d)) {
            throw ApiException.notFound();
        }
        return d;
    }

    /** Keyset pagination on (createdAt, _id) descending: stable under concurrent inserts, O(limit) per page. */
    public Page list(Actor actor, DisputeStatus status, String merchantFilter, int limit, String cursor) {
        Criteria c = scope(actor, merchantFilter);
        if (status != null) {
            c = c.and("status").is(status);
        }
        Query q = Query.query(c);
        if (cursor != null && !cursor.isBlank()) {
            String[] parts = decodeCursor(cursor);
            Instant at = Instant.ofEpochMilli(Long.parseLong(parts[0]));
            q.addCriteria(new Criteria().orOperator(where("createdAt").lt(at),
                    where("createdAt").is(at).and("_id").lt(parts[1])));
        }
        int size = Math.max(1, Math.min(limit, 100));
        q.with(Sort.by(Sort.Order.desc("createdAt"), Sort.Order.desc("_id"))).limit(size + 1);
        q.fields().exclude("timeline").exclude("evidence").exclude("requestHash").exclude("idempotencyKey");
        List<Dispute> rows = new ArrayList<>(mongo.find(q, Dispute.class));
        String next = null;
        if (rows.size() > size) {
            rows = rows.subList(0, size);
            Dispute last = rows.get(size - 1);
            next = encodeCursor(last.getCreatedAt().toEpochMilli() + ":" + last.getId());
        }
        return new Page(rows, next);
    }

    /**
     * Applies a state-machine action as one conditional findAndModify: the filter re-checks the allowed source states
     * (and the caller's ETag when given), so two agents racing on the same case cannot both win.
     */
    public Dispute act(Actor actor, String id, Requests.TakeAction req, Long ifMatch) {
        Action action;
        try {
            action = Action.valueOf(req.action());
        } catch (IllegalArgumentException e) {
            throw ApiException.badRequest("Unknown action: " + req.action());
        }
        Dispute current = get(actor, id);
        if (!action.allowedFor(actor.role())) {
            throw ApiException.forbidden(actor.role() + " cannot " + action);
        }
        if (!action.canStartFrom(current.getStatus())) {
            throw new ApiException(HttpStatus.CONFLICT, "invalid_transition",
                    "Cannot " + action + " a dispute that is " + current.getStatus());
        }
        Instant now = now();
        // Pinning the status that was read keeps the audit entry's "from" exact if another writer got there first.
        Query q = Query.query(where("_id").is(id).and("status").is(current.getStatus()));
        if (ifMatch != null) {
            q.addCriteria(where("version").is(ifMatch));
        }
        Update u = new Update().set("status", action.to()).inc("version", 1).set("updatedAt", now)
                .push("timeline", new TimelineEvent(action.name(), actor.id(), actor.role(), current.getStatus(),
                        action.to(), req.note(), now));
        Dispute updated = mongo.findAndModify(q, u, FindAndModifyOptions.options().returnNew(true), Dispute.class);
        if (updated == null) {
            throw conflictFor(id, ifMatch, "Cannot " + action + " a dispute that is ");
        }
        return updated;
    }

    public Dispute addEvidence(Actor actor, String id, Requests.AddEvidence req, Long ifMatch) {
        if (actor.role() != Role.BUYER && actor.role() != Role.MERCHANT) {
            throw ApiException.forbidden("Only the buyer or the merchant can submit evidence");
        }
        Dispute current = get(actor, id);
        if (!ACTIVE.contains(current.getStatus())) {
            throw new ApiException(HttpStatus.CONFLICT, "invalid_transition",
                    "Cannot add evidence to a dispute that is " + current.getStatus());
        }
        Instant now = now();
        Query q = Query.query(where("_id").is(id).and("status").is(current.getStatus()));
        if (ifMatch != null) {
            q.addCriteria(where("version").is(ifMatch));
        }
        Update u = new Update().push("evidence", new Evidence(req.type(), req.note(), actor.id(), actor.role(), now))
                .inc("version", 1).set("updatedAt", now);
        // A merchant answering an evidence request hands the case back to review.
        if (actor.role() == Role.MERCHANT && current.getStatus() == DisputeStatus.WAITING_FOR_SELLER) {
            u.set("status", DisputeStatus.UNDER_REVIEW).push("timeline", new TimelineEvent("EVIDENCE_SUBMITTED",
                    actor.id(), actor.role(), DisputeStatus.WAITING_FOR_SELLER, DisputeStatus.UNDER_REVIEW, req.type(),
                    now));
        } else {
            u.push("timeline", new TimelineEvent("EVIDENCE_SUBMITTED", actor.id(), actor.role(), current.getStatus(),
                    current.getStatus(), req.type(), now));
        }
        Dispute updated = mongo.findAndModify(q, u, FindAndModifyOptions.options().returnNew(true), Dispute.class);
        if (updated == null) {
            throw conflictFor(id, ifMatch, "Cannot add evidence to a dispute that is ");
        }
        return updated;
    }

    /** Stores advisory triage. Only the gateway's triage worker (SYSTEM) or an agent may write it. */
    public Dispute setTriage(Actor actor, String id, Requests.SetTriage req) {
        if (actor.role() != Role.SYSTEM && actor.role() != Role.AGENT) {
            throw ApiException.forbidden("Only the triage worker or an agent can set triage");
        }
        Instant now = now();
        Triage t = new Triage(req.category(), req.priority(), req.suggestedAction(), req.rationale(),
                req.confidence(), req.source(), req.model(), req.latencyMs(), now);
        Query q = Query.query(where("_id").is(id).and("status").in(ACTIVE));
        Update u = new Update().set("triage", t).inc("version", 1).set("updatedAt", now)
                .push("timeline", new TimelineEvent("TRIAGED", actor.id(), actor.role(), null, null,
                        req.source() + ": " + req.priority() + " / " + req.suggestedAction(), now));
        Dispute updated = mongo.findAndModify(q, u, FindAndModifyOptions.options().returnNew(true), Dispute.class);
        if (updated == null) {
            throw conflictFor(id, null, "Cannot triage a dispute that is ");
        }
        return updated;
    }

    /** Case-load dashboard in one aggregation round trip ($facet): totals by status and reason, plus overdue cases. */
    public Map<String, Object> stats(Actor actor, String merchantFilter) {
        Criteria scope = scope(actor, merchantFilter);
        var agg = newAggregation(match(scope), facet(
                        group("status").count().as("count").sum("amountMinor").as("amountMinor")).as("byStatus")
                .and(group("reason").count().as("count").sum("amountMinor").as("amountMinor")).as("byReason")
                .and(match(where("status").in(ACTIVE).and("respondBy").lt(now())), count().as("n")).as("overdue"));
        Document doc = mongo.aggregate(agg, "disputes", Document.class).getUniqueMappedResult();
        List<Document> overdue = doc == null ? List.of() : doc.getList("overdue", Document.class);
        return Map.of(
                "byStatus", rename(doc == null ? List.of() : doc.getList("byStatus", Document.class), "status"),
                "byReason", rename(doc == null ? List.of() : doc.getList("byReason", Document.class), "reason"),
                "overdue", overdue.isEmpty() ? 0 : overdue.getFirst().getInteger("n"));
    }

    private static List<Map<String, Object>> rename(List<Document> rows, String key) {
        return rows.stream()
                .map(r -> Map.<String, Object>of(key, r.getString("_id"), "count", r.getInteger("count"),
                        "amountMinor", ((Number) r.get("amountMinor")).longValue()))
                .toList();
    }

    private Criteria scope(Actor actor, String merchantFilter) {
        return switch (actor.role()) {
            case BUYER -> where("buyerId").is(actor.id());
            case MERCHANT -> where("merchantId").is(actor.merchantId());
            case AGENT, SYSTEM -> merchantFilter == null || merchantFilter.isBlank()
                    ? new Criteria() : where("merchantId").is(merchantFilter);
        };
    }

    private ApiException conflictFor(String id, Long ifMatch, String prefix) {
        Dispute now = mongo.findById(id, Dispute.class);
        if (now == null) {
            return ApiException.notFound();
        }
        if (ifMatch != null && now.getVersion() != ifMatch) {
            return new ApiException(HttpStatus.PRECONDITION_FAILED, "version_mismatch",
                    "The dispute changed (version " + now.getVersion() + "); reload and retry");
        }
        return new ApiException(HttpStatus.CONFLICT, "invalid_transition", prefix + now.getStatus());
    }

    private Instant now() {
        return clock.instant().truncatedTo(ChronoUnit.MILLIS);
    }

    static String requestHash(Requests.CreateDispute r) {
        String canonical = String.join("\u0000", r.transactionId(), r.merchantId(), Long.toString(r.amountMinor()),
                r.currency(), r.reason().name(), r.description());
        try {
            return HexFormat.of().formatHex(MessageDigest.getInstance("SHA-256")
                    .digest(canonical.getBytes(StandardCharsets.UTF_8)));
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException(e);
        }
    }

    private static String encodeCursor(String raw) {
        return Base64.getUrlEncoder().withoutPadding().encodeToString(raw.getBytes(StandardCharsets.UTF_8));
    }

    private static String[] decodeCursor(String cursor) {
        try {
            String raw = new String(Base64.getUrlDecoder().decode(cursor), StandardCharsets.UTF_8);
            String[] parts = raw.split(":", 2);
            Long.parseLong(parts[0]);
            if (parts.length != 2) {
                throw new IllegalArgumentException();
            }
            return parts;
        } catch (IllegalArgumentException e) {
            throw ApiException.badRequest("Invalid cursor");
        }
    }
}
