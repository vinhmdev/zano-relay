import type { ThreadType } from "../../../../shared/zalo/thread_type_model.ts";

/** A `send.allowlist` name entry bound once to one Zalo thread (table `allowlist_bindings`). */
export interface AllowlistBinding {
  /** the entry as written in config.yaml, trimmed */
  entry: string;
  accountId: number;
  threadType: ThreadType;
  zaloThreadId: string;
  /** the conversation's name when it was bound */
  boundName: string;
  boundAt: number;
}
