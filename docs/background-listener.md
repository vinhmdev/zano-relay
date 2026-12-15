# Nghe tin nền, đăng xuất và xoá dữ liệu

Trên macOS, sau khi đăng nhập bằng QR trên [trang cấu hình](config-page.md), máy tự nghe và lưu tin Zalo mới, kể cả khi
đã đóng trang. Trang này nói cách xem, bật lại, dừng việc nghe tin, và cách xoá hẳn dữ liệu.

## Cách việc nghe tin nền chạy

- Quét QR thành công trên trang là trang tự cài một tiến trình nền (LaunchAgent của macOS) cho instance đó.
- Đóng trang, tắt trang, khởi động lại máy hay đăng nhập lại macOS đều không dừng nó.
- Tiến trình nền giữ kết nối với Zalo, lưu tin mới ngay khi đến, tự bắt kịp tin bị lỡ khi kết nối lại, và đồng bộ định
  kỳ bạn bè, nhóm, lịch sử nhóm (mặc định 6 giờ một lần).
- Đăng nhập bằng lệnh `login` trong terminal thì không tự cài. Mở trang rồi bấm **Bật lại** ở thẻ **Nghe tin mới**.

Mỗi tài khoản Zalo chỉ có một kết nối nghe tin từ Zalo Web. Mở chat.zalo.me của cùng tài khoản trên trình duyệt sẽ làm
tiến trình nền mất kết nối, xem [Xử lý sự cố](#xử-lý-sự-cố).

## Xem trạng thái và bật lại

Thẻ **Nghe tin mới** ở mục **Tổng quan** đọc trạng thái thật của tiến trình nền và tin cuối đã nhận. Thẻ báo dừng hoặc
chưa cài thì bấm **Bật lại**: trang cài lại và chạy tiến trình nền.

Tiến trình cũ chưa dừng sau 30 giây thì trang chưa cài lại và báo lý do. Để trang mở: nó dừng trong 10 phút sau đó thì trang tự
chạy lại nó như cũ. Sau đó bấm **Bật lại** lần nữa.

macOS chưa nhận tiến trình mới thì trang báo nghe tin nền đang dừng và tự thử lại trong khoảng một phút. Để trang mở.
Bấm **Bật lại** lần nữa thì trang thử thêm một phút.

Mỗi lần chạy lệnh `web`, trang tự chuyển tiến trình nền sang đúng phiên bản Zano-relay của lệnh đó. Dữ liệu do bản cũ tạo
còn chờ nâng cấp thì tiến trình nền giữ nguyên bản cũ tới khi bấm **Nâng cấp** (xem
[Nâng cấp dữ liệu](config-page.md#nâng-cấp-dữ-liệu)).

Nghe tin nền còn chạy bản cũ hơn trang thì thẻ **Nghe tin mới** và phần **Báo tin** báo điều đó, kèm nút **Bật lại** hoặc
lệnh cần chạy. Xem [Thêm nơi nhận](webhook.md#thêm-nơi-nhận).

Không cài được tiến trình nền khi Node.js, tệp cấu hình, thư mục dữ liệu hoặc thư mục tệp đính kèm nằm trong
`~/Desktop`, `~/Documents` hoặc `~/Downloads`: macOS chặn tiến trình nền đọc các thư mục đó. Trang báo lỗi kèm lời nhắc
chuyển đi chỗ khác.

## Đăng xuất

Đăng xuất là cách duy nhất để dừng việc nghe tin nền. Đăng xuất gỡ tiến trình nền rồi xoá phiên Zalo trên máy. Tin nhắn
đã lưu, cấu hình và log vẫn giữ.

Bấm **Đăng xuất** ở mục **Đăng nhập**, hoặc chạy:

```bash
npx github:vinhmdev/zano-relay logout
```

Instance có tên thì thêm `--instance TÊN` trước `logout`:

```bash
npx github:vinhmdev/zano-relay --instance cong-viec logout
```

Sau 30 giây mà tiến trình nền vẫn chưa dừng thì Zano-relay không đăng xuất: phiên vẫn giữ, lệnh báo lỗi và thoát mã 1.
Chờ vài phút rồi đăng xuất lại. Nghe tin nền vẫn có thể tự dừng sau đó: không đăng xuất nữa thì bấm **Bật lại** ở thẻ
**Nghe tin mới** để nó chạy lại.

Zano-relay không đọc được trạng thái tiến trình nền từ macOS thì cũng không đăng xuất và giữ phiên. Làm theo thông báo rồi
đăng xuất lại.

## Xoá hẳn dữ liệu

`delete-data` là lệnh duy nhất xoá tin nhắn đã lưu. Lệnh xoá dữ liệu của một instance và không giữ bản sao nào.

1. Đăng xuất như mục trên.
2. Xem trước những gì sẽ bị xoá:

   ```bash
   npx github:vinhmdev/zano-relay delete-data
   ```

3. Xoá thật:

   ```bash
   npx github:vinhmdev/zano-relay delete-data --yes
   ```

   Instance có tên: `npx github:vinhmdev/zano-relay delete-data --yes --instance cong-viec`.

Lệnh xoá cơ sở dữ liệu tin nhắn, phiên Zalo, ảnh QR, tệp đính kèm đã tải trong thư mục dữ liệu, và tiến trình nền của
instance đó. Lệnh giữ tệp cấu hình, log, tệp đính kèm nằm ngoài thư mục dữ liệu và mọi instance khác.

Lệnh từ chối, không xoá gì, và thoát mã 1 khi tiến trình nền của instance còn chạy, khi một lệnh `sync`, `listen` hay
`daemon` đang chạy trên dữ liệu đó, hoặc khi đang đăng nhập QR. Đăng xuất hoặc chờ lệnh kia xong rồi chạy lại.

Lệnh `web` hay `mcp` đang mở instance đó vẫn giữ cơ sở dữ liệu cũ đã xoá; tắt rồi mở lại chúng.

## Xử lý sự cố

| Dấu hiệu | Việc cần làm |
|---|---|
| Thẻ **Nghe tin mới** báo dừng hoặc chưa cài | Bấm **Bật lại** |
| Trang báo mất phiên, hoặc webhook gửi `zalo.session_lost` với `reason` là `login_failed` hay `no_session` | Đăng nhập lại bằng QR trên trang. Việc nghe tin nền tự bật lại |
| `reason` là `duplicate_connection` | Đóng chat.zalo.me của tài khoản này ở trình duyệt khác, rồi bấm **Bật lại** |
| `reason` là `listener_kicked`, hoặc log có dòng "Listener bị một phiên Zalo khác chiếm" | Đóng chat.zalo.me của tài khoản này ở trình duyệt hoặc máy khác. Tiến trình nền tự thử lại, chậm nhất 10 phút một lần; không cần đăng nhập lại |
| `reason` là `login_unavailable` | Kiểm tra mạng. Tiến trình nền tự thử lại |

Log của tiến trình nền nằm ở `~/Library/Logs/zano-relay/daemon.log` (instance có tên:
`~/Library/Logs/zano-relay/instances/TÊN/daemon.log`). Log đã che cookie, token và URL webhook.

Chi tiết kỹ thuật của tiến trình nền (bản chép chạy nền, khoá, mã thoát, cách gỡ cho người phát triển):
[Phát triển từ mã nguồn](development.md#nghe-tin-nền-chi-tiết-kỹ-thuật).
