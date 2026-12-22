package dev.arbiter.disputes.api;

import dev.arbiter.disputes.domain.Actor;
import dev.arbiter.disputes.domain.Dispute;
import dev.arbiter.disputes.domain.DisputeStatus;
import dev.arbiter.disputes.service.ApiException;
import dev.arbiter.disputes.service.DisputeService;
import dev.arbiter.disputes.service.Requests;
import jakarta.validation.Valid;
import java.net.URI;
import java.util.Map;
import org.springframework.http.ResponseEntity;
import org.springframework.web.bind.annotation.GetMapping;
import org.springframework.web.bind.annotation.PathVariable;
import org.springframework.web.bind.annotation.PostMapping;
import org.springframework.web.bind.annotation.PutMapping;
import org.springframework.web.bind.annotation.RequestBody;
import org.springframework.web.bind.annotation.RequestHeader;
import org.springframework.web.bind.annotation.RequestMapping;
import org.springframework.web.bind.annotation.RequestParam;
import org.springframework.web.bind.annotation.RestController;

@RestController
@RequestMapping("/v1/disputes")
public class DisputeController {

    private final DisputeService service;

    public DisputeController(DisputeService service) {
        this.service = service;
    }

    @PostMapping
    public ResponseEntity<DisputeView> create(Actor actor, @Valid @RequestBody Requests.CreateDispute body,
                                              @RequestHeader(value = "Idempotency-Key", required = false) String key) {
        if (key != null && (key.isBlank() || key.length() > 100)) {
            throw ApiException.badRequest("Idempotency-Key must be 1-100 characters");
        }
        DisputeService.Created c = service.create(actor, body, key);
        Dispute d = c.dispute();
        var builder = c.replayed() ? ResponseEntity.ok() : ResponseEntity.created(URI.create("/v1/disputes/" + d.getId()));
        return builder.eTag(etag(d)).header("Idempotent-Replayed", Boolean.toString(c.replayed()))
                .body(DisputeView.of(d));
    }

    @GetMapping("/{id}")
    public ResponseEntity<DisputeView> get(Actor actor, @PathVariable String id) {
        Dispute d = service.get(actor, id);
        return ResponseEntity.ok().eTag(etag(d)).body(DisputeView.of(d));
    }

    @GetMapping
    public Map<String, Object> list(Actor actor,
                                    @RequestParam(required = false) DisputeStatus status,
                                    @RequestParam(required = false) String merchantId,
                                    @RequestParam(defaultValue = "20") int limit,
                                    @RequestParam(required = false) String cursor) {
        DisputeService.Page page = service.list(actor, status, merchantId, limit, cursor);
        var items = page.items().stream().map(DisputeView::summary).toList();
        return page.nextCursor() == null ? Map.of("items", items) : Map.of("items", items, "nextCursor", page.nextCursor());
    }

    @GetMapping("/stats")
    public Map<String, Object> stats(Actor actor, @RequestParam(required = false) String merchantId) {
        return service.stats(actor, merchantId);
    }

    @PostMapping("/{id}/actions")
    public ResponseEntity<DisputeView> act(Actor actor, @PathVariable String id,
                                           @Valid @RequestBody Requests.TakeAction body,
                                           @RequestHeader(value = "If-Match", required = false) String ifMatch) {
        Dispute d = service.act(actor, id, body, parseIfMatch(ifMatch));
        return ResponseEntity.ok().eTag(etag(d)).body(DisputeView.of(d));
    }

    @PostMapping("/{id}/evidence")
    public ResponseEntity<DisputeView> evidence(Actor actor, @PathVariable String id,
                                                @Valid @RequestBody Requests.AddEvidence body,
                                                @RequestHeader(value = "If-Match", required = false) String ifMatch) {
        Dispute d = service.addEvidence(actor, id, body, parseIfMatch(ifMatch));
        return ResponseEntity.ok().eTag(etag(d)).body(DisputeView.of(d));
    }

    @PutMapping("/{id}/triage")
    public ResponseEntity<DisputeView> triage(Actor actor, @PathVariable String id,
                                              @Valid @RequestBody Requests.SetTriage body) {
        Dispute d = service.setTriage(actor, id, body);
        return ResponseEntity.ok().eTag(etag(d)).body(DisputeView.of(d));
    }

    private static String etag(Dispute d) {
        return "\"" + d.getVersion() + "\"";
    }

    static Long parseIfMatch(String header) {
        if (header == null || header.isBlank()) {
            return null;
        }
        String v = header.trim();
        if (v.startsWith("W/")) {
            v = v.substring(2);
        }
        v = v.replace("\"", "");
        try {
            return Long.parseLong(v);
        } catch (NumberFormatException e) {
            throw ApiException.badRequest("If-Match must be an ETag returned by this API");
        }
    }
}
