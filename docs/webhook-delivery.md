# Cách webhook gửi thông báo

Trang này giải thích tin nào được báo qua webhook, thông báo được gửi và gửi lại thế nào, và khi nào có thông báo mất
phiên. Cách bật: [Báo tin mới qua webhook](webhook.md). Khoá cấu hình và body: [Tra cứu webhook](webhook-reference.md).

Trong trang này, daemon là tiến trình nghe tin nền; `listen` là lệnh nghe tin chạy tay trong terminal.

## Tin nào được báo

Tin được gom theo hội thoại. Tin đầu mở một loạt; hội thoại yên `debounce_seconds` giây thì gửi một thông báo cho cả
loạt, và mỗi tin mới tính lại từ đầu. Hội thoại nói liên tục thì thông báo đi chậm nhất `2 × debounce_seconds` sau tin
đầu. Với mặc định, đó là 20 giây và tối đa 40 giây.

Chỉ tin mới lưu lần đầu do listener nhận trực tiếp, hoặc do listener bắt kịp sau khi kết nối lại, mới được báo. Tin từ
đồng bộ định kỳ, `sync`, `sync_now` (lịch sử nhóm), `sync_from_phone`, tin gửi qua MCP, và tin đã có trong cơ sở dữ liệu
được cập nhật thì không. Tin của chính tài khoản chỉ được báo khi `include_self: true`, và chỉ hội thoại trong
`notify.conversations` được báo.

Chế độ gửi của hội thoại ([Đặt quyền gửi cho từng hội thoại](send-permissions.md)) cũng quyết định có báo hay không:

- Hội thoại **Chặn** và hội thoại **Ẩn khỏi agent** không bao giờ được báo.
- Nhóm đặt **Chỉ khi được tag** (mặc định) chỉ mở một loạt khi có tin tag chủ tài khoản; tag @All không tính. Tin
  không tag đến sau, trong lúc loạt đang mở, vẫn được gom vào loạt đó.
- Nhóm đặt **Khi cần trả lời** và chat 1-1 được báo mọi tin.

Chế độ được đọc lại lúc gửi thông báo: đổi sang Chặn hay Ẩn khỏi agent trong lúc loạt đang gom thì loạt đó bị bỏ.

Sau khi mất kết nối hay daemon tắt, tin bắt kịp được báo khi đủ cả ba điều:

1. Chưa quá `max_age_hours`.
2. Mới hơn tin mới nhất đã báo của hội thoại đó. Thông báo trước đã đưa người nhận vào hội thoại, nên các tin cũ hơn đã
   nằm sẵn trên màn hình.
3. Hội thoại không có lịch sử nào gửi lúc đó hoặc sau đó. Lịch sử là tin tự nó không báo được: tin do đồng bộ định kỳ,
   `sync` hay `sync_from_phone` lưu, tin gửi qua MCP, tin của chính tài khoản khi không bật `include_self`. Tin nhận
   trực tiếp không tính là lịch sử, nên tin bị lỡ vẫn được báo dù tin trực tiếp mới hơn đã lưu trước nó.

Mỗi hội thoại gộp lại thành một thông báo, nên lịch sử cũ không bao giờ đổ về thành hàng loạt thông báo. Có một trường
hợp không báo được: tin nhóm lỡ trong lúc mất kết nối mà đợt đồng bộ định kỳ kéo về trước lần bắt kịp của listener.

## Gửi và gửi lại

Listener chỉ ghi tin vào hàng chờ `webhook_deliveries` trong SQLite, mỗi nơi nhận đang bật một dòng. Một vòng riêng xem
hàng chờ mỗi giây một lần, nên bên nhận chậm không làm chậm việc nhận tin. Các nơi nhận được gửi song song, trong mỗi nơi
thì lần lượt: một nơi bị treo, lỗi hay từ chối không cản nơi khác. Cùng một thông báo tới mọi nơi nhận với cùng `delivery_id`.

Nơi nhận tắt hoặc bị xoá thì các dòng đang chờ của nó bị huỷ. Khi không có nơi nhận nào đang bật cho tin mới, tin không
được gom; bật lại sau đó thì chỉ báo tin đến từ lúc đó.

Vì hàng chờ nằm trong cơ sở dữ liệu, tắt và mở daemon không làm mất thông
báo: thông báo chưa gửi được đi tiếp ở lần chạy sau. Daemon bắt đầu gửi sau lần kết nối đầu tiên của listener.

Khi daemon dừng (SIGTERM), lần gửi đang dở bị ngắt ngay và không tính là một lần thử. Daemon gửi nốt loạt đang gom trong
tối đa 5 giây, nên launchd không phải chờ lâu hơn thế.

Kết quả của mỗi lần gửi:

- 2xx: xong.
- 408, 429, 5xx, hết thời gian chờ, lỗi mạng: thử lại sau 5, 10, 20 giây và tăng dần tới tối đa 15 phút, có thêm phần
  ngẫu nhiên, hoặc theo `Retry-After` của bên nhận (1 giây đến 1 giờ).
- 4xx khác và chuyển hướng 3xx (không đi theo): bỏ, không thử lại.
- Quá `max_attempts` lần hoặc quá `max_age_hours` giờ: bỏ.

Mỗi lần bỏ đều ghi log, kèm mã HTTP hoặc lỗi và URL đã che. Chỉ tiến trình giữ listener (daemon hoặc `listen`) gửi
webhook; tiến trình MCP stdio của agent không bao giờ gửi.

## Thông báo mất phiên

Khi daemon khởi động mà Zalo từ chối phiên đã lưu (hết hạn, bị đăng xuất), khi chưa có phiên, hoặc khi Zalo đóng
listener với mã 3000, log ghi rõ cần đăng nhập lại và một `zalo.session_lost` được xếp hàng.

Listener bị phiên khác chiếm (mã 3003 `KICKOUT_BY_WORKER`, hoặc trong 2 phút có 3 lần kết nối bị đóng với mã 1006 ngay
sau khi mở) mở sự cố `listener_kicked` và gửi `zalo.session_lost` một lần. Daemon không thoát; listener thử lại thưa dần
tới 10 phút một lần. Việc cần làm là đóng phiên Zalo Web (chat.zalo.me) khác của tài khoản này. Sự cố đóng khi một kết
nối giữ được `listener.stable_seconds` (60 giây), không đóng ngay khi kết nối vì Zalo có thể đóng lại ngay. Nếu trong
lúc đó Zalo từ chối phiên thật (`login_failed` hay tương tự), sự cố mới thay sự cố này và được báo.

Mất mạng lúc đăng nhập không phải mất phiên. Không vào được Zalo (chưa có Wi-Fi sau khi mở máy, DNS, hết thời gian chờ,
Zalo trả 5xx, 408, 429, trang đăng nhập Wi-Fi công cộng) thì daemon thoát mã 1 và launchd chạy lại; một lần như vậy
không mở sự cố và không gửi gì.

Không vào được Zalo kéo dài thì có giới hạn. Daemon đếm số lần liên tiếp trong cơ sở dữ liệu (`login_unavailable_streak`).
Dưới launchd, trước khi thoát nó chờ 1 phút, rồi 2, 5, 10, sau đó 15 phút mỗi lần, để không đăng nhập Zalo mỗi phút suốt
nhiều ngày; log có dòng `Lần thứ N liên tiếp đăng nhập không tới được Zalo … Chờ …`, và SIGTERM dừng ngay. Quá 30 phút
từ lần lỗi đầu, hoặc 15 lần liên tiếp, daemon mở sự cố `login_unavailable` và gửi `zalo.session_lost` một lần. Sau đó
nếu Zalo thật sự từ chối phiên, hoặc mất phiên vì mã 3000, sự cố mất phiên thật thay sự cố `login_unavailable` và được
báo ngay. Đăng nhập được lại thì bộ đếm về 0, và sự cố đóng khi listener kết nối.

Mỗi sự cố chỉ báo một lần: các lần kết nối lại hay launchd khởi động lại sau đó không báo thêm. Sự cố đóng khi listener
kết nối lại thành công, ví dụ sau khi đăng nhập lại trên trang cấu hình. Thông báo của sự cố đó nếu chưa gửi được thì bị
huỷ (trạng thái `cancelled`, không tính là lỗi) và không bao giờ được gửi sau đó. Sự cố sau lại được báo.

Sau khi mất phiên (phiên bị từ chối lúc khởi động, hoặc mã 3000), daemon dưới launchd thoát 0 và không được chạy lại.
Trước khi thoát, nó chỉ gửi `zalo.session_lost`:

1. Thử nhanh trong 5 giây, ở các mốc 0; 0,5; 1,5; 3,5 giây (log ghi `thử lại nhanh sau 0,5s`…).
2. Bên nhận vẫn chưa nhận được thì tiến trình ở lại, không đăng nhập Zalo, không gửi gì khác, và thử lại theo nhịp gửi
   lại ở trên (tới 15 phút một lần) cho tới khi gửi được, hết `notify.max_attempts` lần hoặc quá `notify.max_age_hours`
   giờ, rồi thoát. Log có dòng `Tiến trình ở lại (không đăng nhập Zalo)`. Đăng nhập lại trên trang cấu hình, hoặc chạy
   `launchctl kickstart -k`, thì tiến trình đang chờ dừng ngay (SIGTERM) và bản mới chạy.

Không có nơi nhận nào đang bật cho việc mất phiên thì sự cố vẫn được ghi lại và hiện trên trang cấu hình, nhưng không
được báo đi đâu.
