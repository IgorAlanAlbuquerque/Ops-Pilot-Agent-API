import type { ConversationState } from '../types/conversation';

export const initialConversation: ConversationState = {
  messages: [],
  status: 'idle',
};
