package dev.arbiter.disputes;

import static org.assertj.core.api.Assertions.assertThat;

import dev.arbiter.disputes.domain.Action;
import dev.arbiter.disputes.domain.DisputeStatus;
import dev.arbiter.disputes.domain.Role;
import java.util.Arrays;
import org.junit.jupiter.api.Test;

class ActionTest {

    @Test
    void terminalStatesHaveNoWayOut() {
        for (DisputeStatus s : DisputeStatus.values()) {
            if (s.isTerminal()) {
                assertThat(Arrays.stream(Action.values()).noneMatch(a -> a.canStartFrom(s)))
                        .as("no action may leave %s", s).isTrue();
            }
        }
    }

    @Test
    void onlyAgentsDecideCases() {
        assertThat(Action.RESOLVE_FOR_BUYER.allowedFor(Role.AGENT)).isTrue();
        assertThat(Action.RESOLVE_FOR_SELLER.allowedFor(Role.AGENT)).isTrue();
        for (Role r : new Role[] {Role.BUYER, Role.MERCHANT, Role.SYSTEM}) {
            assertThat(Action.RESOLVE_FOR_BUYER.allowedFor(r)).isFalse();
            assertThat(Action.RESOLVE_FOR_SELLER.allowedFor(r)).isFalse();
        }
    }

    @Test
    void theTriageWorkerCannotTakeAnyAction() {
        assertThat(Arrays.stream(Action.values()).noneMatch(a -> a.allowedFor(Role.SYSTEM))).isTrue();
    }

    @Test
    void everyNonTerminalStateCanReachAResolution() {
        for (DisputeStatus s : DisputeStatus.values()) {
            if (!s.isTerminal()) {
                assertThat(reachesTerminal(s, 0)).as("%s can be resolved", s).isTrue();
            }
        }
    }

    private static boolean reachesTerminal(DisputeStatus s, int depth) {
        if (s.isTerminal()) {
            return true;
        }
        if (depth > DisputeStatus.values().length) {
            return false;
        }
        return Arrays.stream(Action.values()).filter(a -> a.canStartFrom(s))
                .anyMatch(a -> reachesTerminal(a.to(), depth + 1));
    }
}
