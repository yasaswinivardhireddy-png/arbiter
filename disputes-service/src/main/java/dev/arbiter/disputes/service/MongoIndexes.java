package dev.arbiter.disputes.service;

import dev.arbiter.disputes.domain.Dispute;
import org.bson.Document;
import org.springframework.beans.factory.InitializingBean;
import org.springframework.data.domain.Sort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.index.Index;
import org.springframework.data.mongodb.core.index.IndexOperations;
import org.springframework.data.mongodb.core.index.PartialIndexFilter;
import org.springframework.stereotype.Component;

/**
 * Declares the indexes the service relies on. The unique ones are correctness guarantees, not just speed:
 * one dispute per transaction, and one dispute per (buyer, Idempotency-Key).
 */
@Component
public class MongoIndexes implements InitializingBean {

    private final MongoTemplate mongo;

    public MongoIndexes(MongoTemplate mongo) {
        this.mongo = mongo;
    }

    /** Runs before the web server starts, so no request is served without the unique indexes. */
    @Override
    public void afterPropertiesSet() {
        IndexOperations ops = mongo.indexOps(Dispute.class);
        ops.ensureIndex(new Index().on("transactionId", Sort.Direction.ASC).unique().named("uniq_transaction"));
        ops.ensureIndex(new Index().on("buyerId", Sort.Direction.ASC).on("idempotencyKey", Sort.Direction.ASC)
                .unique().partial(PartialIndexFilter.of(new Document("idempotencyKey", new Document("$type", "string"))))
                .named("uniq_buyer_idempotency_key"));
        // Keyset pagination for each caller scope: equality fields first, then the (createdAt, _id) sort.
        ops.ensureIndex(new Index().on("merchantId", Sort.Direction.ASC).on("status", Sort.Direction.ASC)
                .on("createdAt", Sort.Direction.DESC).on("_id", Sort.Direction.DESC).named("merchant_status_recent"));
        ops.ensureIndex(new Index().on("buyerId", Sort.Direction.ASC).on("createdAt", Sort.Direction.DESC)
                .on("_id", Sort.Direction.DESC).named("buyer_recent"));
        ops.ensureIndex(new Index().on("status", Sort.Direction.ASC).on("createdAt", Sort.Direction.DESC)
                .on("_id", Sort.Direction.DESC).named("status_recent"));
        ops.ensureIndex(new Index().on("status", Sort.Direction.ASC).on("respondBy", Sort.Direction.ASC)
                .named("status_respond_by"));
    }
}
