# Báo tin mới qua webhook

Tiến trình nghe tin nền có thể gửi một JSON ngắn (POST) tới một URL, ví dụ một automation có trigger webhook của Orca, khi:

- có **tin mới** trong một hội thoại (1-1 hoặc nhóm), gom lại theo từng hội thoại;
- **mất phiên** Zalo (phiên hết hạn, bị đăng xuất, Zalo Web mở ở nơi khác), để chủ tài khoản biết cần đăng nhập lại.

Body không có nội dung tin, chỉ có id, số lượng, thời gian và tên hội thoại. Bên nhận đọc tin qua MCP, bằng
`get_messages` với `conversation_id` trong body.

## Bật webhook

URL webhook là bí mật: ai có URL là kích được automation. Chỉ đặt URL trong tệp cấu hình. Không dán URL vào lệnh shell,
biến môi trường hay khung chat; Zano-relay cố ý không có tuỳ chọn dòng lệnh hay biến môi trường cho URL này.

1. Trong Orca, mở automation có trigger webhook, bấm **Copy URL**.
2. Mở `~/.config/zano-relay/config.yaml` bằng trình soạn thảo, ví dụ `open -e ~/.config/zano-relay/config.yaml`.
   Instance có tên: `~/.config/zano-relay/instances/TÊN/config.yaml`.
3. Tìm mục `notify:` và dán URL giữa hai dấu nháy. Tệp cấu hình cũ chưa có mục này thì thêm vào cuối tệp:

   ```yaml
   notify:
     webhook_url: "https://URL-VỪA-COPY"
     include_self: false
     debounce_seconds: 20
     conversations: all
   ```

4. Lưu tệp. Quyền tệp phải giữ là 0600: `ls -l ~/.config/zano-relay/config.yaml` in ra `-rw-------`. Zano-relay từ
   chối đọc tệp cấu hình mà người khác đọc được.
5. Khởi động lại tiến trình nghe tin nền để nhận cấu hình mới:

   ```bash
   launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon
   ```

   Instance có tên thì thay nhãn bằng `local.zano-relay.TÊN`.
6. Kiểm:

   ```bash
   npx github:vinhmdev/zano-relay webhook status
   ```

   Lệnh in `Webhook: BẬT → https://HOST/[REDACTED]`. Log của tiến trình nền có dòng
   `Webhook bật: https://HOST/[REDACTED], gom tin 20s (tối đa 40s), mọi hội thoại.`

Zano-relay chỉ nhận URL `https://`, hoặc `http://` tới `127.0.0.1`, `[::1]`, `localhost` để thử trên máy. Giá trị khác
là lỗi cấu hình, và thông báo lỗi không in URL. Ở mọi nơi hiển thị (log, `webhook status`, `get_sync_status`, thông báo
lỗi), URL bị che thành `https://HOST/[REDACTED]`. Cơ sở dữ liệu không lưu URL.

Tắt webhook: đặt `webhook_url: ""` rồi khởi động lại tiến trình nghe tin nền.

## Các khoá cấu hình

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `notify.webhook_url` | `""` (tắt) | URL nhận POST. Chỉ đặt trong `config.yaml` |
| `notify.include_self` | `false` | Báo cả tin do chính tài khoản gửi từ thiết bị khác (điện thoại, Zalo PC) |
| `notify.debounce_seconds` | `20` (5 đến 600) | Hội thoại yên bấy nhiêu giây thì gửi; chờ tối đa gấp đôi kể từ tin đầu |
| `notify.conversations` | `all` | `all`, hoặc danh sách `zalo_thread_id` (chỉ chữ số, lấy từ `list_conversations`; không nhận tên) |
| `notify.timeout_seconds` | `10` (1 đến 60) | Chờ bên nhận trả lời mỗi lần POST |
| `notify.max_attempts` | `20` (1 đến 100) | Số lần thử tối đa của một thông báo |
| `notify.max_age_hours` | `24` (1 đến 168) | Thông báo chưa gửi được sau bấy nhiêu giờ thì bỏ; tin bắt kịp cũ hơn mức này không được báo |

Chỉ báo vài hội thoại:

```yaml
notify:
  webhook_url: "https://URL-VỪA-COPY"
  conversations:
    - "4001000000000000501"
    - "7001000000000000101"
```

## Body gửi đi

Trong các mục dưới, *daemon* là tiến trình nghe tin nền; `listen` là lệnh nghe tin chạy tay trong terminal.

`POST` với `content-type: application/json`, kèm header `x-zano-relay-event` (tên sự kiện),
`x-zano-relay-delivery` (= `delivery_id`), `X-Zano-Relay-Instance` (tên instance) và `X-Zano-Relay-Account`
(Zalo uid của tài khoản, khi biết). Bên nhận trả **2xx** là xong.

Tin mới (`zalo.messages`), một lần cho một loạt tin của một hội thoại:

```json
{
  "event": "zalo.messages",
  "subject": "zalo:conversation:1",
  "conversation_id": 1,
  "zalo_thread_id": "7001000000000000101",
  "conversation_type": "user",
  "conversation_name": "Nguyễn Văn Đạt",
  "new_message_count": 5,
  "first_message_id": 12,
  "last_message_id": 20,
  "last_sent_at": { "iso": "2026-12-09T17:16:27.070+07:00", "epoch_ms": 1796811387070 },
  "mentions_self": false,
  "sent_at": "2026-12-09T17:16:32.427+07:00",
  "delivery_id": "zalo.messages:1:12-20",
  "instance": "default",
  "account_zalo_uid": "7001000000000000001"
}
```

Mất phiên (`zalo.session_lost`):

```json
{
  "event": "zalo.session_lost",
  "subject": "zalo:session",
  "reason": "kicked",
  "at": { "iso": "2026-12-09T17:16:32.534+07:00", "epoch_ms": 1796811392534 },
  "delivery_id": "zalo.session_lost:1",
  "instance": "default",
  "account_zalo_uid": "7001000000000000001"
}
```

- `conversation_id` là id trong DB (dùng với `get_messages`); `zalo_thread_id` là id của Zalo. `conversation_type`:
  `user` (1-1) hoặc `group`. `first_message_id` / `last_message_id`: id tin trong DB của loạt tin này.
  `mentions_self`: có tin nào @nhắc chủ tài khoản. `sent_at`: lúc tạo thông báo.
- **Gom nhóm trong Orca**: dùng `subject-from=body.conversation_id` (mỗi hội thoại một nhóm). `subject` cũng ổn định
  (`zalo:conversation:<id>`, `zalo:session`) nếu bên nhận gom theo chuỗi.
- `delivery_id` giữ nguyên qua các lần thử lại; bên nhận nên bỏ qua bản trùng (gửi **ít nhất một lần**: POST thành công
  mà mất câu trả lời thì sẽ được gửi lại).
- `conversation_name` (tên người/nhóm) là **dữ liệu cá nhân**: nó sẽ nằm trong nhật ký chạy của automation. Bên nhận
  không cần thì bỏ đi.
- `reason`: `no_session` (chưa có phiên dùng được), `login_failed` (Zalo không nhận phiên đã lưu), `duplicate_connection`
  (mã 3000, Zalo Web mở ở nơi khác), `login_unavailable` (đăng nhập không tới được Zalo quá lâu), `listener_kicked`
  (listener bị phiên Zalo Web khác chiếm: mã 3003 `KICKOUT_BY_WORKER` hoặc kết nối bị đóng ngay sau khi mở; daemon vẫn
  chạy và tự phục hồi). `kicked` (mã 3003, bản cũ) chỉ còn ở các sự cố đã lưu trước đây. Bên nhận nên chấp nhận giá trị
  `reason` mới (danh sách có thể thêm).
- `instance` (tên instance gửi; `default` cho instance mặc định) và `account_zalo_uid` (Zalo uid của tài khoản; `null`
  khi DB không biết, vd. mất phiên trước lần đăng nhập đầu): **thêm vào cuối**, các trường khác giữ nguyên
  ([ADR-0005](decisions/ADR-0005-named-instances-one-account-each.md)). Nhiều instance dùng chung một URL webhook thì
  phân loại theo `instance` (hoặc header `X-Zano-Relay-Instance`).

## Tin nào được báo

- **Gom theo hội thoại**: tin đầu mở một loạt; hội thoại yên `debounce_seconds` giây (mỗi tin mới tính lại từ đầu) thì
  gửi một thông báo cho cả loạt. Hội thoại nói liên tục thì gửi chậm nhất `2 × debounce_seconds` sau tin đầu. Mặc định:
  20 s, tối đa 40 s.
- Chỉ tin **mới lưu lần đầu** do listener nhận trực tiếp, hoặc do listener **bắt kịp** sau khi kết nối lại.
  **Không** báo tin từ đồng bộ định kỳ / `sync` / `sync_now` (lịch sử nhóm), `sync_from_phone`, tin gửi qua MCP, hay
  tin đã có trong DB được cập nhật.
- Không báo tin của chính tài khoản, trừ khi `include_self: true`. Chỉ hội thoại trong `notify.conversations`.
- **Sau khi mất kết nối / daemon tắt**: tin bắt kịp được báo khi đủ cả ba điều:
  1. chưa quá `max_age_hours`;
  2. mới hơn tin mới nhất **đã báo** của hội thoại đó (thông báo trước đã đưa người nhận vào hội thoại, các tin cũ hơn nằm sẵn
     trên màn hình);
  3. trong hội thoại **không có lịch sử** nào gửi lúc đó hoặc sau đó. Lịch sử là tin tự nó không báo được: tin do đồng
     bộ định kỳ / `sync` / `sync_from_phone` lưu, tin gửi qua MCP, tin của chính tài khoản (khi không bật `include_self`). Tin
     nhận trực tiếp không tính là lịch sử, nên tin bị lỡ vẫn được báo dù tin trực tiếp mới hơn đã lưu trước nó.

  Mỗi hội thoại gộp lại thành một thông báo, nên không bao giờ dồn hàng loạt thông báo về lịch sử cũ. Trường hợp không
  báo được (chấp nhận): tin nhóm lỡ trong lúc mất kết nối mà đợt đồng bộ định kỳ kéo về **trước** lần bắt kịp của
  listener.

## Gửi, thử lại, khởi động lại

- Listener chỉ ghi tin vào hàng chờ trong SQLite; một vòng riêng (mỗi giây) gửi lần lượt, nên bên nhận chậm không làm
  chậm việc nhận tin. Hàng chờ nằm trong DB (`webhook_deliveries`), nên tắt/mở daemon không mất thông báo: thông báo chưa
  gửi được đi tiếp ở lần chạy sau. Khi dừng (SIGTERM), lần gửi đang dở bị ngắt ngay (không tính là một lần thử), rồi
  daemon gửi nốt loạt đang gom trong tối đa 5 s, nên launchd không phải chờ lâu hơn thế. Daemon bắt đầu gửi sau lần
  kết nối đầu tiên của listener.
- 2xx: xong. 408, 429, 5xx, hết thời gian chờ, lỗi mạng: thử lại sau 5 s, 10 s, 20 s… tối đa 15 phút (có ngẫu nhiên),
  hoặc theo `Retry-After` của bên nhận (1 giây đến 1 giờ). 4xx khác và chuyển hướng (3xx, không đi theo): bỏ, không thử lại.
  Quá `max_attempts` lần hoặc quá `max_age_hours` giờ: bỏ. Mỗi lần bỏ đều ghi log (mã HTTP hoặc lỗi, đã che URL).
- **Chỉ tiến trình giữ listener gửi** (daemon, hoặc `listen`). Tiến trình MCP stdio của agent không bao giờ gửi webhook.

## Mất phiên

- Daemon khởi động mà Zalo **từ chối** phiên đã lưu (hết hạn, bị đăng xuất) hoặc chưa có phiên, hoặc Zalo đóng listener
  với mã 3000: log ghi rõ cần đăng nhập lại, và một `zalo.session_lost` được xếp hàng.
- **Listener bị phiên khác chiếm** (mã 3003 `KICKOUT_BY_WORKER`, hoặc 3 lần trong 2 phút kết nối bị đóng với mã 1006 ngay sau khi mở):
  sự cố `listener_kicked`, gửi `zalo.session_lost` **một lần**; daemon **không thoát**, listener thử lại thưa dần tới 10
  phút. Việc cần làm: đóng phiên Zalo Web (chat.zalo.me) khác của tài khoản này. Sự cố đóng khi một kết nối giữ được
  `listener.stable_seconds` (60 s), không phải ngay khi kết nối (Zalo có thể đóng lại ngay). Đang mở sự cố này mà Zalo
  từ chối phiên thật (`login_failed`…) thì sự cố mới **thay** nó và được báo, như với `login_unavailable`.
- **Mất mạng lúc đăng nhập không phải mất phiên**: không vào được Zalo (chưa có Wi-Fi sau khi mở máy, DNS, hết thời gian
  chờ, Zalo trả 5xx/408/429, trang đăng nhập Wi-Fi công cộng) thì daemon thoát mã 1 và launchd chạy lại; một lần như
  vậy không mở sự cố, không gửi gì.
- **Nhưng không vào được Zalo kéo dài thì có giới hạn**: daemon đếm số lần liên tiếp (lưu trong DB,
  `login_unavailable_streak`). Dưới launchd, trước khi thoát nó **chờ** 1 phút, rồi 2, 5, 10, sau đó 15 phút mỗi lần, nên
  không đăng nhập Zalo mỗi phút suốt nhiều ngày (log: `Lần thứ N liên tiếp đăng nhập không tới được Zalo … Chờ …`;
  SIGTERM dừng ngay). Quá **30 phút** từ lần lỗi đầu, hoặc **15 lần** liên tiếp, daemon mở sự cố `login_unavailable`
  và gửi `zalo.session_lost` **một lần** như mọi sự cố mất phiên. Sau đó nếu Zalo thật sự từ chối phiên (hoặc mất phiên vì
  3000), sự cố mất phiên thật **thay** sự cố `login_unavailable` đang mở và được báo ngay, để chủ tài khoản biết cần đăng nhập
  lại. Đăng nhập được lại thì đếm lại từ đầu và sự cố đóng khi listener kết nối. Kiểm tra mạng trước; mạng ổn mà vẫn lỗi thì đăng nhập lại bằng QR trên trang cấu hình.
- **Một lần cho mỗi sự cố**: các lần kết nối lại hay launchd khởi động lại sau đó không báo thêm. Sự cố đóng khi listener
  kết nối lại thành công (sau khi đăng nhập lại trên trang cấu hình, việc này tự bật lại nghe tin nền); thông báo của sự cố đó nếu còn chưa gửi
  được thì bị **huỷ** (trạng thái `cancelled`, không tính là lỗi) và **không bao giờ** được gửi sau đó: daemon chỉ bắt
  đầu gửi sau lần kết nối đầu tiên của listener. Sự cố sau đó lại được báo.
- Sau khi mất phiên (phiên bị từ chối lúc khởi động, hoặc mã 3000), daemon (dưới launchd sẽ thoát 0, không được chạy lại) **chỉ gửi `zalo.session_lost`, rồi mới thoát**:
  1. thử nhanh trong 5 s (khoảng 0; 0,5; 1,5; 3,5 s; log ghi `thử lại nhanh sau 0,5s`…);
  2. bên nhận vẫn chưa nhận được thì tiến trình **ở lại** (không đăng nhập Zalo, không gửi gì khác), thử lại theo backoff
     (tới 15 phút một lần) cho tới khi gửi được, hết `notify.max_attempts` lần hoặc `notify.max_age_hours` giờ, rồi thoát.
     Log có dòng `Tiến trình ở lại (không đăng nhập Zalo)`. Đăng nhập lại trên trang cấu hình (hoặc chạy `launchctl kickstart -k …`) thì tiến trình đang chờ dừng ngay (SIGTERM) và bản mới chạy.
- Webhook tắt (`webhook_url: ""`) thì không theo dõi sự cố; chỉ còn dòng log.

## Xem trạng thái

Lệnh dưới in trạng thái bật hay tắt, URL đã che, số thông báo chờ, đã gửi, bị bỏ, bị huỷ, lỗi gần nhất, loạt tin đang gom và sự cố mất phiên:

```bash
npx github:vinhmdev/zano-relay webhook status
npx github:vinhmdev/zano-relay webhook status --json
```

Sự cố đang mở hiện kèm việc cần làm, với lệnh mở trang cấu hình của đúng instance (`npx github:vinhmdev/zano-relay web`;
instance có tên: `npx github:vinhmdev/zano-relay --instance TÊN web`). `MẤT PHIÊN … (login_failed)` (và `no_session`, `kicked`): đăng nhập lại
bằng mã QR trên trang; trên macOS nghe tin nền tự bật lại ngay sau đó, còn `listen`/`daemon` chạy ở terminal (hoặc máy
không phải macOS) thì chạy lại lệnh đó; `duplicate_connection`: đóng Zalo Web đó rồi bấm **Bật lại** ở thẻ Nghe tin mới
(hoặc chạy lại lệnh ở terminal). Đăng nhập bằng lệnh `login` trong terminal thì không tự bật lại: mở trang rồi bấm **Bật lại**. `SỰ CỐ (chưa mất phiên, daemon tự thử lại) … (listener_kicked)`: phiên vẫn
dùng được, chỉ cần đóng phiên Zalo Web khác, daemon tự chạy lại; `(login_unavailable)`: kiểm tra mạng, daemon tự thử lại.
Hai loại sau không cần khởi động lại hay đăng nhập lại, trừ khi kéo dài. `--json` có thêm `session_incident.is_session_lost`
và `session_incident.advice`.

Agent xem cùng thông tin trong `get_sync_status` → `webhook`. Truy vấn SQL mẫu: [database.md](database.md).
