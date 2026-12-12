import { DatabaseAdapter, type Db } from "../../../../core/database/database_adapter.ts";
import { SendPolicyChangeRepository } from "../adapters/send_policy_change_repository.ts";
import { SendPolicyDefaultRepository } from "../adapters/send_policy_default_repository.ts";
import type { SendPolicyDefault } from "../models/send_policy_default_model.ts";
import { SendPolicyConflictError, SendPolicyInvalidError, type GroupTrigger, type SendMode, type SendPolicyChanger } from "../models/send_policy_model.ts";

export interface SetSendPolicyDefaultInput {
  accountId: number;
  version: number;
  userMode: SendMode;
  groupMode: SendMode;
  groupTrigger: GroupTrigger;
  by: SendPolicyChanger;
}

const snapshot = (d: Pick<SendPolicyDefault, "userMode" | "groupMode" | "groupTrigger">): Record<string, unknown> =>
  ({ default_user_mode: d.userMode, default_group_mode: d.groupMode, default_group_trigger: d.groupTrigger });

/** The owner changes the defaults for conversations without their own mode; versioned and kept in the history. */
export class SetSendPolicyDefaultUseCase {
  private readonly db: Db;
  private readonly defaults: SendPolicyDefaultRepository;
  private readonly history: SendPolicyChangeRepository;

  constructor(db: Db, now: () => number = Date.now) {
    this.db = db;
    this.defaults = new SendPolicyDefaultRepository(db, now);
    this.history = new SendPolicyChangeRepository(db, now);
  }

  execute(input: SetSendPolicyDefaultInput): SendPolicyDefault {
    return DatabaseAdapter.transaction(this.db, () => {
      const current = this.defaults.get(input.accountId);
      if (!current) throw new SendPolicyInvalidError("tài khoản chưa có mặc định quyền gửi (chưa nhập send.allowlist); mở lại trang rồi thử lại");
      if (current.version !== input.version) {
        throw new SendPolicyConflictError(`mặc định đã đổi (version ${current.version}, không phải ${input.version}); đọc lại rồi thử lại`);
      }
      const before = snapshot(current);
      const after = snapshot(input);
      if (JSON.stringify(before) === JSON.stringify(after)) return current;
      this.defaults.update(input.accountId, input.version, input, input.by);
      this.history.insert({
        accountId: input.accountId, subject: "send_policy_defaults", threadType: null, zaloThreadId: null, targetLabel: null,
        before, after, changedBy: input.by,
      });
      const saved = this.defaults.get(input.accountId);
      if (!saved) throw new Error("send_policy_defaults: hàng vừa ghi không đọc lại được");
      return saved;
    });
  }
}
