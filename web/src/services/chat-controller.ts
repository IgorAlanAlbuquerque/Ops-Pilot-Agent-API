import { sendChatMessage } from './chat-api';
import type { ChatMessage, ConversationState } from '../types/conversation';

export async function submitMessage(
  state: ConversationState,
  baseUrl: string,
  message: string,
): Promise<ConversationState> {
  const text = message.trim();
  if (!text) return { ...state, error: 'Digite uma mensagem antes de enviar.' };
  if (state.status === 'sending') return state;

  const userMessage: ChatMessage = {
    id: globalThis.crypto.randomUUID(),
    role: 'user',
    content: text,
  };
  const sending: ConversationState = {
    ...state,
    messages: [...state.messages, userMessage],
    status: 'sending',
    error: undefined,
  };

  try {
    const result = await sendChatMessage(baseUrl, text, state.conversationId);
    if (result.kind === 'pending') {
      const assistant: ChatMessage = {
        id: globalThis.crypto.randomUUID(),
        role: 'assistant',
        content: result.data.prompt ?? 'Esta resposta aguarda sua aprovação.',
        trace: result.data.trace,
        pendingDecision: {
          status: 'pending',
          prompt: result.data.prompt ?? 'Aprovar a ação proposta?',
        },
      };
      return { ...sending, messages: [...sending.messages, assistant], status: 'success' };
    }
    const assistant: ChatMessage = {
      id: globalThis.crypto.randomUUID(),
      role: 'assistant',
      content: result.data.answer,
      trace: result.data.trace,
    };
    return {
      ...sending,
      conversationId: result.data.conversationId,
      messages: [...sending.messages, assistant],
      status: 'success',
    };
  } catch (error) {
    return {
      ...sending,
      status: 'error',
      error: error instanceof Error ? error.message : 'Não foi possível concluir a solicitação.',
    };
  }
}
