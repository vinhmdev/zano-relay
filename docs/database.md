# Cơ sở dữ liệu Zano-relay

File: `<data-dir>/zano-relay.db` (mặc định `~/.local/share/zano-relay/zano-relay.db`, xem [ADR-0003](decisions/ADR-0003-per-user-data-dir-and-daemon-exit-codes.md) và [ADR-0006](decisions/ADR-0006-rename-to-zano-relay.md)), quyền `0600`, thư mục `0700`.
Schema nằm trong `migrations/NNNN_name.sql`; bảng `schema_migrations` ghi phiên bản đã áp dụng.

## Vì sao `node:sqlite` (không dùng better-sqlite3)

| Tiêu chí | `node:sqlite` (đã chọn) | better-sqlite3 |
|---|---|---|
| Cài đặt | Có sẵn trong Node ≥ 22.13 (không cờ), không native build | Addon C++, cần prebuild khớp ABI Node hoặc toolchain |
| FTS5 | Bật sẵn (đã kiểm tra: SQLite 3.51.3 trong Node 24.15) | Bật sẵn |
| API | Đồng bộ, `prepare/get/all/run`, named params, `RETURNING` | Tương tự, nhiều tiện ích hơn (`.transaction()`) |
| Rủi ro | Module còn "release candidate", API có thể đổi nhẹ | Ổn định lâu năm |

Dự án là CLI cá nhân, một tiến trình ghi; tránh native build là lợi ích lớn nhất (cài trên máy mới/launchd không vướng
`node-gyp`). Giao dịch được tự viết (`BEGIN IMMEDIATE … COMMIT`, `src/core/database/database_adapter.ts`).

## PRAGMA khi mở kết nối

| PRAGMA | Giá trị | Lý do |
|---|---|---|
| `journal_mode` | `WAL` | `stats`/`export`/`search` đọc trong khi `listen` đang ghi mà không chặn nhau |
| `synchronous` | `NORMAL` | An toàn với WAL (chỉ có thể mất giao dịch cuối khi mất điện), ít fsync hơn `FULL` |
| `foreign_keys` | `ON` | SQLite mặc định tắt theo từng kết nối |
| `busy_timeout` | `5000` ms | Hai lệnh chạy chồng (vd. `sync` khi `listen` đang chạy) sẽ chờ thay vì lỗi `SQLITE_BUSY` |

## Quy ước

- Mọi thời điểm là **UTC epoch milliseconds** (`INTEGER`). Đổi sang giờ VN: `datetime(sent_at/1000, 'unixepoch', '+7 hours')`.
- Mọi Zalo id là **TEXT** (vượt 2^53, không được làm tròn).
- Mọi bảng lấy từ Zalo được **phạm vi hoá theo `account_id`**: một DB chứa được nhiều tài khoản mà id không đụng nhau.
- `raw_json` giữ nguyên payload zca-js để không mất thông tin khi ánh xạ.
- Tất cả bảng dùng `STRICT` (sai kiểu → lỗi ngay, không âm thầm ép kiểu).
- Mọi ghi đều là upsert idempotent: `INSERT … ON CONFLICT (khóa Zalo) DO UPDATE`. Chạy `sync` hai lần hay nhận lại cùng một
  sự kiện không sinh dòng trùng.

## Sơ đồ ER

```mermaid
erDiagram
    accounts ||--o{ users : "biết"
    accounts ||--o{ chat_groups : "tham gia"
    accounts ||--o{ conversations : "có"
    accounts ||--o{ messages : "sở hữu"
    accounts ||--o{ sync_state : "checkpoint"
    accounts ||--o{ sync_runs : "lần chạy"
    accounts ||--o{ zalo_events : "nhận"
    accounts ||--o{ reactions : "sở hữu"
    accounts ||--o{ message_events : "sở hữu"
    accounts ||--o{ media_files : "sở hữu"
    users |o--o{ reactions : "thả"
    chat_groups ||--o{ group_members : "gồm"
    users ||--o{ group_members : "là"
    users |o--o{ conversations : "1-1 với"
    chat_groups |o--o{ conversations : "là"
    conversations ||--o{ messages : "chứa"
    users |o--o{ messages : "gửi"
    messages |o--o{ messages : "trả lời (reply_to)"
    messages ||--o{ attachments : "đính kèm"
    messages ||--o{ message_mentions : "nhắc tên"
    messages |o--o{ reactions : "được thả"
    conversations ||--o{ reactions : "trong"
    messages |o--o{ message_events : "sửa / thu hồi"
    conversations ||--o{ message_events : "trong"
    messages ||--o| messages_fts : "rowid = id (chỉ tin có chữ)"
    accounts |o--o{ send_attempts : "ghi lại (account_id có thể NULL)"
    conversations |o--o{ send_attempts : "đích"
    messages |o--o{ send_attempts : "tạo ra / nhắm tới"
    accounts ||--o{ drafts : "có"
    conversations |o--o{ drafts : "trả lời trong"
    messages |o--o{ drafts : "trích dẫn / trả lời"
    drafts |o--o{ send_attempts : "gửi qua (draft_id)"
    accounts ||--o| cloud_threads : "Cloud của tôi là"
    accounts ||--o| cloud_review_state : "mã nối, đã đọc Cloud tới"
    accounts ||--o{ cloud_notice_posts : "tin đã đăng vào Cloud"
    accounts ||--o{ allowlist_bindings : "ràng buộc tên"
    accounts ||--o| send_policy_defaults : "chế độ mặc định"
    accounts ||--o{ conversation_policies : "chế độ từng hội thoại"
    accounts ||--o{ send_policy_changes : "lịch sử quyền gửi"
    accounts ||--o| listener_leases : "một listener"
    accounts ||--o{ phone_sync_requests : "yêu cầu kéo từ điện thoại"
    messages ||--o{ media_files : "đã tải"
    conversations ||--o| notification_batches : "lô tin chờ báo"
    accounts ||--o{ notification_batches : "sở hữu"
    accounts |o--o{ webhook_deliveries : "báo cho (NULL nếu chưa đăng nhập)"
    conversations |o--o{ webhook_deliveries : "về (SET NULL khi xoá)"

    accounts {
        INTEGER id PK
        TEXT zalo_uid UK
    }
    users {
        INTEGER id PK
        INTEGER account_id FK
        TEXT zalo_uid "UK(account_id, zalo_uid)"
        INTEGER is_friend
    }
    chat_groups {
        INTEGER id PK
        INTEGER account_id FK
        TEXT zalo_group_id "UK(account_id, zalo_group_id)"
    }
    group_members {
        INTEGER id PK
        INTEGER group_id FK
        INTEGER user_id FK
        TEXT role
        INTEGER is_active
    }
    conversations {
        INTEGER id PK
        INTEGER account_id FK
        TEXT thread_type "user or group"
        TEXT zalo_thread_id "UK(account_id, zalo_thread_id, thread_type)"
    }
    messages {
        INTEGER id PK
        INTEGER conversation_id FK
        INTEGER sender_user_id FK
        TEXT msg_id "UK(account_id, msg_id)"
        TEXT cli_msg_id
        INTEGER sent_at
        INTEGER is_deleted
        TEXT source
        TEXT content_source
    }
    attachments {
        INTEGER id PK
        INTEGER message_id FK
        INTEGER ordinal "UK(message_id, ordinal)"
    }
    reactions {
        INTEGER id PK
        INTEGER message_id FK
        TEXT target_msg_id
        TEXT event_msg_id "UK(account_id, event_msg_id, target_msg_id)"
    }
    message_events {
        INTEGER id PK
        INTEGER message_id FK
        TEXT event_type "undo, edit, delete"
        TEXT event_msg_id "UK(account_id, event_type, event_msg_id)"
    }
    zalo_events {
        INTEGER id PK
        TEXT dedupe_key "UK(account_id, dedupe_key)"
    }
    sync_state {
        INTEGER account_id PK
        TEXT scope PK
    }
    sync_runs {
        INTEGER id PK
        TEXT command
        INTEGER pid
        INTEGER heartbeat_at
        INTEGER phone_sync
        INTEGER phone_since_ms "0009"
    }
    send_attempts {
        INTEGER id PK
        INTEGER account_id FK
        TEXT action
        TEXT status
        INTEGER conversation_id FK
        INTEGER message_id FK
        TEXT result_msg_id
        TEXT origin "0011"
        INTEGER draft_id FK "0011"
    }
    drafts {
        INTEGER id PK
        INTEGER account_id FK
        INTEGER conversation_id FK
        TEXT status
        TEXT text
        TEXT original_text
        INTEGER version
        INTEGER expires_at
        INTEGER send_attempt_id FK
        TEXT short_code
        TEXT cloud_msg_id
        INTEGER cloud_notice_at "0013"
        INTEGER cloud_notice_seen_message_id "0013"
    }
    cloud_threads {
        INTEGER account_id PK
        TEXT zalo_thread_id "0013"
        INTEGER linked_message_id
        INTEGER linked_at
        INTEGER confirmed_at
    }
    cloud_review_state {
        INTEGER account_id PK
        TEXT link_code "0013"
        INTEGER link_requested_at
        INTEGER last_message_id
        INTEGER updated_at
    }
    cloud_notice_posts {
        INTEGER id PK
        INTEGER account_id FK "0014"
        TEXT kind "notice, digest"
        INTEGER posted_at
    }
    listener_leases {
        INTEGER account_id PK
        TEXT holder_kind "listen, daemon, phone_sync"
        INTEGER pid
        INTEGER heartbeat_at
    }
    phone_sync_requests {
        INTEGER id PK
        INTEGER account_id FK
        INTEGER since_ms "0 = all history"
        TEXT status "queued, running, done, error, cancelled"
        TEXT run_by "daemon, ui"
        INTEGER pid
        TEXT progress_json "0008"
        INTEGER run_id "0009"
    }
    media_files {
        INTEGER id PK
        INTEGER message_id FK
        INTEGER attachment_ordinal "UK(message_id, attachment_ordinal)"
        TEXT sha256
        TEXT rel_path
    }
    pacing_slots {
        TEXT scope PK
        INTEGER next_slot_at
    }
    allowlist_bindings {
        TEXT entry PK
        INTEGER account_id FK
        TEXT thread_type
        TEXT zalo_thread_id
    }
    send_policy_defaults {
        INTEGER account_id PK
        TEXT default_user_mode
        TEXT default_group_mode
        TEXT default_group_trigger
        TEXT allowlist_import_hash
        INTEGER version
    }
    conversation_policies {
        INTEGER id PK
        INTEGER account_id FK
        TEXT thread_type "UK(account_id, thread_type, zalo_thread_id)"
        TEXT zalo_thread_id
        TEXT mode "NULL = theo mặc định"
        TEXT group_trigger
        INTEGER is_hidden_from_mcp
        INTEGER version
    }
    send_policy_changes {
        INTEGER id PK
        INTEGER account_id FK
        TEXT subject
        TEXT zalo_thread_id
        TEXT before_json
        TEXT after_json
        TEXT changed_by
    }
    notification_batches {
        INTEGER conversation_id PK
        INTEGER account_id FK
        INTEGER notified_through_at "mốc đã báo"
        INTEGER pending_count
        INTEGER first_message_id
        INTEGER last_message_id
        INTEGER last_seen_at
    }
    webhook_deliveries {
        INTEGER id PK
        TEXT delivery_id UK "khoá của dòng"
        TEXT target_id "nơi nhận trong webhook_targets.json"
        TEXT event "zalo.messages, zalo.session_lost"
        INTEGER account_id FK
        INTEGER conversation_id FK
        TEXT status "pending, delivered, failed, cancelled"
        INTEGER attempts
        INTEGER next_attempt_at
    }
    session_incidents {
        INTEGER id PK
        TEXT reason
        INTEGER opened_at
        INTEGER resolved_at
    }
    login_unavailable_streak {
        INTEGER id PK "luôn 1"
        INTEGER failures
        INTEGER first_failed_at
        INTEGER last_failed_at
    }
    schema_migrations {
        INTEGER version PK
        TEXT checksum
    }
```

## Bảng và cột chính

Mỗi bảng thuộc đúng một feature, và chỉ repository của feature đó được ghi vào bảng (xem [domain-map](domain-map.md)).
Tên khái niệm chuẩn nằm trong [glossary](glossary.md). Ví dụ: bảng `users` là *contact*, bảng `chat_groups` là *group*.
Các tên bảng cũ được giữ lại để không làm hỏng truy vấn SQL đã lưu ([known-violations](known-violations.md) KV-04).

### `accounts` — tài khoản đã đăng nhập
`zalo_uid` (UNIQUE) là id Zalo của chính bạn. `last_login_at` cập nhật mỗi lần `sync`. Tài khoản cũng có một dòng
`users` với `source = 'self'` để làm người gửi của tin `is_self = 1`.

### `users` — mọi người dùng Zalo tài khoản này biết
Bạn bè (`getAllFriends`), thành viên nhóm (`getGroupInfo` + `getGroupMembersInfo`), người lạ nhắn tin. UNIQUE
`(account_id, zalo_uid)`.
- `is_friend`: 1 nếu có trong danh sách bạn bè lần `sync` gần nhất (người không còn trong danh sách bị hạ về 0).
- `source`: nguồn "mạnh nhất" từng thấy: `self` > `friend` > `group_member` > `message`.
- Tên từ tin nhắn (`dName`) chỉ điền khi chưa có tên, không đè tên hồ sơ.

### `chat_groups` — nhóm
UNIQUE `(account_id, zalo_group_id)`. `is_member = 0` khi nhóm không còn trong `getAllGroups` (đã rời/bị xoá).
(Tên bảng không phải `groups` vì `GROUPS` là từ khoá SQL.)

### `group_members`
UNIQUE `(group_id, user_id)`. `role`: `owner` (creatorId) / `admin` (adminIds) / `member`.
`is_active`, `joined_at`, `left_at` cập nhật từ sự kiện `group_event` (join/leave/remove_member/block_member/add_admin/remove_admin)
và từ `sync` (chỉ đánh dấu rời nhóm khi danh sách thành viên đủ `totalMember`).

### `conversations` — một luồng chat (1-1 hoặc nhóm)
UNIQUE `(account_id, zalo_thread_id, thread_type)`. 1-1 trỏ `user_id`, nhóm trỏ `group_id` (CHECK đảm bảo không lẫn).
`last_message_at` = max(`sent_at`) của tin đã lưu. `title` để trống: tên hiển thị lấy từ `users`/`chat_groups`.

### `messages`
| Cột | Ý nghĩa |
|---|---|
| `msg_id` | Global msgId của Zalo. Tin đồng bộ từ điện thoại không có global id thì là `cli:<sender>:<cliMsgId>`; khi chính tin đó đến lại với id thật (listener / lịch sử nhóm), dòng tạm được đổi sang id thật thay vì thêm dòng thứ hai (và ngược lại: bản phone sync không id đến sau gắn vào dòng id thật). Khớp theo (tài khoản, hội thoại, `cli_msg_id`, người gửi). UNIQUE `(account_id, msg_id)` |
| `cli_msg_id` | Client msgId (dùng khi thu hồi chỉ có cliMsgId) |
| `msg_type` | Kiểu gốc: `webchat`, `chat.photo`, `share.file`… hoặc `sync:<số>` cho tin đồng bộ từ điện thoại |
| `kind` | Chuẩn hoá: text, photo, sticker, file, video, voice, gif, link, location, contact, poll, todo, other |
| `content_text` | Văn bản tìm kiếm được: nội dung chữ, chú thích ảnh, tên file, tiêu đề + URL link |
| `content_json` | Nội dung dạng object (ảnh, file, sticker…) |
| `quote_*`, `reply_to_message_id` | Tin được trích dẫn; `reply_to_message_id` tự nối khi cả hai tin đã có (bất kể thứ tự đến) |
| `sent_at` | Thời điểm gửi (UTC ms, từ `ts`) |
| `is_self` | 1 nếu do chính bạn gửi (kể cả từ thiết bị khác, `selfListen: true`) |
| `is_deleted`, `deleted_at` | Soft-delete khi bị thu hồi. **Nội dung gốc vẫn giữ** trong `content_text` và được chép sang `message_events`. Ngoài DB gọi là *undone*: `is_undone` trong `export`, `undone`/`undone_at`/`include_undone` trong MCP, `search --exclude-undone` ([known-violations](known-violations.md) KV-04) |
| `source` | `listen` / `old_messages` / `cloud_history` / `phone_sync` / `sent` — nguồn đầu tiên ghi tin này (không bị ghi đè). `sent` = tin do công cụ MCP gửi, ghi ngay sau khi Zalo nhận |
| `content_source` | Nguồn đang đứng sau `msg_type`, `kind`, `sent_at`, `content_*`, `raw_json` và tệp đính kèm (xem dưới) |
| `raw_json` | Payload zca-js gốc |

**Thứ hạng nguồn.** Cùng một tin có thể đến từ nhiều nguồn với độ đầy đủ khác nhau: `listen` = `cloud_history` (payload
zca-js đầy đủ) > `old_messages` > `phone_sync` (protobuf rút gọn: `msgType` là số, link chỉ còn tiêu đề…) > `sent`
(dòng dựng từ chính lời gọi gửi, trước khi Zalo gửi lại bản echo). Khi upsert,
các cột nội dung chỉ được thay khi nguồn mới **xếp hạng ≥** `content_source` hiện tại; bản `phone_sync` đến sau bản
listener không làm tin bị "xuống cấp" (kể cả `ttl`). `sender_*`, `cli_msg_id`, `quote_*` chỉ được điền khi đang trống; `is_self` chỉ
bật lên, không tắt.

Nếu cùng `msg_id` đến lại với nội dung khác trên tin chưa bị thu hồi **từ cùng họ nguồn** (cùng là payload zca-js, hoặc
cùng là phone sync, hoặc cùng là `sent`), nội dung cũ được lưu thành một dòng `message_events(event_type='edit')` trước khi cập nhật. Khác
họ nguồn thì chỉ là khác định dạng, không ghi "edit". Payload giống hệt không đổi gì (kể cả `updated_at`). Tin đã thu
hồi không bao giờ bị ghi đè nội dung.

**Tin mình gửi qua MCP không bị lưu hai lần.** `send_message`/`send_image`/`send_file` ghi một dòng `source = 'sent'`
với `msg_id` Zalo trả về. Vì `selfListen: true`, listener nhận lại chính tin đó (cùng `msgId`, có thêm `cliMsgId`): upsert
gặp `UNIQUE (account_id, msg_id)`, nâng `content_source` lên `listen`, điền `cli_msg_id` và không tính là "edit". Test:
`tests/integration/bootstrap/mcp_module_test.ts` ("echo merge").

### `attachments`
UNIQUE `(message_id, ordinal)`. `kind`, `url`, `thumb_url`, `hd_url`, `file_name`, `file_ext`, `file_size` (byte),
`width`, `height`, `duration_ms`, `checksum`, `raw_json`. Chỉ lưu **metadata + URL** của Zalo CDN, không tải file
(URL CDN có thể hết hạn).

### `message_mentions`
`mentioned_uid` (`-1` = @All), `pos`, `len` theo ký tự trong nội dung.

### `reactions`
Mỗi sự kiện reaction của Zalo có thể nhắm nhiều tin (`rMsg[]`) → một dòng cho mỗi (sự kiện, tin đích).
UNIQUE `(account_id, event_msg_id, target_msg_id)`. `icon` là mã Zalo (`/-heart`, `/-strong`, `:>`…); `''` nghĩa là
gỡ cảm xúc. `message_id` NULL nếu tin đích chưa có trong DB; tự nối khi tin đó được lưu.

### `message_events` — sửa / thu hồi
`event_type`: `undo` (thu hồi, từ sự kiện `undo` của listener), `edit` (nội dung đổi, phát hiện khi upsert), `delete`
(dự phòng). `previous_content_text/json` giữ bản gốc. Thu hồi đến trước tin gốc vẫn được ghi; khi tin gốc tới, nó
được đánh dấu `is_deleted` và bản gốc được điền vào sự kiện.

### `zalo_events`
Nhật ký append-only cho `group_event` và `friend_event` (`category`, `event_type`, `act`, `zalo_thread_id`,
`raw_json`). UNIQUE `(account_id, dedupe_key)`. Với `group_event`, `dedupe_key` = SHA-256 của payload (cộng thời điểm nhận nếu Zalo
không gửi `time`), nên nhận lại cùng sự kiện không nhân đôi. Với `friend_event`, Zalo không gửi thời điểm nên khoá luôn
gồm thời điểm nhận: nhận lại sẽ thành dòng mới (`zalo_event_mapper.ts`).

### `sync_state` — trạng thái đồng bộ và checkpoint để chạy tiếp
Khoá `(account_id, scope)`. Checkpoint (giá trị chạy tiếp) nằm ở cột `cursor_json` (tên cũ, KV-04). Scope dùng:
`profile`, `friends`, `groups` (checkpoint `{lastGroupId}` — id nhóm cuối cùng đã lưu; nhóm được xử lý theo thứ tự id nên
lần sau chạy tiếp từ nhóm sau nó, nhóm mới vào/rời giữa chừng không làm lệch vị trí), `group_history:<groupId>`,
`phone_sync` (`{from, completedAt, messagesSkipped}`), `listen` (`{connectedAt}`).

Checkpoint `group_history:<groupId>`:

| Trường | Ý nghĩa |
|---|---|
| `phase` | `backfill` khi còn đi lùi lấy tin cũ; `complete` khi Zalo báo hết (`hasMore = 0`, trang rỗng bị lọc hoặc không đổi `lastMsgId`, hay lỗi `-69`) |
| `lastMsgId`, `isOld`, `pages` | Vị trí đi lùi tiếp theo của backfill và số trang đã lấy |
| `newest` | `{msgId, sentAt}` — tin mới nhất đã lưu mà bên dưới không còn khoảng hở |
| `catchUp` | `{lastMsgId, isOld, boundary, topNewest}` hoặc `null` — lượt lấy tin mới đang dở vì hết `--max-pages`; lần sau đi tiếp tới `boundary` rồi `newest = topNewest` |

Checkpoint được ghi **trong cùng giao dịch** với các tin của trang đó, nên dừng giữa chừng không bỏ sót hay đếm trùng trang.

### `sync_runs`
Một dòng cho mỗi lần `sync`/`listen`: `status` (`running/done/error/stopped`), `summary_json`, `error`, `pid` (tiến
trình sở hữu), `heartbeat_at` (`listen` và `sync` cập nhật mỗi phút khi đang chạy) và `phone_sync` (1 nếu sync có
`--phone-sync`). `phone_since_ms` (migration 0009) là mốc đầu khoảng của phone sync (`0` = toàn bộ lịch sử), ghi lúc
bắt đầu chạy, để trang cấu hình ghi "từ điện thoại · Khoảng: 7 ngày (từ …)"; `NULL` với sync khác và với phone sync chạy
trước migration 0009, trừ khi migration 0010 tìm được yêu cầu đã khởi chạy nó: yêu cầu cùng tài khoản, cùng `pid`,
bắt đầu không quá 5 giây trước lượt chạy (lấy yêu cầu gần nhất; hoà hoặc một yêu cầu khớp hai lượt chạy thì bỏ qua),
rồi điền `phone_since_ms` và `run_id` của yêu cầu đó (chỉ điền ô `NULL`, chạy lại không đổi gì). `stats` đọc bảng này cho
mục "Lần chạy gần nhất".
`sync --phone-sync` dùng `pid` + `heartbeat_at` để biết `listen` có đang chạy thật không, và `listen` dùng chúng (cùng
`phone_sync = 1`) để biết một phone sync có đang chạy không: dòng `running` mà PID đã chết hoặc quá 5 phút không có
heartbeat được đánh dấu `error` (stale).

### `send_attempts` — nhật ký mọi lần ghi lên Zalo
Một dòng cho mỗi lần gọi `send_message`, `send_image`, `send_file`, `react_to_message`, `undo_message`, `mark_conversation_read` (cột `action` mang đúng tên công cụ, từ migration 0003), dù kết quả là
gì: `pending` (đang gọi Zalo) → `sent` / `failed`, hoặc `dry_run` / `refused` (chế độ hội thoại không cho, quá giới hạn, không phải
tin của mình…). `reason` ghi lý do. `request_json` là tham số đã che: với tệp chỉ lưu tên, kích thước, sha256, không lưu
nội dung. Giới hạn `send.per_minute` / `send.per_hour` đếm các dòng `pending` + `sent` + `failed` của tài khoản
trong mọi tiến trình dùng chung DB (đếm và chèn trong cùng `BEGIN IMMEDIATE`). Từ migration 0011, `origin` ghi ai yêu
cầu (`mcp` mặc định, `owner_ui` khi chủ tài khoản gửi nháp trên trang cấu hình, `owner_zalo` khi chủ tài khoản trả lời
"ok" vào tin nháp trong "Cloud của tôi", `system` khi Zano-relay tự đăng tin nháp, tin gom hay câu trả lời vào "Cloud của
tôi" đã nối) và `draft_id` trỏ tới nháp đó. Tin agent gửi mà thành nháp không có dòng ở đây: dòng `drafts` là bản ghi của
nó. Dòng `system` không tính vào `send.per_minute` / `send.per_hour` mà có trần riêng (5 tin mỗi 10 phút, 20 tin mỗi giờ).

### `drafts` — tin agent gửi bị giữ lại, chờ chủ tài khoản (migration 0011)
Một dòng cho mỗi lần agent gọi `send_message` mà chế độ của hội thoại giữ lại thành nháp, `created_via` là `send_message`
([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §7.1, §14, mục "Send modes, as built").
`text` là nội dung sẽ gửi, `original_text` là câu agent viết (chủ tài khoản sửa thì hai cột khác nhau), `reason` để trống
(`send_message` không có lý do), `client_label` là tên ứng dụng MCP (chỉ có khi agent nối qua stdio). Trạng thái: `pending` → `sending`
(một lần gửi đã nhận nháp, trong `BEGIN IMMEDIATE`, nên bấm hai lần chỉ gửi một lần) → `sent` / `failed`; lần gửi bị từ
chối hoặc chạy thử trả nháp về `pending`. Nháp còn `sending` 10 phút sau khi nhận (tiến trình chết giữa lúc gửi) được
đọc là `failed` và được ghi lại ở lần tạo nháp kế tiếp. `discarded` kèm `discard_reason` (`owner`; `agent` chỉ còn ở dòng cũ) và
`discard_note`. Nháp `pending` có `expires_at` đã qua được đọc là `expired` (không ghi lúc đọc); lần tạo nháp kế tiếp mới ghi
`expired`. `version` tăng mỗi lần đổi, lệnh ghi kèm `version` cũ bị từ chối. `short_code` (3 ký tự) duy nhất trong các
nháp đang mở và luôn có ít nhất một chữ số. `trigger_kind` ghi vì sao có nháp: `direct` (chat 1-1), `mention` (tin trong
nhóm tag chủ tài khoản), `needs_answer` (tin trong nhóm không tag, nhóm đặt **Khi cần trả lời**). Từ release 0.1.1,
luồng duyệt trong "Cloud của tôi" ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) "Cloud review, as
built") dùng các cột còn lại:
`cloud_notice_status` (`none` → `sent`, `digest` hoặc `failed`; `failed` được thử lại sau 10 phút), `cloud_msg_id` (id
tin nháp hiện tại đã đăng), `cloud_notice_at` (migration 0013, lúc đăng), `cloud_notice_seen_message_id` (migration 0013,
`messages.id` mới nhất của hội thoại lúc viết tin nháp: có tin của người kia sau mốc này thì `ok` không gửi mà đăng
lại tin nháp). Chủ tài khoản gửi bản đã sửa trên trang thì các cột `cloud_*` của nháp được xoá, để tin nháp mới hiện
câu đã sửa. Chủ tài khoản trả lời "ok" vào tin nháp hiện
tại thì nháp được nhận (`sending`) với `decided_via = owner_zalo` và `cloud_reply_msg_id` (tin trả lời) rồi gửi ngay;
"huỷ" thì nháp thành `discarded` với `discard_reason = owner`, `decided_via = owner_zalo`. Chủ tài khoản tự trả lời
trong hội thoại thì nháp đang chờ thành `discarded` với `discard_reason = owner_replied`, `decided_via = auto`.
Trạng thái `approved` và các cột `send_after`, `cloud_cli_msg_id` có từ migration 0011 nhưng không dùng (thời gian chờ 10 giây đã bỏ trước khi phát hành).

### `cloud_threads` — hội thoại "Cloud của tôi" của tài khoản (migration 0013, `messaging/outbound`)
Một dòng mỗi tài khoản: `zalo_thread_id` là id hội thoại 1-1 "Cloud của tôi" (một tài khoản do Zalo quản lý, không phải
uid của chính tài khoản; Zalo từ chối gửi vào uid của chính mình, spike S1). Id này học từ chủ tài khoản: `linked_message_id`
là ghi chú của chủ tài khoản có mã nối trong hội thoại đó. Chỉ tin của Zano-relay (origin `system`) được ghi vào hội
thoại này, và `system` không ghi vào nơi nào khác. `confirmed_at` là lúc chủ tài khoản xác nhận trên trang rằng hội thoại
đã nối đúng là "Cloud của tôi"; trước đó Zano-relay không đăng gì vào đó. Nối lại thì `confirmed_at` về NULL. Bỏ nối trên
trang xoá dòng này. Migration 0013 cũng thêm chỉ mục
`ix_send_attempts_result_msg` trên `send_attempts.result_msg_id`, để nhận ra tin Zano-relay tự đăng.

### `cloud_review_state` — mã nối và tin cuối đã đọc trong "Cloud của tôi" (migration 0013, `messaging/drafts`)
Một dòng mỗi tài khoản. Khi công tắc bật mà chưa nối, `link_code` (4 ký tự, có ít nhất một chữ số) là mã chủ tài khoản
gõ vào "Cloud của tôi" (`Zano K7M4`), `link_requested_at` là lúc mở mã. `last_message_id` là `messages.id` của tin cuối
daemon đã xem: lúc chờ mã, trong mọi ghi chú của tài khoản (tính từ lúc mở mã, nên dòng gõ trước đó không tính); sau khi
nối, trong hội thoại "Cloud của tôi". Mỗi vòng khi `cloud_review.enabled` tắt, con trỏ nhảy tới tin mới nhất mà không xử
lý gì, nên bật lại không làm chạy lại các câu trả lời cũ.

### `cloud_notice_posts` — các tin nháp và tin gom đã đăng vào "Cloud của tôi" (migration 0014, `messaging/drafts`)
Một dòng mỗi lần Zano-relay đăng một tin nháp (`kind = notice`, kể cả đăng lại cho cùng nháp) hoặc một tin gom
(`kind = digest`), với `posted_at` là lúc đăng. Lần đăng lỗi cũng có dòng (tin có thể đã tới); lần bị từ chối vì hội
thoại đã bỏ nối trong lúc chờ thì không. Giới hạn 5 tin trong 10 phút và 20 tin trong một giờ đếm trên bảng này,
và tin gom tiếp theo chờ 10 phút sau `posted_at` của tin gom cuối. Dòng cũ hơn một ngày bị xoá khi ghi dòng mới. Chỉ mục
`ix_cloud_notice_posts_account_at` trên (`account_id`, `posted_at`).

### `allowlist_bindings` — mục tên của `send.allowlist` đã ghi cố định
Khoá `entry` (mục như viết trong config). Lần đầu một mục tên được dùng, nếu đúng một hội thoại có tên đó thì
`thread_type` + `zalo_thread_id` của nó được ghi vào đây (kèm `bound_name`, `bound_at`); từ đó mọi tiến trình, mọi phiên
agent dùng dòng này, không so tên nữa. Chủ máy xem bằng `zano-relay allowlist`, xoá bằng `allowlist --reset`.

Từ migration 0012, `send.allowlist` được nhập một lần thành chế độ Cho phép (bảng `conversation_policies`); bảng này
chỉ còn để tra mục tên cũ đã khớp hội thoại nào.

### `send_policy_defaults` — chế độ mặc định của tài khoản (migration 0012)
Một dòng mỗi tài khoản, tạo ở lần nhập `send.allowlist` ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md)
§4). `default_user_mode` (chat 1-1) và `default_group_mode` (nhóm) là `auto_send`, `draft_only` hoặc `blocked`, mặc định
`draft_only`; `default_group_trigger` là `mention_only` (mặc định) hoặc `needs_answer`. `allowlist_import_hash` là sha256
các mục đã nhập: allowlist trong config khác mã này thì log cảnh báo một lần mỗi tiến trình và không đọc. `version` tăng
mỗi lần đổi, lệnh ghi kèm `version` cũ bị từ chối.

### `conversation_policies` — chế độ gửi riêng của một hội thoại (migration 0012)
Khoá theo `account_id` + `thread_type` + `zalo_thread_id`, không theo `conversation_id` hay tên. `mode` và
`group_trigger` NULL nghĩa là theo mặc định của tài khoản; một dòng có thể chỉ để đặt `is_hidden_from_mcp` = 1 (**Ẩn khỏi
agent**: không công cụ MCP nào đọc được hội thoại này, webhook không báo). `updated_by` là `import`, `owner_ui` hoặc
`cli`; agent không đổi được.

### `send_policy_changes` — lịch sử đổi quyền gửi (migration 0012)
Chỉ thêm, không sửa. Mỗi lần đổi mặc định (`subject` = `send_policy_defaults`) hay chế độ một hội thoại
(`conversation_policy`) ghi giá trị trước (`before_json`), sau (`after_json`), tên hội thoại lúc đổi (`target_label`),
ai đổi và lúc nào.

### `listener_leases` — ai đang giữ listener
Zalo chỉ cho một websocket web mỗi tài khoản. Tiến trình giữ dòng này (`holder_kind` = `listen`, `daemon` hoặc
`phone_sync`) là chủ listener; tiến trình MCP stdio không bao giờ lấy. Dòng của tiến trình đã chết (cùng máy) hoặc quá hạn
heartbeat được tiến trình khác chiếm lại.

### `phone_sync_requests` — yêu cầu kéo tin từ điện thoại của giao diện cấu hình (migration 0007)
Kéo từ điện thoại cần listener web duy nhất của tài khoản, nên tiến trình đang giữ listener phải chạy nó
([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §5). Khi daemon giữ `listener_leases`, giao diện chỉ
chèn một dòng `queued` (`run_by = 'daemon'`); daemon xem bảng mỗi 3 giây, nhận dòng cũ nhất (`running`, `pid`,
`started_at`) rồi ghi `done` + `result_json` hoặc `error` + `reason`. Nếu lần kéo dừng giữa chừng sau khi đã lưu được một phần (dù gặp lỗi nghiêm trọng ở giữa, điện thoại không gửi được gì, hay có phần lịch sử bị lỗi `phone_parts_failed > 0`), các hội thoại nhận được vẫn được lưu và dòng luôn ghi `error` (không bao giờ `done`) kèm `reason` và số liệu đã lưu trong `result_json`; dữ liệu cũ từ v0.1.1 từng ghi nhầm `done` với lỗi tiền tố `"phone_sync: "` hoặc `"phone sync partition "` trong `result_json.errors` được chuẩn hoá khi đọc thành `error` kèm lý do mà không sửa trực tiếp hàng cũ. Khi không ai giữ listener, giao diện tự chạy
(`run_by = 'ui'`, giữ lease trong lúc chạy như `sync --phone-sync`). Đang có `listen` hay phone sync khác thì bị từ chối.
Mỗi tài khoản tối đa một dòng `queued`/`running` (partial unique index). Dòng `queued` quá 60 giây chưa được nhận, hoặc
`running` mà PID đã chết, thành `error` ở lần đọc/ghi kế tiếp. Daemon đang bận periodic sync thì trả dòng về `queued`.
`since_ms` là mốc bắt đầu, không giới hạn số ngày; `0` = toàn bộ lịch sử (`since: "all"`,
[ADR-0009](decisions/ADR-0009-phone-sync-range.md)). `progress_json` (migration 0008) là tiến độ (`PhoneSyncProgress`:
giai đoạn, trạng thái điện thoại, số hội thoại/tin đã nhận, số lượt hỏi id), tiến trình đang chạy ghi ở mỗi thay đổi khi
dòng còn mở; giữ lại sau khi xong; xoá khi dòng bị trả về `queued`. `run_id` (migration 0009) là dòng `sync_runs` mà yêu
cầu đã bắt đầu (ghi khi lượt chạy bắt đầu): trang liệt kê một yêu cầu lỗi/huỷ một lần, cùng lượt chạy của nó, hoặc riêng
(kèm lý do) khi nó kết thúc trước khi có lượt chạy. Yêu cầu bị từ chối ngay khi gửi (409) không được lưu.

### `media_files` — tệp đính kèm đã tải
UNIQUE `(message_id, attachment_ordinal)`. File nằm ở `<media-dir>/<sha[0:2]>/<sha256>.<ext>` (`rel_path`), quyền
`0600`; cùng nội dung chỉ lưu một lần trên đĩa. `source_url_sha256` là hash của URL (URL có thể chứa token), `mime_type`
lấy từ byte thật của tệp, không tin phần mở rộng. Chỉ tải từ URL `https` có host thuộc `media.allowed_hosts`
(mặc định `zdn.vn`, `zadn.vn`, `dlfl.vn`) và địa chỉ IP công khai; kiểm lại ở mỗi lần chuyển hướng. Tệp (file) từ
`file-stal-*.dlfl.vn` đã kiểm với lưu lượng Zalo thật ngày 2026-12-09; máy chủ ảnh và video chưa kiểm (UNVERIFIED).

### `pacing_slots` — giãn cách lời gọi Zalo giữa các tiến trình
Khoá `scope` = `zalo:<uid>`. Mỗi tiến trình (daemon, các MCP stdio, CLI `sync`) dùng chung bộ giãn cách này và giữ chỗ lời gọi tiếp theo trong
`BEGIN IMMEDIATE`, nên mọi lời gọi của một tài khoản cách nhau ≥ `pacing.min_delay_ms` (mặc định 1500 ms) dù có bao nhiêu
tiến trình. CLI `sync --delay-ms` chỉ được tăng, không được giảm dưới 1500 ms. Thuộc hạ tầng `core/pacing`, không thuộc domain nào.

### `notification_batches` — tin mới đang chờ báo webhook (migration 0004)
Một dòng cho mỗi hội thoại từng có tin được báo. `pending_count` > 0 là lô đang mở: các tin mới đủ điều kiện báo
(nguồn `listen` hoặc `old_messages`, không phải tin của mình trừ khi `notify.include_self`, trong `notify.conversations`)
chờ hội thoại yên `notify.debounce_seconds` giây, hoặc tối đa gấp đôi từ tin đầu. Khi đóng lô, một dòng
`webhook_deliveries` được tạo trong cùng giao dịch, `pending_*` về 0 và `notified_through_at` (mốc đã báo) tiến tới
`last_sent_at` của lô (dòng mới bắt đầu từ 0). Tin bắt kịp (`old_messages`) có `sent_at` ≤ mốc này không được báo
(thông báo trước đã đưa người dùng vào hội thoại); tin mới hơn mốc vẫn không được báo nếu `messages` có **lịch sử**
(nguồn `cloud_history` / `phone_sync` / `sent`, hoặc tin của mình khi không bật `include_self`) gửi lúc đó hoặc sau đó
trong cùng hội thoại (ADR-0004 §4; dùng `ix_messages_conversation_sent`). `first_seen_at` /
`last_seen_at` là giờ máy lúc lưu tin, không phải giờ Zalo. Không có nội dung tin. Xem
[ADR-0004](decisions/ADR-0004-webhook-notifications.md).

### `webhook_deliveries` — hàng chờ gửi webhook (outbox)
Một dòng cho mỗi thông báo và mỗi nơi nhận (`target_id`, một `target_id` trong `webhook_targets.json`, migration 0015;
dòng có từ trước là `config`): `pending` → `delivered` (HTTP 2xx), `failed` (4xx khác 408/429, chuyển hướng, quá
`notify.max_attempts` lần, hoặc quá `notify.max_age_hours` giờ chưa gửi được) hoặc `cancelled` (một `zalo.session_lost`
mà sự cố đã đóng trước khi gửi được, hoặc nơi nhận đã tắt hay bị xoá; không tính là lỗi). `payload_json` là đúng body sẽ POST (cố
định từ lúc tạo, lần thử lại gửi đúng byte đó); `delivery_id` nằm trong body để bên nhận bỏ trùng. Cột `delivery_id` UNIQUE: với nơi nhận `config` là đúng id đó, với nơi khác thêm đuôi
`@<target_id>`; bên nhận không thấy đuôi này. Nhờ vậy listener v0.1.1 đang chạy vẫn ghi và gửi được sau migration 0015.
`next_attempt_at` là lúc được thử tiếp: backoff 5 s, 10 s, 20 s… tối đa 15 phút (có jitter), hoặc theo `Retry-After`.
Tiến trình sắp gửi một dòng thì đẩy `next_attempt_at` qua khỏi thời gian chờ trước (trong `BEGIN IMMEDIATE`), nên hai
tiến trình không gửi trùng. Tiến trình dừng giữa lúc đang gửi thì lần thử đó được trả lại (`attempts` không tăng).
`last_error` đã che, **không bao giờ chứa URL**; URL webhook không nằm trong DB. Dòng `delivered` / `failed` /
`cancelled` giữ 30 ngày rồi xoá. Chỉ tiến trình giữ listener (daemon, `listen`) gửi, và chỉ sau lần kết nối đầu của
listener; riêng `zalo.session_lost` của sự cố đang mở còn được tiến trình gặp lỗi phiên lúc khởi động gửi (chỉ dòng đó).

### `session_incidents` — sự cố mất phiên
Mỗi lần mất phiên (`reason`: `no_session`, `login_failed`, `duplicate_connection` = Zalo Web mở nơi khác, `kicked` = bị
đá ra (chỉ còn ở dòng cũ), `login_unavailable` = daemon đăng nhập không tới được Zalo quá lâu, `listener_kicked` =
listener bị phiên Zalo Web khác chiếm, migration 0006) mở một dòng nếu chưa có dòng nào đang mở
(`resolved_at IS NULL`), và xếp hàng đúng một `zalo.session_lost`. Dòng đang mở có lý do "mềm" (`login_unavailable`,
`listener_kicked`) thì bị lý do khác thay (dòng cũ đóng, thông báo chưa gửi của nó chuyển `cancelled`).
Kết nối lại, khởi động lại bao nhiêu lần cũng không mở thêm. Listener kết nối thành công thì `resolved_at` được ghi và
thông báo `zalo.session_lost` chưa gửi được (nếu còn) chuyển `cancelled`; riêng `listener_kicked` chỉ đóng khi kết nối
giữ được `listener.stable_seconds`. Một lần lỗi mạng lúc đăng nhập không mở sự cố.
Migration 0006 dựng lại bảng (cùng cột, cùng dữ liệu) chỉ để thêm `listener_kicked` vào `CHECK`.

### `login_unavailable_streak` — chuỗi lần đăng nhập không tới được Zalo (migration 0005)
Thuộc identity/session. Tối đa một dòng (`id` = 1): số lần chạy daemon liên tiếp kết thúc bằng `LoginUnavailableError`
(mạng, DNS, HTTP 5xx/408/429, trang không phải JSON), lần đầu và lần cuối. Lỗi cách lần trước hơn 1 giờ thì đếm lại từ 1.
Daemon dùng nó để chờ lâu dần trước khi thoát dưới launchd (1, 2, 5, 10, rồi 15 phút) và, quá 30 phút từ lần đầu hoặc 15
lần, mở sự cố `login_unavailable`. Đăng nhập được, hoặc Zalo từ chối phiên (`SessionExpiredError`), thì xoá dòng.

## Chỉ mục và lý do

| Chỉ mục | Phục vụ |
|---|---|
| `ix_messages_conversation_sent (conversation_id, sent_at)` | Đọc/xuất một hội thoại theo thời gian (`export`, phân trang) |
| `ix_messages_sender_sent (sender_user_id, sent_at)` | "Tất cả tin của người X" |
| `ix_messages_account_sent (account_id, sent_at)` | Dòng thời gian toàn tài khoản, catch-up lấy tin mới nhất |
| `ix_messages_cli (account_id, cli_msg_id)` | Thu hồi chỉ có cliMsgId; ghép tin phone sync không id (`cli:…`) với bản có id thật |
| `ix_messages_reply_to` (partial) | Tìm các trả lời của một tin |
| `ix_messages_quote (account_id, quote_msg_id)` (partial) | Nối `reply_to_message_id` cho các trả lời đến trước tin gốc — chạy ở **mỗi** upsert tin |
| `ix_reactions_message`, `ix_reactions_target` | Cảm xúc của một tin; nối cảm xúc đến trước tin |
| `ix_message_events_message`, `ix_message_events_target` | Lịch sử sửa/thu hồi |
| `ix_conversations_account_last` | Danh sách hội thoại mới nhất |
| `ix_sync_runs_account_started (account_id, started_at DESC)` | Lần chạy gần nhất của một tài khoản (`get_sync_status`, khoá `sync`) |
| `ix_send_attempts_account_created` | Đếm giới hạn gửi theo phút/giờ, xem lịch sử gửi |
| `ix_drafts_account_status_created`, `ix_drafts_conversation_status` | Danh sách nháp theo trạng thái; đếm nháp đang chờ của một hội thoại (tối đa 3) |
| `ux_drafts_open_short_code` (partial, nháp đang mở) | `short_code` không trùng giữa các nháp đang mở |
| `ix_drafts_cloud_msg`, `ix_drafts_cloud_cli_msg` | Tìm nháp từ tin nháp chủ tài khoản trích dẫn trong "Cloud của tôi" (`cloud_msg_id`; `cloud_cli_msg_id` không dùng) |
| `ix_media_files_sha256` | Tìm tệp cùng nội dung đã tải (dedupe) |
| `ix_notification_batches_open (first_seen_at, conversation_id) WHERE pending_count > 0` | Vòng gửi webhook liệt kê lô đang mở mỗi giây, cũ nhất trước (đúng thứ tự của `openBatches`, không cần sắp xếp) |
| `ix_webhook_deliveries_target_due (status, target_id, next_attempt_at)` | Vòng gửi webhook lấy dòng `pending` đến hạn của từng nơi nhận; `webhook status` đếm theo trạng thái |
| `ix_webhook_deliveries_due (status, next_attempt_at)` | Vòng gửi của listener v0.1.1 còn đang chạy |
| `ix_users_account_friend`, `ix_group_members_user`, `ix_zalo_events_thread`, `ix_attachments_kind`, `ix_message_mentions_uid` | Lọc bạn bè, nhóm của một người, sự kiện của một nhóm, thống kê theo loại tệp, ai được nhắc |
| Các UNIQUE trên id Zalo | Là đích `ON CONFLICT` của upsert, đồng thời là chỉ mục tra cứu |

## Tìm kiếm toàn văn (FTS5)

```sql
CREATE VIRTUAL TABLE messages_fts USING fts5(body, tokenize = 'unicode61 remove_diacritics 2');
```

- `rowid` của `messages_fts` = `messages.id`; 3 trigger `messages_fts_ai/au/ad` giữ đồng bộ khi INSERT, UPDATE
  `content_text` (kể cả qua upsert) và DELETE (kể cả cascade).
- `remove_diacritics 2` gộp dấu thanh tiếng Việt: `đẹp`, `dep`, `ĐẸP` khớp nhau.
- **`đ/Đ` là chữ riêng (U+0111), không phải chữ `d` có dấu**, nên unicode61 không gộp. Trigger lưu
  `replace(replace(text,'đ','d'),'Đ','D')`; truy vấn phải gộp giống vậy (`SearchQueryService.foldForSearch()` trong
  `src/domains/messaging/messages/services/search_query_service.ts`, `SearchMessagesUseCase` áp dụng sẵn cho lệnh `search`
  và công cụ MCP `search_messages`). Chú thích trong `0001_init.sql` còn ghi đường dẫn cũ ([known-violations](known-violations.md) KV-10). Khi tự viết SQL, thay `đ`→`d` trong chuỗi tìm.
- Bảng FTS lưu bản sao văn bản (không dùng external-content/contentless) để tương thích mọi công cụ SQLite và đơn
  giản hoá trigger; đổi lại DB lớn hơn khoảng bằng dung lượng văn bản tin nhắn.
- Tin đã thu hồi vẫn tìm được (lọc bằng `m.is_deleted = 0` nếu muốn).

## Truy vấn mẫu

```sql
-- 20 hội thoại hoạt động gần nhất kèm tên
SELECT c.id, c.thread_type, COALESCE(u.display_name, g.name) AS ten,
       datetime(c.last_message_at/1000, 'unixepoch', '+7 hours') AS cuoi_cung
FROM conversations c
LEFT JOIN users u ON u.id = c.user_id
LEFT JOIN chat_groups g ON g.id = c.group_id
ORDER BY c.last_message_at DESC LIMIT 20;

-- Tin của một hội thoại trong tháng 12/2026 (giờ VN)
SELECT datetime(m.sent_at/1000,'unixepoch','+7 hours') AS luc, COALESCE(u.display_name, m.sender_zalo_uid) AS ai,
       m.kind, m.content_text, m.is_deleted
FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id
WHERE m.conversation_id = 3
  AND m.sent_at >= strftime('%s','2026-12-01','-7 hours')*1000
  AND m.sent_at <  strftime('%s','2027-01-01','-7 hours')*1000
ORDER BY m.sent_at;

-- Tìm không dấu: "da nang" khớp "Đà Nẵng" (đ đã được gộp thành d)
SELECT m.id, m.content_text
FROM messages_fts JOIN messages m ON m.id = messages_fts.rowid
WHERE messages_fts MATCH '"da" "nang"'
ORDER BY bm25(messages_fts) LIMIT 20;

-- Tin bị thu hồi và nội dung gốc
SELECT e.occurred_at, e.actor_zalo_uid, e.previous_content_text
FROM message_events e WHERE e.event_type = 'undo' ORDER BY e.occurred_at DESC;

-- Tệp PDF đã nhận
SELECT a.file_name, a.file_size, a.url, datetime(m.sent_at/1000,'unixepoch') AS luc
FROM attachments a JOIN messages m ON m.id = a.message_id
WHERE a.kind = 'file' AND a.file_ext = 'pdf' ORDER BY m.sent_at DESC;

-- Ai nhắn nhiều nhất trong một nhóm
SELECT COALESCE(u.display_name, m.sender_zalo_uid) AS ai, COUNT(*) AS so_tin
FROM messages m JOIN conversations c ON c.id = m.conversation_id
LEFT JOIN users u ON u.id = m.sender_user_id
WHERE c.thread_type = 'group' AND c.zalo_thread_id = '<group id>'
GROUP BY 1 ORDER BY 2 DESC;

-- Trạng thái checkpoint
SELECT scope, status, items_done, cursor_json, datetime(updated_at/1000,'unixepoch') FROM sync_state ORDER BY scope;

-- Webhook: 20 thông báo gần nhất (không có URL, không có nội dung tin)
SELECT id, event, status, attempts, last_http_status, last_error,
       datetime(created_at/1000,'unixepoch','+7 hours') AS tao_luc, delivery_id
FROM webhook_deliveries ORDER BY id DESC LIMIT 20;
```

## Thêm migration

Migration mới phải để listener của bản phát hành trước chạy tiếp được: xem
[Quy tắc khi thêm migration](development.md#quy-tắc-khi-thêm-migration).

Tạo file mới `migrations/0005_ten_ngan.sql` (không sửa file đã chạy — `migrate` sẽ từ chối vì checksum khác; ngoại lệ
duy nhất là các dòng chú thích: hai dòng của `0001` và `0003` đổi theo tên sản phẩm, và dòng 1 của `0008`–`0010` đổi số
ADR khoảng đồng bộ điện thoại từ 0008 sang 0009; checksum cũ của chúng được chấp nhận qua `SUPERSEDED_CHECKSUMS` trong
`migration_adapter.ts`, mỗi checksum cũ đi cặp với checksum của đúng file đã sửa chú thích: sửa thật file đó thêm lần nữa thì
checksum cũ lại bị từ chối như mọi checksum khác).
Mỗi file chạy trong một giao dịch cùng dòng `schema_migrations`; lỗi giữa chừng thì rollback toàn bộ file đó.
File bắt đầu bằng `-- migrate: foreign_keys=off` (như `0002` dựng lại `messages` và `0003` dựng lại `send_attempts` để đổi CHECK) được chạy với
`foreign_keys` tắt quanh giao dịch, và `PRAGMA foreign_key_check` phải sạch trước COMMIT.
Chạy `zano-relay db:status` / `db:migrate` (mọi lệnh khác cũng tự migrate, trừ `web`: DB cũ chờ bấm **Nâng cấp** trên trang, DB mới tinh thì tạo luôn). Nhiều lệnh khởi động cùng lúc trên DB
mới vẫn an toàn: mỗi migration được kiểm tra lại "đã áp dụng chưa" bên trong `BEGIN IMMEDIATE`, nên chỉ một tiến trình
chạy nó; `PRAGMA journal_mode = WAL` (không tuân `busy_timeout`) được thử lại tới 5 s khi gặp `SQLITE_BUSY`.
