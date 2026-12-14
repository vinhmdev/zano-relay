# Zano-relay: trang cấu hình, nháp và cách báo tin cho agent (bản tóm tắt để anh duyệt)

Ngày 10/12/2026. Đây mới là thiết kế, chưa viết code. Bản chi tiết cho kỹ thuật:
[ADR-0007](../decisions/ADR-0007-local-config-ui-and-send-policy.md) và hợp đồng API
[`contracts/config_ui_api.openapi.yaml`](../../contracts/config_ui_api.openapi.yaml).

## Trang cấu hình chạy thế nào

- Cài Zano-relay (hay chạy bằng npx) **không** mở trang nào. Tiến trình nền 24/7 và MCP cho agent vẫn chạy riêng.
- Muốn cấu hình, anh gõ `make web` (hay `npx github:vinhmdev/zano-relay web`): trình duyệt mở `http://127.0.0.1:8760/`
  trên chính máy anh. Cổng cố định (đổi bằng `make web PORT=...`), nên lưu dấu trang được. Nhấn **Ctrl+C** hoặc nút
  **Tắt trang** trên trang là tắt hẳn; trang hiện "Đã tắt trang cấu hình". Trang không bao giờ chạy bằng launchd và
  không tự bật; chỉ tiến trình nền (`local.zano-relay.daemon`) chạy bằng launchd.
- (Đổi ngày 10/12/2026 theo quyết định của anh: bỏ link dùng một lần và `ui link`; lệnh `ui` đổi tên thành `web`, `ui`
  không còn.) Trang web khác trong trình duyệt không gọi được các nút của trang (kiểm Origin, Host); chương trình chạy
  dưới tài khoản macOS của anh thì gọi được, như nó vốn đọc được `session.json`.
- Một trang quản lý mọi tài khoản Zalo của anh (chọn ở góc trên); dữ liệu từng tài khoản vẫn tách riêng.

## Các màn hình

1. **Tổng quan**: tiến trình nền, đăng nhập, lần đồng bộ gần nhất, webhook, công tắc gửi, số nháp đang chờ.
2. **Đăng nhập**: mã QR hiện ngay trên trang; đăng nhập lại xong có nút khởi động lại tiến trình nền.
3. **Đồng bộ**: "Đồng bộ ngay", các lần đồng bộ, "Kéo lịch sử từ điện thoại" (nhắc anh bấm xác nhận trên điện thoại).
4. **Quyền gửi**: công tắc chính "Cho phép agent gửi qua MCP", chế độ từng người/nhóm, lịch sử đổi quyền.
5. **Nháp**: các nháp đang chờ kèm đoạn chat xung quanh, nút Gửi / Sửa rồi gửi / Bỏ; và các nháp đã xử lý.
6. **Nhật ký gửi**: mọi lần gửi, gửi thử, bị từ chối, lỗi, kèm lý do.
7. **Kết nối MCP**: nối Zano-relay vào các app agent trên máy (xem dưới).
8. **Báo tin**: nơi mỗi tài khoản gửi tin báo (webhook) khi có tin mới (xem dưới).

## Ba chế độ (theo đúng ý anh)

| Chế độ | Có tin mới thì báo agent | Agent được gửi thẳng | Agent soạn nháp |
|---|---|---|---|
| **Cho phép** | có | có (khi công tắc chính bật) | được |
| **Chỉ nháp** | có | không, mọi tin agent gửi đều thành nháp chờ anh | được |
| **Chặn** | không | không | không |

Nhóm có thêm: **Chỉ khi tag anh** (chỉ báo agent khi có người tag anh) hoặc **Khi có người cần anh trả lời** (báo mọi
tin, AI tự xét; tin không tag anh thì agent chỉ được soạn nháp). Luật nằm trong Zano-relay, agent không tự đổi được,
có hiệu lực ngay cho mọi agent. Danh sách cho phép gửi trong file config hiện tại được chuyển một lần sang "Cho phép";
công tắc chính giữ đúng trạng thái đang tắt; nên nâng cấp xong không có gì thay đổi với anh.

## Duyệt nháp: trên Zalo "Cloud của tôi" (tức thì) và trên trang (xem cả loạt)

> Đã đổi ngày 2026-12-12 theo quyết định của anh: chỉ hai lệnh, `ok` để gửi và `huỷ` để bỏ, trả lời vào đúng tin nháp;
> câu khác không gửi gì, sửa nháp trên trang; không chờ 10 giây, không thu hồi. Xem
> [Duyệt nháp trong "Cloud của tôi"](../config-page.md#duyệt-nháp-trong-cloud-của-tôi).

- Agent soạn nháp → tiến trình nền gửi một tin vào **Cloud của tôi**, ví dụ:

  ```
  Nháp K7Q · Nhóm "Gia đình" · trả lời chị Lan (10:42)
  » tối nay mấy giờ về?
  ——
  Khoảng 7h anh về nhé.
  ——
  Trả lời tin này: "ok" để gửi · viết câu khác để gửi câu đó · "bỏ" để hủy
  ```

- Anh **bấm Trả lời vào đúng tin nháp** (hoặc gõ mã, ví dụ `K7Q ok`; nếu chỉ có một nháp đang chờ thì gõ `ok` là đủ):
  - `ok` → gửi nguyên văn; `bỏ` → hủy; **câu khác** → gửi câu của anh thay cho nháp.
  - Zano-relay chờ **10 giây** rồi mới gửi; anh thu hồi tin trả lời trong 10 giây đó là hủy. Gửi xong nó báo lại một dòng
    trong Cloud.
  - Nếu sau nháp đã có tin mới trong cuộc chat, `ok` chưa gửi ngay mà hỏi lại; trả lời `ok!` để vẫn gửi.
- **Anh tự trả lời trong cuộc chat đó** (trên điện thoại) → nháp tự hủy, không làm phiền anh.
- Chuyển cuộc chat sang Chặn → nháp của nó tự hủy. Nháp quá 24 giờ thì hết hạn.
- Quá nhiều nháp một lúc (hơn 5 trong 10 phút, hoặc 20 trong một giờ) thì gộp thành một tin tóm tắt.
- Agent không thể tự duyệt: không có lệnh MCP nào để duyệt, agent không được gửi vào Cloud của tôi, và tin do chính
  Zano-relay đăng bị loại khi đọc câu trả lời.
- **Cần thử trước khi làm** (chưa kiểm chứng): gửi vào Cloud của tôi qua thư viện Zalo, và việc nhận được câu trả lời
  "Trả lời" của anh kèm thông tin tin được trích. Thử trên một tài khoản QA, không đụng tiến trình nền đang chạy nếu anh
  chưa cho phép.

## Báo tin mới cho agent khi người dùng không có Orca

MCP chỉ trả lời khi agent hỏi; nó không tự đánh thức Claude Desktop, Claude Code đang rảnh hay Antigravity được.

| Cách | Hiện trạng | Ghi chú |
|---|---|---|
| 1. Webhook (Orca, n8n…) | có sẵn | Cách của anh, giữ nguyên |
| 2. Zano-relay tự chạy agent | chưa có | Với Claude phải dùng **API key** (trả theo token). Điều khoản của Anthropic không cho dùng tài khoản Pro/Max chạy tự động (`claude -p` 24/7 hay Agent SDK đăng nhập bằng tài khoản). Antigravity có chế độ chạy không giao diện (`agy -p`), nhưng điều khoản cho chạy tự động 24/7 thì **chưa kiểm chứng** |
| 3. Hỏi khi cần | gần như có (thêm lệnh `list_unread`) | Người dùng hỏi "có tin mới không?" |
| 4. Kênh đẩy của Claude Code ("channels") | bản thử nghiệm | Đẩy tin vào một phiên Claude Code đang mở; đóng phiên là mất |

**Đề xuất:** người dùng khác mặc định dùng cách 3, hướng dẫn thêm cách 1; cách 4 để sau khi Claude Code chính thức
hóa; chưa làm cách 2. Anh vẫn dùng webhook qua Orca.

## Kết nối MCP: nối Zano-relay vào app agent

- Trang tự dò các app trên máy: Claude Code, Claude Desktop, Codex, Cursor, Antigravity, Gemini CLI, VS Code, Windsurf,
  Orca. Mỗi app một thẻ: đã có Zano-relay chưa, cho tài khoản Zalo nào, có cần cập nhật không.
- Bấm **Thêm / Cập nhật / Gỡ** → trang hiện **phần thay đổi** của file cấu hình (token bị che) → anh bấm **Áp dụng**.
  Trước khi ghi, file cũ được sao lưu (giữ 5 bản), các mục khác trong file giữ nguyên, ghi xong đọc lại để kiểm. Có nút
  khôi phục bản sao lưu. Mỗi app ghi rõ có cần khởi động lại không (Claude Desktop phải tắt mở lại; Claude Code mở phiên
  mới).
- Mặc định nối kiểu "chạy trực tiếp" (stdio): **không ghi token nào** vào file của app khác. Kiểu HTTP (cần token) chỉ khi
  agent cần gửi tệp hay kéo lịch sử từ điện thoại.
- Với **Orca** và app lạ: trang chỉ đưa đoạn cấu hình để anh tự dán (nút Sao chép). Trên máy anh, Orca đang tự quản lý
  các mục MCP trong Antigravity (tên có đuôi `-orca-…`); Zano-relay không đụng vào các mục đó.
- An toàn: trang chỉ ghi đúng một mẫu cố định (lệnh chạy chính Zano-relay), vào các file cố định trong thư mục nhà của
  anh, sau hai bước xem và xác nhận; agent không có lệnh MCP nào làm được việc này. Mọi lần ghi được ghi nhật ký.

## Báo tin: tin mới đi đâu

- Mỗi tài khoản Zalo có một danh sách nơi nhận: **Orca**, **n8n**, hoặc **URL khác**; mỗi nơi chọn loại tin (tin mới,
  mất đăng nhập, sau này: nháp đang chờ), bật/tắt được.
- **URL của Orca là chìa khóa**: ai có nó là chạy được bot. Anh lấy bằng nút **Copy URL** trên thẻ automation trong Orca
  rồi dán vào; trang không tự lấy được. Lưu xong, trang **không bao giờ hiện lại đầy đủ** (chỉ hiện tên máy chủ và 4 ký
  tự cuối); muốn đổi thì dán URL mới. URL được cất trong một file riêng chỉ anh đọc được, không nằm trong cơ sở dữ liệu.
- Nút **Thử** gửi một tin thử và cho biết kết quả. Lưu ý: thử vào Orca sẽ **chạy bot thật một lần**.
- Hai ô "Kênh Claude Code" và "Tự chạy agent bằng API key" hiện mờ, để dành cho sau.
- URL webhook đang có trong file config (nếu có) được chuyển sang đây một lần.

## Anh cần quyết định

1. **Người/nhóm anh chưa đặt thì mặc định thế nào?** Đề xuất: người "Chỉ nháp"; nhóm "Chỉ nháp" + "Chỉ khi tag anh"
   (để agent không bị đánh thức bởi mọi tin nhóm). Chặt hơn: "Chặn" tới khi anh tự mở.
2. **Chặn có giấu luôn cuộc chat khỏi agent (không đọc, không tìm được) không?** Đề xuất: không; thêm một công tắc
   riêng "Ẩn khỏi agent" cho chat riêng tư.
3. **Khi công tắc gửi qua MCP đang tắt, nháp anh duyệt vẫn được gửi?** Đề xuất: có.
4. **Giới hạn gửi hiện tại là 2 tin/phút, 5 tin/giờ**, nháp anh duyệt cũng tính vào. Giữ hay nâng (ví dụ 5/phút,
   30/giờ)?
5. **Trả lời câu khác thì gửi luôn sau 10 giây** (thu hồi để hủy). Giữ vậy, hay bắt gõ thêm dấu hiệu trước câu tự viết?
6. **Tin "@All" có tính là tag anh không?** Đề xuất: không.
7. **Nháp có kèm ảnh/tệp không?** Đề xuất: bản đầu chỉ chữ.
8. Nhóm "khi có người cần anh trả lời" mà không tag anh thì luôn chỉ thành nháp: anh xác nhận.
9. Cách báo tin cho người dùng ngoài Orca như đề xuất ở trên: anh đồng ý không?
10. **Cho trang ghi thẳng vào file cấu hình của app khác** (có xem trước, sao lưu, anh bấm áp dụng) hay chỉ đưa đoạn để
    anh tự dán? Đề xuất: ghi cho các app đã biết, trừ mục do Orca quản lý.
11. **Nối app kiểu stdio (không token) hay HTTP (có token)?** Đề xuất: stdio.
12. **Cất URL webhook ở đâu?** Đề xuất: file riêng chỉ anh đọc được. Chặt hơn: Keychain của macOS (phiền hơn khi chạy
    nền).
13. Nút Thử vào Orca sẽ chạy bot thật một lần: anh chấp nhận không?
14. **Mỗi tài khoản được nhiều nơi nhận, mỗi nơi chọn loại tin** (đề xuất), hay giữ một URL như hiện nay?

## Giao diện làm bằng gì

Preact (bản nhỏ gọn kiểu React), TypeScript, đóng gói thành vài tệp tĩnh trong gói cài (dưới 60 KB), không thêm thư
viện nào khi chạy. Truy cập từ xa (Tailscale) để sau; thiết kế đã chừa chỗ.
