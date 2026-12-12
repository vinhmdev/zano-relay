# Báo tin mới qua webhook

Trang này nói cách cho tiến trình nghe tin nền gửi một JSON ngắn (POST) tới một URL khi có tin mới trong một hội thoại,
hoặc khi mất phiên Zalo, ví dụ tới một automation có trigger webhook của Orca. Body không có nội dung tin; bên nhận đọc
tin qua MCP, bằng `get_messages` với `conversation_id` trong body.

Khoá cấu hình, header và body: [Tra cứu webhook](webhook-reference.md). Tin nào được báo, cách gửi lại và cách báo mất
phiên: [Cách webhook gửi thông báo](webhook-delivery.md).

## Bật webhook

URL webhook là bí mật: ai có URL là kích được automation. Chỉ đặt URL trong tệp cấu hình. Không dán URL vào lệnh shell,
biến môi trường hay khung chat; Zano-relay cố ý không có tuỳ chọn dòng lệnh hay biến môi trường cho URL này.

1. Trong Orca, mở automation có trigger webhook, bấm **Copy URL**.
2. Mở `~/.config/zano-relay/config.yaml` bằng trình soạn thảo, ví dụ `open -e ~/.config/zano-relay/config.yaml`.
   Instance có tên: `~/.config/zano-relay/instances/TÊN/config.yaml`.
3. Tìm mục `notify:` và dán URL giữa hai dấu nháy. Tệp cấu hình cũ chưa có mục này thì thêm vào cuối tệp:

   ```yaml
   notify:
     webhook_url: "https://URL-VỪA-COPY"
     include_self: false
     debounce_seconds: 20
     conversations: all
   ```

4. Lưu tệp. Quyền tệp phải giữ là 0600: `ls -l ~/.config/zano-relay/config.yaml` in ra `-rw-------`. Zano-relay từ
   chối đọc tệp cấu hình mà người khác đọc được.
5. Khởi động lại tiến trình nghe tin nền để nhận cấu hình mới:

   ```bash
   launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon
   ```

   Instance có tên thì thay nhãn bằng `local.zano-relay.TÊN`.
6. Kiểm:

   ```bash
   npx github:vinhmdev/zano-relay webhook status
   ```

   Lệnh in `Webhook: BẬT → https://HOST/[REDACTED]`. Log của tiến trình nền có dòng
   `Webhook bật: https://HOST/[REDACTED], gom tin 20s (tối đa 40s), mọi hội thoại.`

Zano-relay chỉ nhận URL `https://`, hoặc `http://` tới `127.0.0.1`, `[::1]`, `localhost` để thử trên máy. Giá trị khác
là lỗi cấu hình, và thông báo lỗi không in URL. Ở mọi nơi hiển thị (log, `webhook status`, `get_sync_status`, thông báo
lỗi), URL bị che thành `https://HOST/[REDACTED]`. Cơ sở dữ liệu không lưu URL.

## Chỉ báo vài hội thoại

Đặt `notify.conversations` là danh sách `zalo_thread_id` (chỉ chữ số, lấy từ `list_conversations`; không nhận tên), rồi
khởi động lại tiến trình nghe tin nền như bước 5 ở trên:

```yaml
notify:
  webhook_url: "https://URL-VỪA-COPY"
  conversations:
    - "4001000000000000501"
    - "7001000000000000101"
```

Chế độ gửi của từng hội thoại cũng lọc thông báo: hội thoại Chặn hay Ẩn khỏi agent không được báo, và nhóm mặc định
chỉ được báo khi có người tag chủ tài khoản. Xem [Cách webhook gửi thông báo](webhook-delivery.md#tin-nào-được-báo).

## Tắt webhook

Đặt `webhook_url: ""` rồi khởi động lại tiến trình nghe tin nền.

## Xem trạng thái và xử lý sự cố

Lệnh dưới in trạng thái bật hay tắt, URL đã che, số thông báo chờ, đã gửi, bị bỏ, bị huỷ, lỗi gần nhất, loạt tin đang
gom và sự cố mất phiên. `--json` có thêm `session_incident.is_session_lost` và `session_incident.advice`. Agent xem cùng
thông tin trong `get_sync_status`, mục `webhook`.

```bash
npx github:vinhmdev/zano-relay webhook status
npx github:vinhmdev/zano-relay webhook status --json
```

Sự cố đang mở hiện kèm việc cần làm:

| Lệnh in | Việc cần làm |
|---|---|
| `MẤT PHIÊN … (login_failed)`, `no_session` hoặc `kicked` | Đăng nhập lại bằng mã QR trên trang cấu hình (`npx github:vinhmdev/zano-relay web`; instance có tên: `npx github:vinhmdev/zano-relay --instance TÊN web`). Trên macOS, nghe tin nền tự bật lại ngay sau đó |
| `duplicate_connection` | Đóng Zalo Web (chat.zalo.me) của tài khoản này ở nơi khác, rồi bấm **Bật lại** ở thẻ **Nghe tin mới** |
| `SỰ CỐ (chưa mất phiên, daemon tự thử lại) … (listener_kicked)` | Đóng phiên Zalo Web khác của tài khoản này. Phiên vẫn dùng được; tiến trình nền tự chạy lại |
| `(login_unavailable)` | Kiểm tra mạng. Tiến trình nền tự thử lại |

Đăng nhập bằng lệnh `login` trong terminal thì nghe tin nền không tự bật lại: mở trang cấu hình rồi bấm **Bật lại**.
Chạy `listen` hay `daemon` ở terminal, hoặc trên máy không phải macOS, thì đăng nhập lại rồi chạy lại lệnh đó.
