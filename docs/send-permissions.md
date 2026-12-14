# Đặt quyền gửi cho từng hội thoại

Mỗi hội thoại có một chế độ quyết định agent được làm gì ở đó. Trang này nói cách xem và đổi chế độ trên trang cấu hình
hoặc bằng lệnh, cách giấu một hội thoại khỏi agent và cách xem lịch sử thay đổi.

## Các chế độ

| Chế độ | Trong mã | Agent được làm gì | Agent được gọi dậy (webhook) |
|---|---|---|---|
| **Cho phép** | `auto_send` | Gửi tin, ảnh, tệp, thả cảm xúc, thu hồi, đánh dấu đã đọc, trong giới hạn gửi | Có |
| **Chỉ nháp** | `draft_only` | Tin chữ agent gửi được giữ lại thành nháp. Chủ tài khoản gửi, sửa hoặc bỏ nháp ở mục [Nháp](config-page.md#nháp). Ảnh, tệp, thả cảm xúc bị từ chối | Có |
| **Chặn** | `blocked` | Không gửi, không thả cảm xúc, không thành nháp. Vẫn đọc được tin | Không |

Agent không cần biết chế độ: nó cứ gửi như thường, Zano-relay quyết định gửi thẳng, giữ lại thành nháp hay từ chối. Khi
tin thành nháp, agent nhận câu báo "đã lưu thành nháp, chưa gửi" và không gửi lại.

Hội thoại chưa đặt riêng theo chế độ mặc định: chat 1-1 và nhóm đều **Chỉ nháp**. Công tắc
**Cho phép gửi tin qua Zalo** ở mục **Tổng quan** đứng trên mọi chế độ: tắt thì agent không gửi thẳng ở đâu cả, nhưng tin
gửi vào hội thoại **Chỉ nháp** vẫn thành nháp. Xem [Bật gửi tin](send-messages.md).

Trong nhóm còn một điều kiện riêng, **Agent làm việc trong nhóm**:

- **Chỉ khi được tag** (`mention_only`, mặc định): agent chỉ được gọi dậy và chỉ trả lời tin nhắn có tag chủ tài khoản.
  Tag @All không tính.
- **Khi cần trả lời** (`needs_answer`): agent được gọi dậy với mọi tin trong nhóm. Câu trả lời tin không tag chủ tài
  khoản thành nháp, kể cả ở chế độ **Cho phép**.

Trong nhóm, mỗi tin agent gửi phải trả lời một tin của người khác gửi trong 24 giờ qua (tham số `in_response_to` của
công cụ MCP).

Nháp chủ tài khoản duyệt thì gửi đi ở mọi chế độ trừ **Chặn**, kể cả khi công tắc gửi tin đang tắt. Tin đó vẫn tính vào
giới hạn gửi và theo `send.dry_run`.

## Đổi chế độ trên trang cấu hình

1. Mở [trang cấu hình](config-page.md), chọn thẻ **Quyền gửi**.
2. Tìm hội thoại bằng ô **Tìm theo tên**, hoặc lọc theo **Loại** và **Chế độ**.
3. Chọn chế độ trong ô của hội thoại đó. **Mặc định (…)** đưa hội thoại về chế độ mặc định. Trang lưu ngay và báo kết
   quả phía trên danh sách.
4. Với nhóm, chọn **Chỉ khi được tag** hoặc **Khi cần trả lời** trong ô thứ hai.

Chọn **Chặn** thì các nháp đang chờ của hội thoại đó bị bỏ, và trang báo đã bỏ bao nhiêu nháp. Thay đổi có hiệu lực ngay
với mọi agent đang chạy, không cần khởi động lại.

Đổi chế độ mặc định ở thẻ **Mặc định cho hội thoại chưa đặt riêng** trên cùng màn: chọn chế độ cho **Chat 1-1**,
**Nhóm** và **Agent làm việc trong nhóm**, rồi bấm **Lưu mặc định**.

## Ẩn một hội thoại khỏi agent

Đánh dấu **Ẩn khỏi agent** ở dòng của hội thoại. Từ lần gọi kế tiếp, mọi công cụ MCP coi hội thoại đó như không có: không
liệt kê, không tìm thấy khi tìm kiếm, không có trong thống kê, không gọi dậy agent, và mọi lần gửi báo không tìm thấy hội
thoại. Danh bạ vẫn hiện người đó. Ẩn khỏi agent độc lập với chế độ: bỏ đánh dấu thì hội thoại hiện lại với
chế độ cũ.

Xem các hội thoại đang ẩn: đánh dấu **Chỉ hội thoại ẩn** ở thanh lọc.

## Đổi chế độ bằng lệnh

Lệnh `policy` làm được mọi việc của màn **Quyền gửi**. Thay `HỘI-THOẠI` bằng `conversation_id`, `zalo_thread_id` hoặc
tên hội thoại (tên trùng nhiều hội thoại thì lệnh báo và đòi `conversation_id`).

```bash
npx github:vinhmdev/zano-relay policy list                                   # mọi hội thoại và chế độ
npx github:vinhmdev/zano-relay policy list --mode blocked --type group       # chỉ nhóm đang Chặn
npx github:vinhmdev/zano-relay policy set HỘI-THOẠI auto_send                # draft_only, blocked, hoặc default
npx github:vinhmdev/zano-relay policy set HỘI-THOẠI default --trigger needs_answer
npx github:vinhmdev/zano-relay policy hide HỘI-THOẠI
npx github:vinhmdev/zano-relay policy unhide HỘI-THOẠI
npx github:vinhmdev/zano-relay policy defaults --user draft_only --group draft_only --trigger mention_only
npx github:vinhmdev/zano-relay policy history --limit 20
```

Instance có tên thì thêm `--instance TÊN-INSTANCE` trước `policy`. Không công cụ MCP nào đổi được chế độ.

## Xem lịch sử thay đổi

Trên màn **Quyền gửi**, chọn **Lịch sử**. Mỗi dòng ghi hội thoại, ai đổi (**Trang cấu hình**, **CLI** hoặc **Nhập từ
danh sách gửi cũ**), lúc nào, và chế độ trước và sau. Lệnh tương ứng là `policy history`.

## Khi nâng cấp từ bản dùng allowlist

Lần đầu chạy bản có chế độ theo hội thoại, Zano-relay đọc `send.allowlist` trong `config.yaml` một lần. Mỗi hội thoại
trong đó thành **Cho phép**; nhóm thêm điều kiện **Khi cần trả lời**, để agent vẫn được gọi dậy với mọi tin như trước.
Lịch sử ghi các dòng này là **Nhập từ danh sách gửi cũ**. Mọi hội thoại khác theo chế độ mặc định **Chỉ nháp**.
Mục nào chưa khớp hội thoại đã lưu lúc nhập (ví dụ một chat 1-1 chưa có tin nào) thì bị bỏ qua, log ghi cảnh báo; hội
thoại đó theo chế độ mặc định, nên khi cần thì đặt **Cho phép** ở màn **Quyền gửi**.

Sau lần nhập đó, Zano-relay không đọc `send.allowlist` nữa. Sửa danh sách trong `config.yaml` thì log ghi một cảnh báo và
màn **Quyền gửi** báo danh sách đã bị bỏ qua. Đổi chế độ ở màn **Quyền gửi** hoặc bằng lệnh `policy`.

Mục tên của allowlist cũ được ghi cố định vào `zalo_thread_id` lúc nhập. Xem mỗi mục đã khớp hội thoại nào:

```bash
npx github:vinhmdev/zano-relay allowlist
```

## Kiểm kết quả

Không công cụ MCP nào cho agent xem chế độ. Tin thành nháp hiện ở mục **Nháp** của trang cấu hình. Lần gửi bị từ chối vì
chế độ được ghi vào nhật ký gửi, xem [Xem nhật ký gửi](send-messages.md#xem-nhật-ký-gửi).
