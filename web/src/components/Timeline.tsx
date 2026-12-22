import type { TimelineEvent } from '../api.ts';
import { label, when } from '../format.ts';

export function Timeline({ events }: { events: TimelineEvent[] }) {
  return (
    <ol className="timeline">
      {[...events].reverse().map((e, i) => (
        <li key={`${e.at}-${i}`}>
          <div className="t-head">
            <strong>{label(e.type)}</strong>
            <span className="muted small">
              {e.role.toLowerCase()} · {when(e.at)}
            </span>
          </div>
          {e.from && e.to && e.from !== e.to && (
            <div className="small">
              {label(e.from)} → {label(e.to)}
            </div>
          )}
          {e.note && <div className="small note">{e.note}</div>}
        </li>
      ))}
    </ol>
  );
}
