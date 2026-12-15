# Nhật ký thay đổi

Mọi thay đổi người dùng thấy được của Zano-relay được ghi ở đây. Định dạng theo
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), phiên bản theo [Semantic Versioning](https://semver.org/).

## [Chưa phát hành]

### Sửa

- Kéo lịch sử từ điện thoại không còn dừng sau vài hội thoại vì một tin có `ttl` hay số lạ (`cannot store REAL value in INTEGER column messages.ttl`): tin không lưu được bị bỏ qua và đếm (trang, CLI và MCP nêu số tin bỏ qua), các tin và hội thoại còn lại vẫn được lưu; lần kéo dừng giữa chừng báo **Lỗi** kèm số hội thoại đã lưu thay vì **Xong**. Ai đã kéo hỏng ở bản cũ chạy lại **Kéo lịch sử từ điện thoại** (khoảng cũ, hay toàn bộ lịch sử) để bổ sung phần thiếu; tin đã lưu không bị trùng.
- **Khởi động lại tiến trình nền (listener) trước khi kéo lại.** Lượt kéo từ trang cấu hình hay từ MCP chạy trong tiến trình nền đang giữ listener, và tiến trình đó vẫn chạy mã cũ cho tới khi được khởi động lại: bấm khởi động lại tiến trình nền ở trang cấu hình, hoặc `launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon` (cài bằng `make daemon-install` thì chạy lại lệnh đó). Chưa khởi động lại mà kéo thì vẫn gặp lỗi cũ và dòng yêu cầu cũ ghi nhầm **Xong**.
- Lần kéo từ điện thoại chỉ báo **Xong** khi đã đi hết và không thiếu phần nào. Các trường hợp báo **Lỗi**: điện thoại không gửi được một số phần lịch sử (`điện thoại không gửi được N phần lịch sử`, sau khi mọi thứ đã nhận được đều đã lưu), toàn bộ hay một phần lớn số tin bị từ chối (`quá nhiều tin không lưu được`, xét một lần ở cuối trên tổng số, sau khi mọi tin lưu được đã lưu: không lưu được tin nào từ 3 tin trở lên, hoặc cơ sở dữ liệu từ chối từ 5 tin và chiếm từ 10 % số tin đã xét; tin không có thời gian dùng được được đếm nhưng không tính vào 10 %; vài tin lạ, kể cả dồn ở đầu một lượt kéo lớn, vẫn là **Xong**; lời báo không bảo chạy lại cho các tin bị từ chối vì chạy lại gặp đúng lần từ chối đó, và nếu còn phần lịch sử lỗi thì nêu cả hai), lỗi khóa ngoại hay trùng khoá (lỗi của mã hay cơ sở dữ liệu, không phải của một tin), mất quyền giữ listener, hay bị dừng giữa chừng. Mã thoát của `sync --phone-sync` là 1 cho mọi trường hợp lần kéo dừng (daemon báo `error` hoặc `cancelled`), và MCP `sync_from_phone` trả lỗi `status: "stopped_early"`. Số hội thoại `X/Y` chỉ đếm hội thoại thật sự có tin đã lưu; hội thoại đến nhưng không có tin nào lưu được được nêu riêng (`phone_conversations_without_messages`). Hợp đồng `config_ui_api` lên 0.9.3.
- Dừng hay hủy lần kéo giữa lúc đang lưu có tác dụng ngay ở hội thoại kế tiếp (trước đó chỉ có tác dụng sau khi lưu xong), lần kéo ghi **Đã dừng** và giữ phần đã lưu. Nếu cơ sở dữ liệu bị khoá khi kết thúc, lần chạy được thử ghi lại vài lần; nếu vẫn không được thì dòng lần chạy còn `running` cho tới khi lần chạy sau (hoặc 5 phút không có nhịp tim) đóng nó là `error`.

## [0.1.1] - 2026-12-14

Bản này đổi cách agent gửi tin: đọc mục **Đổi** trước khi nâng cấp. Agent đang chạy bản cũ cần khởi động lại một lần.

### Thêm

- Công tắc **Cho phép gửi tin qua Zalo** ở mục **Tổng quan** của trang cấu hình, và lệnh
  `npx github:vinhmdev/zano-relay config send on|off`. Bật hay tắt đều có hiệu lực ngay với mọi agent đang chạy, không
  cần khởi động lại. Xem [Bật gửi tin](docs/send-messages.md).
- Nháp: tin agent gửi bằng `send_message` vào hội thoại **Chỉ nháp** được giữ lại thành nháp chờ chủ tài khoản duyệt.
  Agent nhận kết quả thành công (`status: "drafted"`) và không cần gửi lại; công cụ MCP mới `list_drafts` cho agent xem
  nháp đã được gửi hay bị bỏ. Agent không tạo, sửa, bỏ hay tự gửi được nháp.
- Mục **Nháp** trên trang cấu hình: chủ tài khoản đọc nháp và các tin quanh nháp, rồi gửi nguyên văn, sửa rồi gửi, hoặc
  bỏ nháp. Thẻ **Nháp** ở **Tổng quan** hiện số nháp đang chờ.
- Chế độ gửi cho từng hội thoại: **Cho phép** (gửi thẳng), **Chỉ nháp** (tin chữ thành nháp chờ duyệt; ảnh, tệp, thả
  cảm xúc bị từ chối) và **Chặn** (agent không được báo, không gửi được gì, nhưng vẫn đọc được). Nhóm có thêm
  **Chỉ khi được tag** và **Khi cần trả lời**. Chỉ chủ tài khoản xem và đổi chế độ, trên trang cấu hình hoặc bằng lệnh;
  không công cụ MCP nào đọc hay đổi chế độ. Xem [Đặt quyền gửi cho từng hội thoại](docs/send-permissions.md).
- Mục **Quyền gửi** trên trang cấu hình: đổi chế độ mặc định, tìm hội thoại, đổi chế độ từng hội thoại, ẩn khỏi agent,
  xem lịch sử thay đổi. Lệnh tương ứng: `npx github:vinhmdev/zano-relay policy list|set|hide|unhide|defaults|history`.
- **Ẩn khỏi agent**: hội thoại được đánh dấu không hiện trong bất kỳ công cụ MCP nào (danh sách, tìm kiếm, thống kê,
  tệp đính kèm, nháp) và không được báo qua webhook.
- Thông báo webhook kèm `send_mode` và `group_trigger` của hội thoại.
- `send_message` trong nhóm nhận `in_response_to`: tin agent đang trả lời.
- Nháp chủ tài khoản gửi đi được cả khi công tắc **Cho phép gửi tin qua Zalo** đang tắt và với hội thoại Chỉ nháp,
  nhưng vẫn tính vào giới hạn số tin và theo chế độ chạy thử. Hội thoại Chặn thì không gửi được.
- Duyệt nháp ngay trong "Cloud của tôi" trên Zalo: bật công tắc **Duyệt nháp trong "Cloud của tôi"** ở mục **Nháp**
  (khoá `cloud_review.enabled`, mặc định tắt), rồi gửi dòng nối thẻ hiện (ví dụ `Zano K7M4`) vào "Cloud của tôi" một
  lần. Tiến trình nghe tin nền đăng mỗi nháp mới vào "Cloud của tôi" kèm mã 3 ký tự; trả lời tin đó `ok` để gửi hoặc
  `huỷ` để bỏ, câu khác không gửi gì. Sửa nháp thì sửa trên trang. Nhiều nháp cùng lúc thì gộp thành một tin chỉ để báo.
  Thẻ ghi tên hội thoại đã nối và chờ chủ tài khoản xác nhận đó là "Cloud của tôi" rồi mới đăng tin vào đó; có nút
  **Bỏ nối** khi nối nhầm. Hội thoại đã nối bị ẩn khỏi agent và không được báo qua webhook.
  Xem [Duyệt nháp trong "Cloud của tôi"](docs/config-page.md#duyệt-nháp-trong-cloud-của-tôi).
- Nháp tự đóng khi chủ tài khoản tự trả lời trong hội thoại đó (khi tiến trình nghe tin nền đang chạy).
- Nhật ký gửi ghi ai gửi (agent, chủ tài khoản trên trang, chủ tài khoản trong "Cloud của tôi" hay Zano-relay) và nháp nào.
- `SECURITY.md` và `CHANGELOG.md`.
- Báo lỗ hổng bảo mật riêng tư qua nút **Report a vulnerability** ở tab Security của repo.
- Công cụ MCP `search_messages` lọc được theo người gửi, loại hội thoại (người hay nhóm), khoảng ngày, và xếp tin mới
  nhất trước.
- `list_messages_in_range` lọc được tin của một người gửi.
- `get_contact` kèm các nhóm người đó đang ở và vai trò; `get_group_members` kèm mô tả nhóm. `list_contacts` tìm được
  theo username.
- Hướng dẫn của MCP server bảo agent đọc Zalo qua công cụ, không mở thẳng file SQLite.

### Đổi

- Trang cấu hình nói bằng lời trước. Lệnh, đường dẫn file, mã tài khoản Zalo, tên dịch vụ launchd và khoá cấu hình nằm
  sau nút **Chi tiết** hoặc nút tròn có chữ i, mỗi giá trị có nút **Sao chép** riêng. Ở mục **Kết nối**, mỗi ứng dụng chỉ
  còn một nút **Sao chép lệnh** hoặc **Sao chép nội dung**; kết nối HTTP chuyển vào **Tuỳ chọn nâng cao**, liên kết tải
  ứng dụng chưa cài thành chữ nhỏ.
- Hội thoại chưa đặt chế độ mặc định là **Chỉ nháp**, cả chat 1-1 và nhóm: tin agent gửi ở đó thành nháp, kể cả khi
  công tắc gửi tin đang tắt.
- Trong nhóm, agent chỉ gửi được khi trả lời một tin trong 24 giờ qua (`in_response_to`). Mặc định tin đó phải tag chủ
  tài khoản; tag @All không tính. Ở nhóm **Khi cần trả lời**, câu trả lời tin không tag thành nháp. Webhook chỉ báo nhóm
  khi có tin tag chủ tài khoản.
- `send.allowlist` chỉ được đọc một lần khi nâng cấp: mỗi hội thoại trong danh sách thành **Cho phép** (nhóm đặt
  **Khi cần trả lời**), sau đó không đọc nữa. Lệnh `allowlist` chỉ còn để xem mục cũ khớp hội thoại nào.
- Thẻ **Cho phép gửi tin qua Zalo** ở **Tổng quan** không còn đếm allowlist: nó chỉ tới mục **Quyền gửi**.
- `get_sync_status` không còn liệt kê allowlist.
- Các công cụ gửi luôn có với agent (trừ server chỉ đọc). Khi gửi tin đang tắt, mỗi lần gọi bị từ chối kèm lời báo chủ
  tài khoản bật ở đâu, và được ghi vào nhật ký gửi. Agent đang chạy bản cũ cần khởi động lại một lần.
- `get_sync_status` không còn trả `send.enabled`: không công cụ MCP nào đọc hay đổi công tắc gửi tin.
- Viết lại README và tài liệu trong `docs/` theo [chuẩn viết tài liệu](docs/documentation-standard.md). Tài liệu cho
  người dùng tách thành các trang theo từng việc, có [mục lục](docs/README.md).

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

[Chưa phát hành]: https://github.com/vinhmdev/zano-relay/compare/v0.1.1...HEAD
[0.1.1]: https://github.com/vinhmdev/zano-relay/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/vinhmdev/zano-relay/releases/tag/v0.1.0
