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
| Webhook | `notify.webhook_url` trong tệp cấu hình của nó | `notify.webhook_url` trong tệp cấu hình của nó |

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

- Hai instance **không bao giờ dùng chung thư mục dữ liệu**: thư mục của instance có tên chứa `instance.json` ghi tên
  chủ; instance khác (kể cả mặc định) bị từ chối ở đó (mã 78). Instance có tên cũng không nhận thư mục đã có DB hay
  `session.json` mà không có `instance.json` (vd. dữ liệu của instance mặc định). Config của hai instance trỏ cùng
  `data_dir` cũng bị phát hiện trước khi mở DB: instance **chủ** thư mục (tên trong `instance.json`; thư mục không có
  file đó là của instance mặc định) vẫn chạy và ghi cảnh báo kèm đường dẫn config cần sửa, instance kia bị từ chối (mã 78).
- Thư mục không lồng nhau: instance có tên mà thư mục dữ liệu hoặc media (`media.dir`, `$ZANO_RELAY_MEDIA_DIR`)
  nằm trong (hoặc chứa) thư mục dữ liệu hay media của instance khác thì bị từ chối (mã 78); instance mặc định, hoặc
  instance có thư mục ở đúng chỗ `instance create` tạo, vẫn chạy và ghi cảnh báo.
- Hai instance **không dùng chung cổng HTTP**: `instance create` chỉ chọn cổng chưa instance nào cấu hình và đang trống.
  Instance có tên bật HTTP trên **cổng của instance mặc định** (khi instance mặc định cũng bật HTTP) bị từ chối (mã 78,
  báo đổi `http.port` trong config của chính nó). Hai instance có tên cùng **bật** HTTP trên một cổng: cả hai ghi cảnh
  báo (kèm đường dẫn config của instance kia); instance mở cổng trước chạy, instance sau bị từ chối trước khi đăng nhập
  Zalo (mã 1, launchd thử lại sau một phút). Cổng trong config có `http.enabled: false` không chặn ai.
- Lỗi cấu hình của một instance **không bao giờ làm dừng instance mà nó trỏ vào**, và không bao giờ làm dừng instance
  mặc định: các instance đó chỉ ghi cảnh báo.
- Lease listener, giãn cách gọi Zalo, hàng chờ webhook, sự cố mất phiên đều nằm trong DB nên tự tách theo instance.
