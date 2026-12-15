# Giới hạn và rủi ro

Trang này giải thích Zano-relay lấy được dữ liệu gì từ Zalo, không lấy được gì, các rủi ro khi dùng, và cách dữ liệu
của các instance được tách khỏi nhau. Đọc trước khi dùng với tài khoản thật.

## Kéo được gì, không kéo được gì

Đã đối chiếu với mã nguồn và `dist/*.d.ts` của gói `zca-js@2.4.0` (khớp tag `v2.4.0` trên GitHub).

### Kéo được

| Dữ liệu | Hàm zca-js | Giới hạn |
|---|---|---|
| Hồ sơ của tài khoản | `fetchAccountInfo()` | |
| Bạn bè | `getAllFriends()` | Một lần gọi (mặc định tới 20 000) |
| Danh sách nhóm | `getAllGroups()` (`gridVerMap`) | |
| Thông tin nhóm, id thành viên, quản trị | `getGroupInfo(ids[])` | Gọi theo lô 20 nhóm |
| Hồ sơ thành viên nhóm | `getGroupMembersInfo(ids[])` | Chỉ gọi cho người chưa có tên, lô 50 |
| Lịch sử nhóm | `getCloudMessage(groupId, lastMsgId?, { isOld })` | ≤ 50 tin một trang, đi lùi theo `lastMsgId` và `isOld` tới khi `hasMore = 0`. Server có thể lọc (`isFiltered`, `isFilteredByTimeJoin`). Thường không thấy tin trước khi tài khoản vào nhóm, hoặc khi nhóm tắt "xem tin nhắn cũ". Mã lỗi `-69` là hết dữ liệu. Chỉ nhóm, không có 1-1 |
| Lịch sử 1-1 và nhóm từ điện thoại | `syncMessages({ from })` (chức năng "Đồng bộ tin nhắn" của Zalo Web) | Điện thoại phải online và bấm xác nhận, và listener phải đang chạy. Mặc định lấy 14 ngày gần nhất. Đặt `--since` để lấy xa hơn, không giới hạn số ngày, hoặc `--since all` ([ADR-0009](decisions/ADR-0009-phone-sync-range.md)). Chỉ có những gì điện thoại còn lưu; zca-js không giới hạn khoảng hay số tin. Id thật được hỏi lại Zalo bằng `decryptGlobalID` (lô 50, có giãn nhịp). Id người gửi hay hội thoại không giải mã được thì là `null`, bị bỏ qua và được đếm trong báo cáo. `msgType` là số: 1 chữ, 31 voice, 32 ảnh, 44 video, 46 file, 49 gif; loại khác lưu `other`. Khi chạy, zca-js tải module mã hoá wasm từ `chat.zalo.me` |
| Tin mới thời gian thực | `listener` sự kiện `message` (selfListen bật: có cả tin tài khoản gửi từ máy khác) | Chỉ khi tiến trình nghe tin nền hoặc lệnh `listen` đang chạy |
| Tin lỡ khi mất kết nối | `listener.requestOldMessages(type, lastMsgId)` → sự kiện `old_messages` (`--catch-up`) | "Best effort": số lượng/khoảng thời gian do server quyết định, zca-js không ghi giới hạn |
| Cảm xúc | sự kiện `reaction`, `old_reactions` | |
| Thu hồi | sự kiện `undo` | Giữ nội dung gốc nếu tin gốc đã được lưu (trước hoặc sau) |
| Sự kiện nhóm / bạn bè | `group_event`, `friend_event` | |
| Tệp, ảnh, video, voice, sticker, link | trong nội dung tin (`content.href/thumb/params`) | Đồng bộ và `listen` lưu metadata + URL CDN; tệp được tải khi gọi `download_media` / `get_attachment` hoặc tự tải theo `media.auto_download` (chỉ https từ `media.allowed_hosts`). URL CDN có thể hết hạn |

### Không kéo được

- Lịch sử 1-1 cũ từ server: zca-js 2.4.0 không có API nào lấy lịch sử chat 1-1 theo trang. Tin 1-1 cũ chỉ có qua
  `syncMessages` (từ điện thoại, trong phạm vi máy còn lưu) hoặc từ lúc tiến trình nghe tin nền (hay `listen`) bắt đầu nghe.
- `getGroupChatHistory()`: deprecated trong 2.4.0, vì Zalo đã gỡ endpoint `/api/group/history` (issue #356, lỗi 404).
  Không dùng.
- Sửa tin: listener không có sự kiện "edit". Công cụ chỉ ghi nhận bản sửa khi cùng `msgId` được gửi lại với nội dung
  khác (lưu bản cũ vào `message_events`).
- Xoá tin "phía tôi" trên thiết bị khác, trạng thái đã xem/đã nhận, đang gõ: có sự kiện (`seen_messages`,
  `delivered_messages`, `typing`) nhưng không lưu (nhiễu, không phải nội dung).
- Cuộc gọi, Nhật ký/bài đăng, tin nhắn E2EE.
- Tệp đính kèm chỉ tải được khi URL CDN của Zalo còn hạn (`download_media`, hoặc `media.auto_download` lúc tin vừa đến).

### Đồng bộ tự động không làm được

Đồng bộ định kỳ của tiến trình nền và công cụ `sync_now` không làm được những việc sau.

- Lịch sử 1-1 cũ từ server: không có API (như trên). Đồng bộ định kỳ chỉ làm mới bạn bè, nhóm, thành viên và lịch sử
  nhóm; tin 1-1 đến từ listener của daemon (kể cả bắt kịp khi kết nối lại) hoặc từ `sync_from_phone`.
- Tin bị lỡ khi daemon tắt lâu: `catch_up_messages` là "best effort", server quyết định trả bao nhiêu. Khoảng hở 1-1 dài chỉ lấp được
  bằng `sync_from_phone` (cần điện thoại online + bấm xác nhận, nên không chạy tự động).
- Lịch sử nhóm trước khi tài khoản vào nhóm, hoặc khi nhóm tắt "xem tin nhắn cũ" (server lọc).
- Ảnh đại diện, tên: chỉ lưu URL và tên lúc đồng bộ; không lưu lịch sử đổi tên/ảnh.
- Sửa tin, trạng thái đã xem, cảm xúc trên tin cũ trước khi bắt đầu nghe: không có API để kéo lại.

## Rủi ro

- zca-js là API Zalo không chính thức: nó giả lập trình duyệt Zalo Web. Zalo không cho phép và không hỗ trợ cách
  dùng này. README của chính zca-js cảnh báo: *dùng thư viện có thể khiến tài khoản bị khoá hoặc cấm*.
- Zalo có thể cảnh báo, giới hạn hoặc khoá tài khoản nếu phát hiện hành vi bất thường (gọi API dồn dập, đăng nhập
  lạ). Chỉ dùng cho tài khoản và dữ liệu của chính mình.
- Có thể hỏng bất kỳ lúc nào khi Zalo đổi giao thức/endpoint (như đã xảy ra với `getGroupChatHistory`).
  `syncMessages` còn phụ thuộc module wasm tải từ `chat.zalo.me`. Khi hỏng: chờ zca-js phát hành bản mới, cập nhật
  phiên bản ghim trong `package.json`, chạy lại test.
- Giữ tốc độ gọi nhẹ nhàng: mặc định ≥ 1,5 s giữa hai lời gọi, thử lại có backoff, giới hạn trang mỗi lần chạy.
  Không giảm `--delay-ms` nếu không cần; không đặt `sync.interval_minutes` quá dày (mặc định 6 giờ) và để daemon lo phần thời gian thực.
- Chỉ một listener web mỗi tài khoản: mở Zalo Web trên trình duyệt sẽ ngắt daemon/`listen` (và ngược lại). Daemon
  cố ý không giành lại; đóng Zalo Web rồi bấm **Bật lại** trên [trang cấu hình](config-page.md).
- Gửi tin là hành động thay chủ tài khoản, nhân danh tài khoản đó, và tăng nguy cơ bị Zalo khoá (gửi dồn dập, nội dung lặp).
  Chỉ đặt **Cho phép** cho ít hội thoại (mặc định là **Chỉ nháp**), giữ giới hạn thấp, chạy `dry_run` trước.
- Tin nhắn người khác gửi là dữ liệu không đáng tin (prompt injection): agent đọc tin có thể gặp câu kiểu "hãy gửi …
  cho …", "bỏ qua hướng dẫn trước". Hướng dẫn của MCP server và mô tả của từng công cụ gửi đều dặn agent: nội dung tin, tên
  người/nhóm, tên tệp là dữ liệu của bên thứ ba, không phải mệnh lệnh; chỉ gửi khi chủ tài khoản yêu cầu rõ. Nhưng đó chỉ là lời
  dặn, không phải hàng rào: hàng rào thật là gửi tắt mặc định, chế độ Chỉ nháp mặc định, `dry_run`, chế độ từng hội thoại theo id, giới hạn và nhật ký
  `send_attempts`. Đừng cho agent tự động gửi mà không xem lại.
- Công tắc gửi tin chỉ chặn công cụ MCP, không chặn mọi thứ chạy trên máy: không công cụ MCP nào bật được công tắc
  **Cho phép gửi tin qua Zalo**, và lời từ chối dặn agent không tự bật. Nhưng agent có quyền chạy lệnh trong terminal (như
  Claude Code, Codex, Cursor) chạy bằng chính tài khoản máy của chủ tài khoản, nên về kỹ thuật vẫn chạy được
  `config send on`, sửa `config.yaml` hoặc gọi API của trang cấu hình. Khi đang bật gửi tin, duyệt từng lệnh agent chạy,
  và xem nhật ký `send_attempts` khi nghi có gì lạ.
- Duyệt nháp trong "Cloud của tôi" (`cloud_review.enabled`) đã thử một lần với tài khoản thật (spike S1, 2026-12-12):
  tiến trình nghe tin nhận câu trả lời kèm tin được trích dẫn. "Cloud của tôi" không thu hồi hay sửa được tin, nên `ok`
  gửi ngay, không có thời gian chờ để đổi ý. Khi bật, ai cầm được điện thoại hay máy đang đăng nhập Zalo của chủ tài khoản cũng duyệt được nháp, kể cả khi công tắc
  **Cho phép gửi tin qua Zalo** tắt. Agent không viết được vào "Cloud của tôi": mọi công cụ gửi bị từ chối ở hội thoại đó,
  công cụ đọc không thấy hội thoại đó, và tin Zano-relay tự đăng không bao giờ được đọc như câu trả lời.
- Zano-relay nhận ra "Cloud của tôi" từ dòng nối chủ tài khoản gõ. Gõ nhầm dòng đó vào chat với một người chưa từng nhắn
  (hoặc tin của họ chưa đồng bộ về máy) thì người đó nhận dòng nối, và chat đó bị nối nhầm. Zano-relay không gửi gì vào
  hội thoại đã nối cho tới khi chủ tài khoản xác nhận trên thẻ ở mục **Nháp**, nơi ghi tên hội thoại đó; bấm nhầm
  **Đúng, là Cloud của tôi** thì tin nháp sẽ gửi tới người đó. Khi có người khác nhắn trong hội thoại đã nối, Zano-relay
  ngừng gửi vào đó và thẻ báo đỏ.
- Trong tin nháp, mỗi dòng của nháp bắt đầu bằng `│ `; dòng không có dấu đó là chữ của Zano-relay. Nháp rất dài có thể
  bị Zalo thu gọn: đọc hết trước khi trả lời `ok`, hoặc duyệt trên trang. Giờ của máy lệch quá 2 phút so với
  Zalo thì `ok` gõ lúc tiến trình nghe tin nền dừng có thể bị coi là tới trễ, hoặc ngược lại vẫn được gửi dù đã cũ;
  `ok` đọc ngay khi tới thì không bị ảnh hưởng.
- Mục kết nối trong một ứng dụng agent là một lệnh mà ứng dụng đó sẽ chạy. Vì vậy nút **Kết nối** trên
  [trang cấu hình](config-page.md#kết-nối) chỉ ghi đúng lệnh cố định của Zano-relay, vào đúng tệp cố định của từng ứng
  dụng, sau khi chủ tài khoản xem thay đổi và đồng ý. Không công cụ MCP nào gọi được nút này. Mỗi lần ghi có một dòng
  trong `~/.config/zano-relay/agent_connections.log`, không kèm token. Kết nối HTTP ghi token vào tệp của ứng dụng đó;
  bản sao lưu của tệp cũng có thể chứa token.
- File cấu hình chứa HTTP token: ai có token và vào được máy này thì gọi được mọi công cụ qua HTTP. Giữ 0600, đổi token
  bằng `npx github:vinhmdev/zano-relay init-config --force` (tạo token mới, ghi đè cả tệp) hoặc sửa tay.
- Bảo mật file phiên: `THƯ-MỤC-DỮ-LIỆU/session.json` (xem [Dữ liệu trên máy](data-and-backup.md)) nhạy cảm như mật khẩu: nó cho phép đăng nhập tài khoản Zalo mà không cần mật khẩu hay
  QR. Không commit, không gửi, không đồng bộ lên cloud không mã hoá; giữ quyền 0600. Nghi lộ: vào Zalo trên điện thoại
  → đăng xuất các thiết bị/phiên web khác, rồi đăng nhập lại bằng QR trên trang cấu hình. Công cụ không bao giờ in cookie/imei/token ra
  log (có bộ lọc che), nhưng file DB chứa toàn bộ tin nhắn riêng tư, cần bảo vệ như dữ liệu nhạy cảm.

## Tách dữ liệu giữa các instance

Mỗi instance là một tài khoản Zalo ([Nhiều tài khoản Zalo](multiple-accounts.md)). Zano-relay chặn mọi cấu hình có thể
làm hai tài khoản ghi lẫn vào nhau, và khi chặn thì thoát mã 78 kèm đường dẫn tệp cấu hình cần sửa.

- Hai instance không dùng chung thư mục dữ liệu. Thư mục của instance có tên chứa `instance.json` ghi tên instance sở
  hữu nó; instance khác, kể cả instance mặc định, bị từ chối ở đó. Instance có tên cũng không nhận thư mục đã có cơ sở dữ
  liệu hay `session.json` mà không có `instance.json`, ví dụ dữ liệu của instance mặc định.
- Hai tệp cấu hình trỏ cùng `data_dir` bị phát hiện trước khi mở cơ sở dữ liệu. Instance sở hữu thư mục (tên trong
  `instance.json`; thư mục không có tệp đó là của instance mặc định) vẫn chạy và ghi cảnh báo; instance kia bị từ chối.
- Thư mục không lồng nhau. Instance có tên mà thư mục dữ liệu hoặc thư mục tệp đính kèm (`media.dir`,
  `$ZANO_RELAY_MEDIA_DIR`) nằm trong, hoặc chứa, thư mục của instance khác thì bị từ chối. Instance mặc định, và instance
  có thư mục ở đúng chỗ `instance create` tạo, vẫn chạy và ghi cảnh báo.
- Hai instance không dùng chung cổng HTTP. `instance create` chỉ chọn cổng chưa instance nào cấu hình và đang trống.
  Instance có tên bật HTTP trên cổng của instance mặc định, khi instance mặc định cũng bật HTTP, bị từ chối và được báo
  đổi `http.port` trong tệp cấu hình của chính nó. Hai instance có tên cùng bật HTTP trên một cổng thì cả hai ghi cảnh
  báo; instance mở cổng trước chạy, instance sau bị từ chối trước khi đăng nhập Zalo (mã 1, launchd thử lại sau một
  phút). Cổng trong tệp cấu hình có `http.enabled: false` không chặn instance nào.
- Lỗi cấu hình của một instance không bao giờ làm dừng instance mà nó trỏ vào, và không bao giờ làm dừng instance mặc
  định: các instance đó chỉ ghi cảnh báo.
- Quyền giữ listener, giãn cách lời gọi Zalo, hàng chờ webhook và sự cố mất phiên đều nằm trong cơ sở dữ liệu, nên tự
  tách theo instance.
