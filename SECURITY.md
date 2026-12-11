# Chính sách bảo mật

## Phiên bản được hỗ trợ

Chỉ bản mới nhất trên nhánh `main` nhận bản vá bảo mật. Bản cài bằng `npx github:vinhmdev/zano-relay` luôn lấy bản mới
nhất đó.

| Phiên bản | Nhận bản vá |
|---|---|
| 0.1.x (nhánh `main`) | Có |
| Cũ hơn 0.1.0 | Không |

## Báo lỗ hổng

Không mô tả lỗ hổng trong issue công khai.

1. Mở một issue tại [GitHub Issues](https://github.com/vinhmdev/zano-relay/issues) với tiêu đề
   "Cần báo lỗ hổng bảo mật". Không ghi chi tiết lỗ hổng trong issue.
2. Người bảo trì trả lời trong issue đó để hẹn kênh trao đổi riêng.
3. Gửi chi tiết qua kênh riêng: phiên bản hoặc commit, các bước tái hiện, ảnh hưởng.

## Dữ liệu nhạy cảm trên máy

Zano-relay lưu mọi thứ trên máy của chủ tài khoản. Các tệp sau cần giữ kín:

- `session.json` trong thư mục dữ liệu: cho phép đăng nhập tài khoản Zalo mà không cần mật khẩu hay mã QR.
- `zano-relay.db` trong thư mục dữ liệu: toàn bộ tin nhắn đã lưu.
- `config.yaml`: chứa token HTTP MCP và URL webhook.

Zano-relay tạo các tệp này với quyền 0600 và thư mục với quyền 0700. Không commit, không gửi, không đồng bộ các tệp này
lên dịch vụ đám mây khi chưa mã hoá. Vị trí từng tệp: [Dữ liệu trên máy và sao lưu](docs/data-and-backup.md).

Nghi lộ `session.json`: trên điện thoại, mở Zalo và đăng xuất các thiết bị, phiên web khác; rồi đăng nhập lại bằng QR
trên trang cấu hình.

Rủi ro khi dùng API Zalo không chính thức và khi cho agent gửi tin: [Giới hạn và rủi ro](docs/limits-and-risks.md).
