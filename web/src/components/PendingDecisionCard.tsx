type Props = {
  status: 'pending' | 'approved' | 'denied';
  prompt: string;
  onDecision: (decision: 'approved' | 'denied') => void;
};

export function PendingDecisionCard({ status, prompt, onDecision }: Props) {
  return (
    <section className="decision-card" aria-label="Decisão pendente">
      <p>{prompt}</p>
      {status === 'pending' ? (
        <div className="decision-actions">
          <button type="button" className="approve" onClick={() => onDecision('approved')}>
            Aprovar
          </button>
          <button type="button" className="deny" onClick={() => onDecision('denied')}>
            Negar
          </button>
        </div>
      ) : (
        <p className="decision-result" role="status">
          Decisão registrada: {status === 'approved' ? 'Aprovado' : 'Negado'}
        </p>
      )}
    </section>
  );
}
