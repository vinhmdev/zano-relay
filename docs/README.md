# Tài liệu Zano-relay

Mục lục mọi tài liệu của Zano-relay, chia theo việc người đọc cần làm. Bắt đầu từ [README](../README.md) nếu chưa cài.

## Hướng dẫn sử dụng

| Trang | Dùng khi |
|---|---|
| [Trang cấu hình](config-page.md) | Đăng nhập, đồng bộ, xem trạng thái, lấy cấu hình kết nối agent |
| [Kết nối agent qua MCP](connect-agent.md) | Thêm Zano-relay vào Claude Code, Codex, Cursor, bot Orca; kết nối qua HTTP |
| [Nghe tin nền, đăng xuất và xoá dữ liệu](background-listener.md) | Xem, bật lại, dừng việc nghe tin; xoá hẳn dữ liệu; xử lý sự cố mất kết nối |
| [Nhiều tài khoản Zalo](multiple-accounts.md) | Thêm tài khoản Zalo thứ hai |
| [Bật gửi tin](send-messages.md) | Cho agent gửi tin, chạy thử, giới hạn số tin, xem nhật ký gửi |
| [Đặt quyền gửi cho từng hội thoại](send-permissions.md) | Cho phép, chỉ nháp hoặc chặn agent ở từng hội thoại; ẩn hội thoại khỏi agent |
| [Báo tin mới qua webhook](webhook.md) | Nhận thông báo khi có tin mới hoặc mất phiên |
| [Tìm và xuất tin nhắn](search-and-export.md) | Thống kê, tìm tin, xuất hội thoại ra JSON, CSV, Markdown |
| [Dữ liệu trên máy và sao lưu](data-and-backup.md) | Biết tệp nào nằm ở đâu, sao lưu tin nhắn |

## Tra cứu

| Trang | Nội dung |
|---|---|
| [Công cụ MCP](mcp-tools.md) | Mọi công cụ agent nhận được, tham số và kết quả chính |
| [Tra cứu webhook](webhook-reference.md) | Khoá cấu hình, header, body và giá trị `reason` của webhook |
| [Cơ sở dữ liệu](database.md) | Bảng, cột, chỉ mục, tìm kiếm toàn văn, truy vấn mẫu |

## Giải thích

| Trang | Nội dung |
|---|---|
| [Giới hạn và rủi ro](limits-and-risks.md) | Lấy được gì từ Zalo, không lấy được gì, rủi ro tài khoản và bảo mật, tách dữ liệu giữa các instance |
| [Cách webhook gửi thông báo](webhook-delivery.md) | Tin nào được báo, gửi lại thế nào, khi nào báo mất phiên |
| [Các quyết định thiết kế](decisions/) | ADR: vì sao Zano-relay được làm như hiện nay (tiếng Anh) |

## Cho người phát triển

| Trang | Nội dung |
|---|---|
| [Phát triển từ mã nguồn](development.md) | Chạy từ bản clone, lệnh `make`, các lệnh `login`, `sync`, `listen`, `daemon`, kiểm thử, QA |
| [Chuẩn viết tài liệu](documentation-standard.md) | Quy định viết README và tài liệu trong `docs/` |
| [Glossary](glossary.md) | Tên chuẩn của mỗi khái niệm trong mã, cơ sở dữ liệu, CLI và MCP (tiếng Anh) |
| [Domain map](domain-map.md) | Tính năng nào nằm ở đâu, bảng nào thuộc tính năng nào (tiếng Anh) |
| [Known violations](known-violations.md) | Các chỗ cố ý lệch luật cấu trúc và lý do (tiếng Anh) |
| [Mẫu launchd](launchd/) | Mẫu plist của tiến trình nền khi chạy từ bản clone, như trang Phát triển từ mã nguồn mô tả |
| [Đề xuất đã trình](proposals/) | Bản đề xuất đã trình chủ dự án, giữ làm hồ sơ |
