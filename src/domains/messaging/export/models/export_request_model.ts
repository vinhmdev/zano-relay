export type ExportFormat = "json" | "csv" | "md";

/** Export one conversation in [from, to) to a format. */
export interface ExportRequest {
  conversation: string;
  from: number | null;
  to: number | null;
  format: ExportFormat;
}
