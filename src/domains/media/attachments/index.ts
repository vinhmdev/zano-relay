/** media/attachments: attachment metadata of messages. Owns table `attachments`. */
export type { Attachment } from "./models/attachment_model.ts";
export type { StoredAttachment } from "./models/stored_attachment_model.ts";
export { AttachmentRepository } from "./adapters/attachment_repository.ts";

export const ATTACHMENTS_OWNED_TABLES = ["attachments"] as const;
