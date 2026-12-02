import { chatResponseSchema, pendingResponseSchema } from '../types/chat';

export type ChatResult =
  | { kind: 'success'; data: ReturnType<typeof chatResponseSchema.parse> }
  | { kind: 'pending'; data: ReturnType<typeof pendingResponseSchema.parse> };

export async function sendChatMessage(
  baseUrl: string,
  message: string,
  conversationId?: string,
): Promise<ChatResult> {
  const text = message.trim();
  if (!text) throw new Error('Digite uma mensagem antes de enviar.');

  const base = baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`;
  const response = await fetch(`${base}chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      message: text,
      ...(conversationId ? { conversationId } : {}),
    }),
  });

  const payload = await response.json().catch(() => null);
  if (response.status === 202) {
    const parsed = pendingResponseSchema.safeParse(payload);
    if (!parsed.success) throw new Error('A API retornou uma resposta pendente inválida.');
    return { kind: 'pending', data: parsed.data };
  }
  if (!response.ok) {
    throw new Error(
      typeof payload?.error === 'string'
        ? payload.error
        : 'Não foi possível comunicar com a API.',
    );
  }

  const parsed = chatResponseSchema.safeParse(payload);
  if (!parsed.success) throw new Error('A API retornou uma resposta inválida.');
  return { kind: 'success', data: parsed.data };
}
