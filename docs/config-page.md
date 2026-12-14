# Trang cấu hình

Trang cấu hình là trang web chạy trên chính máy này, để đăng nhập Zalo, đồng bộ, xem trạng thái và lấy cấu hình kết nối
agent. Một tiến trình phục vụ mọi instance (mỗi instance một tài khoản Zalo, xem [Nhiều tài khoản Zalo](multiple-accounts.md)).

## Mở và tắt trang

```bash
npx github:vinhmdev/zano-relay web
```

Lệnh in địa chỉ `http://127.0.0.1:8760/`, mở trình duyệt và chạy tới khi bấm Ctrl+C hoặc nút **Tắt trang** ở cuối trang.
Trong lúc lệnh chạy, mở thêm tab hay tải lại trang bao nhiêu lần cũng được, và lưu địa chỉ làm bookmark được.

Tắt trang không dừng việc nghe tin nền. Trang chỉ nghe trên `127.0.0.1`, máy khác không mở được.

| Tuỳ chọn | Tác dụng |
|---|---|
| `--port CỔNG` | Dùng cổng khác (1024 đến 65535). Cổng 8760 đang bận thì lệnh báo lỗi và thoát, không tự đổi cổng |
| `--no-open` | Không tự mở trình duyệt, chỉ in địa chỉ |
| `--instance TÊN` (đặt trước `web`) | Mở màn hình của instance `TÊN` trước |

Ví dụ:

```bash
npx github:vinhmdev/zano-relay --instance cong-viec web --port 8790 --no-open
```

## Chi tiết kỹ thuật

Mỗi thẻ nói việc cần biết bằng lời trước. Lệnh, đường dẫn file, mã tài khoản Zalo, tên dịch vụ launchd và khoá trong
`config.yaml` nằm sau nút **Chi tiết** (hoặc **Xem lệnh**, **Xem nội dung**) hay nút tròn có chữ i. Bấm để xem; mỗi giá trị
có nút **Sao chép** riêng. Bấm lần nữa hoặc phím Esc để đóng.

## Tổng quan

Mục **Tổng quan** cho biết trạng thái nghe tin nền, phiên đăng nhập, sự cố đang mở, lần đồng bộ cuối, webhook và số nháp đang chờ.

Thẻ đầu tiên là công tắc **Cho phép gửi tin qua Zalo**. Bấm để bật hoặc tắt việc agent gửi tin; khi bật, trang hỏi lại
một lần và chỉ bật khi bấm **Bật gửi tin**. Công tắc có hiệu lực ngay với mọi agent đang chạy. Thẻ cũng báo khi đang
chạy thử. Đường dẫn file cấu hình và lệnh đổi công tắc nằm sau nút **Chi tiết công tắc**.
Chi tiết: [Bật gửi tin](send-messages.md).

Thẻ **Nghe tin mới** cho biết máy có đang nghe tin và tin cuối nhận lúc nào. Thẻ báo dừng hoặc chưa cài thì bấm
**Bật lại**. Trang không có nút dừng nghe tin; muốn dừng thì đăng xuất. Chi tiết: [Nghe tin nền](background-listener.md).

## Đăng nhập

1. Mở mục **Đăng nhập**. Trang hiện mã QR.
2. Trên điện thoại, mở Zalo, chọn biểu tượng quét QR, quét mã trên trang.
3. Bấm **Đăng nhập** trên điện thoại để xác nhận.

Mã QR hết hạn sau khoảng 100 giây và trang tự thay mã mới, tối đa ba lần. Hết các lần đó mà chưa quét thì trang báo mã
đã hết hạn; bấm **Tạo mã mới** để bắt đầu lại. Phiên mới chỉ thay phiên cũ khi đăng nhập xong.
Đăng nhập xong, trên macOS trang tự cài và chạy việc nghe tin nền của instance đó.

Đăng nhập lại khi đang nghe tin nền vẫn được: xong thì trang khởi động lại việc nghe tin để dùng phiên mới.

**Đăng xuất** dừng việc nghe tin nền và xoá phiên Zalo trên máy. Tin nhắn đã lưu vẫn còn.

## Đồng bộ

- **Đồng bộ ngay** lấy bạn bè, nhóm, thành viên và lịch sử nhóm. Lần sau đi tiếp từ chỗ lần trước dừng.
- **Kéo lịch sử từ điện thoại** lấy cả tin 1-1 mà điện thoại còn giữ. Chọn số ngày gần đây (gõ số bất kỳ, hoặc chọn
  7, 30, 90, 365), chọn từ một ngày, hoặc chọn toàn bộ lịch sử. Bấm xong thì xác nhận trên điện thoại. Trang hiện tiến
  độ trong lúc kéo; tải lại trang hay mở tab khác vẫn thấy lần kéo đang chạy.
- Danh sách các lần đồng bộ gần đây ghi kết quả từng lần, kể cả lần kéo bị lỗi hay bị huỷ, kèm lý do.

Mỗi lúc chỉ một lượt đồng bộ chạy. Bấm khi đang có lượt khác thì trang báo lượt nào đang chạy; chờ lượt đó xong rồi bấm
lại. Đăng xuất giữa lúc kéo từ điện thoại thì lần kéo dừng ngay. Giới hạn của việc kéo từ điện thoại:
[Giới hạn và rủi ro](limits-and-risks.md).

## Nháp

Mục **Nháp** liệt kê các tin agent gửi vào hội thoại **Chỉ nháp** mà Zano-relay giữ lại ([Công cụ MCP](mcp-tools.md#nháp)). Agent không tự gửi được
nháp; chỉ chủ tài khoản gửi hoặc bỏ ở đây. Thẻ **Nháp** ở **Tổng quan** cho biết số nháp đang chờ, bấm **Mở Nháp** để
tới mục này.

1. Ở thẻ **Đang chờ**, nháp xếp theo hội thoại. Mỗi nháp có câu trả lời và giờ hết hạn. Bấm
   **Xem tin nhắn quanh nháp** để đọc các tin trước và sau tin agent trả lời.
2. Chọn một việc:
   - **Gửi**: gửi nguyên văn.
   - **Sửa rồi gửi**: sửa câu trả lời, rồi bấm **Gửi bản đã sửa**.
   - **Bỏ**: ghi lý do nếu muốn (agent đọc được), rồi bấm **Bỏ nháp**.
3. Hội thoại có tin mới sau khi agent viết nháp thì thẻ nháp báo số tin mới. Bấm **Gửi** khi đó, trang hỏi lại: bấm
   **Vẫn gửi** để gửi, **Thôi** để đọc lại trước.
4. Kiểm kết quả ở dòng báo phía trên danh sách. Thẻ **Đã xử lý** ghi cách mỗi nháp kết thúc; nháp đã sửa hiện cả câu
   agent viết lẫn câu đã gửi.

Gửi nháp ở đây không cần `send.enabled: true` và gửi được ở hội thoại **Chỉ nháp**, vì chủ tài khoản đã duyệt; hội thoại
**Chặn** thì không gửi được. Lần
gửi vẫn tính vào `send.per_minute`, `send.per_hour` và theo `send.dry_run`: khi `dry_run: true`, trang báo chạy thử và
nháp vẫn chờ. Lần gửi bị từ chối (vượt giới hạn, mất phiên) cũng để nháp chờ, gửi lại sau được. Lần gửi lỗi thì nháp
đóng ở trạng thái **Gửi lỗi**: xem hội thoại trong Zalo trước khi tự gửi lại, vì tin có thể đã tới.

Trang bị tắt giữa lúc đang gửi thì sau 10 phút nháp hiện **Gửi lỗi**. Nháp đang chờ quá 24 giờ thì hết hạn. Hai tab cùng gửi một nháp thì nháp chỉ được gửi một lần; tab sau báo nháp đã đổi.

## Quyền gửi

Mục **Quyền gửi** liệt kê mọi hội thoại với chế độ của nó: **Cho phép**, **Chỉ nháp** hoặc **Chặn**, với nhóm thêm
**Chỉ khi được tag** hoặc **Khi cần trả lời**, và ô **Ẩn khỏi agent**. Đổi một ô thì trang lưu ngay. Thẻ trên cùng đặt chế
độ mặc định cho hội thoại chưa đặt riêng. **Lịch sử** ghi mọi lần đổi. Cách dùng và ý nghĩa từng chế độ:
[Đặt quyền gửi cho từng hội thoại](send-permissions.md).

## Kết nối

Mục **Kết nối** có hai phần:

- **Ứng dụng agent**: ứng dụng nào trên máy đã có Zano-relay, và với mỗi ứng dụng một bước: chạy một lệnh trong
  Terminal, hoặc dán vào file nào. Bấm **Sao chép lệnh** hay **Sao chép nội dung**, rồi làm đúng dòng in đậm phía trên
  nút. File đã có nội dung thì chỉ thêm (hoặc thay) mục của Zano-relay, đừng thay cả file. Lời nhắc này nằm ngay dưới bước dán.
  **Xem lệnh** và **Xem nội dung** cho đọc trước, kèm đường dẫn đầy đủ của file. Ứng dụng chưa cài nằm trong
  **Chưa cài trên máy này**, kèm liên kết tải. Kết nối HTTP nằm trong **Tuỳ chọn nâng cao**; với kiểu này trang luôn che
  token, nên bước đầu là lệnh in đoạn cấu hình đầy đủ ra terminal:

  ```bash
  npx github:vinhmdev/zano-relay agent-app snippet ỨNG-DỤNG --transport http
  ```

  Thay `ỨNG-DỤNG` bằng tên ứng dụng hiện trên trang.
- **Báo tin (webhook)**: các nơi nhận báo tin đang đặt; địa chỉ đã che nằm trong **Chi tiết nơi nhận** của từng thẻ. Cách
  đặt: [Báo tin mới qua webhook](webhook.md).

Hai phần này hiện chỉ để xem. Muốn đổi thì sửa `config.yaml` hoặc tệp cấu hình của ứng dụng agent.

## Bảo mật của trang

Trang chỉ nghe trên `127.0.0.1` và kiểm tiêu đề `Host`, `Origin`, `Sec-Fetch-Site` của mọi lệnh ghi. Trang không dùng
cookie, không mở CORS và có CSP. Token HTTP và URL webhook không bao giờ hiện đầy đủ trên trang.
