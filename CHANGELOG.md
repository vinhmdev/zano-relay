# Nhật ký thay đổi

Mọi thay đổi người dùng thấy được của Zano-relay được ghi ở đây. Định dạng theo
[Keep a Changelog](https://keepachangelog.com/en/1.1.0/), phiên bản theo [Semantic Versioning](https://semver.org/).

## [Chưa phát hành]

## [0.2.1] - 2026-12-15

**Tiến trình nghe tin nền phải chạy bản mới trước khi kéo lại lịch sử từ điện thoại.** Mở trang cấu hình của bản mới bằng
`npx`: trang tự chuyển tiến trình nền sang bản mới trong vài giây, không cần bấm gì. Riêng dữ liệu từ bản 0.1.1 thì phải
bấm **Nâng cấp** ở thẻ **Cần nâng cấp dữ liệu** trước: tới lúc đó trang giữ nguyên tiến trình nền cũ, và nâng cấp xong thì
tiến trình nền mới chạy lại bằng bản mới. Chỉ bấm **Bật lại** ở thẻ **Nghe tin mới** (mục **Tổng quan**) khi thẻ báo bản
cũ hơn hoặc báo tiến trình đã dừng. Nếu cài bằng `make` thì chạy `make daemon-install`: trang không đụng tới tiến trình
cài kiểu đó. Lần kéo chạy trong tiến trình nền, nên tiến trình còn chạy bản cũ vẫn chạy mã cũ. Sau đó bấm **Kéo lịch sử từ điện thoại**. Tin đã lưu không bị trùng.

### Sửa

- Trong nhóm, agent trả lời được tin của người khác ở bất kỳ lúc nào, không còn giới hạn trong 24 giờ qua. Vẫn phải có
  `in_response_to`; các chế độ tag và nháp giữ nguyên.
- Kéo lịch sử từ điện thoại không còn dừng sớm vì vài tin lạ. Ở bản 0.2.0, hai tin không có giờ trong hội thoại đầu có thể
  làm dừng cả lần kéo, và kéo lại vẫn dừng ở đúng chỗ đó. Nay trang lưu hết các tin lưu được rồi mới xét kết quả.
- Lần kéo báo **Lỗi** khi không lưu được từ 5 tin trở lên và số đó chiếm từ 10% số tin nhận được, hoặc khi nhận từ 3 tin mà
  không lưu được tin nào. Trang nói rõ lúc nào kéo lại cũng không thêm được tin. Khi chỉ có chuyện đó (lưu đã chạy hết,
  không có phần lịch sử nào lỗi), trang, lệnh và công cụ MCP nói là đã lưu xong nhưng quá nhiều tin không lưu được, kèm số
  tin và số hội thoại, không còn nói là dừng giữa chừng. Trạng thái `stopped_early` và các trường kết quả của MCP giữ nguyên.
- Tin có giờ lớn hơn 8,64e15 ms (ngoài khoảng một ngày giờ JavaScript chứa được) coi như không có giờ dùng được: bị bỏ qua và
  được đếm, thay vì lưu rồi làm `stats` lỗi và ngày hiện `NaN` trong MCP. Giờ bằng 0 hay nhỏ hơn giữ nguyên. Chỉ áp dụng cho
  tin kéo từ điện thoại; tin nghe trực tiếp không bao giờ bị bỏ.
- Lần kéo do trang chạy (bấm **Tắt trang** hoặc Ctrl+C khi không có nghe tin nền nào giữ tài khoản) nay dừng được giữa lúc
  đang lưu, ngay sau hội thoại đang lưu; phần đã lưu được giữ lại. Lần kéo chạy trong tiến trình nghe tin nền thì lưu
  xong rồi mới dừng.
- Số hội thoại đã lưu chỉ tính hội thoại có tin trong kho. Hội thoại không có tin nào lưu được thì đếm riêng.
- Điện thoại từ chối, hoặc không ai nhận yêu cầu kéo, thì trang chỉ nêu lý do và không còn báo là dừng giữa chừng.
- macOS chưa nhận nghe tin nền thì trang tự thử lại khoảng một phút sau mỗi lần bấm **Bật lại** hoặc **Nâng cấp**. Trang chỉ
  báo đã chạy lại khi tiến trình đó còn đủ file để chạy.
- Đăng xuất không xoá phiên khi chưa biết chắc nghe tin nền đã dừng. Đăng xuất trong lúc đang nâng cấp hay bật lại thì nghe
  tin nền không bị cài lại sau đó.
- Thông báo có đường dẫn dài tự xuống dòng. Trước đây trang bị kéo ngang trên màn hình hẹp.

## [0.2.0] - 2026-12-15

Sau khi cập nhật: nếu trang cấu hình báo **Cần nâng cấp dữ liệu**, bấm **Nâng cấp** để nâng cấp cơ sở dữ liệu (migration `0015`) và khởi động lại tiến trình nghe tin nền; nếu không hiện thẻ đó, bấm **Bật lại** ở thẻ **Nghe tin mới** (hoặc chạy `make daemon-install` nếu cài bằng `make`) để tiến trình nghe tin nền dùng bản mới. Lưu ý thay đổi hành vi: `sync --phone-sync` (cả trực tiếp lẫn qua tiến trình nền) nay thoát mã `1` khi dừng giữa chừng hoặc có phần lịch sử điện thoại bị lỗi (`phone_parts_failed > 0`), và công cụ MCP `sync_from_phone` trả lỗi (`isError: true`, `status: "stopped_early"`) thay vì `done`.

### Thêm

- **Nhật ký gửi** trong mục **Nháp** của trang cấu hình: mọi lần gửi với giờ, hội thoại, việc đã làm, ai gửi, kết quả và
  lý do, mới nhất trước; lọc theo việc, kết quả, người gửi và hội thoại; mở được nháp của lần gửi đó.
- Phần **Báo tin** trong mục **Kết nối**: thêm, sửa, bật, tắt, xoá và gửi thử nhiều nơi nhận báo tin (Orca, n8n, nơi khác)
  ngay trên trang, có hiệu lực ngay khi nghe tin nền chạy cùng bản với trang. Nơi nhận bị lỗi hay chậm không cản nơi khác. Lệnh tương ứng:
  `npx github:vinhmdev/zano-relay ping-targets list|add|edit|on|off|delete|test`. Xem
  [Báo tin mới qua webhook](docs/webhook.md).
- Trang báo khi nghe tin nền còn chạy bản cũ hơn trang, ở phần **Báo tin** và thẻ **Nghe tin mới**, kèm nút **Bật lại** hoặc
  lệnh cần chạy.
- Nút **Kết nối**, **Cập nhật** và **Gỡ kết nối** cho Claude Code, Claude Desktop, Cursor, Antigravity và VS Code trong mục
  **Kết nối**: xem trước thay đổi rồi mới ghi, giữ 5 bản cũ của tệp để khôi phục. Các ứng dụng khác vẫn sao chép và dán.
  Xem [Kết nối](docs/config-page.md#kết-nối).

### Đổi

- `notify.webhook_url` trong `config.yaml` tự chuyển thành một nơi nhận ở lần nghe tin kế tiếp, lưu ở
  `webhook_targets.json` (quyền 0600). Từ đó khoá này không còn được đọc; sửa nơi nhận trên trang hoặc bằng lệnh.
- `webhook status` và công cụ MCP `get_sync_status` liệt kê từng nơi nhận; địa chỉ che thành `https://HOST/…` kèm bốn ký
  tự cuối.
- Mẫu kết nối HTTP cho Antigravity dùng khoá `serverUrl` như tài liệu của Antigravity.
- Mở trang cấu hình không còn tự nâng cấp dữ liệu do bản cũ tạo. Trang hiện thẻ **Cần nâng cấp dữ liệu**; bấm **Nâng cấp**
  thì nghe tin nền dừng, dữ liệu được nâng cấp, rồi nghe tin nền chạy lại bằng bản mới. Xem
  [Nâng cấp dữ liệu](docs/config-page.md#nâng-cấp-dữ-liệu).
- Lúc chờ xác nhận đăng nhập, trang hiện tên tài khoản vừa quét mã QR.
- Mất phiên Zalo được ghi lại và hiện trên trang cả khi chưa đặt nơi nhận báo tin nào.
- Khi kéo lịch sử từ điện thoại dừng giữa chừng hoặc điện thoại lỗi một phần lịch sử (`phone_parts_failed > 0`), các hội thoại đã nhận được giữ nguyên và cả trang cấu hình (trạng thái **Lỗi**), CLI (`sync --phone-sync`, mã thoát `1`) lẫn MCP `sync_from_phone` (`isError: true`, `status: "stopped_early"`) đều báo rõ số hội thoại đã lưu, số phần lỗi và lý do thay vì báo **Xong**; dữ liệu cũ từ `0.1.1` từng ghi nhầm `done` cũng được hiển thị thành **Lỗi** khi đọc mà không sửa hàng cũ.

### Sửa

- Mục **Đồng bộ** tiếp tục theo dõi lần đồng bộ đang chạy sau một lần hỏi trạng thái bị lỗi; trước đây trang đứng yên.
- **Bật lại** và đăng xuất chờ nghe tin nền dừng tới 30 giây, trước đây 10 giây. Nó dừng muộn hơn khi đang bấm **Bật lại**, sau **Nâng cấp**, hoặc khi bấm **Bật lại** nhiều lần thì trang vẫn giữ theo dõi cho file cấu hình mới vừa ghi và tự chạy lại nó khi launchd chấp nhận, thay vì để nghe tin nền tắt hẳn hoặc đọc nhầm file cũ; khi khôi phục thất bại do không còn file chạy hợp lệ thì báo rõ, không nhận đã chạy lại.
- Khoá đăng nhập không còn bị giữ lại khi hai lần đăng nhập bằng mã QR chạm nhau đúng lúc một lần kết thúc.
- Kéo lịch sử từ điện thoại (`--phone-sync` / `sync_from_phone` / trang cấu hình) xử lý an toàn các số nguyên 64-bit vượt `2^53 - 1` (tránh lỗi cột `STRICT INTEGER`), cô lập lỗi giá trị từng tin đơn lẻ trong giao dịch DB (không bọc post-commit hook) kèm ngưỡng ngắt khi từ chối hàng loạt, kiểm tra tín hiệu huỷ ngay giữa các hội thoại khi đang lưu, và chỉ hiện banner lưu dở dang khi phần kéo điện thoại thực sự dừng/lỗi hoặc thiếu lịch sử.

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

[Chưa phát hành]: https://github.com/vinhmdev/zano-relay/compare/v0.2.1...HEAD
[0.2.1]: https://github.com/vinhmdev/zano-relay/compare/v0.2.0...v0.2.1
[0.2.0]: https://github.com/vinhmdev/zano-relay/compare/v0.1.1...v0.2.0
[0.1.1]: https://github.com/vinhmdev/zano-relay/compare/v0.1.0...v0.1.1
[0.1.0]: https://github.com/vinhmdev/zano-relay/releases/tag/v0.1.0
