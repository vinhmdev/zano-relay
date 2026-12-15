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

## Nâng cấp dữ liệu

Bản mới đôi khi cần sắp xếp lại dữ liệu do bản cũ tạo. Khi đó trang chỉ hiện thẻ **Cần nâng cấp dữ liệu** và chưa thay
đổi gì: nghe tin nền vẫn chạy bản cũ. Lệnh khác hoặc ứng dụng agent chạy bản mới trước thì dữ liệu đã được nâng cấp
lúc đó, và trang mở như thường.

1. Chờ các lệnh đồng bộ hay nghe tin đang chạy trong Terminal xong, nếu có.
2. Bấm **Nâng cấp**. Trang dừng nghe tin nền, nâng cấp dữ liệu, rồi chạy lại nghe tin nền bằng bản mới.
3. Trang báo chưa cài lại được nghe tin nền thì mở **Tổng quan** và bấm **Bật lại**.

Tin đã lưu, phiên đăng nhập và cài đặt giữ nguyên. Nâng cấp lỗi giữa chừng thì trang nói lý do và cho nghe tin nền chạy lại
như cũ. Nghe tin nền chưa dừng sau 30 giây thì trang chưa nâng cấp gì và báo lý do: để trang mở vài phút rồi bấm **Nâng cấp**
lại. Lỡ tắt trang lúc đó mà nghe tin nền không chạy thì mở lại trang và bấm **Nâng cấp**.

Nâng cấp xong thì khởi động lại ứng dụng agent đang mở, và đừng mở dữ liệu này bằng bản cũ nữa.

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
  độ trong lúc kéo; tải lại trang hay mở tab khác vẫn thấy lần kéo đang chạy. Nếu lượt kéo dừng giữa chừng, trang báo
  **Lỗi** (không bao giờ báo **Xong**): câu tiếng Việt thường nói trước (`Lượt kéo từ điện thoại dừng giữa chừng. Đã lưu tin
  của X/Y hội thoại; N hội thoại không có tin nào lưu được.`), lý do kỹ thuật nằm dưới **Chi tiết lý do dừng**. Lượt kéo đã lưu
  hết mà chỉ có quá nhiều tin không lưu được (không phần lịch sử nào lỗi) cũng báo **Lỗi**, nhưng câu nói là
  `Lượt kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được. Đã lưu tin của X/Y hội thoại; …`, kèm lời khuyên
  sửa nguyên nhân trước khi kéo lại, không nói dừng giữa chừng; nếu hoàn
  tất nhưng có vài tin bỏ qua thì báo rõ số lượng. Điện thoại không gửi được một phần lịch sử cũng là **Lỗi**. Lượt kéo lỗi mà chưa nhận hay lưu được gì (không ai nhận yêu cầu trong 60 giây, điện thoại từ chối) chỉ hiện lý do, không nói "dừng giữa chừng".
- Danh sách các lần đồng bộ gần đây ghi kết quả từng lần, kể cả lần kéo bị lỗi hay bị huỷ, kèm lý do.

Mỗi lúc chỉ một lượt đồng bộ chạy. Bấm khi đang có lượt khác thì trang báo lượt nào đang chạy; chờ lượt đó xong rồi bấm
lại. Đăng xuất giữa lúc kéo từ điện thoại do trang chạy thì lần kéo dừng; lần kéo trong tiến trình nghe tin nền thì lưu xong rồi mới dừng. Giới hạn của việc kéo từ điện thoại:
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

### Nhật ký gửi

Thẻ **Nhật ký gửi** trong mục **Nháp** liệt kê mọi lần gửi qua Zano-relay, mới nhất trước, kể cả lần bị từ chối và lần
chạy thử. Mỗi dòng có giờ, hội thoại, việc đã làm, ai gửi, kết quả và lý do.

- Chọn **Việc**, **Kết quả** hay **Ai gửi** để lọc. Bấm **Chỉ xem hội thoại này** ở một dòng để xem riêng hội thoại đó.
  Bấm **Bỏ lọc** để xem lại tất cả.
- Bấm **Xem nháp** để mở nháp của lần gửi đó, rồi **Về nhật ký gửi** để quay lại.
- Nội dung đã gửi và đường dẫn ảnh, tệp nằm sau nút **Chi tiết**.
- Bấm **Làm mới nhật ký** để lấy các lần gửi vừa xong, **Xem thêm** để xem các lần cũ hơn.

Dòng ghi **Chưa rõ kết quả** là lần gửi bị ngắt giữa chừng: xem hội thoại trong Zalo trước khi gửi lại.

### Duyệt nháp trong "Cloud của tôi"

Bật công tắc này thì không cần mở trang mới duyệt được nháp: tiến trình nghe tin nền đăng mỗi nháp mới vào "Cloud của
tôi" trên Zalo, chủ tài khoản trả lời ngay trong Zalo trên điện thoại. Công tắc mặc định tắt.

Điều kiện: tiến trình nghe tin nền đang chạy ([Nghe tin nền](background-listener.md)) và `send.dry_run: false`. Khi
`send.dry_run: true`, anh vẫn nối và xác nhận sẵn "Cloud của tôi" được, nhưng chưa có tin nào gửi vào Cloud và thẻ
công tắc báo như vậy.

1. Ở mục **Nháp**, bấm công tắc **Duyệt nháp trong "Cloud của tôi"**, rồi bấm **Bật duyệt trong Cloud** để xác nhận.
2. Lần bật đầu tiên, thẻ hiện **Bước cuối: nối "Cloud của tôi"** với một dòng như `Zano K7M4`. Mở Zalo trên điện thoại,
   vào "Cloud của tôi" và gửi đúng dòng đó (chữ hoa hay thường đều được). Zano-relay nhận ra "Cloud của tôi" từ dòng
   này. Vài giây sau thẻ hỏi **Kiểm lại trước khi dùng**, ghi tên hội thoại có dòng đó (hoặc "chưa rõ tên") và nhắc lại
   dòng anh đã gửi. Mở "Cloud của tôi" trên điện thoại: thấy dòng đó ở đó thì bấm **Đúng, là Cloud của tôi**; không thấy
   (ví dụ gõ nhầm vào chat với một người), bấm **Không phải, bỏ nối**, rồi gõ
   dòng mới vào đúng "Cloud của tôi". Trước khi xác nhận, Zano-relay không gửi tin nào vào hội thoại đó. Sau đó thẻ ghi
   **Đã nối với hội thoại «…»**.
3. Khi tin agent gửi thành nháp, "Cloud của tôi" nhận một tin bắt đầu bằng `Nháp` và mã 3 ký tự, ví dụ:

   ```text
   Nháp K7M · Nhóm "Gia đình" · trả lời Lan (10:42)
   » tối nay mấy giờ về?
   ——
   │ Khoảng 7h anh về nhé.
   ——
   Trả lời tin này: "ok" để gửi · "huỷ" để bỏ. Muốn sửa thì sửa trên trang Nháp.
   ```

   Mỗi dòng của nháp bắt đầu bằng `│ ` (dấu này không được gửi đi); dòng nào không có dấu đó là chữ của Zano-relay.

4. Giữ tin đó, chọn **Trả lời**, rồi viết một trong hai lệnh. Chữ hoa, chữ thường, có dấu hay không đều được.
   - `ok`: gửi nháp đúng như tin đó hiện.
   - `huỷ` (hoặc `huy`, `bỏ`, `bo`): bỏ nháp.

   Câu khác, kể cả câu hỏi như `ok?`, không gửi gì; Zano-relay nhắc lại hai lệnh. Muốn sửa nội dung thì sửa và gửi ở mục **Nháp** trên trang.
5. Kiểm kết quả: Zano-relay trả lời trong "Cloud của tôi" bằng một dòng bắt đầu `Nháp K7M:`, ví dụ
   `Nháp K7M: đã gửi tới "Gia đình".` "Cloud của tôi" không thu hồi được tin, nên `ok` gửi ngay.

Để tránh gửi nhầm, `ok` không gửi trong các trường hợp sau; Zano-relay đăng lại tin nháp và chờ `ok` mới:

- chủ tài khoản trả lời vào một tin cũ của nháp, hoặc đã sửa nháp trên trang mà lần gửi đó chưa đi (tin nháp mới hiện
  câu đã sửa);
- hội thoại có tin mới sau tin nháp (tin đăng lại có dòng `Lưu ý: có N tin mới…`);
- đã có tin gửi đi trong hội thoại đó sau tin nháp, ví dụ một nháp gần giống vừa được gửi, hoặc chủ tài khoản vừa tự trả
  lời (tin đăng lại có dòng `Lưu ý: đã có N tin gửi đi…`).

`ok` tới trễ hơn 2 phút (tiến trình nghe tin nền dừng lúc đó) cũng không gửi; trả lời `ok` lần nữa nếu vẫn muốn gửi.
Dòng chủ tài khoản gõ vào "Cloud của tôi" trước khi bấm **Đúng, là Cloud của tôi** không được đọc là lệnh.
Sau khi tiến trình nghe tin nền kết nối lại, Zano-relay chờ 20 giây để nhận đủ tin bị lỡ rồi mới đọc câu trả lời, nên
`ok` lúc đó có thể chậm vài giây.

Nháp duyệt trong Cloud theo đúng luật của nháp gửi trên trang: gửi được khi công tắc **Cho phép gửi tin qua Zalo** tắt
và ở hội thoại **Chỉ nháp**, không gửi được ở hội thoại **Chặn**, vẫn tính vào `send.per_minute` và `send.per_hour`. Chủ tài khoản tự trả lời trong hội thoại thì nháp của hội thoại đó tự
đóng. Nhiều hơn 5 tin nháp trong 10 phút hoặc 20 nháp trong một giờ thì Zano-relay gộp thành một tin liệt kê mã; tin gom chỉ
để báo, duyệt các nháp đó trên trang. Tin nháp không gửi được vào Cloud thì trên trang hiện **Chưa gửi được vào Cloud**;
Zano-relay thử lại sau 10 phút. Tắt công tắc thì không có tin nào đăng vào Cloud và các câu trả lời đến lúc tắt bị bỏ qua.
Có người khác nhắn trong hội thoại đã nối thì Zano-relay ngừng gửi và đọc ở đó, thẻ báo đỏ; bấm **Bỏ nối** rồi nối lại.
Hội thoại đã nối, kể cả khi nối nhầm vào chat với một người, bị ẩn khỏi agent cho tới khi bấm **Bỏ nối**.
Tên hội thoại đã nối và nút **Bỏ nối** vẫn hiện khi công tắc tắt.
Bỏ nối thì các nháp đang chờ được đăng lại vào hội thoại nối sau; tin nháp đang chờ lượt gửi lúc bấm **Bỏ nối** không
đi vào hội thoại cũ.

## Quyền gửi

Mục **Quyền gửi** liệt kê mọi hội thoại với chế độ của nó: **Cho phép**, **Chỉ nháp** hoặc **Chặn**, với nhóm thêm
**Chỉ khi được tag** hoặc **Khi cần trả lời**, và ô **Ẩn khỏi agent**. Đổi một ô thì trang lưu ngay. Thẻ trên cùng đặt chế
độ mặc định cho hội thoại chưa đặt riêng. **Lịch sử** ghi mọi lần đổi. Cách dùng và ý nghĩa từng chế độ:
[Đặt quyền gửi cho từng hội thoại](send-permissions.md).

## Kết nối

Mục **Kết nối** có hai phần:

- **Ứng dụng agent**: ứng dụng nào trên máy đã có Zano-relay, và cách kết nối từng ứng dụng.
- **Báo tin**: các nơi được gọi khi có tin mới hay mất đăng nhập. Thêm, sửa, bật, tắt, xoá và gửi thử ngay ở đây; địa
  chỉ đã che nằm trong **Chi tiết nơi nhận** của từng thẻ. Cách làm: [Báo tin mới qua webhook](webhook.md).

### Kết nối bằng một nút

Claude Code, Claude Desktop, Cursor, Antigravity và VS Code có nút **Kết nối** ngay trên thẻ.

1. Bấm **Kết nối**. Trang chưa ghi gì, chỉ cho biết sẽ thay đổi những gì. **Xem thay đổi** hiện tệp sẽ sửa và từng dòng
   thêm bớt; mã bí mật và giá trị của các server khác hiện thành dấu `…`.
2. Bấm **Đồng ý, kết nối**. Trang ghi, đọc lại để kiểm tra, rồi báo việc cần làm tiếp trong ứng dụng đó.

Khi mục đã có, thẻ hiện **Gỡ kết nối**, và **Cập nhật** nếu mục đó đã cũ. Trang chỉ sửa mục của Zano-relay. Mục do Orca
quản lý và mục trùng tên của server khác không bao giờ bị sửa. Nếu ứng dụng vừa đổi tệp cấu hình sau lúc xem trước,
trang không ghi và mời xem lại.

Trước mỗi lần sửa tệp, trang giữ bản cũ cạnh tệp đó, tối đa 5 bản. **Xem bản sao lưu** để đưa tệp về một bản cũ: cả tệp
quay lại, nên thay đổi sau bản đó của các server khác cũng mất. Trang không khôi phục khi việc đó có thể đổi mục do Orca quản lý. Tệp đang lỗi cú pháp mà có mục của Orca cũng
vậy: trang báo chỗ để bản sao lưu để chép tay. Riêng Claude Code do lệnh `claude` của chính nó ghi, nên không có bản sao lưu.

### Tự làm bằng cách sao chép

Codex, Gemini CLI, Windsurf, bot Orca và ứng dụng khác chỉ có cách này; các ứng dụng ở trên cũng dùng được.
Bấm **Sao chép lệnh** hay **Sao chép nội dung**, rồi làm đúng dòng in đậm phía trên nút. File đã có nội dung thì chỉ thêm
(hoặc thay) mục của Zano-relay, đừng thay cả file. **Xem lệnh** và **Xem nội dung** cho đọc trước, kèm đường dẫn đầy đủ
của file. Ứng dụng chưa cài nằm trong **Chưa cài trên máy này**, kèm liên kết tải.

Kết nối HTTP nằm trong **Tuỳ chọn nâng cao**. Với kiểu này trang luôn che token, nên bước đầu là lệnh in đoạn cấu hình
đầy đủ ra terminal:

```bash
npx github:vinhmdev/zano-relay agent-app snippet ỨNG-DỤNG --transport http
```

Thay `ỨNG-DỤNG` bằng tên ứng dụng hiện trên trang.

## Bảo mật của trang

Trang chỉ nghe trên `127.0.0.1` và kiểm tiêu đề `Host`, `Origin`, `Sec-Fetch-Site` của mọi lệnh ghi. Trang không dùng
cookie, không mở CORS và có CSP. Token HTTP và URL webhook không bao giờ hiện đầy đủ trên trang.
