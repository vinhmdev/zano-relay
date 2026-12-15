# Phát triển từ mã nguồn

Trang này dành cho người chạy Zano-relay từ bản clone, vận hành tiến trình nền bằng `make` và sửa mã. Người dùng cài bằng
`npx` đọc [README](../README.md) và [mục lục tài liệu](README.md). Cách viết tài liệu: [Chuẩn viết tài liệu](documentation-standard.md).

Zano-relay là công cụ dòng lệnh Node.js và TypeScript. Nó kéo dữ liệu Zalo cá nhân của chủ tài khoản (danh bạ, nhóm,
thành viên, hội thoại, lịch sử tin nhắn mà thư viện hỗ trợ, sự kiện mới theo thời gian thực) vào một tệp SQLite có
migration theo phiên bản, khoá ngoại, upsert idempotent và tìm kiếm toàn văn không dấu. Kèm theo là một MCP server cho
AI agent và một daemon chạy nền giữ kết nối thời gian thực, đồng bộ định kỳ và gọi webhook.

Zano-relay kết nối Zalo qua thư viện không chính thức [zca-js](https://github.com/RFS-ADRENO/zca-js), ghim đúng phiên
bản 2.4.0. Đọc [Giới hạn và rủi ro](limits-and-risks.md) trước khi dùng.

## Lấy mã nguồn

```bash
git clone https://github.com/vinhmdev/zano-relay.git
cd zano-relay
make install
```

Các lệnh `make` dưới đây chạy trong thư mục repo. Dữ liệu (DB, phiên đăng nhập, media) nằm ở
`~/.local/share/zano-relay`, dùng chung cho `npx`, `make` và `node dist/cli.js`. Muốn có lệnh cố định thay vì `npx`
(mỗi lần `npx` có thể tải lại): `npm install -g github:vinhmdev/zano-relay` rồi gọi `zano-relay mcp`. Chạy nền bằng
launchd (`make daemon-install`) cần bản clone.

## Dùng thử

Khoảng 15 phút, trên macOS. Muốn xem trước mà **không cần tài khoản Zalo**: `make install && make qa-daemon ARGS=--self-test`
(xem [QA không cần Zalo](#qa-không-cần-zalo)).

1. **Yêu cầu**: Node.js ≥ 22.18 (khuyên 24), GNU Make (macOS có sẵn), điện thoại có Zalo.
2. **Cài và tạo cấu hình** (trong thư mục repo):
   ```bash
   make install
   make init-config     # tạo ~/.config/zano-relay/config.yaml (quyền 0600), gửi tin đang TẮT
   ```
   Dữ liệu (DB, phiên đăng nhập, media) mặc định nằm ở **`~/.local/share/zano-relay`** (quyền 0700), dù chạy lệnh
   từ thư mục nào, nên CLI, daemon, launchd và mọi agent dùng chung một DB. `init-config` ghi sẵn đường dẫn tuyệt đối
   này vào `data_dir`; muốn để chỗ khác thì sửa `data_dir` (hoặc dùng `--data-dir` / `ZANO_RELAY_DATA_DIR`).
   Đã dùng bản cũ với `./data`? Lệnh sẽ nhắc một dòng; chuyển dữ liệu sang chỗ mới hoặc đặt `data_dir` trỏ về thư mục cũ.
3. **Đăng nhập bằng QR**: `make login` → trên điện thoại mở Zalo, quét mã, bấm **Đăng nhập** (chi tiết: [Đăng nhập](#đăng-nhập-login)).
4. **Đồng bộ lần đầu**: `make sync` (bạn bè, nhóm, lịch sử nhóm; nhóm lớn thì chạy vài lần, mỗi lần chạy tiếp chỗ cũ).
5. **Chạy daemon** (giữ kết nối thời gian thực + tự đồng bộ 6 giờ/lần):
   ```bash
   make daemon            # chạy thử ở terminal, Ctrl+C để dừng
   make daemon-install    # chạy nền bằng launchd, tự bật khi đăng nhập máy (gỡ: make daemon-uninstall)
   ```
   Xem [Daemon](#daemon-chạy-nền-giữ-listener).
6. **Thêm MCP vào agent**, vd. Claude Code:
   ```bash
   claude mcp add --scope user zano-relay -- "$(command -v node)" "$PWD/dist/cli.js" mcp
   ```
   Codex, Cursor, Antigravity và HTTP: [MCP cho AI agent](connect-agent.md). Rồi hỏi agent, vd. *"Tóm tắt tin nhóm Gia
   đình hôm nay"*, *"Tìm tin nào nhắc tới hợp đồng tuần trước"*.
7. **(Tuỳ chọn) Bật gửi tin**: [Bật gửi tin](send-messages.md). Nên giữ `dry_run: true` vài ngày để xem agent định gửi gì.
8. **(Tuỳ chọn) Thêm tài khoản Zalo thứ hai**: mỗi tài khoản là một *instance* riêng (dữ liệu, daemon, cổng, webhook
   tách hẳn), xem [Nhiều tài khoản Zalo](multiple-accounts.md). Các bước trên là instance mặc định.

## Yêu cầu

- **Node.js ≥ 22.18** (đã kiểm thử trên **Node 24.15.0**, macOS). Dùng module có sẵn `node:sqlite` nên **không cần
  build native**; Node 22.x có thể in cảnh báo `ExperimentalWarning` cho `node:sqlite`, Node 24 thì không.
- Điện thoại có Zalo để quét QR (và để xác nhận nếu dùng `--phone-sync`).
- Tuỳ chọn: `sqlite3` CLI để truy vấn/backup (macOS có sẵn).

## Cách chạy bằng `make` (khuyên dùng)

Mọi việc đều gõ được bằng `make` (GNU Make 3.81 có sẵn trên macOS là đủ). `make` không kèm tên lệnh = `make help`.

```bash
make help                          # danh sách lệnh + biến
make install                       # npm ci (lần đầu, hoặc khi package-lock.json đổi)
make login                         # quét QR; make login ARGS=--force để đăng nhập lại
make sync                          # bạn bè, nhóm, hội thoại, lịch sử nhóm
make sync-phone SINCE=30d          # thêm tin (cả 1-1) từ điện thoại; mặc định SINCE=30d
make listen                        # nghe thời gian thực, đã kèm --catch-up; Ctrl+C để dừng
make stats                         # thống kê
make search Q='đà nẵng'            # tìm tin nhắn
make export CONV=3 FORMAT=csv OUT="$HOME/Desktop/nhóm gia đình.csv"
make export CONV=3 FROM=2026-12-01 TO=2027-01-01 > thang12.md   # FORMAT mặc định md, không OUT thì in ra stdout
make db-status                     # migration đã/chưa áp dụng
make db-migrate
make init-config                   # tạo file cấu hình mẫu
make daemon                        # tiến trình nền: listener + đồng bộ định kỳ (+ MCP HTTP nếu bật)
make daemon-install                # cài daemon vào launchd; make daemon-uninstall để gỡ
make webhook-status                # webhook: hàng chờ, lỗi gần nhất, sự cố mất phiên (URL được che)
make mcp                           # MCP stdio (để thử tay; agent nên gọi thẳng node .../dist/cli.js mcp)
make qa-daemon ARGS=--self-test    # QA: daemon với client Zalo giả, không cần tài khoản
make qa-daemon ARGS='--self-test --webhook'   # QA: thêm bộ nhận webhook cục bộ (tin mới, mất phiên)
make instances                     # mọi instance (tài khoản): config, dữ liệu, cổng, launchd, trạng thái đăng nhập
make instance-create NAME=cong-viec   # tạo instance mới (không đăng nhập); rồi make login NAME=cong-viec …
make status NAME=cong-viec         # trạng thái một instance (bỏ NAME = instance mặc định)
make web                           # trang cấu hình trên trình duyệt, http://127.0.0.1:8760/; Ctrl+C hoặc nút Tắt trang để tắt
```

| Biến | Dùng cho | Ý nghĩa |
|---|---|---|
| `Q` | `search` | Từ khoá, **bắt buộc**. Cả chuỗi tới CLI thành một đối số nguyên văn: dấu cách, dấu tiếng Việt, `"`, `'`, `$(...)` không bị shell hay make chạy |
| `CONV` | `export` | **Bắt buộc**: id nội bộ (cột `#` trong `make stats`) hoặc `zalo_thread_id` |
| `FORMAT` | `export` | `md` (mặc định), `json`, `csv` |
| `OUT` | `export` | File đích (quyền 0600); bỏ trống thì in ra stdout. Dùng `$HOME` thay cho `~` |
| `FROM`, `TO` | `export` | Khoảng thời gian (`FROM` bao gồm, `TO` không bao gồm), xem [Định dạng mốc thời gian](search-and-export.md#định-dạng-mốc-thời-gian) |
| `SINCE` | `sync-phone` | Mốc bắt đầu, mặc định `30d` |
| `DATA_DIR` | mọi lệnh của app | Truyền thành `--data-dir`. Bỏ trống thì CLI dùng `ZANO_RELAY_DATA_DIR`, rồi `data_dir` trong config, rồi `~/.local/share/zano-relay`. Các biến trong bảng chỉ nhận khi gõ trên dòng lệnh `make`; biến môi trường cùng tên (vd. `export DATA_DIR=...`) bị bỏ qua |
| `NAME` | mọi lệnh của app, `daemon-*`, `qa-daemon`, `instance-create`, `status` | Instance (một tài khoản Zalo), xem Nhiều tài khoản Zalo. Bỏ trống thì lấy `$ZANO_RELAY_INSTANCE`; cả hai trống hoặc `default` = instance mặc định (đúng như trước). Đặt cả `NAME` lẫn `$ZANO_RELAY_INSTANCE` mà khác nhau thì make dừng. Chỉ chữ thường a-z, số, `-` (1–31 ký tự); sai thì make dừng ngay |
| `PORT` | `instance-create`, `web` | `instance-create`: cổng HTTP MCP của instance mới (1024–65535), bỏ trống = cổng trống đầu tiên từ 8766. `web`: cổng của trang cấu hình, bỏ trống = 8760 |
| `ARGS` | mọi lệnh của app | Tuỳ chọn thêm, nối nguyên vào cuối lệnh (không bọc nháy, nên tách được nhiều tuỳ chọn). `ARGS` bị make và shell diễn giải (`$`, dấu nháy, `;`…), nên chỉ đặt tuỳ chọn vào đây; từ khoá, đường dẫn, id thì dùng `Q`, `OUT`, `DATA_DIR`, `CONV` |

```bash
make stats DATA_DIR="$HOME/Zalo data" ARGS='--top 5'
make sync ARGS='--max-pages 50 --group 4001000000000000501'
make search Q='hẹn "thứ 7"' ARGS='--limit 50 --exclude-undone'
make stats ARGS=-v                 # log chi tiết
make -n sync-phone SINCE=60d       # chỉ in lệnh sẽ chạy, không chạy
```

- Các lệnh của app tự build `dist/` khi chưa có hoặc khi `src/`, `migrations/`, `package.json`, `package-lock.json`,
  `tsconfig*.json` đổi; không đổi thì không build lại. Log build đi ra stderr, stdout chỉ có kết quả của CLI.
- Lệnh lỗi thì `make` báo `make: *** [<lệnh>] Error N` (N là mã thoát của CLI, xem từng phần dưới) và tự thoát mã 2.
  Supervisor cần phân biệt mã thoát (launchd, pm2) thì gọi thẳng `node dist/cli.js` như mẫu launchd ở phần
  Daemon.
- Phát triển: `make check` (typecheck + lint + boundaries + structure + unused + build + test), `make test`, `make lint`, `make typecheck`, `make build`,
  `make dry-run`, `make clean` (chỉ xoá `dist/`, không đụng dữ liệu hay `node_modules/`). `make unused` chạy knip hai lần:
  bình thường, rồi `--production` (bắt cả export chỉ test dùng).

## Cài đặt (không dùng make)

```bash
npm ci
npm run build          # biên dịch ra dist/
node dist/cli.js --help
# tuỳ chọn: cài lệnh toàn cục `zano-relay`
npm link
```

Thư mục dữ liệu: `--data-dir <thư mục>` > biến môi trường `ZANO_RELAY_DATA_DIR` > `data_dir` trong config.yaml >
mặc định **`~/.local/share/zano-relay`** (tạo với quyền 0700; giống nhau dù chạy từ thư mục nào). Không tự chuyển dữ
liệu từ `./data` của bản cũ; nếu thư mục đang đứng có `./data` thì lệnh in một dòng nhắc. Thêm `-v` để xem log chi tiết (cookie/token luôn bị che). Các phần dưới ghi lệnh
`make` trước, lệnh `node dist/cli.js` tương đương ngay sau.

## Đăng nhập: `login`

```bash
make login                     # = node dist/cli.js login
make login ARGS=--force        # = node dist/cli.js login --force
```

1. Mã QR được in ngay trong terminal và lưu thành `qr.png` trong thư mục dữ liệu (quyền 0600).
2. Trên điện thoại: mở Zalo → biểu tượng **quét QR** → quét mã → bấm **Đăng nhập** để xác nhận.
3. Phiên (cookie, imei, userAgent) được lưu vào `session.json` trong thư mục dữ liệu với quyền **0600**, thư mục quyền **0700**.
   Phiên chỉ được ghi khi đăng nhập đã xong (file tạm cùng thư mục rồi đổi tên); đăng nhập hỏng giữa chừng thì
   `session.json` cũ giữ nguyên. Không giữ bản sao phiên cũ nào (chủ dự án quyết 2026-12-11).

Mỗi instance chỉ một lần đăng nhập QR tại một thời điểm (file `login.lock` trong thư mục dữ liệu), dù chạy từ terminal
hay từ [trang cấu hình](config-page.md).

Mã QR hết hạn sau khoảng 100 giây, công cụ tự tạo mã mới. Các lệnh sau dùng lại phiên đã lưu; nếu phiên hết hạn
(bị đăng xuất, đổi mật khẩu…) hoặc file `session.json` hỏng/thiếu trường, lệnh sẽ báo rõ và thoát mã 2; chạy
`login --force` (hoặc `make login ARGS=--force`) để đăng nhập lại. `make dry-run`, `make qa-daemon` và test chạy với
client Zalo giả: phiên giả được đánh dấu `"fake": true`, và lệnh thật **từ chối** file phiên giả (thoát mã 2) trước khi
nạp zca-js, nên cookie giả không bao giờ tới máy chủ đăng nhập Zalo.
`--no-terminal-qr` chỉ lưu PNG (khi terminal không hiển thị được ký tự khối): `make login ARGS=--no-terminal-qr`.

## Đồng bộ: `sync`

```bash
make sync                      # tài khoản, bạn bè, nhóm, thành viên, hội thoại, lịch sử nhóm
make sync-phone SINCE=30d      # thêm: đồng bộ tin nhắn (cả 1-1) từ điện thoại
make sync-phone SINCE=all      # toàn bộ lịch sử điện thoại còn giữ (có thể mất nhiều phút)
make sync ARGS='--max-pages 50'

# tương đương
node dist/cli.js sync
node dist/cli.js sync --phone-sync --since 30d
node dist/cli.js sync --phone-sync --since all
node dist/cli.js sync --max-pages 50
```

`make sync-phone` mặc định `SINCE=30d`; gọi thẳng CLI mà không có `--since` thì mặc định là `14d` (bảng dưới).
Không có giới hạn số ngày ([ADR-0009](decisions/ADR-0009-phone-sync-range.md)), xem
[Khoảng kéo từ điện thoại](#khoảng-kéo-từ-điện-thoại---since).

Thứ tự: hồ sơ của bạn → bạn bè → danh sách nhóm → thông tin + thành viên từng nhóm → hội thoại → lịch sử nhóm
(`getCloudMessage`, từng trang 50 tin) → (tuỳ chọn) đồng bộ từ điện thoại.

| Tuỳ chọn | Mặc định | Ý nghĩa |
|---|---|---|
| `--delay-ms <ms>` | `pacing.min_delay_ms` / env `ZANO_RELAY_DELAY_MS`, `1500` (tối thiểu 1500) | Khoảng nghỉ tối thiểu giữa hai lời gọi API. Dùng chung bảng `pacing_slots` với daemon và mọi MCP, nên `sync` chạy cùng lúc với chúng vẫn giữ ≥ 1,5 s mỗi tài khoản |
| `--retries <n>` | `3` | Thử lại mỗi lời gọi lỗi, backoff mũ + jitter (bắt đầu ≥ 2 s) |
| `--max-pages <n>` | `20` | Số trang (≤ 50 tin) tối đa mỗi nhóm **mỗi lần chạy** |
| `--no-group-history` | | Bỏ qua lịch sử nhóm |
| `--group <id...>` | tất cả | Chỉ các nhóm này |
| `--phone-sync` | tắt | Gọi `syncMessages`: điện thoại phải online và **bấm xác nhận** trên Zalo |
| `--since <14d\|90d\|2026-01-01\|all>` | `14d` | Khoảng kéo cho `--phone-sync`, không giới hạn số ngày; `all` = mọi tin điện thoại còn giữ (xem Khoảng kéo từ điện thoại). Dùng `--since` mà thiếu `--phone-sync` là lỗi |

### Khoảng kéo từ điện thoại (`--since`)

Một bộ phân tích duy nhất (`TimeService.parseSince`) cho CLI `--since`, trang cấu hình (`POST …/phone-sync-requests`,
trường `since`) và MCP `sync_from_phone` (ADR-0009):

| Dạng | Ví dụ | Nghĩa |
|---|---|---|
| Số ngày/giờ gần đây | `7d`, `90d`, `400d`, `12h` | Không giới hạn số ngày |
| Từ ngày | `2025-01-01` | Từ 00:00 giờ máy ngày đó |
| Ngày giờ, epoch ms | `2025-01-01T08:00+07:00`, `1735689600000` | Như Định dạng mốc thời gian |
| Toàn bộ | `all` | Từ đầu (lưu `since_ms = 0`): mọi tin **điện thoại còn giữ** |

Bị từ chối (báo rõ, không gọi Zalo): mốc trong tương lai, mốc tương đối trước năm 1970 (`30000d` → "dùng all"), dạng
lạ (`30 ngày`, `al`).

**Giới hạn thật.** Không có giới hạn 30 ngày ở đâu ngoài ô chọn cũ của trang (1/7/30 ngày, đã thay). zca-js 2.4.0 gửi
yêu cầu `{ from, to: MAX_SAFE_INTEGER, limit: 2147483647 }` (`dist/apis/syncMessages.js`), không có cửa sổ thời gian
hay giới hạn số tin. Điện thoại quyết định gửi gì: chỉ những gì máy còn lưu (tin đã xoá, hoặc cũ hơn lần cài lại Zalo
mà không sao lưu, sẽ không có). Điện thoại có cắt khoảng rất xa hay không **chưa kiểm với điện thoại thật** (UNVERIFIED).

**Tiến độ.** Mỗi thay đổi in một dòng (`Điện thoại: đang chờ bấm xác nhận…`, `Điện thoại: đã nhận 30/90 hội thoại,
4.210 tin.`, `… hỏi Zalo id thật (lượt 3, có giãn nhịp)`, `Điện thoại: đang lưu …`). Trên trang, tiến trình đang chạy
(daemon hoặc `web`) ghi tiến độ vào `phone_sync_requests.progress_json`; trang hiện dòng đó và thanh số hội thoại đã nhận.

**Giãn nhịp.** Điện thoại tự gửi theo nhịp của nó (một yêu cầu mỗi 30 hội thoại). Sau đó zca-js hỏi Zalo id thật
(`decryptGlobalID`, một lời gọi HTTP mỗi 50 id, liền nhau). Mỗi lời gọi đó giờ chờ bộ giãn cách chung của tài khoản
(`pacing.min_delay_ms`, ≥ 1,5 s), như mọi lời gọi Zalo khác: khoảng 2–3 phút cho 5 000 người gửi/hội thoại khác nhau,
để tài khoản không bắn hàng trăm lời gọi một lúc.

**Chạy lại an toàn, không chạy tiếp được.** Mỗi tin là một dòng theo `msg_id` (tin không có id toàn cục dùng
`cli:<người gửi>:<cliMsgId>`), nên chạy lại cùng khoảng hay khoảng chồng lên không tạo tin trùng. zca-js chỉ trả kết
quả một lần ở cuối, không có con trỏ: lần chạy hỏng khi điện thoại còn đang gửi không lưu gì, chạy lại từ đầu. Hỏng
khi đang lưu thì các hội thoại đã lưu xong vẫn nằm đó (mỗi hội thoại một giao dịch); chạy lại bổ sung phần còn thiếu,
không lưu trùng phần đã có (ADR-0009 §5, sửa 2026-12-15).

**Một tin không lưu được không làm dừng lần kéo.** Mọi số điện thoại gửi để ghi vào cột INTEGER (thời gian, `ttl`,
vị trí và độ dài nhắc tên, kích thước, chiều rộng, chiều cao, thời lượng tệp) đi qua một hàm chuyển duy nhất,
`TimeService.toInt`: kết quả luôn là số nguyên an toàn (±2^53−1) hoặc `null`, không bao giờ là số thập phân, `NaN`,
vô cùng hay số nguyên quá lớn. Nguyên nhân lỗi cũ: zca-js đọc trường `number` của protobuf bằng
`Number(varint 64 bit không dấu)`, nên một `ttl` điện thoại ghi là -1 (2^64−1) thành `1.8446744073709552e19`;
node:sqlite lưu nó như REAL và cột `messages.ttl` (STRICT INTEGER) từ chối, làm dừng cả lần kéo sau vài hội thoại.
Giờ tin có thời gian không dùng được (không phải số nguyên an toàn, hoặc lớn hơn 8,64e15 ms, ngoài khoảng `Date` của JavaScript chứa được: lưu vào thì `stats` lỗi và MCP ra ngày `NaN`) bị bỏ qua và đếm; giờ bằng 0 hay nhỏ hơn giữ nguyên, và chỉ bộ chuyển tin của lần kéo điện thoại xét giờ, tin nghe trực tiếp thì không bao giờ bị bỏ; tin mà cơ sở dữ liệu từ chối từng dòng (STRICT, NOT NULL,
CHECK, hoặc giá trị node:sqlite không ghi/đọc được: `DatabaseAdapter.isRowFault`) cũng bị bỏ qua và đếm,
các tin còn lại và các hội thoại sau vẫn được lưu. Lỗi của chính cơ sở dữ liệu (đĩa đầy, bị khoá, hỏng, I/O) hay lỗi
trong mã của ta thì **không** bị bỏ qua: lần kéo dừng với lỗi. Log chỉ ghi lý do (SQLite nêu bảng và cột, không nêu
giá trị) và số lượng, không bao giờ ghi nội dung tin.

Ba loại lỗi khi lưu, ba cách xử lý: (1) **lỗi của một giá trị** (kiểu STRICT, NOT NULL, CHECK, hay giá trị
node:sqlite không ghi/đọc được) thì tin đó bị bỏ qua và đếm, lưu từng tin bằng một SAVEPOINT trong cùng một giao dịch
của hội thoại; (2) **quá nhiều tin không lưu được**, xét **một lần ở cuối** trên tổng số, sau khi mọi thứ đã nhận được đều đã lưu (tin bị
từ chối hay không có thời gian dùng được không bao giờ làm dừng vòng lưu, nên một cụm tin lạ ở đầu một lượt kéo lớn không
chặn phần còn lại). Một quy tắc cho cả hai loại tin không lưu được: không lưu được tin nào (từ 3 tin trở lên, tin nào
cũng bị bỏ qua), hoặc từ 5 tin không lưu được và chiếm từ 10 % số tin đã xét, thì lần kéo kết thúc là lỗi với số đếm
(`quá nhiều tin không lưu được (N/M tin; các tin còn lại đã lưu): …`) và hai nguyên nhân tách riêng (`K tin không có
thời gian dùng được; J tin bị cơ sở dữ liệu từ chối (lý do ×n; …)`). Chạy lại cho kết quả y như vậy nên lời báo không
bảo chạy lại cho các tin ấy (`phone_too_many_not_stored`); nếu còn phần lịch sử điện thoại không gửi được thì nêu cả hai
và chỉ khuyên chạy lại cho phần đó. Một tin lạ trong lần kéo 3 tin, hay vài tin trong hàng nghìn, vẫn là xong;
(3) **mọi lỗi khác** (khóa
ngoại, trùng khoá, trigger, đĩa đầy, bị khoá, hỏng) dừng ngay. Lý do dừng được che bí mật như nhau ở trang, CLI và MCP.
Sau mỗi hội thoại, việc lưu nhường vòng lặp sự kiện một lượt rồi mới kiểm tra tín hiệu dừng và mất quyền giữ listener,
nên với lần kéo do `web` chạy (không có daemon giữ listener) thì Ctrl+C, Tắt trang hay mất lease có tác dụng giữa lúc
đang lưu; lần kéo chạy trong daemon (yêu cầu của trang, MCP `sync_from_phone`) không nhận tín hiệu dừng của daemon, nên
lưu xong rồi mới tắt. Mỗi hội thoại là một giao dịch đã xong, nên một tiến trình ghi khác chen vào giữa không làm hỏng
việc lưu.

**Kết quả báo đúng.** Lần kéo dừng giữa chừng (lỗi khi điện thoại gửi, lỗi cơ sở dữ liệu khi lưu, điện thoại không gửi
được gì) không bao giờ báo xong: trang ghi yêu cầu `error` kèm `reason` và số đã lưu (`đã lưu 12/623 hội thoại`);
CLI in `DỪNG GIỮA CHỪNG` và thoát mã 1 (cả khi daemon báo `error` hay `cancelled`); MCP `sync_from_phone` trả lỗi
`status: "stopped_early"`. Điện thoại không gửi được một số phần lịch sử cũng là dừng giữa chừng
(`điện thoại không gửi được N phần lịch sử`), sau khi mọi thứ đã nhận được đều đã lưu. Lần kéo chỉ có chuyện **quá nhiều tin
không lưu được** (lưu đã chạy hết, không phần lịch sử nào lỗi) không phải dừng giữa chừng: trang, CLI (`Đồng bộ CHƯA xong
(kéo từ điện thoại đã lưu xong nhưng quá nhiều tin không lưu được)`, mã thoát 1) và MCP (vẫn `status: "stopped_early"`,
`isError: true`) nói "đã lưu xong nhưng quá nhiều tin không lưu được" kèm số tin, số hội thoại và lời khuyên cũ; nếu còn
phần lịch sử lỗi thì giữ lời "dừng giữa chừng". Số `đã lưu X/Y hội thoại` chỉ
đếm hội thoại thật sự có tin trong kho; hội thoại đến nhưng không có tin nào lưu được (điện thoại không gửi tin, hay
mọi tin đều không dùng được) đếm riêng (`phone_conversations_without_messages`). **Sau khi cập nhật bản này, tiến trình nền phải chạy bản mới trước khi kéo lại**: lượt kéo chạy trong
tiến trình giữ listener, và tiến trình cũ vẫn chạy mã cũ. Mở trang bằng `npx` là trang tự chuyển tiến trình nền do trang cài
sang bản mới trong vài giây (`refreshInstalled`), không cần bấm gì; chỉ bấm **Bật lại** khi thẻ **Nghe tin mới** báo bản cũ
hơn hoặc đã dừng. Tiến trình cài bằng `make daemon-install`, hay `web` chạy từ bản clone (trừ khi đặt
`ZANO_RELAY_DEV_REFRESH=1`), trang không đụng tới: chạy `make daemon-install` trong bản clone, hoặc
`launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon` (instance đặt tên `<tên>` thì nhãn là
`local.zano-relay.<tên>`) sau khi build. Một lần kéo lỗi mà chưa nhận hay lưu được hội thoại nào (không ai nhận yêu cầu trong 60 giây, điện thoại từ chối) không được
gọi là "dừng giữa chừng": trang, CLI và MCP chỉ nêu lý do. Lần kéo đi hết nhưng
bỏ qua vài tin vẫn là xong, kèm số tin bỏ qua (`phone_messages_skipped`) ở trang (mục Chi tiết lần chạy), CLI và MCP
(`note`). Không cần migration: `phone_sync_requests.result_json` và `reason` đã có. Yêu cầu cũ do v0.1.1 ghi `done`
trong khi `result.errors` có `phone_sync: …` hoặc `phone sync partition …` được hiện là `error` khi đọc (hàng không bị sửa).

**Dừng không có hiệu lực ngay khi điện thoại đang gửi.** Trên listener của daemon (daemon chạy yêu cầu của trang, MCP
`sync_from_phone`), daemon tắt (SIGTERM, Ctrl+C) phải chờ lần kéo đang chạy kết thúc: khi điện thoại gửi xong hoặc bị treo (zca-js bỏ sau
120 s không xác nhận và 30 s không có lô tiếp theo), cộng các lượt hỏi id có giãn nhịp. CLI `sync --phone-sync`, hay trang tự chạy khi không
có daemon, dùng listener riêng: Ctrl+C / Tắt trang hoặc mất quyền giữ listener đóng listener đó ngay và lần kéo báo lỗi
(ADR-0009 §5).

**`--phone-sync` và `listen` không chạy cùng lúc.** Phone sync tự mở một listener web thứ hai; Zalo chỉ cho một
listener mỗi tài khoản và sẽ ngắt một bên (code 3000, tin đến trong lúc đó bị mất). Vì vậy:

- `sync --phone-sync` **bị từ chối** (thoát mã 1, báo rõ) khi `listen` đang chạy cho cùng tài khoản;
- daemon đang giữ listener (vd. [nghe tin nền tự bật](background-listener.md)) thì
  `sync --phone-sync` chạy phần đám mây như thường, rồi **nhờ daemon** kéo từ điện thoại (xếp vào `phone_sync_requests`,
  như nút trên trang) và chờ kết quả; bấm xác nhận trên điện thoại khi được hỏi. Ctrl+C chỉ thôi chờ, daemon vẫn làm nốt;
- `listen` **bị từ chối** (thoát mã 4, báo rõ) khi một `sync --phone-sync`, `listen` hay daemon khác đang giữ
  listener (kể cả lúc sync còn đang lấy nhóm, trước bước điện thoại). `listen` và `daemon` đọc bảng `listener_leases`
  **trước khi đăng nhập Zalo**, nên bị từ chối thì không đăng nhập, không mở kết nối. Supervisor (pm2) coi mã 4 là lỗi
  và chạy lại `listen` sau; khi sync xong thì `listen` chạy bình thường. Daemon dưới launchd thì chờ, không thoát
  (xem Daemon).

Công cụ nhận biết lệnh kia đang chạy qua bảng `listener_leases` (ai đang giữ listener, heartbeat mỗi 15 s) và dòng
`sync_runs` (`pid` còn sống và `heartbeat_at` được cập nhật mỗi phút, `phone_sync = 1` cho sync có `--phone-sync`); dòng cũ do tiến trình chết đột ngột (kill -9, mất điện), tức PID không còn
hoặc quá 5 phút không có heartbeat, được đánh dấu `error` và bỏ qua. Cách làm: dừng `listen` → `sync --phone-sync` →
bật lại `listen`.

**Không chạy chồng hai lượt sync.** `sync` (CLI), đồng bộ định kỳ của daemon và công cụ MCP `sync_now` dùng chung một
khoá trong `sync_runs`: lượt đến sau bị từ chối và báo rõ lượt đang chạy. Khi daemon đang giữ listener, `sync --phone-sync`
bị từ chối; dùng công cụ MCP `sync_from_phone` qua HTTP của daemon (chạy trên listener của chính daemon), hoặc dừng daemon trước.

**Chạy tiếp được (resumable):** tiến độ lưu trong bảng `sync_state`. Lịch sử nhóm đi lùi từ tin mới nhất; mỗi lần
`sync` vừa lấy tin mới (đi lùi tới tin mới nhất đã lưu ở lần trước) vừa lấy tiếp phần cũ từ con trỏ lần trước, tới khi
Zalo báo hết. Nếu giữa hai lần chạy có nhiều tin mới hơn `--max-pages` trang, vị trí đang dở được lưu lại và lần sau
đi tiếp, nên không để hở. Nhóm lớn thì chạy `sync` vài lần (hoặc tăng `--max-pages`). Danh sách nhóm cũng chạy tiếp từ
nhóm cuối đã lưu. Dừng giữa chừng (Ctrl+C, mất mạng) không mất hay trùng dữ liệu.

## Nghe thời gian thực: `listen`

```bash
make listen                           # = node dist/cli.js listen --catch-up
node dist/cli.js listen               # Ctrl+C hoặc SIGTERM để dừng an toàn
node dist/cli.js listen --catch-up    # khi (re)connect, xin server các tin mới hơn tin cuối đã lưu
```

Lưu ngay khi nhận: tin nhắn (cả tin chủ tài khoản gửi từ thiết bị khác), metadata tệp/ảnh/video/voice/sticker/link, trả lời
(quote), nhắc tên, cảm xúc, thu hồi (giữ nội dung gốc), sự kiện nhóm (vào/rời/lên quản trị/đổi tên…) và sự kiện bạn
bè. Mất kết nối: zca-js tự thử lại; khi zca-js bỏ cuộc, công cụ tự kết nối lại với backoff mũ có ngẫu nhiên (5 s,
10 s, 20 s … tối đa 10 phút; mỗi lần 50–100 % của bước) và chỉ dừng sau `--max-reconnects` (mặc định 20) lần **liên
tiếp** không kết nối được. Bộ đếm và backoff chỉ về 0 khi một kết nối **giữ được** `listener.stable_seconds` (mặc định
60 s): kết nối mà Zalo đóng ngay sau khi mở vẫn tính là một lần lỗi, nên không còn vòng "kết nối lại sau 5s (lần 1/20)"
mãi mãi. Nhờ vậy `listen` chạy dài ngày không tự dừng vì các lần rớt mạng rải rác. **Không** tự kết nối lại khi Zalo
báo mã 3000 (Zalo Web của tài khoản được mở ở nơi khác; mỗi tài khoản chỉ một listener web).

Kết nối sống 5–59 s rồi rớt vẫn tính vào `max_reconnects`; `connected` không tự đếm lại từ 0. Một đường mạng cứ rớt sau ~30 s sẽ bỏ cuộc sau 20 lần liên tiếp (mã 3), sau khoảng
1,5–2,5 giờ vì backoff lên tới 10 phút; daemon dưới launchd được chạy lại sau ≥ 1 phút và đăng nhập lại. Muốn chịu đựng
lâu hơn thì tăng `listener.max_reconnects`, hoặc giảm `listener.stable_seconds` nếu kết nối trên máy này hay sống ngắn.

**Listener bị phiên khác chiếm** (`listener_kicked`): Zalo đóng listener với mã 3003 (`KICKOUT_BY_WORKER`), hoặc trong
2 phút có 3 lần vừa `connected` đã bị đóng với mã **1006** trong vòng 5 s (đúng dấu hiệu trong log 2026-12-10; mã khác,
vd. khi đổi Wi-Fi hay mở máy lại, chỉ là rớt mạng thường và theo backoff, giới hạn bình thường). Phiên đăng nhập vẫn dùng được (đồng bộ định kỳ qua
API vẫn chạy), chỉ listener bị một phiên Zalo Web khác giữ. Log ghi **một lần** `Listener bị một phiên Zalo khác chiếm
… Đóng phiên Zalo Web đó …`, webhook (nếu bật) gửi một `zalo.session_lost` với `reason: "listener_kicked"`, rồi listener
**thử lại thưa dần tới 10 phút một lần, không giới hạn và không thoát** (thoát thì launchd chỉ đăng nhập lại và lại bị
từ chối). Đóng tab Zalo Web (chat.zalo.me) của tài khoản này là đủ: lần kết nối sau giữ được 60 s thì log ghi `Listener
đã ổn định trở lại` và sự cố đóng; không cần khởi động lại. Nếu trong lúc đó kết nối **không mở được nữa**
(`max_reconnects` lần liền không tới `connected`: có thể phiên đã chết), listener thôi coi là bị chiếm (log `không còn
coi là bị phiên khác chiếm`) và bỏ cuộc như thường (mã 3); launchd đăng nhập lại, phiên chết thì thành mã 2 và sự cố
`login_failed` thay `listener_kicked`.

Mã thoát của `listen`: `0` = dừng bằng Ctrl+C/SIGTERM **hoặc** nhường cho phiên Zalo Web khác (3000, cố ý không
khởi động lại để khỏi đá phiên trình duyệt của chủ tài khoản); `3` = bỏ cuộc sau `--max-reconnects` lần lỗi liên tiếp (mất
mạng; nên khởi động lại);
`2` = chưa đăng nhập / Zalo từ chối phiên (cần `login --force`); `1` cũng là không vào được Zalo lúc đăng nhập (mất
mạng, Zalo lỗi 5xx: phiên không bị coi là hỏng, chạy lại sau); `4` = tiến trình khác (`sync --phone-sync`, `listen`,
daemon) đang giữ listener, phát hiện trước khi đăng nhập (xem phần `sync`, chạy lại sau); `78` = config sai (YAML, giá
trị, thiếu `http.token`…); `1` = lỗi khác. Sau khi dừng và đóng DB, `listen` tự kết thúc tiến
trình (kể cả khi zca-js còn hẹn giờ kết nối lại), nên SIGTERM từ pm2/launchd luôn dừng hẳn.

`listen` là bản chạy tay ở terminal. Để chạy nền lâu dài, dùng **daemon** (phần dưới): nó làm mọi việc của `listen` và
thêm đồng bộ định kỳ, tải media, MCP HTTP. `listen` và daemon dùng chung một quyền giữ listener (`listener_leases`), nên
không bao giờ chạy cùng lúc: lệnh chạy sau thoát mã 4.

## Quy tắc khi thêm migration

Listener nền của bản phát hành trước phải chạy tiếp được trên DB đã migrate. Agent chạy `npx -y github:vinhmdev/zano-relay … mcp`
theo nhánh `main`, nên tiến trình MCP của agent thường migrate trước, lúc listener còn là bản cũ. Nút **Nâng cấp** trên trang
không chặn được việc đó.

- Chỉ thêm bảng, chỉ mục, hoặc cột cho phép NULL hay có `DEFAULT`. Muốn bỏ thứ gì thì để bản phát hành sau.
- Giữ mọi khoá UNIQUE mà `ON CONFLICT` của bản trước dùng, và mọi `CHECK` bản trước thoả được.
- Dòng bản trước ghi vào phải đúng nghĩa với bản mới.
- Viết test chạy đúng câu lệnh của bản trước trên schema mới. Mẫu: `webhook_delivery_repository_test.ts` cùng
  `tests/support/webhook_delivery_v011_fixture.ts`.

## Daemon (chạy nền, giữ listener)

Zalo chỉ cho **một listener web mỗi tài khoản**. Daemon là tiến trình duy nhất giữ nó; mọi agent kết nối qua MCP stdio
chỉ đọc DB và gọi API HTTP, không bao giờ mở listener (thiết kế: [ADR-0002](decisions/ADR-0002-single-listener-daemon.md)).

```bash
make daemon                                # = node dist/cli.js daemon        (Ctrl+C / SIGTERM để dừng)
make daemon ARGS=--http                    # = node dist/cli.js daemon --http  (thêm MCP HTTP trên 127.0.0.1)
```

Daemon làm:

- **Nghe thời gian thực** như `listen`; mỗi lần kết nối (lại) tự **bắt kịp** tin bị lỡ (`listener.catch_up: true`).
- **Đồng bộ định kỳ** (`sync.enabled: true`): lượt đầu sau 1 phút, rồi mỗi `sync.interval_minutes` (mặc định 360 = 6 giờ):
  bạn bè, tên, ảnh đại diện (`contacts`); nhóm, thành viên vào/ra (`groups`); lịch sử nhóm từ checkpoint lần trước
  (`group_history`), tối đa `sync.max_pages_per_group` trang mỗi nhóm. Mọi lời gọi cách nhau ≥ 1,5 s (dùng chung với mọi
  tiến trình khác); gặp lỗi thì lùi 5, 10, 20… phút (tối đa bằng chu kỳ); đang có lượt sync khác thì thử lại sau ≤ 10 phút.
- **Tự tải tệp đính kèm** của tin mới nếu `media.auto_download` là `images` hoặc `all`.
- **MCP qua HTTP** nếu `http.enabled: true` hoặc `--http`; cần thiết cho `sync_from_phone` và `send_file` (chỉ chạy được trên
  listener), xem [MCP qua HTTP](connect-agent.md#mcp-qua-http).
- **Gọi webhook** khi có tin mới (gom theo hội thoại) và khi mất phiên, nếu có nơi nhận đang bật, xem
  [Webhook](webhook.md).

**Chạy bằng launchd** (khuyên dùng): bản mẫu ở [launchd/local.zano-relay.daemon.plist](launchd/local.zano-relay.daemon.plist).

```bash
make daemon-plist       # điền đường dẫn node, repo, log vào mẫu → dist/local.zano-relay.daemon.plist (chỉ tạo file, kiểm bằng plutil)
make daemon-install     # chép vào ~/Library/LaunchAgents/ (0600) và nạp bằng launchctl bootstrap; tự chạy khi đăng nhập máy
make daemon-uninstall   # launchctl bootout + xoá plist; GIỮ NGUYÊN dữ liệu, log và config
launchctl print gui/$(id -u)/local.zano-relay.daemon | head -20   # trạng thái
tail -f ~/Library/Logs/zano-relay/daemon.log                      # log (đã che cookie/token, URL webhook)
```

> **Đổi phiên bản Node (nvm, Homebrew…) thì phải chạy lại `make daemon-install`.** Plist ghim đường dẫn tuyệt đối của
> `node` lúc tạo (vd. `~/.nvm/versions/node/v24.15.0/bin/node`); gỡ hay đổi bản Node đó mà không cài lại thì launchd
> không chạy được daemon (`launchctl print` báo `last exit code` khác 0, log không có dòng mới).

Plist chạy `node <repo>/dist/cli.js daemon --launchd` với `RunAtLoad` (chạy khi đăng nhập máy) và `KeepAlive`
(chạy lại khi thoát mã khác 0), `PATH` ghim vào thư mục của đúng `node` lúc tạo plist, `Umask` 077. Plist **không**
chứa `data_dir`, token hay URL nào: daemon đọc `~/.config/zano-relay/config.yaml` như mọi lệnh khác, nên `data_dir`
khác mặc định trong config được dùng nguyên vẹn. Log ra `~/Library/Logs/zano-relay/daemon.log`; `make daemon-install`
tạo sẵn thư mục 0700 và file 0600.

**Chuyển daemon sang bản mới** (vd. từ một checkout khác sang checkout này), chủ máy tự làm:

```bash
# 0. Kiểm trước: build, plist hợp lệ, config đọc được (lệnh này không đụng launchd)
make build && make daemon-plist && make webhook-status
# 1. Lưu lại plist đang chạy để quay về được (NGOÀI ~/Library/LaunchAgents: launchd đọc mọi file trong thư mục đó)
cp -p ~/Library/LaunchAgents/local.zano-relay.daemon.plist ~/Library/Logs/zano-relay/daemon.plist.bak
launchctl print gui/$(id -u)/local.zano-relay.daemon | grep -E 'state|pid|program|arguments' -A2 | head -20
# 2. Cài bản mới: tự bootout bản cũ (dừng êm bằng SIGTERM) rồi bootstrap bản này
make daemon-install
# 3. Kiểm
launchctl print gui/$(id -u)/local.zano-relay.daemon | grep -E 'state =|pid =|last exit code'
tail -n 50 ~/Library/Logs/zano-relay/daemon.log      # tìm "Webhook bật: https://<host>/[REDACTED]" nếu đã đặt URL
make webhook-status
```

**Quay về bản cũ**:

```bash
launchctl bootout gui/$(id -u)/local.zano-relay.daemon
cp -p ~/Library/Logs/zano-relay/daemon.plist.bak ~/Library/LaunchAgents/local.zano-relay.daemon.plist
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/local.zano-relay.daemon.plist
```

Migration `0004` (3 bảng webhook) và `0005` (bảng đếm lần đăng nhập không tới được Zalo) chỉ **thêm** bảng, nên bản cũ vẫn
mở được DB đã migrate (bản cũ bỏ qua các bảng đó). `0006` dựng lại `session_incidents` với cùng các cột, chỉ cho phép
thêm `reason` `listener_kicked`; bản cũ vẫn mở được DB (nó bỏ qua migration nó không biết), chỉ không có lời khuyên riêng
cho sự cố `listener_kicked` nếu gặp dòng đó. `0015` chỉ thêm cột `target_id` (mặc định `config`) và một chỉ mục vào
`webhook_deliveries`.

- Plist dùng đường dẫn tuyệt đối của `node` lúc chạy `make daemon-plist`: đổi phiên bản Node thì chạy lại
  `make daemon-install` (xem khung ở trên). Sau `git pull` + `make build`, khởi động lại bằng `launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon` (instance đặt tên `<tên>`: `local.zano-relay.<tên>`).
- Dữ liệu ở `data_dir` trong config, không đặt thì `~/.local/share/zano-relay` (không phụ thuộc `WorkingDirectory`).
- Plist chạy `daemon --launchd`. launchd chỉ tự chạy lại khi thoát mã khác 0, không dày hơn mỗi phút, nên lỗi mà chạy
  lại cũng không hết được thì **không** thoát mã khác 0 (không vòng lặp khởi động lại; thiết kế:
  [ADR-0003](decisions/ADR-0003-per-user-data-dir-and-daemon-exit-codes.md)):
  - config sai, thiếu `http.token`, chưa đăng nhập / phiên hết hạn: ghi lỗi vào log rồi **thoát 0**. Log chỉ người dùng
    tới trang cấu hình (`npx github:vinhmdev/zano-relay web`, thêm `--instance <tên>` cho instance có tên): đăng nhập QR,
    hay sửa config rồi bấm **Bật lại**, tự cài lại job. Người phát triển chạy từ bản clone thì sửa xong (vd.
    `make login ARGS=--force`) chạy `make daemon-install`; `launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon`
    chỉ giúp khi lỗi đã được sửa (phiên vẫn bị từ chối thì kickstart lại thoát 0 như cũ);
  - tiến trình khác (`listen`, `sync --phone-sync`) đang giữ listener: daemon **chờ** (đọc lại bảng mỗi 15 s, không đăng
    nhập Zalo) rồi tự chạy khi listener rảnh;
  - `3` = bỏ cuộc sau nhiều lần mất mạng, `1` = lỗi khác, kể cả không vào được Zalo lúc đăng nhập (chưa có mạng sau
    khi mở máy, Zalo 5xx): launchd chạy lại sau ≥ 1 phút;
  - `0` cũng là nhường cho Zalo Web mở ở nơi khác (mã 3000, cố ý không giành lại);
  - `143` = bị dừng bằng SIGTERM/SIGINT (vd. `kill <pid>`, Activity Monitor): launchd chạy lại sau ≥ 1 phút, vì người
    dùng không tắt được nghe tin nền ([ADR-0008](decisions/ADR-0008-background-listener-autostart.md)). Muốn dừng hẳn thì
    `launchctl bootout` (gỡ job trước khi gửi SIGTERM, nên không chạy lại), `make daemon-uninstall`, `logout` hoặc `uninstall`.
  - listener bị phiên khác chiếm (mã 3003, `listener_kicked`): daemon **không thoát**; thử lại thưa dần tới 10 phút.
- **Log lặp `Listener đã kết nối` rồi ngay `Listener mất kết nối (code 1006)`, hoặc có `code 3003: KICKOUT_BY_WORKER`**:
  một phiên Zalo Web khác của tài khoản đang giữ listener (mỗi tài khoản chỉ một). Tìm dòng `Listener bị một phiên Zalo
  khác chiếm` (ghi một lần), đóng tab chat.zalo.me của tài khoản này ở trình duyệt/máy khác, rồi chờ: lần thử lại kế tiếp
  (tối đa 10 phút) giữ được 60 s thì log ghi `Listener đã ổn định trở lại`. Không cần `kickstart` hay đăng nhập lại;
  `make login ARGS=--force` chỉ khi đã đóng mà vẫn lỗi lâu.
- Chạy tay (`make daemon`, không `--launchd`) thì mã thoát giống `listen`: `78` config sai, `2` phiên, `4` listener bận.

## Nghe tin nền: chi tiết kỹ thuật

Cách dùng cho người dùng: trang Nghe tin nền, đăng xuất và xoá dữ liệu. Mục này ghi cách tiến trình nền
do trang cấu hình cài hoạt động (ADR-0008).

- **Không phụ thuộc `web`**: đóng trang, Ctrl+C, tắt trang, kill `web`, khởi động lại máy hay đăng nhập lại macOS đều
  không dừng nó (`RunAtLoad`, `KeepAlive` khi thoát mã khác 0, kể cả `143` khi bị kill).
- **Chạy từ bản chép ổn định**: gói được chép vào
  `~/Library/Application Support/zano-relay/runtime/<phiên bản>-<12 ký tự sha256>/` (các file được publish, `package.json`
  và đúng các thư viện chạy cần), nên xoá cache npx (`~/.npm/_npx`) hay xoá bản clone không làm hỏng job. Plist chạy
  `<node đang chạy web> <bản chép>/dist/cli.js --instance <tên> [--config …] [--data-dir …] daemon --launchd`.
- **Không chạy từ `~/Desktop`, `~/Documents`, `~/Downloads`**: LaunchAgent chạy node (nvm) trên file ở đó bị macOS (TCC)
  treo ở `open()`. Node, config, thư mục dữ liệu hay `media.dir` nằm ở đó thì việc cài bị từ chối kèm lời nhắn chuyển đi.
- **Cập nhật**: mỗi lần `web` khởi động, job do trang cài (đang nạp) mà chạy bản chép khác với bản `web` hiện tại, hoặc
  chạy node đã bị gỡ, thì được cài lại bằng bản và node của `web` này; bản chép không còn plist nào dùng bị xoá.
  **`web` chạy từ bản clone** (có `.git` cạnh `package.json`, vd. `make web`) thì **không** chuyển job nào sang bản đang
  sửa, để bản cài của chủ máy không chạy theo code dở; log ghi một dòng nói vậy. Muốn chuyển (QA bản clone):
  `ZANO_RELAY_DEV_REFRESH=1 make web`. Đăng nhập QR hay **Bật lại** trên trang từ bản clone vẫn cài từ chính bản đó.
- **Khoá `.lock`** trong thư mục `runtime/`: tạo bản chép rồi ghi plist trỏ vào nó, hay dọn bản chép thừa, chỉ một tiến
  trình làm một lúc (hai `web`, `web` và `logout`…). Khoá của tiến trình đã chết hoặc giữ quá 5 phút thì bị lấy lại; thư
  mục chép dở (`.<id>.tmp-<pid>`) chưa quá 5 phút không bao giờ bị dọn. Job cài bằng `make daemon-install` (chạy `dist/cli.js` của
  bản clone) được để nguyên, cho tới lần đăng nhập QR kế tiếp trên trang (lúc đó trang cài lại nhãn đó từ bản chép).
- **Thẻ Nghe tin mới** (mục Tổng quan) đọc `GET /api/v1/instances/<tên>/daemon`: trạng thái thật từ `launchctl print`,
  bảng `listener_leases` (nhịp 15 s) và tin `source = 'listen'` mới nhất trong DB, không phải cờ trong bộ nhớ. Lỗi
  (`stopped`, `not_installed`) thì có nút **Bật lại** = `POST …/daemon/install` (cài lại và chạy). Không có nút dừng.
- **Nhãn không phải của instance này** (job chạy config/dữ liệu khác, vd. HOME khác) thì trang không đụng tới, thẻ báo
  `label_used_elsewhere`; plist không đọc được thì báo `unknown`.
- CLI `login` không tự cài; chạy `npx github:vinhmdev/zano-relay web` rồi bấm **Bật lại** trên thẻ, hoặc `make daemon-install`.

**Dừng và gỡ**: chỉ khi đăng xuất. Đăng xuất (nút ở mục Đăng nhập, `POST …/logout`, hay lệnh dưới đây) giữ `login.lock`,
`launchctl bootout` + xoá plist (chỉ khi job là của instance này), rồi xoá `session.json` (không sao lưu). DB, config và
log giữ nguyên (xoá hẳn: [`delete-data`](background-listener.md#xoá-hẳn-dữ-liệu)). Chờ 30 s mà launchd vẫn
còn job thì **không** đăng xuất: plist và `session.json` giữ nguyên, trang trả 409 `busy`, lệnh `logout` báo lỗi và thoát
mã 1 (daemon còn chạy có thể ghi lại `session.json`); thử lại sau ít phút. **Bật lại** gặp trường hợp đó cũng không cài
đè, và `uninstall` thoát mã 1.


### Gỡ hẳn tiến trình nền: `uninstall`

**Gỡ hẳn (người phát triển)**: dừng và gỡ LaunchAgent của mọi instance mở được, xoá các bản chép trong
`~/Library/Application Support/zano-relay/runtime/`; giữ phiên, DB, config và log.

```bash
npx github:vinhmdev/zano-relay uninstall     # hoặc: node dist/cli.js uninstall
launchctl print gui/$(id -u)/local.zano-relay.daemon 2>&1 | head -3   # → "Could not find service" là đã gỡ
```

### Cách `delete-data` kiểm và xoá

- **Từ chối** (thoát mã 1, chưa xoá gì) khi LaunchAgent của instance còn nạp trong launchd (hoặc không đọc được nó
  chạy config nào), khi DB còn lease sống của một listener (`daemon`, `listen`), khi `sync`, `daemon` hay `listen`
  chạy từ terminal còn một lượt chạy sống trong `sync_runs` (pid + heartbeat; `sync` không giữ lease; `daemon`/`listen`
  giữ lease trước rồi mới ghi lượt chạy, lúc còn đang đăng nhập thì chưa có cả hai nhưng cũng không ghi lại được
  `session.json` đã xoá, xem dưới), hoặc khi đang có đăng nhập QR (`login.lock` của tiến trình khác). Lời báo bảo
  đăng xuất trên trang cấu hình trước, hoặc chờ/dừng lượt chạy đó. Không bao giờ `bootout`.
  Nhãn cùng tên mà chạy config hay thư mục dữ liệu khác (vd. HOME khác) không dùng dữ liệu này nên không chặn và không bị đụng.
- **Xoá**, dưới `login.lock`, kiểm lại một lần nữa: `zano-relay.db` (+ `-wal`, `-shm`), `session.json`,
  `session-check.json`, `qr.png`, các `session-backup-*.json` còn sót từ bản trước 2026-12-11, thư mục `media/` khi
  nó nằm trong thư mục dữ liệu (trừ khi nó là, chứa hoặc nằm trong `instances/` hay thư mục dữ liệu của instance khác:
  khi đó giữ nguyên và lệnh nói rõ), plist của chính instance (đã không nạp), và bản chép chạy nền nó dùng nếu không plist
  nào khác dùng (`DaemonLaunchdModule.remove`, dưới khoá `runtime/.lock`).
- **Giữ**: config, `instance.json`, log, file lạ trong thư mục dữ liệu, `media.dir` nằm ngoài thư mục dữ liệu, và mọi
  instance khác (dữ liệu instance có tên nằm trong `instances/` của thư mục mặc định, không bị đụng).
- `web` hay `mcp` đang mở instance đó vẫn giữ DB cũ đã xoá; tắt rồi mở lại.
- Không gì ghi lại `session.json` sau khi xoá: lưu cookie mới (`PersistSessionUseCase`: daemon làm mới phiên, `listen`,
  `sync`) chỉ thay file đang có; chỉ một lần đăng nhập QR xong mới được tạo file mới. Đăng xuất cũng nhờ vậy.
- Test: `tests/integration/bootstrap/delete_data_module_test.ts` (HOME tạm, launchd giả, nhãn chỉ trong HOME tạm).

## MCP từ bản clone

Cấu hình MCP bằng `npx` cho người dùng: trang Kết nối agent. Khi chạy từ bản clone đã build:

`zano-relay mcp` là MCP server qua **stdio**: stdout chỉ chứa giao thức MCP, mọi log ra stderr (đã che bí mật). Mỗi
agent tự chạy một tiến trình; nhiều agent cùng lúc vẫn an toàn (dùng chung DB ở chế độ WAL, giãn cách và giới hạn gửi
tính chung). Tiến trình stdio **không bao giờ mở listener**: tin mới đến qua daemon.

Dùng **đường dẫn tuyệt đối** (agent không chạy từ thư mục repo). Thay `/ĐƯỜNG/DẪN/zano-relay` bằng `pwd` của repo và
`/ĐƯỜNG/DẪN/node` bằng `command -v node`. Dữ liệu mặc định ở `~/.local/share/zano-relay` cho mọi tiến trình; chỉ khi
dùng thư mục khác mà không ghi vào `data_dir` trong config thì thêm `"--data-dir", "/ĐƯỜNG/DẪN"` trước `"mcp"`.

**Claude Code**

```bash
claude mcp add --scope user zano-relay -- /ĐƯỜNG/DẪN/node /ĐƯỜNG/DẪN/zano-relay/dist/cli.js mcp
claude mcp list
```

**Codex**, tệp `~/.codex/config.toml`:

```toml
[mcp_servers.zano-relay]
command = "/ĐƯỜNG/DẪN/node"
args = ["/ĐƯỜNG/DẪN/zano-relay/dist/cli.js", "mcp"]
```

**Cursor**, tệp `~/.cursor/mcp.json` (Antigravity và phần lớn client khác dùng cùng dạng JSON `mcpServers` trong file cấu
hình MCP của chúng):

```json
{
  "mcpServers": {
    "zano-relay": {
      "command": "/ĐƯỜNG/DẪN/node",
      "args": ["/ĐƯỜNG/DẪN/zano-relay/dist/cli.js", "mcp"]
    }
  }
}
```


## Phát triển

```bash
make check             # typecheck + lint + boundaries + structure + unused + build + test
make typecheck         # = npm run typecheck: tsc --noEmit (strict)
make lint              # = npm run lint: eslint + typescript-eslint (type-checked)
make boundaries        # = npm run boundaries: dependency-cruiser kiểm tra hướng import (.dependency-cruiser.cjs)
make structure         # = npm run structure: vị trí file, tên snake_case, hậu tố vai trò, export chính, test soi gương
make test              # = npm test: node:test, chạy trực tiếp .ts (type stripping của Node)
make dry-run           # = npm run build && npm run dry-run: chạy thử sync + listen với client giả, rồi `dist/cli.js stats`
make dry-run ARGS=--keep   # giữ lại thư mục dữ liệu thử (in đường dẫn ở cuối) để thử stats/search/export
make unused            # = npm run unused: knip tìm file, export, dependency không dùng
make qa-daemon         # QA: daemon thật + client Zalo giả, xem dưới
```

Trang cấu hình (`web`) cần build giao diện (`make build` hoặc `npm run build`); chưa build thì trang chỉ báo "Giao diện
chưa được build". `make ui-size` kiểm JS và CSS của giao diện không quá 60 KB gzip. Mã nguồn và lệnh riêng của giao
diện: [apps/config_ui/README.md](../apps/config_ui/README.md).

### QA không cần Zalo

```bash
make qa-daemon ARGS=--self-test     # tự kiểm: liệt kê 25 công cụ + annotation, đọc, sync_now, gửi chạy thử, sync_from_phone, rồi dừng
make qa-daemon                      # chạy tới khi Ctrl+C; in URL, token, lệnh `claude mcp add` để nối agent thật vào
make qa-daemon ARGS='--port 8799 --keep'
make qa-daemon NAME=qa1 ARGS='--self-test --webhook --port 8801'   # chạy như instance qa1 …
make qa-daemon NAME=qa2 ARGS='--self-test --webhook --port 8802'   # … song song với qa2 ở terminal khác
```

Script `scripts/qa_daemon_script.ts` chạy **đúng lệnh `daemon --http`** của app, chỉ thay zca-js bằng client giả
(`tests/support/zalo_client_fake.ts`) và dữ liệu mẫu (`tests/fixtures/zalo_payload_fixture.ts`). Tất cả nằm trong một
thư mục tạm (config.yaml riêng, DB riêng; xoá khi dừng trừ khi `--keep`), không đụng `~/.config` hay dữ liệu thật,
không gọi mạng (`HOME` của script cũng trỏ vào thư mục tạm, nên kiểm tra giữa các instance không đọc cấu hình thật).
Với `NAME=`, daemon chạy với `--instance <tên>`, thư mục dữ liệu được gắn `instance.json` của instance đó, và self-test
webhook kiểm mọi POST mang đúng `instance`. Gửi tin bật ở chế độ `dry_run` với allowlist mẫu (nhập thành hai hội thoại Cho phép lúc khởi động), nên thử được cả luồng gửi: kết quả nằm trong bảng
`send_attempts` (script in ra khi dừng). Khi đang chạy, có thể nối thêm agent stdio vào cùng DB bằng lệnh script in ra
(`node dist/cli.js --config <thư mục tạm>/config.yaml mcp`) để thử nhiều agent cùng lúc. Bộ test tích hợp
`tests/integration/bootstrap/daemon_module_test.ts` làm việc này tự động (1 daemon + 3 tiến trình stdio cùng một DB).

**Webhook trong QA** (bộ nhận cục bộ trên 127.0.0.1, không ra mạng):

```bash
make qa-daemon ARGS='--self-test --webhook'   # 3 tin 1-1 + 1 tin của mình → đúng 1 zalo.messages sau 5 s; rồi Zalo Web mở nơi khác (3000) → zalo.session_lost
make qa-daemon ARGS=--webhook                 # chạy tới khi quit; in từng POST ("<< webhook POST …")
make qa-daemon ARGS='--webhook-url http://127.0.0.1:9999/hook'   # gửi tới bộ nhận khác trên máy (chỉ URL loopback để thử)
```

Khi chạy với webhook (không `--self-test`), gõ lệnh rồi Enter: `msg` (một tin 1-1), `group` (một tin nhóm), `self` (tin
của chính mình, không được báo), `burst` (5 tin liền, gộp thành một thông báo), `lost` (Zalo Web mở nơi khác, mã 3000),
`kick` (mã 3003 `KICKOUT_BY_WORKER`: `zalo.session_lost` với `listener_kicked`, daemon chạy tiếp, sự cố đóng sau 60 s
kết nối ổn định), `status` (in bảng `webhook_deliveries`), `quit`. Trong QA khoảng gom tin là 5 s (tối đa 10 s).
Sau `lost` listener dừng (như thật); chạy lại script để thử tiếp. Self-test thoát mã 1 nếu thiếu một trong hai sự kiện.

Thử đường launchd gặp phiên hỏng (daemon thật, thư mục tạm, chưa đăng nhập nên không gọi Zalo):

```bash
# terminal 1: bộ nhận in từng POST
node -e 'require("http").createServer((q,s)=>{let b="";q.on("data",c=>b+=c);q.on("end",()=>{console.log(q.headers["x-zano-relay-event"],b);s.end()})}).listen(9999,"127.0.0.1")'
# terminal 2
d=$(mktemp -d) && printf 'data_dir: %s/data\nnotify:\n  webhook_url: "http://127.0.0.1:9999/hook"\n' "$d" > "$d/config.yaml" && chmod 600 "$d/config.yaml"
node dist/cli.js --config "$d/config.yaml" daemon --launchd; echo "exit $?"   # → log "make login ARGS=--force", exit 0; terminal 1 in zalo.session_lost (no_session)
node dist/cli.js --config "$d/config.yaml" daemon --launchd; echo "exit $?"   # chạy lại: cùng sự cố, KHÔNG gửi lần hai
node dist/cli.js --config "$d/config.yaml" webhook status; rm -rf "$d"
```

Test **không** gọi mạng và không đăng nhập Zalo: `tests/support/zalo_client_fake.ts` cài đặt interface `ZaloClient`;
`tests/fixtures/zalo_payload_fixture.ts` dựng payload theo đúng kiểu của zca-js (`satisfies` kiểu thật, sai lệch là `tsc` báo lỗi).

Cấu trúc mã theo [ADR-0001](decisions/ADR-0001-adopt-structure-constitution.md): mỗi tính năng nằm ở
`src/domains/<domain>/<feature>/`, chỉ lộ ra ngoài qua `index.ts`; bảng nào thuộc feature nào xem
[domain-map.md](domain-map.md); tên khái niệm chuẩn xem [glossary.md](glossary.md).

```text
src/
  cli.ts                     bin (dist/cli.js) → bootstrap
  bootstrap/cli_module.ts    commander: đăng ký lệnh của từng feature, db:*, mcp, daemon, init-config, umask 077, mã thoát
  bootstrap/mcp_module.ts    MCP server: ngữ cảnh công cụ, stdio, HTTP (127.0.0.1 + bearer token)
  bootstrap/daemon_module.ts daemon: listener + đồng bộ định kỳ + tự tải media + webhook + MCP HTTP
  bootstrap/listener_build_module.ts   nghe tin nền đang chạy bản nào so với trang (ADR-0007)
  bootstrap/instance_upgrade_module.ts nút Nâng cấp: dừng nghe tin nền, migrate, cài lại (ADR-0007)
  bootstrap/instance_module.ts instances, instance create, instance status (ADR-0005)
  core/                      hạ tầng không biết gì về Zalo: database, filesystem (0600/0700), logging (che bí mật),
                             pacing (retry, giãn cách dùng chung qua SQLite), media (nhận dạng ảnh), network (tải HTTPS), process, text, time
  shared/                    hợp đồng dùng chung: interface ZaloClient, ThreadType, config.yaml, đường dẫn dữ liệu, ngữ cảnh CLI/MCP
  domains/
    identity/   session (QR, session.json, zca-js chỉ ở đây), account
    directory/  contacts (bảng users), groups (chat_groups, group_members), zalo_events
    messaging/  conversations, messages (+ FTS, lệnh search), export, outbound (gửi, cảm xúc, thu hồi, đã xem),
                drafts (tin agent gửi bị giữ lại thành nháp, chủ tài khoản gửi trên trang cấu hình),
                send_policies (chế độ gửi từng hội thoại, Ẩn khỏi agent, lịch sử đổi, lệnh policy)
    media/      attachments, media_files (tải tệp)
    sync/       sync_state, sync_runs, ingest, account_sync (lệnh sync, sync_now, đồng bộ định kỳ),
                listener (lệnh listen), listener_leases (ai giữ listener)
    reporting/  stats
    notification/ webhook (tin mới + mất phiên → POST tới các nơi nhận trong webhook_targets.json, hàng chờ bền trong SQLite, ADR-0004)
    integration/ agent_apps (tìm ứng dụng agent, đoạn cấu hình để dán, thêm, cập nhật, gỡ và khôi phục kết nối, ADR-0007 §9)
    (mỗi feature: index.ts + models/ services/ usecases/ adapters/ interface/ khi cần)
migrations/                  0001_init.sql, 0002_mcp_server.sql, 0003_allowlist_bindings.sql, 0004_webhook_notifications.sql,
                             0005_login_unavailable_streak.sql, 0006_listener_kicked_incident.sql,
                             0007_phone_sync_requests.sql đến 0010_backfill_phone_sync_run_range.sql, 0011_drafts.sql,
                             0012_send_policies.sql, 0013_cloud_review.sql, 0014_cloud_notice_posts.sql,
                             0015_webhook_targets.sql
docs/                        README.md (mục lục), hướng dẫn người dùng, development.md, database.md, glossary.md, domain-map.md,
                             decisions/, known-violations.md, documentation-standard.md, launchd/
tests/                       unit/ và integration/ soi gương src/ (<tên>_test.ts), fixtures/, support/
scripts/                     dry_run_script.ts, qa_daemon_script.ts, structure_check_script.ts,
                             spike_s1_cloud_reply_script.ts (spike S1 trên tài khoản thật, chỉ chạy khi chủ tài khoản đồng ý)
.dependency-cruiser.cjs      luật hướng import (make boundaries)
Makefile                     lệnh `make` (make help)
```
