# Báo tin mới qua webhook

Trang này nói cách để Zano-relay gửi một JSON ngắn (POST) tới một hay nhiều địa chỉ khi có tin mới trong một hội thoại,
hoặc khi mất phiên Zalo. Nơi nhận thường là một automation có trigger webhook của Orca hay một luồng n8n. Body không có
nội dung tin; bên nhận đọc tin qua MCP, bằng `get_messages` với `conversation_id` trong body.

Khoá cấu hình, header và body: [Tra cứu webhook](webhook-reference.md). Tin nào được báo, cách gửi lại và cách báo mất
phiên: [Cách webhook gửi thông báo](webhook-delivery.md).

## Thêm nơi nhận

Địa chỉ nhận (URL webhook) là bí mật: ai có địa chỉ là kích được automation. Không dán địa chỉ vào lệnh shell, biến môi
trường hay khung chat.

1. Trong Orca, mở automation có trigger webhook, bấm **Copy URL**. Với n8n, mở node Webhook (phương thức POST) và chép
   Production URL.
2. Mở [trang cấu hình](config-page.md), vào mục **Kết nối**, chọn **Báo tin**, bấm **Thêm nơi nhận**.
3. Chọn loại nơi nhận, đặt tên, dán địa chỉ, chọn báo khi có tin mới, khi mất đăng nhập Zalo hay cả hai. Bấm **Lưu**.
4. Bấm **Gửi thử** trên thẻ vừa thêm, rồi xác nhận. Thẻ ghi kết quả ở dòng **Lần thử gần nhất**.

> [!WARNING]
> Gửi thử tới Orca chạy bot thật một lần. Body của tin thử có `event` là `zalo.test` và `is_test` là `true`.

Mỗi tài khoản có tối đa 20 nơi nhận. Nơi nhận bị lỗi hay chậm không cản nơi khác. Thay đổi có hiệu lực ngay khi
tiến trình nghe tin nền chạy cùng bản với trang.

Tiến trình nghe tin nền còn chạy bản cũ thì thay đổi có thể chưa có tác dụng: nơi nhận đã tắt vẫn có thể được báo tin, nơi
nhận mới có thể chưa được báo. Phần **Báo tin** hiện cảnh báo kèm cách xử lý:

- Có nút **Bật lại**: bấm nút đó, nghe tin nền chạy lại bằng bản của trang.
- Nghe tin nền cài từ mã nguồn bằng `make daemon-install`: bấm **Sao chép lệnh**, rồi chạy lệnh đó trong Terminal.
- Một lệnh `listen` hoặc `daemon` đang chạy trong Terminal: dừng lệnh đó, rồi chạy lại bằng bản mới.

Zano-relay chỉ nhận địa chỉ `https://`, hoặc `http://` tới `127.0.0.1`, `[::1]`, `localhost` để thử trên máy. Lưu xong,
trang, log và mọi lệnh chỉ hiện địa chỉ đã che, dạng `https://HOST/…` kèm bốn ký tự cuối. Địa chỉ nằm trong
`webhook_targets.json` cạnh `config.yaml` (quyền 0600), không có trong cơ sở dữ liệu, và Zano-relay không tạo bản sao
nào của tệp này.

## Sửa, tắt, xoá nơi nhận

Trên mỗi thẻ ở phần **Báo tin**:

- Công tắc bật hoặc tắt nơi nhận. Tắt thì các báo tin đang chờ gửi tới đó bị huỷ.
- **Sửa** đổi tên, loại, việc cần báo. Muốn đổi địa chỉ thì dán địa chỉ mới; để trống là giữ địa chỉ cũ.
- **Xoá** bỏ nơi nhận và huỷ các báo tin đang chờ gửi tới đó.

## Dùng lệnh thay cho trang

Lệnh `add` và `edit --url` hỏi địa chỉ và không hiện chữ vừa dán ra màn hình. Thay `TÊN` bằng tên nơi nhận, `ID` bằng mã mà
lệnh `list` in ở đầu dòng:

```bash
npx github:vinhmdev/zano-relay ping-targets list
npx github:vinhmdev/zano-relay ping-targets add --kind orca --label "TÊN"
npx github:vinhmdev/zano-relay ping-targets edit ID --events tin-moi,mat-phien
npx github:vinhmdev/zano-relay ping-targets edit ID --url
npx github:vinhmdev/zano-relay ping-targets off ID
npx github:vinhmdev/zano-relay ping-targets on ID
npx github:vinhmdev/zano-relay ping-targets test ID
npx github:vinhmdev/zano-relay ping-targets delete ID
```

`--kind` nhận `orca`, `n8n` hoặc `custom`. Gửi thử tới nơi nhận loại `orca` phải thêm `--yes`, vì bot sẽ chạy thật.

## Khi đã đặt `notify.webhook_url` từ bản trước

Không phải làm gì. Trang hiện địa chỉ đó thành nơi nhận **Webhook trong config.yaml**. Lần nghe tin kế tiếp, hoặc lần
sửa đầu tiên trên trang, Zano-relay chuyển nó sang `webhook_targets.json`. Từ đó khoá `notify.webhook_url` không còn được đọc: sửa ở phần
**Báo tin**, không sửa trong `config.yaml`.

## Chỉ báo vài hội thoại

Đặt `notify.conversations` là danh sách `zalo_thread_id` (chỉ chữ số, lấy từ `list_conversations`; không nhận tên), rồi
khởi động lại tiến trình nghe tin nền:

```yaml
notify:
  conversations:
    - "4001000000000000501"
    - "7001000000000000101"
```

```bash
launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon
```

Instance có tên thì thay nhãn bằng `local.zano-relay.TÊN`. Danh sách này áp dụng cho mọi nơi nhận.

Chế độ gửi của từng hội thoại cũng lọc thông báo: hội thoại Chặn hay Ẩn khỏi agent không được báo, và nhóm mặc định
chỉ được báo khi có người tag chủ tài khoản. Xem [Cách webhook gửi thông báo](webhook-delivery.md#tin-nào-được-báo).

## Xem trạng thái và xử lý sự cố

Lệnh dưới in từng nơi nhận với địa chỉ đã che, số thông báo chờ, đã gửi, bị bỏ, bị huỷ, lỗi gần nhất, loạt tin đang
gom và sự cố mất phiên. `--json` có thêm `session_incident.is_session_lost` và `session_incident.advice`. Agent xem cùng
thông tin trong `get_sync_status`, mục `webhook`.

```bash
npx github:vinhmdev/zano-relay webhook status
npx github:vinhmdev/zano-relay webhook status --json
```

Sự cố đang mở hiện kèm việc cần làm:

| Lệnh in | Việc cần làm |
|---|---|
| `MẤT PHIÊN … (login_failed)`, `no_session` hoặc `kicked` | Đăng nhập lại bằng mã QR trên trang cấu hình (`npx github:vinhmdev/zano-relay web`; instance có tên: `npx github:vinhmdev/zano-relay --instance TÊN web`). Trên macOS, nghe tin nền tự bật lại ngay sau đó |
| `duplicate_connection` | Đóng Zalo Web (chat.zalo.me) của tài khoản này ở nơi khác, rồi bấm **Bật lại** ở thẻ **Nghe tin mới** |
| `SỰ CỐ (chưa mất phiên, daemon tự thử lại) … (listener_kicked)` | Đóng phiên Zalo Web khác của tài khoản này. Phiên vẫn dùng được; tiến trình nền tự chạy lại |
| `(login_unavailable)` | Kiểm tra mạng. Tiến trình nền tự thử lại |

Đăng nhập bằng lệnh `login` trong terminal thì nghe tin nền không tự bật lại: mở trang cấu hình rồi bấm **Bật lại**.
Chạy `listen` hay `daemon` ở terminal, hoặc trên máy không phải macOS, thì đăng nhập lại rồi chạy lại lệnh đó.
