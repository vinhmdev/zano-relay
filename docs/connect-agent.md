# Kết nối agent qua MCP

Trang này nói cách thêm Zano-relay vào ứng dụng agent (Claude Code, Codex, Cursor, bot Orca và các ứng dụng khác) để
agent đọc và tìm tin Zalo đã lưu. Danh sách công cụ agent nhận được: [Công cụ MCP](mcp-tools.md).

## Trước khi kết nối

- Đã đăng nhập Zalo và đồng bộ ít nhất một lần, như mục **Bắt đầu** của [README](../README.md).
- Cách nhanh nhất: mở mục **Kết nối** trên [trang cấu hình](config-page.md#kết-nối) rồi bấm **Kết nối** ở thẻ của ứng
  dụng. Nút này có với Claude Code, Claude Desktop, Cursor, Antigravity và VS Code. Ứng dụng khác thì trang đưa sẵn lệnh
  hoặc đoạn cấu hình để sao chép. Các mục dưới đây là cùng nội dung, để cấu hình tay.

Mỗi agent tự chạy một tiến trình `mcp` qua stdio. Nhiều agent chạy cùng lúc vẫn an toàn: chúng dùng chung cơ sở dữ liệu,
giãn cách lời gọi Zalo và giới hạn gửi tin. Tiến trình `mcp` không tự nhận tin mới; tin mới do
[tiến trình nghe tin nền](background-listener.md) lưu.

## Chọn chế độ

| Chế độ | Thêm vào lệnh | Agent làm được |
|---|---|---|
| Đầy đủ | Không thêm gì | Đọc, tìm tin, đồng bộ, tải tệp đính kèm. Gửi tin khi đã [bật gửi tin](send-messages.md) |
| Chỉ đọc | `--read-only` sau `mcp` | Chỉ đọc và tìm tin nhắn, hội thoại, danh bạ, nhóm, danh sách tệp đính kèm đã lưu |

Bot chỉ cần đọc, ví dụ bot tóm tắt tin Zalo mỗi ngày, nên dùng chế độ chỉ đọc. Ở chế độ này agent không đồng bộ, không
tải tệp, không gửi tin kể cả khi đã bật gửi tin, và Zano-relay không bao giờ đăng nhập Zalo.

## Claude Code

```bash
claude mcp add --scope user zano-relay -- npx -y github:vinhmdev/zano-relay --instance default mcp
claude mcp list
```

Chế độ chỉ đọc: thêm `--read-only` vào cuối lệnh `claude mcp add`.

## Codex

Thêm vào `~/.codex/config.toml`:

```toml
[mcp_servers.zano-relay]
command = "npx"
args = ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"]
```

## Cursor, Claude Desktop, Antigravity và ứng dụng dùng JSON

Thêm vào mục `mcpServers` trong tệp cấu hình MCP của ứng dụng (Cursor: `~/.cursor/mcp.json`):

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

Cursor, Claude Desktop, Antigravity và Windsurf mở từ Dock có thể không thấy `npx`. Với các ứng dụng này, dùng đoạn
cấu hình ở mục **Kết nối** của trang cấu hình: đoạn đó có thêm biến `PATH` trỏ tới Node.js trên máy.

## Bot Orca

Chạy trong terminal, thay `TÊN-BOT` bằng tên bot nhận công cụ (xem bằng `orca bot list`):

```bash
orca bot tools add "npx -y github:vinhmdev/zano-relay --instance default mcp --read-only" --name zano-relay --bot "TÊN-BOT"
```

Một tiến trình MCP chỉ đọc một instance. Bot cần hai tài khoản thì thêm hai công cụ, mỗi công cụ một `--name` và một
`--instance`.

## Nhiều tài khoản Zalo

Mỗi tài khoản là một instance (xem [Nhiều tài khoản Zalo](multiple-accounts.md)). Thêm `--instance TÊN` trước `mcp`, và
đặt tên mục khác nhau cho từng instance:

```json
{
  "mcpServers": {
    "zano-relay": {
      "command": "npx",
      "args": ["-y", "github:vinhmdev/zano-relay", "--instance", "default", "mcp"]
    },
    "zano-relay-cong-viec": {
      "command": "npx",
      "args": ["-y", "github:vinhmdev/zano-relay", "--instance", "cong-viec", "mcp"]
    }
  }
}
```

Không có `--instance` thì Zano-relay dùng biến môi trường `ZANO_RELAY_INSTANCE`, rồi instance mặc định. Xem tên các
instance:

```bash
npx github:vinhmdev/zano-relay instances
```

## MCP qua HTTP

Dùng HTTP khi agent cần `sync_from_phone` hoặc `send_file`: hai công cụ này chỉ chạy trong tiến trình đang giữ kết nối
nghe tin với Zalo.

1. Bật HTTP trong `~/.config/zano-relay/config.yaml`. `init-config` và `instance create` đã tạo sẵn token:

   ```yaml
   http:
     enabled: true
     port: 8765
   ```

2. Khởi động lại tiến trình nền để nhận cấu hình mới:

   ```bash
   launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon
   ```

   Instance có tên thì thay nhãn bằng `local.zano-relay.TÊN`.
3. In đoạn cấu hình đầy đủ, có token, cho ứng dụng agent. Thay `ỨNG-DỤNG` bằng `claude_code`, `cursor`,
   `claude_desktop`, `antigravity`, `gemini_cli`, `vscode`, `windsurf` hoặc `other`:

   ```bash
   npx github:vinhmdev/zano-relay agent-app snippet ỨNG-DỤNG --transport http
   ```

Với Claude Code, lệnh trên in sẵn một lệnh `claude mcp add --transport http` để chạy. Codex và bot Orca chỉ có mẫu stdio.

Máy chủ HTTP chỉ nghe trên `127.0.0.1` và từ chối khởi động nếu thiếu `http.token`. Token nằm trong `config.yaml`; ai có
token và vào được máy này thì gọi được mọi công cụ, nên giữ tệp ở quyền 0600 như Zano-relay tạo.

Cổng đang bị chương trình khác giữ thì tiến trình từ chối khởi động trước khi đăng nhập Zalo và in lệnh `lsof` để xem
chương trình nào giữ cổng. Mỗi instance dùng một cổng riêng.
