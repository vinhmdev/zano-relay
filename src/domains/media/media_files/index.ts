/** media/media_files: downloaded attachment bytes in the media dir. Owns table `media_files`. */
export { DownloadAttachmentUseCase } from "./usecases/download_attachment_usecase.ts";
export { MediaToolHandler } from "./interface/media_tool_handler.ts";

export const MEDIA_FILES_OWNED_TABLES = ["media_files"] as const;
