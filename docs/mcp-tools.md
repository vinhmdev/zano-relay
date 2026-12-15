# Công cụ MCP

Tra cứu các công cụ Zano-relay đưa cho agent qua MCP. Cách thêm Zano-relay vào agent: [Kết nối agent](connect-agent.md).

## Danh sách công cụ

| Nhóm | Công cụ | Ghi chú |
|---|---|---|
| Đọc | `list_conversations`, `get_messages`, `get_message`, `search_messages`, `list_messages_in_range`, `list_active_conversations`, `list_contacts`, `get_contact`, `list_groups`, `get_group_members`, `list_attachments`, `get_stats`, `get_sync_status`, `get_archive_coverage` | Chỉ đọc cơ sở dữ liệu trên máy |
| Đồng bộ | `sync_now`, `catch_up_messages`, `sync_from_phone` | Gọi Zalo. Xem mục Đồng bộ |
| Tệp đính kèm | `list_attachments`, `get_attachment`, `download_media` | Tải tệp về máy. Xem mục Tệp đính kèm |
| Nháp | `list_drafts` | Chỉ đọc. Nháp sinh ra từ `send_message` vào hội thoại Chỉ nháp; chỉ chủ tài khoản gửi, sửa hay bỏ, trên trang cấu hình hoặc trong "Cloud của tôi". Xem mục Nháp |
| Gửi | `send_message`, `send_image`, `send_file`, `react_to_message`, `undo_message`, `mark_conversation_read` | Có trong mọi server trừ `--read-only`. Xem mục Gửi |

Quy tắc chung của các công cụ đọc:

- Nhận id hoặc tên (không dấu, không phân biệt hoa thường); trùng tên thì trả danh sách để chọn.
- Phân trang bằng `next_cursor`. Chỉ dùng lại cursor với đúng công cụ và đúng điều kiện lọc đã sinh ra nó.
- Thời gian trả cả ISO giờ VN và epoch ms.
- `get_messages` từ chối `since` ≥ `until`.

## Đồng bộ

- `sync_now` nhận scope `all`, `contacts`, `groups` hoặc `conversation` (một nhóm). Công cụ gọi API HTTP của Zalo ngay
  trong tiến trình MCP đang chạy, nên dùng được cả qua stdio, và không mở listener. Đang có lượt sync khác thì bị từ chối.
- `sync_from_phone` chỉ chạy trong daemon, cần điện thoại online và bấm xác nhận. Nếu lượt kéo dừng trước khi lưu hết hội thoại đã nhận, công cụ trả lỗi (`isError: true`, `status: "stopped_early"`, kèm `phone_stopped_because` và số liệu đã lưu, gồm cả khi điện thoại không gửi được một số phần lịch sử) thay vì báo xong; `phone_conversations` chỉ đếm hội thoại có tin đã lưu, `phone_conversations_without_messages` đếm hội thoại không có tin nào lưu được; nếu lần kéo đã lưu hết nhưng quá nhiều tin không lưu được (`phone_too_many_not_stored: true`, không có phần lịch sử nào lỗi) thì kết quả vẫn là lỗi `stopped_early`, nhưng lời báo nói là đã lưu xong nhưng quá nhiều tin không lưu được (không nói dừng giữa chừng), kèm số tin, và không bảo gọi lại cho các tin ấy, vì gọi lại cho kết quả y như vậy; nếu hoàn tất nhưng có vài tin bị bỏ qua thì trả `status: "done"` kèm `note` nêu rõ số lượng.
- Các công cụ chạy lâu (`sync_now`, `catch_up_messages`, `sync_from_phone`) chờ tối đa `wait_seconds` (mặc định 25, tối
  đa 55). Quá thời gian thì trả `status: "running"` và vẫn chạy tiếp; xem kết quả bằng `get_sync_status`.
- `get_sync_status` trả `listener_lease` (tiến trình đang giữ listener), `sync_states` (mốc đồng bộ từng phạm vi),
  `webhook` (hàng chờ webhook, URL đã che), `send` (chạy thử và giới hạn), và cho mỗi hội thoại lần đồng bộ cuối, tin
  cũ nhất và mới nhất đã lưu theo từng nguồn. Công tắc gửi và chế độ gửi là việc của chủ tài khoản nên không có ở đây.

## Tệp đính kèm

- `get_attachment` tự tải tệp nếu chưa có (`download: false` để chỉ xem thông tin), và trả luôn ảnh (base64) nếu ảnh
  không lớn hơn `media.inline_image_max_bytes`.
- `download_media` tải tệp của một tin (`message`), hoặc các tệp của một hội thoại trong khoảng `since`/`until`
  (`conversation`). Mỗi lần gọi tải tối đa `max_files` tệp và tổng `max_bytes` byte. Tệp đã có không tính, nên gọi lại sẽ
  đi tiếp tới tệp cũ hơn; khi dừng giữa chừng, truyền `next_until` làm `until` để đi tiếp.
- Tệp lưu ở `media.dir`, mỗi tệp không quá `media.max_bytes`, cùng nội dung chỉ lưu một lần.
- Chỉ tải qua https từ `media.allowed_hosts` và chỉ tới IP công khai.

Máy chủ media được tải (`media.allowed_hosts`, mặc định `zdn.vn`, `zadn.vn`, `dlfl.vn` và tên miền con): zca-js 2.4.0 không
ghi sẵn tên miền CDN nào, URL ảnh/tệp/video/voice/sticker đến từ dữ liệu Zalo gửi về. `zdn.vn` và `zadn.vn` lấy từ các URL
mẫu (`f21-zpc.zdn.vn`, `video.zdn.vn`, `voice.zdn.vn`, `*.zadn.vn`). `dlfl.vn` đã kiểm với lưu lượng Zalo thật ngày
2026-12-09: tệp (file) được tải từ `file-stal-*.dlfl.vn` (vd. `file-stal-2.dlfl.vn`). Máy chủ ảnh và video chưa kiểm.
Tệp thật bị từ chối với `url_not_allowed` thì thêm tên miền của nó (chỉ phần tên miền, áp cho cả tên miền con):

```yaml
media:
  allowed_hosts: [zdn.vn, zadn.vn, dlfl.vn, TÊN-MIỀN-MỚI]
```

## Gửi

Cách bật và giới hạn: [Bật gửi tin](send-messages.md).

- Công tắc **Cho phép gửi tin qua Zalo** (`send.enabled`) được đọc lại ở mỗi lần gọi. Khi công tắc tắt, mọi lần gọi bị từ
  chối kèm cách chủ tài khoản bật, và được ghi vào `send_attempts`. Không công cụ nào đọc hay đổi công tắc.
- Zano-relay quyết định số phận mỗi lần gửi theo chế độ chủ tài khoản đặt cho hội thoại, đọc lại ở mỗi lần gọi
  ([Đặt quyền gửi cho từng hội thoại](send-permissions.md)). Agent không cần biết chế độ, và không công cụ nào đọc hay
  đổi chế độ:
  - **Cho phép** (`auto_send`): gửi thẳng, trong giới hạn số tin.
  - **Chỉ nháp** (`draft_only`, mặc định): `send_message` không bị từ chối mà được lưu thành nháp chờ chủ tài khoản
    duyệt. Kết quả là thành công với `status: "drafted"`, `draft_id`, `expires_at` và một câu giải thích; agent không cần
    gửi lại. Việc này xảy ra cả khi công tắc gửi tin tắt, vì nháp chưa gửi gì. Ảnh, tệp, thả cảm xúc, thu hồi, đánh dấu
    đã đọc bị từ chối, vì nháp chỉ có chữ.
  - **Chặn** (`blocked`): mọi công cụ gửi bị từ chối, không tạo nháp.
- Trong nhóm, `send_message` phải có `in_response_to`: `message_id` của tin người khác gửi trong nhóm đó trong 24 giờ qua.
  Nhóm **Chỉ khi được tag** (`mention_only`) chỉ nhận tin có tag chủ tài khoản (@All không tính). Nhóm
  **Khi cần trả lời** (`needs_answer`) nhận cả tin không tag, nhưng câu trả lời tin không tag thành nháp như ở Chỉ nháp.
- `dry_run: true` với một tin sẽ thành nháp chỉ báo trước điều đó, không lưu nháp.
- `undo_message` thu hồi tin của chính tài khoản với mọi người.
- `send_image` nhận JPEG, PNG, WebP, GIF.
- `send_file` chỉ chạy trong daemon khi listener đang kết nối. Zalo không xác nhận trong 2 phút thì công cụ báo `failed`
  kèm "có thể đã được gửi".

## Tra cứu tin, người và nhóm

Agent đọc Zalo qua các công cụ đọc, không mở thẳng file SQLite. Hướng dẫn gửi cho agent (instructions của server) nói rõ
điều này và chỉ công cụ nào dùng cho việc gì.

| Việc | Công cụ | Ghi chú |
|---|---|---|
| Danh sách hội thoại | `list_conversations` | Người và nhóm, `last_message_at`, mới nhất trước. Kho tin không lưu trạng thái đã đọc hay chưa đọc |
| Đọc một hội thoại | `get_messages` | Từ tin mới nhất lùi dần, lọc `since`/`until`. Đọc từ cũ tới mới thì dùng `list_messages_in_range` với `conversation` |
| Tìm tin | `search_messages` | Xem các dòng dưới bảng |
| Một người | `list_contacts`, `get_contact` | `list_contacts` tìm theo tên hiển thị, tên Zalo hay username. `get_contact` kèm các nhóm người đó đang ở và vai trò (tối đa 50, tổng ở `group_count`) |
| Một nhóm | `list_groups`, `get_group_members` | `get_group_members` kèm mô tả nhóm và vai trò từng thành viên |
| Một tin, tệp đính kèm | `get_message`, `list_attachments` | `list_attachments` với `message` cho kích thước ảnh và tệp đã tải về máy chưa |
| Kho tin tới đâu | `get_archive_coverage`, `get_sync_status` | Tin cũ nhất, mới nhất, có đang nghe tin mới không |

`search_messages`:

- Gõ có dấu hay không dấu đều ra, `đ` khớp `d`. Mọi từ phải có, từ cuối khớp tiền tố.
- Lọc theo `conversation`, `thread_type`, `sender` (người gửi, ở mọi hội thoại), `since`/`until`. `until` mặc định là
  lúc gọi trang đầu, giữ nguyên cho các trang sau.
- `order` là `relevance` (mặc định) hay `newest`. Phân trang theo `newest` thì ổn định; theo `relevance`, tin mới lưu
  giữa hai trang có thể đổi thứ tự các kết quả gần điểm nhau.

## Đọc theo khoảng thời gian (tóm tắt hằng ngày)

Ba công cụ đọc cho agent tóm tắt tin nhắn, chỉ đọc DB trên máy (không gọi Zalo, không tải tệp):

| Công cụ | Trả về |
|---|---|
| `list_messages_in_range` | Tin của mọi hội thoại, hoặc của một `conversation` (id, `zalo_thread_id` hay tên), gửi trong `[since, until)` |
| `list_active_conversations` | Hội thoại có ít nhất một tin trong `[since, until)`, mới hoạt động nhất trước |
| `get_archive_coverage` | Kho tin đủ và mới tới đâu |

`list_messages_in_range`:

- Lọc thêm `thread_type` (`user` / `group`) và `sender` (id, `zalo_uid` hay tên người gửi).
- `order` là `oldest` (mặc định, theo thứ tự thời gian) hay `newest`. `include_undone` mặc định `true`. `limit` từ 1 đến
  500, mặc định 100. Phân trang bằng `next_cursor`.
- Mỗi tin có `conversation` (`conversation_id`, `thread_type`, `zalo_thread_id`, `title`, `is_title_fallback`), `sender`
  (`name`, `zalo_uid`, `is_self`), `sent_at` (ISO kèm múi giờ máy, trên máy này `+07:00`, và `epoch_ms`), `kind`,
  `msg_type` (loại gốc của Zalo, vd. `sync:36`), `text`, `quote`, `mentions` (`zalo_uid`, `name`, `is_all`).
- `attachments` chỉ có `kind`, `file_name`, `size_bytes`, `has_url`; công cụ không bao giờ trả URL hay nội dung tệp.

`list_active_conversations` trả `title`, `thread_type`, `message_count`, `own_message_count` (tin tài khoản tự gửi),
`first_message_at`, `last_message_at`, kèm tổng `conversation_count` và `message_count`.

`get_archive_coverage`:

- Số tin đã lưu, tin cũ nhất và mới nhất, theo từng nguồn.
- `archive_mode`: `shared`, hoặc `snapshot` khi `--read-only` đọc ảnh chụp (xem mục Chế độ chỉ đọc).
- `is_listener_running`: có daemon đang nhận tin mới không.
- `periodic_sync`: `enabled` theo config; `is_active` chỉ `true` khi config bật và daemon đang chạy, vì đồng bộ định kỳ
  chỉ chạy trong daemon. Không chạy thì kèm `note` nói lý do.
- Lần đồng bộ tài khoản, đồng bộ từ điện thoại và lượt listener gần nhất: `status`, giờ bắt đầu và kết thúc,
  `last_done_at`, lỗi. Dòng `running` không còn heartbeat được báo `stale`.

Quy tắc chung của ba công cụ:

- `since` bắt buộc, `until` mặc định là bây giờ; nhận ISO 8601 có múi giờ (`2026-12-10T00:00:00+07:00`), ngày
  (`2026-12-10` = 0 giờ giờ máy), epoch ms, hoặc tương đối (`24h`, `7d`). Mốc tương đối được cố định ở trang đầu, nên
  mọi trang của cùng một truy vấn đọc cùng một khoảng. `since` ≥ `until` là lỗi.
- Phân trang: `list_messages_in_range` theo vị trí `(sent_at, id)`, `list_active_conversations` theo thứ tự (offset).
  Tin được lưu sau khi đã đọc (vd. đồng bộ điện thoại kéo thêm tin cũ vào khoảng đã đọc qua) không hiện lại ở trang
  sau; đọc lại khoảng đó từ đầu, và dùng `get_archive_coverage` để nói rõ phạm vi của bản tóm tắt.
- Chỉ đọc tin của tài khoản của instance (mỗi instance một tài khoản, ADR-0005).
- Tin không có chữ (vd. `msg_type` `sync:36` từ đồng bộ điện thoại) vẫn được trả về với `text: null`, không bị bỏ.
- Tên hội thoại: tên đặt cho hội thoại, rồi tên người liên hệ hay tên nhóm; không có tên nào thì là `zalo_thread_id`
  và `is_title_fallback: true` (người lạ, OA chưa có trong danh bạ).
- Chỉ có những gì đã lưu: không có daemon chạy thì tin sau `newest_message_at` có thể chưa về. Tóm tắt nên dẫn
  `get_archive_coverage` để nói rõ phạm vi. `periodic_sync.enabled: true` chỉ là cấu hình; đồng bộ định kỳ có đang
  chạy hay không là `periodic_sync.is_active` (cũng có trong `get_sync_status`).
- Chế độ gửi không lọc công cụ đọc: hội thoại **Chặn** vẫn đọc được. Hội thoại chủ tài khoản đánh dấu
  **Ẩn khỏi agent** (`is_hidden_from_mcp`) thì mọi công cụ coi như không có: không có trong danh sách, kết quả tìm,
  khoảng tin, thống kê, tệp đính kèm, nháp; gọi thẳng theo tên hay id thì báo không tìm thấy. Danh bạ vẫn hiện người đó.

## Nháp

Nháp là tin agent gửi bằng `send_message` mà Zano-relay giữ lại chờ chủ tài khoản duyệt (mục Gửi). Agent chỉ đọc được
nháp; không công cụ nào tạo, sửa, bỏ, gửi hay duyệt nháp. Chủ tài khoản gửi, sửa hoặc bỏ trên trang cấu hình, hoặc gửi
(`ok`) hay bỏ (`huỷ`) bằng câu trả lời trong "Cloud của tôi"
([Duyệt nháp trong "Cloud của tôi"](config-page.md#duyệt-nháp-trong-cloud-của-tôi)). Không công cụ gửi nào viết được vào
"Cloud của tôi" hay vào hội thoại với chính tài khoản. Hội thoại "Cloud của tôi" đã nối bị ẩn khỏi mọi công cụ đọc,
kể cả `get_contact` và `list_contacts`.

| Công cụ | Tham số | Kết quả |
|---|---|---|
| `list_drafts` | `view` `open` (mặc định, nháp đang chờ) hay `closed` (đã xử lý), tuỳ chọn `status`, `conversation`, `limit` 1 đến 100 (mặc định 20), `cursor` | Nháp kèm trạng thái, `newer_message_count` (số tin tới sau nháp), cách kết thúc (`decided_via`, `discard_reason`, `discard_note`), `is_edited_by_owner` khi chủ tài khoản sửa chữ trước khi gửi |

- Nháp `pending` hết hạn sau 24 giờ.
- Mỗi hội thoại tối đa 3 nháp đang chờ; mỗi tài khoản tối đa 60 nháp mới mỗi giờ. Quá giới hạn thì `send_message` bị
  từ chối kèm lý do. Nội dung tối đa 4.000 ký tự, chỉ chữ.
- `send_message` thành nháp vẫn qua các kiểm tra của tin gửi thật: `mentions`, `quote`, và `in_response_to` trong nhóm.
- `list_drafts` có cả trong chế độ chỉ đọc.

## Chế độ chỉ đọc

Lệnh `mcp --read-only` ([Kết nối agent](connect-agent.md#chọn-chế-độ)) chạy như sau:

- Mở DB ở chế độ chỉ đọc (`file:…?mode=ro`): không migrate, không ghi. Như mọi tiến trình đọc DB chế độ WAL, SQLite có
  thể tạo hai file `-wal`, `-shm` cạnh DB khi chưa tiến trình nào mở nó; file DB không đổi.
- Tiến trình không được tạo file trong thư mục dữ liệu (bot chạy trong sandbox) và chưa có `-wal`/`-shm` (không ai đang
  mở DB): mở DB dạng ảnh chụp `immutable=1` (không khoá, không tạo file nào) và ghi một dòng log; DB đổi thì tự đọc lại,
  có daemon mở DB (có `-wal`/`-shm`) thì chuyển về `mode=ro` thường. Lý do an toàn: ghi trong `ReadOnlyDatabaseAdapter`.
  Giới hạn: ảnh chụp không khoá, nên một lệnh đọc đang chạy đúng lúc daemon checkpoint có thể trả dòng không nhất quán
  hoặc lỗi SQLITE_CORRUPT (không chỉ dữ liệu cũ) cho riêng lần gọi đó; lần gọi sau đọc lại file mới. Không ghi gì nên
  kho tin không hỏng.
- Có `-wal`/`-shm` nhưng tiến trình không mở được (quyền file) thì vẫn đọc ảnh chụp, nhưng không thấy tin còn nằm trong
  `-wal` (tin daemon nhận từ lần checkpoint gần nhất). Khi đó ghi log WARN một lần (mỗi lần tình trạng này bắt đầu, kể
  cả sau lúc khởi động), `get_archive_coverage` và `get_sync_status` trả `archive_mode: "snapshot"`, và ghi chú của
  `get_archive_coverage` mở đầu bằng `WARNING: … recent messages may be missing` thay cho "current up to now"
  (`get_sync_status` có `archive_warning`). Bình thường `archive_mode` là `"shared"`.
- Chỉ có các công cụ đọc ở bảng trên (14 công cụ, nhóm "Đọc") và `list_drafts`. Không có `sync_now`,
  `catch_up_messages`, `sync_from_phone`, `get_attachment`, `download_media`, và không có công cụ gửi nào kể cả khi
  `send.enabled: true`.
  Không bao giờ đăng nhập Zalo, không đụng `session.json`.
- Chưa có DB (chưa đăng nhập và đồng bộ) hoặc DB còn migration chưa áp dụng thì thoát mã 78 kèm lệnh cần chạy
  (`npx github:vinhmdev/zano-relay db:migrate`, hoặc chạy daemon một lần); với instance có tên, lệnh kèm
  `--instance TÊN`.
- Hướng dẫn gửi cho agent (instructions của server) mở đầu bằng câu "READ-ONLY server".
- Dùng được với `--instance TÊN` và `--http` như `mcp` thường.
