# Tra cứu webhook

Khoá cấu hình, header và body của webhook. Cách bật: [Báo tin mới qua webhook](webhook.md).

## Khoá cấu hình

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `notify.webhook_url` | `""` | Cách đặt cũ, chỉ được đọc khi chưa có `webhook_targets.json`. Nơi nhận nay đặt ở [phần Báo tin](webhook.md#thêm-nơi-nhận) |
| `notify.include_self` | `false` | Báo cả tin do chính tài khoản gửi từ thiết bị khác (điện thoại, Zalo PC) |
| `notify.debounce_seconds` | `20` (5 đến 600) | Hội thoại yên bấy nhiêu giây thì gửi; chờ tối đa gấp đôi kể từ tin đầu |
| `notify.conversations` | `all` | `all`, hoặc danh sách `zalo_thread_id` (chỉ chữ số, lấy từ `list_conversations`; không nhận tên) |
| `notify.timeout_seconds` | `10` (1 đến 60) | Chờ bên nhận trả lời mỗi lần POST |
| `notify.max_attempts` | `20` (1 đến 100) | Số lần thử tối đa của một thông báo |
| `notify.max_age_hours` | `24` (1 đến 168) | Thông báo chưa gửi được sau bấy nhiêu giờ thì bỏ; tin bắt kịp cũ hơn mức này không được báo |

## Header

Mỗi lần gửi là một `POST` với `content-type: application/json`. Bên nhận trả 2xx là xong.

| Header | Giá trị |
|---|---|
| `x-zano-relay-event` | Tên sự kiện: `zalo.messages`, `zalo.session_lost` hoặc `zalo.test` |
| `x-zano-relay-delivery` | Bằng `delivery_id` trong body |
| `X-Zano-Relay-Instance` | Tên instance gửi |
| `X-Zano-Relay-Account` | Zalo uid của tài khoản. Không có khi chưa biết |

## Body tin mới

Sự kiện `zalo.messages`, một lần cho một loạt tin của một hội thoại:

```json
{
  "event": "zalo.messages",
  "subject": "zalo:conversation:1",
  "conversation_id": 1,
  "zalo_thread_id": "7001000000000000101",
  "conversation_type": "user",
  "conversation_name": "Nguyễn Văn Đạt",
  "new_message_count": 5,
  "first_message_id": 12,
  "last_message_id": 20,
  "last_sent_at": { "iso": "2026-12-09T17:16:27.070+07:00", "epoch_ms": 1796811387070 },
  "mentions_self": false,
  "send_mode": "draft_only",
  "group_trigger": null,
  "sent_at": "2026-12-09T17:16:32.427+07:00",
  "delivery_id": "zalo.messages:1:12-20",
  "instance": "default",
  "account_zalo_uid": "7001000000000000001"
}
```

## Body mất phiên

Sự kiện `zalo.session_lost`:

```json
{
  "event": "zalo.session_lost",
  "subject": "zalo:session",
  "reason": "kicked",
  "at": { "iso": "2026-12-09T17:16:32.534+07:00", "epoch_ms": 1796811392534 },
  "delivery_id": "zalo.session_lost:1",
  "instance": "default",
  "account_zalo_uid": "7001000000000000001"
}
```

## Body tin thử

Sự kiện `zalo.test`, gửi khi bấm **Gửi thử** hoặc chạy `ping-targets test`. Tin thử gửi ngay một lần, không qua hàng chờ,
không gửi lại:

```json
{
  "event": "zalo.test",
  "subject": "zalo:test",
  "is_test": true,
  "message": "Tin thử từ Zano-relay: không có tin nhắn Zalo nào, không cần làm gì.",
  "sent_at": "2026-12-15T09:30:00.000+07:00",
  "delivery_id": "zalo.test:t-1a2b3c4d:1797301800000",
  "instance": "default",
  "account_zalo_uid": "7001000000000000001"
}
```

## Các trường

| Trường | Ý nghĩa |
|---|---|
| `subject` | Chuỗi ổn định để gom: `zalo:conversation:` nối với `conversation_id`, hoặc `zalo:session` |
| `conversation_id` | Id hội thoại trong cơ sở dữ liệu, dùng với `get_messages`. Trong automation của Orca, gom theo hội thoại bằng `subject-from=body.conversation_id` |
| `zalo_thread_id` | Id hội thoại của Zalo |
| `conversation_type` | `user` (1-1) hoặc `group` |
| `conversation_name` | Tên người hoặc nhóm. Đây là dữ liệu cá nhân và sẽ nằm trong nhật ký chạy của automation; bên nhận không cần thì bỏ đi |
| `first_message_id`, `last_message_id` | Id trong cơ sở dữ liệu của tin đầu và tin cuối trong loạt |
| `mentions_self` | Có tin nào @nhắc chủ tài khoản (@All không tính) |
| `send_mode` | Chế độ gửi của hội thoại lúc báo: `auto_send` (Cho phép), `draft_only` (Chỉ nháp). Hội thoại Chặn không được báo. Ở `draft_only` tin chữ agent gửi thành nháp chờ chủ tài khoản duyệt |
| `group_trigger` | Nhóm: `mention_only` (chỉ báo khi có tin tag chủ tài khoản) hoặc `needs_answer` (báo mọi tin). `null` với chat 1-1 |
| `sent_at` | Lúc tạo thông báo |
| `delivery_id` | Giữ nguyên qua các lần thử lại. Thông báo được gửi ít nhất một lần, nên bên nhận bỏ qua bản trùng theo trường này |
| `instance` | Tên instance gửi; `default` cho instance mặc định. Nhiều instance dùng chung một URL thì phân loại theo trường này hoặc header `X-Zano-Relay-Instance` |
| `account_zalo_uid` | Zalo uid của tài khoản; `null` khi cơ sở dữ liệu chưa biết, ví dụ mất phiên trước lần đăng nhập đầu |

`instance` và `account_zalo_uid` được thêm vào cuối body; các trường khác giữ nguyên như bản trước.

## Giá trị của reason

| `reason` | Ý nghĩa |
|---|---|
| `no_session` | Chưa có phiên dùng được |
| `login_failed` | Zalo không nhận phiên đã lưu |
| `duplicate_connection` | Mã 3000: Zalo Web mở ở nơi khác |
| `login_unavailable` | Đăng nhập không tới được Zalo quá lâu |
| `listener_kicked` | Listener bị phiên Zalo Web khác chiếm: mã 3003 `KICKOUT_BY_WORKER`, hoặc kết nối bị đóng ngay sau khi mở. Tiến trình nền vẫn chạy và tự phục hồi |
| `kicked` | Mã 3003 ở bản cũ. Chỉ còn ở các sự cố đã lưu trước đây |

Danh sách có thể thêm giá trị mới; bên nhận phải chấp nhận `reason` chưa biết.
