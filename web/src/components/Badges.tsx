import type { Status, Triage } from '../api.ts';
import { label } from '../format.ts';

export function StatusBadge({ status }: { status: Status }) {
  return <span className={`badge status-${status.toLowerCase()}`}>{label(status)}</span>;
}

export function PriorityBadge({ priority }: { priority: Triage['priority'] }) {
  return <span className={`badge priority-${priority.toLowerCase()}`}>{label(priority)}</span>;
}

/**
 * The AI suggestion is shown as advice next to the agent's own controls: it never acts on its own, it shows where it
 * came from (model or rules fallback) and how sure it is.
 */
export function TriageCard({ triage, onRetriage, busy }: { triage?: Triage; onRetriage?: () => void; busy?: boolean }) {
  return (
    <section className="card triage" aria-labelledby="triage-h">
      <div className="card-head">
        <h2 id="triage-h">AI triage</h2>
        {onRetriage && (
          <button type="button" className="secondary" onClick={onRetriage} disabled={busy}>
            {busy ? 'Re-running…' : 'Re-run triage'}
          </button>
        )}
      </div>
      {!triage ? (
        <p className="muted">Triage is running. It usually finishes within a few seconds.</p>
      ) : (
        <>
          <dl className="facts">
            <div>
              <dt>Category</dt>
              <dd>{label(triage.category)}</dd>
            </div>
            <div>
              <dt>Priority</dt>
              <dd>
                <PriorityBadge priority={triage.priority} />
              </dd>
            </div>
            <div>
              <dt>Suggested next step</dt>
              <dd>{triage.suggestedAction === 'NONE' ? 'No action' : label(triage.suggestedAction)}</dd>
            </div>
            <div>
              <dt>Confidence</dt>
              <dd>{Math.round(triage.confidence * 100)}%</dd>
            </div>
          </dl>
          <p className="rationale">{triage.rationale}</p>
          <p className="muted small" data-testid="triage-source">
            {triage.source === 'llm' ? `Model ${triage.model ?? ''}` : 'Rules fallback'} · {triage.latencyMs} ms · advisory only
          </p>
        </>
      )}
    </section>
  );
}
