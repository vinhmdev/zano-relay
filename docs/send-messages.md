# Bật gửi tin

Mặc định Zano-relay không cho agent gửi gì lên Zalo: công tắc **Cho phép gửi tin qua Zalo** (`send.enabled`) đang tắt,
nên mọi công cụ gửi đều từ chối. Trang này nói cách bật gửi tin an toàn và cách kiểm những gì agent đã gửi.

> [!CAUTION]
> Agent gửi tin nhân danh tài khoản Zalo của chủ máy. Gửi dồn dập hay nội dung lặp làm tăng nguy cơ Zalo khoá tài khoản.
> Tin người khác gửi có thể chứa câu xúi agent gửi tin, xem [Giới hạn và rủi ro](limits-and-risks.md#rủi-ro).

## Bật gửi tin

1. Mở `~/.config/zano-relay/config.yaml` bằng trình soạn thảo (instance có tên:
   `~/.config/zano-relay/instances/TÊN/config.yaml`).
2. Đặt danh sách hội thoại được gửi, chạy thử và giới hạn trong mục `send:`:

   ```yaml
   send:
     dry_run: true                 # true = kiểm tra + ghi nhật ký nhưng KHÔNG gửi. Đổi sang false khi đã tin agent
     allowlist:                    # chỉ gửi tới các hội thoại này; rỗng = không ai. NÊN dùng zalo_thread_id
       - "4001000000000000501"     # zalo_thread_id (lấy từ list_conversations); conversation_id KHÔNG được nhận
       - "user:Nguyễn Văn A"       # tên: chỉ khi đúng MỘT hội thoại có tên đó; ghi cố định vào id lần đầu
     per_minute: 5                 # giới hạn tính chung mọi tiến trình, mọi agent
     per_hour: 30
     upload_dirs:                  # send_image / send_file chỉ đọc tệp trong các thư mục này
       - ~/Pictures/zalo-gui
   ```

3. Khởi động lại ứng dụng agent và tiến trình nghe tin nền để nhận các giá trị này:

   ```bash
   launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon
   ```

   Instance có tên thì thay nhãn bằng `local.zano-relay.TÊN`.
4. Bật công tắc gửi tin. Trên [trang cấu hình](config-page.md), mục **Tổng quan**, bấm công tắc
   **Cho phép gửi tin qua Zalo**, rồi bấm **Bật gửi tin**. Hoặc chạy:

   ```bash
   npx github:vinhmdev/zano-relay config send on
   ```

   Instance có tên thì thêm `--instance TÊN` trước `config`. Công tắc có hiệu lực ngay với mọi agent đang chạy, không
   cần khởi động lại.
5. Giữ `dry_run: true` vài ngày, xem agent định gửi gì (mục [Xem nhật ký gửi](#xem-nhật-ký-gửi)), rồi mới đổi sang
   `dry_run: false`.

## Tắt gửi tin

Bấm lại công tắc **Cho phép gửi tin qua Zalo** trên trang cấu hình, hoặc chạy:

```bash
npx github:vinhmdev/zano-relay config send off
```

Từ lần gọi kế tiếp, mọi công cụ gửi từ chối, báo agent rằng chủ tài khoản đã tắt gửi tin và ghi lần từ chối vào nhật ký
gửi. Xem công tắc đang bật hay tắt: `npx github:vinhmdev/zano-relay config send`.

Công tắc lưu ở `send.enabled` trong `config.yaml`. Trang và lệnh giữ nguyên mọi giá trị và chú thích khác; trên file
tạo bằng `init-config` chỉ dòng đó thay đổi. File sửa tay có thể bị chỉnh nhẹ cách trình bày, ví dụ nhiều dấu cách trước
chú thích cuối dòng gộp lại còn một.

Không công cụ MCP nào đọc hay đổi công tắc này, và lời từ chối dặn agent không tự bật. Agent có quyền chạy lệnh trong
terminal thì vẫn chạy được lệnh bật, xem [Giới hạn và rủi ro](limits-and-risks.md#rủi-ro).

`dry_run` trong `config.yaml` thắng tham số `dry_run` của agent: khi cấu hình đang `true`, không tin nào được gửi thật.

Không bật gửi tin mà vẫn muốn agent soạn câu trả lời thì dùng nháp: agent tạo nháp, chủ tài khoản đọc rồi gửi hoặc bỏ ở
mục [Nháp](config-page.md#nháp) của trang cấu hình. Nháp chủ tài khoản gửi đi được cả khi công tắc tắt và không cần
allowlist, nhưng vẫn theo `dry_run` và giới hạn gửi.

## Danh sách hội thoại được gửi (allowlist)

- Allowlist so theo `zalo_thread_id`, không so tên lúc gửi. Mục chỉ có chữ số là `zalo_thread_id`. Không dùng
  `conversation_id`: số này chỉ đúng trong một cơ sở dữ liệu.
- Mục là tên (có thể thêm tiền tố `user:` hoặc `group:`) được ghi cố định vào `zalo_thread_id` ở lần dùng đầu, chỉ khi
  đúng một hội thoại có tên đó. Trùng tên thì mục bị bỏ qua và log ghi cảnh báo. Người khác đổi tên thành tên trong
  allowlist cũng không nhận được tin.
- Hội thoại thuộc tài khoản khác với tài khoản đang đăng nhập bị từ chối.

Chủ máy xem và đặt lại các ràng buộc tên bằng lệnh `allowlist`; agent không làm được việc này.

```bash
npx github:vinhmdev/zano-relay allowlist                              # mỗi mục khớp hội thoại nào
npx github:vinhmdev/zano-relay allowlist --json
npx github:vinhmdev/zano-relay allowlist --reset "user:Nguyễn Văn A"  # quên ràng buộc của một mục tên
npx github:vinhmdev/zano-relay allowlist --reset-all
```

Sau `--reset`, lần gửi kế tiếp tìm lại hội thoại theo tên. Agent xem allowlist qua công cụ `get_sync_status`.

## Giới hạn gửi

- `send.per_minute` và `send.per_hour` tính chung cho mọi tiến trình và mọi agent.
- Mọi lời gọi Zalo của một tài khoản (gửi, đồng bộ) cách nhau ít nhất 1,5 giây, dù có bao nhiêu agent.
- `send_image` nhận JPEG, PNG, WebP, GIF; Zano-relay kiểm loại tệp bằng nội dung tệp.
- `send_file` chỉ chạy khi tiến trình nghe tin nền đang kết nối, nên agent phải dùng [MCP qua HTTP](connect-agent.md#mcp-qua-http).
  Zalo không xác nhận trong 2 phút thì công cụ báo `failed` kèm lời nhắc tệp có thể đã được gửi; xem hội thoại trước
  khi gửi lại.
- Tin đã gửi được lưu ngay vào cơ sở dữ liệu. Bản tiến trình nghe tin nhận lại sau đó gộp vào cùng dòng, không thành hai tin.

## Xem nhật ký gửi

Mọi lần gửi, kể cả bị từ chối hay chạy thử, đều được ghi vào bảng `send_attempts`. Cột `origin` cho biết ai gửi:
`mcp` (agent) hay `owner_ui` (chủ tài khoản gửi nháp trên trang cấu hình); `draft_id` trỏ tới nháp đã gửi. Xem 20
lần gần nhất của instance mặc định:

```bash
sqlite3 ~/.local/share/zano-relay/zano-relay.db "SELECT datetime(created_at/1000,'unixepoch','+7 hours'), action, status, target_label, reason FROM send_attempts ORDER BY id DESC LIMIT 20"
```
