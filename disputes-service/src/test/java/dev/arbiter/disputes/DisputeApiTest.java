package dev.arbiter.disputes;

import static org.assertj.core.api.Assertions.assertThat;

import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import dev.arbiter.disputes.domain.Dispute;
import java.net.URI;
import java.net.http.HttpClient;
import java.net.http.HttpRequest;
import java.net.http.HttpResponse;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.UUID;
import java.util.concurrent.Callable;
import java.util.concurrent.CountDownLatch;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import org.junit.jupiter.api.Test;
import org.springframework.beans.factory.annotation.Autowired;
import org.springframework.boot.test.context.SpringBootTest;
import org.springframework.boot.test.web.server.LocalServerPort;
import org.springframework.data.mongodb.core.MongoTemplate;
import org.springframework.data.mongodb.core.query.Criteria;
import org.springframework.data.mongodb.core.query.Query;

/** Black-box tests over real HTTP against a real mongod (embedded locally, a container in CI). */
@SpringBootTest(webEnvironment = SpringBootTest.WebEnvironment.RANDOM_PORT, properties = {
        "arbiter.service-token=test-service-token-0123456789",
        "de.flapdoodle.mongodb.embedded.version=7.0.14"})
class DisputeApiTest {

    private static final String TOKEN = "test-service-token-0123456789";
    private static final ObjectMapper JSON = new ObjectMapper();

    @LocalServerPort
    int port;
    @Autowired
    MongoTemplate mongo;

    private final HttpClient http = HttpClient.newHttpClient();

    record Res(int status, JsonNode body, Map<String, List<String>> headers) {
        String header(String name) {
            return headers.getOrDefault(name.toLowerCase(), List.of()).stream().findFirst().orElse(null);
        }
    }

    record Who(String id, String role, String merchant) {
    }

    static Who buyer(String id) {
        return new Who(id, "BUYER", null);
    }

    static final Who AGENT = new Who("agent-1", "AGENT", null);
    static final Who SYSTEM = new Who("triage-worker", "SYSTEM", null);

    static Who merchant(String merchantId) {
        return new Who("m-user-" + merchantId, "MERCHANT", merchantId);
    }

    Res call(String method, String path, Who who, Object body, Map<String, String> extra) {
        try {
            HttpRequest.Builder b = HttpRequest.newBuilder(URI.create("http://localhost:" + port + path))
                    .header("Content-Type", "application/json");
            if (who != null) {
                b.header("X-Service-Token", extra.getOrDefault("X-Service-Token", TOKEN)).header("X-Actor-Id", who.id()).header("X-Actor-Role", who.role());
                if (who.merchant() != null) {
                    b.header("X-Actor-Merchant", who.merchant());
                }
            }
            extra.forEach((k, v) -> {
                if (!k.equals("X-Service-Token")) {
                    b.header(k, v);
                }
            });
            b.method(method, body == null ? HttpRequest.BodyPublishers.noBody()
                    : HttpRequest.BodyPublishers.ofString(JSON.writeValueAsString(body)));
            HttpResponse<String> r = http.send(b.build(), HttpResponse.BodyHandlers.ofString());
            JsonNode node = r.body().isEmpty() ? JSON.nullNode() : JSON.readTree(r.body());
            return new Res(r.statusCode(), node, r.headers().map());
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    Res call(String method, String path, Who who, Object body) {
        return call(method, path, who, body, Map.of());
    }

    static Map<String, Object> newDispute(String txn, String merchant) {
        return Map.of("transactionId", txn, "merchantId", merchant, "amountMinor", 4999, "currency", "USD",
                "reason", "ITEM_NOT_RECEIVED", "description", "Order never arrived; tracking stuck for 3 weeks.");
    }

    static String uid() {
        return UUID.randomUUID().toString().substring(0, 8);
    }

    String open(Who buyer, String merchant) {
        Res r = call("POST", "/v1/disputes", buyer, newDispute("txn-" + uid(), merchant));
        assertThat(r.status()).isEqualTo(201);
        return r.body().get("id").asText();
    }

    @Test
    void rejectsCallsWithoutTheServiceToken() {
        assertThat(call("GET", "/v1/disputes", null, null).status()).isEqualTo(401);
        assertThat(call("GET", "/v1/disputes", AGENT, null, Map.of("X-Service-Token", "wrong")).status())
                .isEqualTo(401);
    }

    @Test
    void createIsIdempotentPerKeyAndRejectsKeyReuseWithADifferentBody() {
        Who b = buyer("b-" + uid());
        Map<String, Object> body = newDispute("txn-" + uid(), "m-1");
        Map<String, String> key = Map.of("Idempotency-Key", "k-" + uid());

        Res first = call("POST", "/v1/disputes", b, body, key);
        Res retry = call("POST", "/v1/disputes", b, body, key);
        assertThat(first.status()).isEqualTo(201);
        assertThat(first.header("Location")).isEqualTo("/v1/disputes/" + first.body().get("id").asText());
        assertThat(retry.status()).isEqualTo(200);
        assertThat(retry.header("Idempotent-Replayed")).isEqualTo("true");
        assertThat(retry.body().get("id")).isEqualTo(first.body().get("id"));

        Map<String, Object> changed = new java.util.HashMap<>(body);
        changed.put("amountMinor", 1);
        Res misuse = call("POST", "/v1/disputes", b, changed, key);
        assertThat(misuse.status()).isEqualTo(422);
        assertThat(misuse.body().get("code").asText()).isEqualTo("idempotency_key_reused");
    }

    @Test
    void oneDisputePerTransaction() {
        String txn = "txn-" + uid();
        Who b = buyer("b-" + uid());
        assertThat(call("POST", "/v1/disputes", b, newDispute(txn, "m-1")).status()).isEqualTo(201);
        Res dup = call("POST", "/v1/disputes", b, newDispute(txn, "m-1"));
        assertThat(dup.status()).isEqualTo(409);
        assertThat(dup.body().get("code").asText()).isEqualTo("dispute_exists");
    }

    @Test
    void concurrentRetriesWithOneKeyCreateExactlyOneDispute() throws Exception {
        Who b = buyer("b-" + uid());
        String txn = "txn-" + uid();
        Map<String, String> key = Map.of("Idempotency-Key", "k-" + uid());
        List<Res> results = race(64, () -> call("POST", "/v1/disputes", b, newDispute(txn, "m-1"), key));

        assertThat(results.stream().filter(r -> r.status() == 201)).hasSize(1);
        assertThat(results.stream().filter(r -> r.status() == 200)).hasSize(63);
        assertThat(results.stream().map(r -> r.body().get("id").asText()).distinct()).hasSize(1);
        assertThat(mongo.count(Query.query(Criteria.where("transactionId").is(txn)), Dispute.class)).isEqualTo(1);
    }

    @Test
    void concurrentOpensForOneTransactionWithDifferentKeysYieldOneWinner() throws Exception {
        String txn = "txn-" + uid();
        Who b = buyer("b-" + uid());
        List<Res> results = race(32, () -> call("POST", "/v1/disputes", b, newDispute(txn, "m-1"),
                Map.of("Idempotency-Key", "k-" + uid())));
        assertThat(results.stream().filter(r -> r.status() == 201)).hasSize(1);
        assertThat(results.stream().filter(r -> r.status() == 409)).hasSize(31);
    }

    @Test
    void callersOnlySeeTheirOwnCases() {
        Who owner = buyer("b-" + uid());
        String id = open(owner, "m-shop");
        assertThat(call("GET", "/v1/disputes/" + id, owner, null).status()).isEqualTo(200);
        assertThat(call("GET", "/v1/disputes/" + id, merchant("m-shop"), null).status()).isEqualTo(200);
        assertThat(call("GET", "/v1/disputes/" + id, AGENT, null).status()).isEqualTo(200);
        assertThat(call("GET", "/v1/disputes/" + id, buyer("someone-else"), null).status()).isEqualTo(404);
        assertThat(call("GET", "/v1/disputes/" + id, merchant("m-other"), null).status()).isEqualTo(404);
    }

    @Test
    void fullCaseLifecycleWithEvidenceRequest() {
        Who b = buyer("b-" + uid());
        Who m = merchant("m-life-" + uid());
        String id = open(b, m.merchant());
        String path = "/v1/disputes/" + id;

        assertThat(call("POST", path + "/actions", b, Map.of("action", "ESCALATE")).body().get("status").asText())
                .isEqualTo("UNDER_REVIEW");
        assertThat(call("POST", path + "/actions", AGENT, Map.of("action", "REQUEST_EVIDENCE",
                "note", "Upload proof of delivery")).body().get("status").asText()).isEqualTo("WAITING_FOR_SELLER");
        Res ev = call("POST", path + "/evidence", m, Map.of("type", "TRACKING", "note", "Delivered, signed by J."));
        assertThat(ev.status()).isEqualTo(200);
        assertThat(ev.body().get("status").asText()).isEqualTo("UNDER_REVIEW");
        Res done = call("POST", path + "/actions", AGENT, Map.of("action", "RESOLVE_FOR_SELLER"));
        assertThat(done.body().get("status").asText()).isEqualTo("RESOLVED_SELLER_FAVOR");

        List<String> events = new ArrayList<>();
        done.body().get("timeline").forEach(e -> events.add(e.get("type").asText()));
        assertThat(events).containsExactly("OPENED", "ESCALATE", "REQUEST_EVIDENCE", "EVIDENCE_SUBMITTED",
                "RESOLVE_FOR_SELLER");
        assertThat(done.body().get("version").asLong()).isEqualTo(4);
        assertThat(done.header("ETag")).isEqualTo("\"4\"");

        Res late = call("POST", path + "/actions", b, Map.of("action", "WITHDRAW"));
        assertThat(late.status()).isEqualTo(409);
        assertThat(late.body().get("code").asText()).isEqualTo("invalid_transition");
    }

    @Test
    void rolesAndStatesAreEnforced() {
        Who b = buyer("b-" + uid());
        String id = open(b, "m-roles");
        String path = "/v1/disputes/" + id + "/actions";
        assertThat(call("POST", path, merchant("m-roles"), Map.of("action", "RESOLVE_FOR_SELLER")).status())
                .isEqualTo(403);
        assertThat(call("POST", path, AGENT, Map.of("action", "REQUEST_EVIDENCE")).status()).isEqualTo(409);
        assertThat(call("POST", path, AGENT, Map.of("action", "DELETE_EVERYTHING")).status()).isEqualTo(400);
        assertThat(call("POST", "/v1/disputes", AGENT, newDispute("txn-" + uid(), "m")).status()).isEqualTo(403);
    }

    @Test
    void staleIfMatchIsRejected() {
        Who b = buyer("b-" + uid());
        String id = open(b, "m-etag");
        Res moved = call("POST", "/v1/disputes/" + id + "/actions", b, Map.of("action", "ESCALATE"),
                Map.of("If-Match", "\"0\""));
        assertThat(moved.status()).isEqualTo(200);
        Res stale = call("POST", "/v1/disputes/" + id + "/actions", AGENT, Map.of("action", "RESOLVE_FOR_BUYER"),
                Map.of("If-Match", "\"0\""));
        assertThat(stale.status()).isEqualTo(412);
        assertThat(stale.body().get("code").asText()).isEqualTo("version_mismatch");
    }

    @Test
    void racingAgentsCannotBothDecideACase() throws Exception {
        Who b = buyer("b-" + uid());
        String id = open(b, "m-race");
        call("POST", "/v1/disputes/" + id + "/actions", b, Map.of("action", "ESCALATE"));
        List<Res> results = race(24, () -> call("POST", "/v1/disputes/" + id + "/actions",
                new Who("agent-" + uid(), "AGENT", null),
                Map.of("action", Math.random() < 0.5 ? "RESOLVE_FOR_BUYER" : "RESOLVE_FOR_SELLER"),
                Map.of("If-Match", "\"1\"")));
        assertThat(results.stream().filter(r -> r.status() == 200)).hasSize(1);
        assertThat(results.stream().filter(r -> r.status() == 412 || r.status() == 409)).hasSize(23);
        Dispute d = mongo.findById(id, Dispute.class);
        assertThat(d.getTimeline()).hasSize(3);
        assertThat(d.getVersion()).isEqualTo(2);
    }

    @Test
    void triageIsAdvisoryAndOnlyWrittenByTheWorkerOrAnAgent() {
        Who b = buyer("b-" + uid());
        String id = open(b, "m-triage");
        Map<String, Object> triage = Map.of("category", "ITEM_NOT_RECEIVED", "priority", "HIGH",
                "suggestedAction", "REQUEST_EVIDENCE", "rationale", "No delivery scan after 21 days",
                "confidence", 0.82, "source", "llm", "model", "test-model", "latencyMs", 640);
        assertThat(call("PUT", "/v1/disputes/" + id + "/triage", b, triage).status()).isEqualTo(403);
        Res ok = call("PUT", "/v1/disputes/" + id + "/triage", SYSTEM, triage);
        assertThat(ok.status()).isEqualTo(200);
        assertThat(ok.body().get("status").asText()).isEqualTo("OPEN");
        assertThat(ok.body().get("triage").get("priority").asText()).isEqualTo("HIGH");

        Map<String, Object> bad = new java.util.HashMap<>(triage);
        bad.put("suggestedAction", "REFUND_EVERYONE");
        assertThat(call("PUT", "/v1/disputes/" + id + "/triage", SYSTEM, bad).status()).isEqualTo(400);
    }

    @Test
    void keysetPaginationReturnsEveryCaseOnceInOrder() {
        String m = "m-page-" + uid();
        for (int i = 0; i < 25; i++) {
            open(buyer("b-" + uid()), m);
        }
        Set<String> seen = new HashSet<>();
        List<String> order = new ArrayList<>();
        String cursor = null;
        int pages = 0;
        do {
            Res page = call("GET", "/v1/disputes?limit=10" + (cursor == null ? "" : "&cursor=" + cursor),
                    merchant(m), null);
            assertThat(page.status()).isEqualTo(200);
            page.body().get("items").forEach(i -> {
                assertThat(seen.add(i.get("id").asText())).isTrue();
                order.add(i.get("createdAt").asText());
                assertThat(i.has("timeline")).isFalse();
            });
            cursor = page.body().has("nextCursor") ? page.body().get("nextCursor").asText() : null;
            pages++;
        } while (cursor != null);
        assertThat(seen).hasSize(25);
        assertThat(pages).isEqualTo(3);
        assertThat(order).isSortedAccordingTo(java.util.Comparator.reverseOrder());
        assertThat(call("GET", "/v1/disputes?cursor=bm9wZQ", AGENT, null).status()).isEqualTo(400);
    }

    @Test
    void statsAggregateTheMerchantsCaseLoad() {
        String m = "m-stats-" + uid();
        Who b = buyer("b-" + uid());
        open(b, m);
        String second = open(b, m);
        call("POST", "/v1/disputes/" + second + "/actions", b, Map.of("action", "ESCALATE"));
        Res stats = call("GET", "/v1/disputes/stats", merchant(m), null);
        assertThat(stats.status()).isEqualTo(200);
        long total = 0;
        for (JsonNode row : stats.body().get("byStatus")) {
            total += row.get("count").asLong();
        }
        assertThat(total).isEqualTo(2);
        assertThat(stats.body().get("byReason").get(0).get("amountMinor").asLong()).isEqualTo(9998);
        assertThat(stats.body().get("overdue").asInt()).isZero();
    }

    private static <T> List<T> race(int n, Callable<T> task) throws Exception {
        CountDownLatch start = new CountDownLatch(1);
        try (ExecutorService pool = Executors.newFixedThreadPool(n)) {
            List<Future<T>> futures = new ArrayList<>();
            for (int i = 0; i < n; i++) {
                futures.add(pool.submit(() -> {
                    start.await();
                    return task.call();
                }));
            }
            start.countDown();
            List<T> out = new ArrayList<>();
            for (Future<T> f : futures) {
                out.add(f.get());
            }
            return out;
        }
    }
}
