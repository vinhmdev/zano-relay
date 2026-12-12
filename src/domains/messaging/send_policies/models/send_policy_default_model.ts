import type { GroupTrigger, SendMode, SendPolicyChanger } from "./send_policy_model.ts";

/**
 * One account's defaults for conversations without their own mode (`send_policy_defaults`), with the record of the
 * one-time import of config `send.allowlist` (ADR-0007 §4). Created by that import.
 */
export interface SendPolicyDefault {
  accountId: number;
  userMode: SendMode;
  groupMode: SendMode;
  groupTrigger: GroupTrigger;
  /** sha256 of the imported allowlist entries; null when the config had none */
  allowlistImportHash: string | null;
  allowlistImportedAt: number;
  version: number;
  updatedAt: number;
  updatedBy: SendPolicyChanger;
}
