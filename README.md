# Zano-relay

Zano-relay lưu tin nhắn Zalo cá nhân của chủ tài khoản vào SQLite trên máy và cho AI agent đọc, tìm kiếm qua MCP.

> [!WARNING]
> Zano-relay dùng [zca-js](https://github.com/RFS-ADRENO/zca-js), một API Zalo không chính thức. Zalo có thể khoá
> tài khoản dùng nó. Chỉ dùng cho tài khoản và dữ liệu của chính mình.

## Yêu cầu

- Node.js 22.18 trở lên.
- Điện thoại có Zalo để quét mã QR.
- macOS, nếu muốn máy tự nghe tin mới khi đã đóng trang cấu hình.

## Bắt đầu

1. Mở trang cấu hình:

   ```bash
   npx github:vinhmdev/zano-relay web
   ```

   Lệnh in địa chỉ `http://127.0.0.1:8760/` và mở trình duyệt.
2. Ở mục **Đăng nhập**, mở Zalo trên điện thoại, quét mã QR rồi bấm **Đăng nhập** trên điện thoại.
3. Ở mục **Đồng bộ**, bấm **Đồng bộ ngay** để lấy bạn bè, nhóm và lịch sử nhóm. Muốn lấy cả tin 1-1 cũ, bấm
   **Kéo lịch sử từ điện thoại**, chọn khoảng thời gian, rồi xác nhận trên điện thoại.
4. Ở mục **Tổng quan**, thẻ **Nghe tin mới** cho biết tin cuối nhận lúc nào. Thẻ báo lỗi thì bấm **Bật lại**.
5. Tắt trang bằng nút **Tắt trang** hoặc Ctrl+C. Trên macOS, máy vẫn nghe và lưu tin mới, kể cả sau khi khởi động lại.

Chi tiết từng mục của trang: [Trang cấu hình](docs/config-page.md).

## Kết nối agent (MCP)

Thêm Zano-relay vào tệp cấu hình MCP của ứng dụng agent. Mục **Kết nối** trên trang cấu hình chỉ đúng tệp cấu hình của
từng ứng dụng.

**Đầy đủ**: agent đọc, tìm tin, đồng bộ, tải tệp đính kèm. Agent gửi được tin chỉ khi chủ tài khoản đã
[bật gửi tin](docs/send-messages.md) bằng công tắc **Cho phép gửi tin qua Zalo** ở mục **Tổng quan** của trang cấu hình.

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

**Chỉ đọc**, ví dụ cho bot tóm tắt tin Zalo mỗi ngày: agent chỉ đọc và tìm tin nhắn, hội thoại, danh bạ, nhóm, danh sách
tệp đính kèm đã lưu. Agent không đồng bộ, không tải tệp, không gửi tin, kể cả khi đã bật gửi tin.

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

Tuỳ chọn thêm vào `args`, mỗi phần tử một chuỗi riêng:

| Tuỳ chọn | Đặt | Tác dụng |
|---|---|---|
| `"--instance", "TÊN"` | trước `"mcp"` | Dùng tài khoản Zalo của instance `TÊN`. Bỏ đi thì dùng `$ZANO_RELAY_INSTANCE`, rồi instance `default` |
| `"--config", "TỆP"` | trước `"mcp"` | Đọc tệp cấu hình này thay cho `config.yaml` của instance |
| `"--data-dir", "THƯ-MỤC"` | trước `"mcp"` | Dùng thư mục dữ liệu này (tin nhắn đã lưu, phiên Zalo) thay cho thư mục của instance |
| `"--verbose"` | trước `"mcp"` | Ghi log chi tiết ra stderr, đã che cookie và token |
| `"--read-only"` | sau `"mcp"` | Chỉ đọc, như ví dụ trên |
| `"--http"` | sau `"mcp"` | Phục vụ qua HTTP trên 127.0.0.1 thay cho stdio, cần `http.token`. Xem [MCP qua HTTP](docs/connect-agent.md#mcp-qua-http) |
| `"--port", "CỔNG"` | sau `"mcp"` | Cổng cho `--http`. Mặc định là `http.port`, 8765 |

Cấu hình cho Claude Code, Codex, Cursor, bot Orca và nhiều tài khoản: [Kết nối agent](docs/connect-agent.md).
Agent đọc tin, tìm tin không dấu, xem danh bạ, nhóm và trạng thái đồng bộ qua [Công cụ MCP](docs/mcp-tools.md).

## Đăng xuất và xoá dữ liệu

Đăng xuất dừng việc nghe tin và xoá phiên Zalo trên máy. Tin nhắn đã lưu vẫn còn. Bấm **Đăng xuất** ở mục
**Đăng nhập**, hoặc chạy:

```bash
npx github:vinhmdev/zano-relay logout
```

Xoá hẳn tin nhắn đã lưu và mọi dữ liệu Zalo trên máy: đăng xuất trước, rồi chạy

```bash
npx github:vinhmdev/zano-relay delete-data --yes
```

## Tài liệu

- [Mục lục tài liệu](docs/README.md)
- [Nghe tin nền, đăng xuất và xoá dữ liệu](docs/background-listener.md)
- [Bật gửi tin](docs/send-messages.md)
- [Báo tin mới qua webhook](docs/webhook.md)
- [Nhiều tài khoản Zalo](docs/multiple-accounts.md)
- [Giới hạn và rủi ro](docs/limits-and-risks.md)
- [Phát triển từ mã nguồn](docs/development.md)

## Hỗ trợ và bảo mật

Báo lỗi hoặc đề nghị tính năng ở [GitHub Issues](https://github.com/vinhmdev/zano-relay/issues). Lỗ hổng bảo mật thì
báo riêng theo [SECURITY.md](SECURITY.md), không mở issue công khai. Thay đổi qua từng phiên bản:
[CHANGELOG.md](CHANGELOG.md).

## Giấy phép

[MIT](LICENSE).
