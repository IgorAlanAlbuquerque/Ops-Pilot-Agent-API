import { describe, expect, it } from 'vitest';
import { submitMessage } from './chat-controller';
import { initialConversation } from './chat-state';

describe('chat state', () => {
  it('rejects whitespace-only input', async () => {
    const next = await submitMessage(initialConversation, 'http://localhost:3000/opspilot/', '   ');
    expect(next.status).toBe('idle');
    expect(next.error).toContain('Digite');
  });

  it('prevents a second send while one is active', async () => {
    const sending = { ...initialConversation, status: 'sending' as const };
    const next = await submitMessage(sending, 'http://localhost:3000/opspilot/', 'hello');
    expect(next).toBe(sending);
  });
});
