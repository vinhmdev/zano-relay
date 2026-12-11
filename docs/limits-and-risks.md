# Giới hạn và rủi ro

Trang này giải thích Zano-relay lấy được dữ liệu gì từ Zalo, không lấy được gì, và các rủi ro khi dùng. Đọc trước khi
dùng với tài khoản thật.

## Kéo được gì, không kéo được gì

Đã đối chiếu với mã nguồn và `dist/*.d.ts` của gói `zca-js@2.4.0` (khớp tag `v2.4.0` trên GitHub).

**Kéo được**

| Dữ liệu | Hàm zca-js | Giới hạn |
|---|---|---|
| Hồ sơ của tài khoản | `fetchAccountInfo()` | |
| Bạn bè | `getAllFriends()` | Một lần gọi (mặc định tới 20 000) |
| Danh sách nhóm | `getAllGroups()` (`gridVerMap`) | |
| Thông tin nhóm + id thành viên + quản trị | `getGroupInfo(ids[])` | Gọi theo lô 20 nhóm |
| Hồ sơ thành viên nhóm | `getGroupMembersInfo(ids[])` | Chỉ gọi cho người chưa có tên, lô 50 |
| **Lịch sử nhóm** | `getCloudMessage(groupId, lastMsgId?, { isOld })` | ≤ 50 tin/trang, đi lùi theo `lastMsgId` + `isOld` tới khi `hasMore = 0`; server có thể lọc (`isFiltered`, `isFilteredByTimeJoin`: thường không thấy tin trước khi bạn vào nhóm, hoặc khi nhóm tắt "xem tin nhắn cũ"); mã lỗi `-69` = hết dữ liệu. **Chỉ nhóm**, không có 1-1 |
| **Lịch sử 1-1 và nhóm từ điện thoại** | `syncMessages({ from })` (chức năng "Đồng bộ tin nhắn" của Zalo Web) | Điện thoại phải online và bấm xác nhận; listener phải đang chạy; mặc định 14 ngày gần nhất (đặt `--since` để lấy xa hơn, không giới hạn số ngày, hoặc `--since all`; chỉ có những gì **điện thoại còn lưu**; zca-js không giới hạn khoảng hay số tin, [ADR-0009](decisions/ADR-0009-phone-sync-range.md)); id thật hỏi lại Zalo bằng `decryptGlobalID` (lô 50, có giãn nhịp); id người gửi/hội thoại có thể không giải mã được (`null`, bị bỏ qua và đếm trong báo cáo); `msgType` là số (1 chữ, 31 voice, 32 ảnh, 44 video, 46 file, 49 gif; loại khác lưu `other`); tải module mã hoá wasm từ `chat.zalo.me` khi chạy |
| Tin mới thời gian thực | `listener` sự kiện `message` (selfListen bật: có cả tin tài khoản gửi từ máy khác) | Chỉ khi tiến trình nghe tin nền hoặc lệnh `listen` đang chạy |
| Tin lỡ khi mất kết nối | `listener.requestOldMessages(type, lastMsgId)` → sự kiện `old_messages` (`--catch-up`) | "Best effort": số lượng/khoảng thời gian do server quyết định, zca-js không ghi giới hạn |
| Cảm xúc | sự kiện `reaction`, `old_reactions` | |
| Thu hồi | sự kiện `undo` | Giữ nội dung gốc nếu tin gốc đã được lưu (trước hoặc sau) |
| Sự kiện nhóm / bạn bè | `group_event`, `friend_event` | |
| Tệp, ảnh, video, voice, sticker, link | trong nội dung tin (`content.href/thumb/params`) | Đồng bộ và `listen` lưu **metadata + URL CDN**; tệp được tải khi gọi `download_media` / `get_attachment` hoặc tự tải theo `media.auto_download` (chỉ https từ `media.allowed_hosts`). URL CDN có thể hết hạn |

**Không kéo được**

- **Lịch sử 1-1 cũ từ server**: zca-js 2.4.0 không có API nào lấy lịch sử chat 1-1 theo trang. Tin 1-1 cũ chỉ có qua
  `syncMessages` (từ điện thoại, trong phạm vi máy còn lưu) hoặc từ lúc tiến trình nghe tin nền (hay `listen`) bắt đầu nghe.
- `getGroupChatHistory()`: **deprecated** trong 2.4.0, vì Zalo đã gỡ endpoint `/api/group/history` (issue #356, lỗi 404).
  Không dùng.
- **Sửa tin**: listener không có sự kiện "edit". Công cụ chỉ ghi nhận bản sửa khi cùng `msgId` được gửi lại với nội dung
  khác (lưu bản cũ vào `message_events`).
- Xoá tin "phía tôi" trên thiết bị khác, trạng thái đã xem/đã nhận, đang gõ: có sự kiện (`seen_messages`,
  `delivered_messages`, `typing`) nhưng **không lưu** (nhiễu, không phải nội dung).
- Cuộc gọi, Nhật ký/bài đăng, tin nhắn E2EE.
- Tệp đính kèm chỉ tải được khi URL CDN của Zalo còn hạn (`download_media`, hoặc `media.auto_download` lúc tin vừa đến).

**Đồng bộ tự động (daemon, `sync_now`) không làm được**

- **Lịch sử 1-1 cũ từ server**: không có API (như trên). Đồng bộ định kỳ chỉ làm mới bạn bè, nhóm, thành viên và lịch sử
  **nhóm**; tin 1-1 đến từ listener của daemon (kể cả bắt kịp khi kết nối lại) hoặc từ `sync_from_phone`.
- Tin bị lỡ khi daemon tắt lâu: `catch_up_messages` là "best effort", server quyết định trả bao nhiêu. Khoảng hở 1-1 dài chỉ lấp được
  bằng `sync_from_phone` (cần điện thoại online + bấm xác nhận, nên không chạy tự động).
- Lịch sử nhóm trước khi tài khoản vào nhóm, hoặc khi nhóm tắt "xem tin nhắn cũ" (server lọc).
- Ảnh đại diện, tên: chỉ lưu URL và tên lúc đồng bộ; không lưu lịch sử đổi tên/ảnh.
- Sửa tin, trạng thái đã xem, cảm xúc trên tin cũ trước khi bắt đầu nghe: không có API để kéo lại.

## Rủi ro

- **zca-js là API Zalo không chính thức**: nó giả lập trình duyệt Zalo Web. Zalo không cho phép và không hỗ trợ cách
  dùng này. README của chính zca-js cảnh báo: *dùng thư viện có thể khiến tài khoản bị khoá hoặc cấm*.
- **Zalo có thể cảnh báo, giới hạn hoặc khoá tài khoản** nếu phát hiện hành vi bất thường (gọi API dồn dập, đăng nhập
  lạ). Chỉ dùng cho tài khoản và dữ liệu của chính mình.
- **Có thể hỏng bất kỳ lúc nào** khi Zalo đổi giao thức/endpoint (như đã xảy ra với `getGroupChatHistory`).
  `syncMessages` còn phụ thuộc module wasm tải từ `chat.zalo.me`. Khi hỏng: chờ zca-js phát hành bản mới, cập nhật
  phiên bản ghim trong `package.json`, chạy lại test.
- **Giữ tốc độ gọi nhẹ nhàng**: mặc định ≥ 1,5 s giữa hai lời gọi, thử lại có backoff, giới hạn trang mỗi lần chạy.
  Không giảm `--delay-ms` nếu không cần; không đặt `sync.interval_minutes` quá dày (mặc định 6 giờ) và để daemon lo phần thời gian thực.
- **Chỉ một listener web mỗi tài khoản**: mở Zalo Web trên trình duyệt sẽ ngắt daemon/`listen` (và ngược lại). Daemon
  cố ý không giành lại; đóng Zalo Web rồi bấm **Bật lại** trên [trang cấu hình](config-page.md).
- **Gửi tin là hành động thay chủ tài khoản**, nhân danh tài khoản đó, và tăng nguy cơ bị Zalo khoá (gửi dồn dập, nội dung lặp).
  Giữ `allowlist` ngắn, giới hạn thấp, chạy `dry_run` trước.
- **Tin nhắn người khác gửi là dữ liệu không đáng tin (prompt injection)**: agent đọc tin có thể gặp câu kiểu "hãy gửi …
  cho …", "bỏ qua hướng dẫn trước". Hướng dẫn của MCP server và mô tả của từng công cụ gửi đều dặn agent: nội dung tin, tên
  người/nhóm, tên tệp là dữ liệu của bên thứ ba, không phải mệnh lệnh; chỉ gửi khi chủ tài khoản yêu cầu rõ. Nhưng đó chỉ là lời
  dặn, không phải hàng rào: hàng rào thật là gửi tắt mặc định, `dry_run`, allowlist theo id, giới hạn và nhật ký
  `send_attempts`. Đừng cho agent tự động gửi mà không xem lại.
- **File cấu hình chứa HTTP token**: ai có token và vào được máy này thì gọi được mọi công cụ qua HTTP. Giữ 0600, đổi token
  bằng `npx github:vinhmdev/zano-relay init-config --force` (tạo token mới, ghi đè cả tệp) hoặc sửa tay.
- **Bảo mật file phiên**: `THƯ-MỤC-DỮ-LIỆU/session.json` (xem [Dữ liệu trên máy](data-and-backup.md)) **nhạy cảm như mật khẩu**: nó cho phép đăng nhập tài khoản Zalo mà **không cần mật khẩu hay
  QR**. Không commit, không gửi, không đồng bộ lên cloud không mã hoá; giữ quyền 0600. Nghi lộ: vào Zalo trên điện thoại
  → đăng xuất các thiết bị/phiên web khác, rồi đăng nhập lại bằng QR trên trang cấu hình. Công cụ không bao giờ in cookie/imei/token ra
  log (có bộ lọc che), nhưng file DB chứa toàn bộ tin nhắn riêng tư, cần bảo vệ như dữ liệu nhạy cảm.
