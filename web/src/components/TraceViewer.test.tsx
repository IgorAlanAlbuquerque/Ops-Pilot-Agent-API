import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TraceViewer } from './TraceViewer';

describe('TraceViewer', () => {
  it('labels handoffs and keeps them in the supplied event order', () => {
    const { container } = render(
      <TraceViewer
        onClose={vi.fn()}
        events={[
          { type: 'route', node: 'router', route: 'team' },
          {
            type: 'handoff',
            node: 'team',
            from: 'supervisor',
            to: 'analista',
            brief: 'Collect factual evidence.',
          },
          { type: 'answer', node: 'team', content: 'Evidence collected.' },
        ]}
      />,
    );

    const items = [...container.querySelectorAll<HTMLLIElement>('.trace-list li')];
    expect(items).toHaveLength(3);
    expect(items.map((item) => within(item).getByText(/^(Roteamento|Transferência|Resposta)$/).textContent))
      .toEqual(['Roteamento', 'Transferência', 'Resposta']);
    expect(screen.getByText(/Collect factual evidence\./)).toBeInTheDocument();
  });
});
