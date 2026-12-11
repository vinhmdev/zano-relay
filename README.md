# Zano-relay

Zano-relay đưa Zalo cá nhân của chủ tài khoản cho AI agent qua MCP: đồng bộ tin nhắn vào SQLite trên máy và cho agent
đọc, tìm kiếm.

Zano-relay dùng [zca-js](https://github.com/RFS-ADRENO/zca-js), API Zalo không chính thức: tài khoản có thể bị Zalo khoá.

## Cài và chạy

Cần Node.js 22.18 trở lên.

```bash
npx github:vinhmdev/zano-relay help     # danh sách lệnh
```

## Mở trang cấu hình

```bash
npx github:vinhmdev/zano-relay web
```

Trang để đăng nhập bằng QR (quét bằng Zalo trên điện thoại), đồng bộ, xem trạng thái và lấy cấu hình kết nối agent. Lệnh in địa chỉ
`http://127.0.0.1:8760/`, mở trình duyệt, và chạy tới khi bấm Ctrl+C hoặc nút **Tắt trang**.

Quét QR xong, máy tự nghe tin nhắn mới và lưu lại, kể cả khi đóng trang hoặc khởi động lại máy (chỉ trên macOS). Thẻ
**Nghe tin mới** ở mục Tổng quan cho biết tin cuối nhận lúc nào; nếu báo lỗi, bấm **Bật lại**.

Muốn dừng nghe tin và xoá phiên Zalo trên máy, bấm **Đăng xuất** ở mục Đăng nhập, hoặc chạy:

```bash
npx github:vinhmdev/zano-relay logout   # tin nhắn đã lưu vẫn còn
```

Muốn xoá hẳn tin nhắn đã lưu và mọi dữ liệu Zalo trên máy, đăng xuất trước rồi chạy `npx github:vinhmdev/zano-relay delete-data --yes`.

## Kết nối agent (MCP)

**Đầy đủ**: agent đọc, tìm tin, đồng bộ, tải tệp đính kèm, và gửi tin khi đã bật gửi (`send.enabled: true` trong
config.yaml, mặc định tắt; xem [Bật gửi tin](docs/development.md#bật-gửi-tin)).

```json
{
  "mcpServers": {
    "zano-relay": {
      "command": "npx",
      "args": ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"]
    }
  }
}
```

**Chỉ đọc** (vd. bot tóm tắt tin Zalo mỗi ngày): agent chỉ đọc và tìm tin nhắn, hội thoại, danh bạ, nhóm, danh sách tệp
đính kèm đã lưu; không đồng bộ, không tải tệp, không gửi tin kể cả khi đã bật gửi.

```json
{
  "mcpServers": {
    "zano-relay": {
      "command": "npx",
      "args": ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp", "--read-only"]
    }
  }
}
```

Lệnh và vị trí file cấu hình cho từng ứng dụng nằm ở tab **Kết nối** của trang cấu hình.

Tuỳ chọn thêm được vào `args`, mỗi phần tử một chuỗi riêng:

| Tuỳ chọn | Đặt | Tác dụng |
|---|---|---|
| `"--instance", "<tên>"` | trước `"mcp"` | Dùng tài khoản Zalo của instance `<tên>`; bỏ đi thì dùng `$ZANO_RELAY_INSTANCE`, rồi instance `default`. |
| `"--config", "<file>"` | trước `"mcp"` | Đọc file cấu hình này thay cho config.yaml của instance. |
| `"--data-dir", "<thư mục>"` | trước `"mcp"` | Dùng thư mục dữ liệu này (tin nhắn đã lưu, phiên Zalo) thay cho thư mục của instance. |
| `"--verbose"` | trước `"mcp"` | Ghi log chi tiết ra stderr (đã che cookie, token). |
| `"--read-only"` | sau `"mcp"` | Chỉ đọc, như ví dụ trên. |
| `"--http"` | sau `"mcp"` | Phục vụ qua HTTP trên 127.0.0.1 thay cho stdio, cần `http.token`; chạy `npx github:vinhmdev/zano-relay mcp --http` trong terminal rồi trỏ agent tới `http://127.0.0.1:8765/mcp` (xem [MCP qua HTTP](docs/development.md#mcp-qua-http)). |
| `"--port", "<cổng>"` | sau `"mcp"` | Cổng cho `--http`; mặc định `http.port`, 8765. |

---

Tài liệu cho người phát triển và vận hành: [docs/development.md](docs/development.md). Giấy phép: [MIT](LICENSE).
