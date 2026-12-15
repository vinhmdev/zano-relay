# Nhiều tài khoản Zalo

Mỗi tài khoản Zalo chạy thành một *instance* riêng: tệp cấu hình, thư mục dữ liệu, tiến trình nghe tin nền, log, cổng
HTTP MCP và URL webhook đều tách hẳn. Thiết lập đầu tiên là instance mặc định (`default`); lệnh nào không ghi tên
instance thì dùng instance mặc định.

## Chọn instance cho một lệnh

Thêm `--instance TÊN` ngay sau `npx github:vinhmdev/zano-relay`, trước tên lệnh. Không có tuỳ chọn này thì Zano-relay
dùng biến môi trường `ZANO_RELAY_INSTANCE`, rồi instance mặc định.

Tên instance gồm chữ thường a-z, số và `-`, dài 1 đến 31 ký tự, ví dụ `cong-viec`. `default` là instance mặc định;
`daemon` không dùng được.

| | Instance mặc định | Instance `TÊN` |
|---|---|---|
| Tệp cấu hình | `~/.config/zano-relay/config.yaml` | `~/.config/zano-relay/instances/TÊN/config.yaml` |
| Dữ liệu (mặc định) | `~/.local/share/zano-relay` | `~/.local/share/zano-relay/instances/TÊN` (có `instance.json` ghi tên chủ) |
| Nhãn tiến trình nền | `local.zano-relay.daemon` | `local.zano-relay.TÊN` |
| Log | `~/Library/Logs/zano-relay/daemon.log` | `~/Library/Logs/zano-relay/instances/TÊN/daemon.log` |
| Cổng HTTP MCP | `http.port` (mặc định 8765) | `http.port` do `instance create` ghi (cổng trống đầu tiên từ 8766) |
| Nơi nhận báo tin | `webhook_targets.json` cạnh tệp cấu hình của nó | `webhook_targets.json` cạnh tệp cấu hình của nó |

## Thêm tài khoản thứ hai

Ví dụ dùng tên `cong-viec`.

1. Tạo instance. Lệnh tạo tệp cấu hình (quyền 0600, cổng riêng, token mới, gửi tin tắt, webhook tắt) và thư mục dữ
   liệu (quyền 0700), chưa đăng nhập:

   ```bash
   npx github:vinhmdev/zano-relay instance create cong-viec
   ```

   Muốn chọn cổng HTTP thì thêm `--port 8770`.
2. Mở trang cấu hình ở instance mới:

   ```bash
   npx github:vinhmdev/zano-relay --instance cong-viec web
   ```

3. Ở mục **Đăng nhập**, quét QR bằng điện thoại của tài khoản thứ hai, không phải tài khoản của instance mặc định.
   Đăng nhập xong, trang tự bật việc nghe tin nền cho instance này.
4. Kiểm trạng thái:

   ```bash
   npx github:vinhmdev/zano-relay --instance cong-viec instance status
   npx github:vinhmdev/zano-relay instances
   ```

   Lệnh đầu in trạng thái tiến trình nền, trạng thái đăng nhập, tài khoản và cổng của `cong-viec`. Lệnh sau liệt kê mọi
   instance.

Webhook, gửi tin và HTTP của instance mới đặt trong `~/.config/zano-relay/instances/cong-viec/config.yaml`, như các
trang [Báo tin mới qua webhook](webhook.md), [Bật gửi tin](send-messages.md). Sửa xong thì khởi động lại tiến trình nền
của instance đó:

```bash
launchctl kickstart -k gui/$(id -u)/local.zano-relay.cong-viec
```

Mọi lệnh khác cũng nhận `--instance`, ví dụ
`npx github:vinhmdev/zano-relay --instance cong-viec search hợp đồng`.

Kết nối agent với một instance cụ thể: [Kết nối agent](connect-agent.md#nhiều-tài-khoản-zalo).

## An toàn giữa các instance

Hai instance không bao giờ dùng chung thư mục dữ liệu hay cổng HTTP. Cấu hình nào làm hai tài khoản ghi lẫn vào nhau
thì lệnh thoát mã 78 và chỉ tệp cấu hình cần sửa. Chi tiết các trường hợp bị chặn:
[Tách dữ liệu giữa các instance](limits-and-risks.md#tách-dữ-liệu-giữa-các-instance).
