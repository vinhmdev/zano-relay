# Dữ liệu trên máy và sao lưu

Zano-relay chỉ lưu dữ liệu trên máy này. Trang này liệt kê các tệp Zano-relay tạo và cách sao lưu tin nhắn.

## Dữ liệu nằm ở đâu

`THƯ-MỤC-DỮ-LIỆU` dưới đây mặc định là `~/.local/share/zano-relay` cho instance mặc định, và
`~/.local/share/zano-relay/instances/TÊN` cho instance `TÊN`.

| Tệp | Nội dung | Quyền |
|---|---|---|
| `THƯ-MỤC-DỮ-LIỆU/zano-relay.db` (cùng `-wal`, `-shm` khi đang mở) | Toàn bộ tin nhắn, danh bạ, nhóm | 0600 |
| `THƯ-MỤC-DỮ-LIỆU/session.json` | Cookie, imei, userAgent của phiên Zalo. Nhạy cảm như mật khẩu | 0600 |
| `THƯ-MỤC-DỮ-LIỆU/qr.png` | Mã QR lần đăng nhập gần nhất | 0600 |
| `THƯ-MỤC-DỮ-LIỆU/media/` | Tệp đính kèm đã tải. Đổi chỗ bằng `media.dir` | Thư mục 0700, tệp 0600 |
| `THƯ-MỤC-DỮ-LIỆU/instance.json` | Chỉ có ở instance có tên: tên instance sở hữu thư mục | 0600 |
| `~/.config/zano-relay/config.yaml` | Cấu hình: gửi tin, token HTTP. Zano-relay từ chối đọc nếu người khác đọc được tệp | 0600 |
| `~/.config/zano-relay/agent_connections.log` | Các lần trang cấu hình thêm, cập nhật, gỡ hay khôi phục kết nối trong ứng dụng agent; không có token | 0600 |
| `~/.config/zano-relay/webhook_targets.json` | Nơi nhận báo tin, kèm địa chỉ bí mật. Zano-relay không tạo bản sao của tệp này | 0600 |
| `~/Library/LaunchAgents/local.zano-relay.daemon.plist` | Tiến trình nghe tin nền | 0600 |
| `~/Library/Application Support/zano-relay/runtime/` | Bản chép Zano-relay mà tiến trình nghe tin nền chạy | Như gói cài |
| `~/Library/Logs/zano-relay/daemon.log` | Log của tiến trình nghe tin nền, đã che cookie, token, URL webhook | 0600, thư mục 0700 |

Instance có tên dùng `~/.config/zano-relay/instances/TÊN/config.yaml`, `local.zano-relay.TÊN.plist` và
`~/Library/Logs/zano-relay/instances/TÊN/daemon.log` (xem [Nhiều tài khoản Zalo](multiple-accounts.md)).

Đổi thư mục dữ liệu bằng tuỳ chọn `--data-dir`, biến môi trường `ZANO_RELAY_DATA_DIR`, hoặc khoá `data_dir` trong
`config.yaml`. Thứ tự ưu tiên của mọi thiết lập: tuỳ chọn dòng lệnh, rồi biến môi trường, rồi `config.yaml`, rồi giá
trị mặc định.

Thư mục Zano-relay tạo có quyền 0700, tệp có quyền 0600. Zano-relay không đổi quyền của thư mục có sẵn: nếu `--data-dir`
trỏ tới thư mục người khác đọc được, lệnh in cảnh báo kèm lệnh `chmod 700` để chủ máy tự quyết.

## Sao lưu

Sao lưu bằng `sqlite3`, chạy được cả khi tiến trình nghe tin nền đang ghi:

```bash
mkdir -p ~/zano-relay-backup
sqlite3 ~/.local/share/zano-relay/zano-relay.db ".backup '$HOME/zano-relay-backup/zano-relay-$(date +%F).db'"
chmod 600 ~/zano-relay-backup/*.db
```

Muốn bản sao gọn hơn thì thay `.backup '...'` bằng `VACUUM INTO '...'`.

Không chép thẳng tệp `.db` khi đang có tiến trình ghi: bản chép có thể thiếu phần còn nằm trong tệp `-wal`. Không cần
sao lưu `session.json`, vì đăng nhập lại là có phiên mới; nếu sao lưu thì mã hoá và giữ quyền 0600.

Thiết kế bảng, chỉ mục, tìm kiếm toàn văn và truy vấn mẫu: [Cơ sở dữ liệu](database.md).
