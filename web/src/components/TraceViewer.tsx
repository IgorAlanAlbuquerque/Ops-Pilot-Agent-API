import { useEffect, useRef } from 'react';
import type { TraceEvent } from '../types/trace';

function eventLabel(event: TraceEvent): string {
  const labels: Record<string, string> = {
    thought: 'Pensamento',
    action: 'Ação',
    observation: 'Observação',
    plan: 'Plano',
    critique: 'Crítica',
    answer: 'Resposta',
    summarize: 'Resumo',
    route: 'Roteamento',
    handoff: 'Transferência',
    fallback: 'Fallback',
  };
  return labels[event.type] ?? `Evento ${event.type}`;
}

export function TraceViewer({
  events,
  onClose,
}: {
  events: TraceEvent[];
  onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    closeRef.current?.focus();
  }, []);

  return (
    <div className="dialog-backdrop" role="presentation" onMouseDown={onClose}>
      <section
        className="trace-panel"
        role="dialog"
        aria-modal="true"
        aria-labelledby="trace-title"
        onMouseDown={(event) => event.stopPropagation()}
      >
        <header className="panel-header">
          <h2 id="trace-title">Raciocínio da resposta</h2>
          <button ref={closeRef} type="button" onClick={onClose} aria-label="Fechar raciocínio">
            Fechar
          </button>
        </header>
        {events.length === 0 ? (
          <p className="empty-state">Esta resposta não contém eventos de raciocínio.</p>
        ) : (
          <ol className="trace-list">
            {events.map((event, index) => (
              <li key={`${event.type}-${index}`}>
                <div className="trace-meta">
                  <strong>{eventLabel(event)}</strong>
                  {event.node ? <span>{event.node}</span> : null}
                </div>
                <pre>{JSON.stringify(event, null, 2)}</pre>
              </li>
            ))}
          </ol>
        )}
      </section>
    </div>
  );
}
