/** How busy one conversation was in a time range (MCP `list_active_conversations`). */
export interface ConversationActivity {
  conversationId: number;
  messageCount: number;
  /** messages the account sent itself */
  ownMessageCount: number;
  firstMessageAt: number;
  lastMessageAt: number;
}
