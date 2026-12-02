import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PendingDecisionCard } from './PendingDecisionCard';

describe('PendingDecisionCard', () => {
  it('allows one approval decision and renders the terminal state', () => {
    const onDecision = vi.fn();
    const { rerender } = render(
      <PendingDecisionCard status="pending" prompt="Aprovar?" onDecision={onDecision} />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Aprovar' }));
    expect(onDecision).toHaveBeenCalledWith('approved');

    rerender(<PendingDecisionCard status="approved" prompt="Aprovar?" onDecision={onDecision} />);
    expect(screen.queryByRole('button', { name: 'Aprovar' })).not.toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('Aprovado');
  });
});
