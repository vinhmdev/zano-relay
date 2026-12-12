# Nhật ký thay đổi

Mọi thay đổi người dùng thấy được của Zano-relay được ghi ở đây. Định dạng theo
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), phiên bản theo [Semantic Versioning](https://semver.org/).

## [Chưa phát hành]

### Thêm

- Công tắc **Cho phép gửi tin qua Zalo** ở mục **Tổng quan** của trang cấu hình, và lệnh
  `npx github:vinhmdev/zano-relay config send on|off`. Bật hay tắt đều có hiệu lực ngay với mọi agent đang chạy, không
  cần khởi động lại. Xem [Bật gửi tin](docs/send-messages.md).
- Nháp: agent đề xuất câu trả lời qua bốn công cụ MCP mới (`create_draft`, `list_drafts`, `edit_draft`,
  `discard_draft`). Agent không tự gửi được nháp.
- Mục **Nháp** trên trang cấu hình: chủ tài khoản đọc lý do của agent và các tin quanh nháp, rồi gửi nguyên văn, sửa
  rồi gửi, hoặc bỏ nháp. Thẻ **Nháp** ở **Tổng quan** hiện số nháp đang chờ.
- Nháp chủ tài khoản gửi đi được cả khi công tắc **Cho phép gửi tin qua Zalo** đang tắt và với hội thoại ngoài
  allowlist, nhưng vẫn tính vào giới hạn số tin và theo chế độ chạy thử.
- Nhật ký gửi ghi ai gửi (agent hay chủ tài khoản) và nháp nào.
- `SECURITY.md` và `CHANGELOG.md`.
- Báo lỗ hổng bảo mật riêng tư qua nút **Report a vulnerability** ở tab Security của repo.
- Công cụ MCP `search_messages` lọc được theo người gửi, loại hội thoại (người hay nhóm), khoảng ngày, và xếp tin mới
  nhất trước.
- `list_messages_in_range` lọc được tin của một người gửi.
- `get_contact` kèm các nhóm người đó đang ở và vai trò; `get_group_members` kèm mô tả nhóm. `list_contacts` tìm được
  theo username.
- Hướng dẫn của MCP server bảo agent đọc Zalo qua công cụ, không mở thẳng file SQLite.

### Sửa

- Đăng xuất giữa lúc trang đang kéo lịch sử từ điện thoại hoặc đang **Đồng bộ ngay** thì việc đó dừng ngay.
- Sau khi đăng xuất, lần kéo lịch sử của tiến trình nghe tin nền không còn hiện "đang chạy" trong danh sách các lần đồng
  bộ gần đây.
- Khung kéo lịch sử từ điện thoại hiện đúng khoảng đã chọn, ví dụ "Khoảng: 30 ngày (từ …)".
- Bấm **Đồng bộ ngay** khi tiến trình nghe tin nền đang kéo lịch sử hoặc đang đồng bộ thì trang nói rõ việc đó.
- `instance create`, `instance status` và `instances` chỉ lệnh dạng `npx github:vinhmdev/zano-relay …`, không còn bảo chạy
  `make`. Sau khi tạo instance, lệnh nói rõ trên macOS trang cấu hình tự cài tiến trình nghe tin nền khi đăng nhập QR xong.
- Trang cấu hình và các thông báo lỗi không còn bảo chạy `make`: tắt trang, cổng bận, instance chưa tạo, đăng nhập QR
  đang chạy ở nơi khác, `send_file` qua stdio và phần đầu `config.yaml` của instance mới chỉ lệnh
  `npx github:vinhmdev/zano-relay …`. Khởi động lại tiến trình nền khi nó chưa được cài thì lời báo chỉ đúng việc thẻ
  **Nghe tin mới** đang cho làm: bấm **Bật lại**, đăng nhập bằng mã QR, hoặc trên máy không có launchd thì chạy
  `npx github:vinhmdev/zano-relay daemon`.

### Đổi

- Trang cấu hình nói bằng lời trước. Lệnh, đường dẫn file, mã tài khoản Zalo, tên dịch vụ launchd và khoá cấu hình nằm
  sau nút **Chi tiết** hoặc nút tròn có chữ i, mỗi giá trị có nút **Sao chép** riêng. Ở mục **Kết nối**, mỗi ứng dụng chỉ
  còn một nút **Sao chép lệnh** hoặc **Sao chép nội dung**; kết nối HTTP chuyển vào **Tuỳ chọn nâng cao**, liên kết tải
  ứng dụng chưa cài thành chữ nhỏ. Trên điện thoại (rộng từ 360 px), năm mục của trang nằm gọn một dòng, không còn
  "Tổng quan" và "Đăng nhập" bị ngắt làm hai dòng.
- Các công cụ gửi luôn có với agent (trừ server chỉ đọc). Khi gửi tin đang tắt, mỗi lần gọi bị từ chối kèm lời báo chủ
  tài khoản bật ở đâu, và được ghi vào nhật ký gửi. Agent đang chạy bản cũ cần khởi động lại một lần.
- `get_sync_status` không còn trả `send.enabled`: không công cụ MCP nào đọc hay đổi công tắc gửi tin.
- Viết lại README và tài liệu trong `docs/` theo [chuẩn viết tài liệu](docs/documentation-standard.md). Tài liệu cho
  người dùng tách thành các trang theo từng việc, có [mục lục](docs/README.md).

## [0.1.0] - 2026-12-11

Bản phát hành đầu tiên.

### Thêm

- Trang cấu hình trên máy tại `http://127.0.0.1:8760/`: đăng nhập Zalo bằng QR, đồng bộ, xem trạng thái, lấy cấu hình
  kết nối agent.
- Đồng bộ bạn bè, nhóm, thành viên, hội thoại và lịch sử nhóm.
- Kéo lịch sử từ điện thoại theo số ngày, từ một ngày chọn, hoặc toàn bộ tin điện thoại còn giữ.
- Trên macOS, sau khi đăng nhập, máy tự nghe và lưu tin mới, kể cả khi đóng trang hoặc khởi động lại máy.
- MCP server qua stdio hoặc HTTP, hai chế độ: đầy đủ, và chỉ đọc (`--read-only`).
- Gửi tin qua agent, mặc định tắt, có chạy thử (`dry_run`), danh sách hội thoại được gửi và giới hạn số tin.
- Báo tin mới và mất phiên qua webhook.
- Nhiều tài khoản Zalo trên một máy, mỗi tài khoản một instance.
- Lệnh `stats`, `search`, `export`, `logout`, `delete-data`.

[Chưa phát hành]: https://github.com/vinhmdev/zano-relay/compare/v0.1.0...HEAD
[0.1.0]: https://github.com/vinhmdev/zano-relay/releases/tag/v0.1.0
