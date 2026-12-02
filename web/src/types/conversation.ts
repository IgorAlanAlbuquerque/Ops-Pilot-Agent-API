import type { TraceEvent } from './trace';

export type ChatMessage = {
  id: string;
  role: 'user' | 'assistant';
  content: string;
  trace?: TraceEvent[];
  pendingDecision?: {
    status: 'pending' | 'approved' | 'denied';
    prompt: string;
  };
};

export type ConversationState = {
  messages: ChatMessage[];
  conversationId?: string;
  status: 'idle' | 'sending' | 'success' | 'error';
  error?: string;
};
