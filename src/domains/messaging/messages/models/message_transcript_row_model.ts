/** One message of a conversation transcript (export), with its attachments and reactions as JSON arrays. */
export interface MessageTranscriptRow {
  id: number;
  msg_id: string;
  sent_at: number;
  sender_zalo_uid: string | null;
  sender_name: string | null;
  is_self: number;
  kind: string;
  msg_type: string;
  content_text: string | null;
  quote_text: string | null;
  /** messages.is_deleted: 1 = recalled (thu hồi) */
  is_undone: number;
  attachments: string | null;
  reactions: string | null;
}
