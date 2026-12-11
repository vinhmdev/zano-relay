# Zano-relay: phát triển và vận hành

Tài liệu cho người chạy Zano-relay từ mã nguồn, vận hành daemon và phát triển. Cài nhanh bằng `npx` và cấu hình MCP tối
thiểu: [README](../README.md).

**Zano-relay** (tên máy `zano-relay`) là công cụ dòng lệnh (Node.js + TypeScript) để **chủ tài khoản** kéo dữ liệu Zalo cá nhân của chính mình — danh bạ,
nhóm, thành viên, hội thoại, lịch sử tin nhắn mà thư viện hỗ trợ, và mọi sự kiện mới theo thời gian thực — vào một
file **SQLite** có thiết kế chuẩn (migration có phiên bản, khoá ngoại, upsert idempotent, tìm kiếm toàn văn không dấu).

Kèm một **MCP server** để AI agent (Claude Code, Codex, Cursor, Antigravity…) đọc và tìm trong kho tin, tải tệp đính kèm,
và — chỉ khi bạn tự bật — gửi tin, thả cảm xúc, thu hồi tin của chính mình. Một **daemon** chạy nền giữ kết nối thời gian
thực, tự đồng bộ định kỳ và (nếu bạn bật) **gọi webhook** khi có tin mới hoặc khi mất phiên đăng nhập.

Kết nối Zalo qua thư viện **không chính thức** [zca-js](https://github.com/RFS-ADRENO/zca-js), ghim đúng phiên bản
**2.4.0**. Đọc mục [Rủi ro](#rủi-ro) trước khi dùng.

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
   Codex, Cursor, Antigravity và HTTP: [MCP cho AI agent](#mcp-cho-ai-agent). Rồi hỏi agent, vd. *"Tóm tắt tin nhóm Gia
   đình hôm nay"*, *"Tìm tin nào nhắc tới hợp đồng tuần trước"*.
7. **(Tuỳ chọn) Bật gửi tin**: [Bật gửi tin](#bật-gửi-tin). Nên giữ `dry_run: true` vài ngày để xem agent định gửi gì.
8. **(Tuỳ chọn) Thêm tài khoản Zalo thứ hai**: mỗi tài khoản là một *instance* riêng (dữ liệu, daemon, cổng, webhook
   tách hẳn), xem [Nhiều tài khoản Zalo](#nhiều-tài-khoản-zalo-instance). Các bước trên là instance mặc định.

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
| `FROM`, `TO` | `export` | Khoảng thời gian (`FROM` bao gồm, `TO` không bao gồm), xem [Định dạng mốc thời gian](#định-dạng-mốc-thời-gian) |
| `SINCE` | `sync-phone` | Mốc bắt đầu, mặc định `30d` |
| `DATA_DIR` | mọi lệnh của app | Truyền thành `--data-dir`. Bỏ trống thì CLI dùng `ZANO_RELAY_DATA_DIR`, rồi `data_dir` trong config, rồi `~/.local/share/zano-relay`. Các biến trong bảng chỉ nhận khi gõ trên dòng lệnh `make`; biến môi trường cùng tên (vd. `export DATA_DIR=...`) bị bỏ qua |
| `NAME` | mọi lệnh của app, `daemon-*`, `qa-daemon`, `instance-create`, `status` | Instance (một tài khoản Zalo), xem [Nhiều tài khoản Zalo](#nhiều-tài-khoản-zalo-instance). Bỏ trống thì lấy `$ZANO_RELAY_INSTANCE`; cả hai trống hoặc `default` = instance mặc định (đúng như trước). Đặt cả `NAME` lẫn `$ZANO_RELAY_INSTANCE` mà khác nhau thì make dừng. Chỉ chữ thường a-z, số, `-` (1–31 ký tự); sai thì make dừng ngay |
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
  [Daemon](#daemon-chạy-nền-giữ-listener).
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
hay từ [trang cấu hình](#trang-cấu-hình-web).

Mã QR hết hạn sau khoảng 100 giây, công cụ tự tạo mã mới. Các lệnh sau dùng lại phiên đã lưu; nếu phiên hết hạn
(bị đăng xuất, đổi mật khẩu…) hoặc file `session.json` hỏng/thiếu trường, lệnh sẽ báo rõ và thoát mã 2 — chạy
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
| `--since <14d\|90d\|2026-01-01\|all>` | `14d` | Khoảng kéo cho `--phone-sync`, không giới hạn số ngày; `all` = mọi tin điện thoại còn giữ (xem [Khoảng kéo từ điện thoại](#khoảng-kéo-từ-điện-thoại---since)). Dùng `--since` mà thiếu `--phone-sync` là lỗi |

### Khoảng kéo từ điện thoại (`--since`)

Một bộ phân tích duy nhất (`TimeService.parseSince`) cho CLI `--since`, trang cấu hình (`POST …/phone-sync-requests`,
trường `since`) và MCP `sync_from_phone` ([ADR-0009](decisions/ADR-0009-phone-sync-range.md)):

| Dạng | Ví dụ | Nghĩa |
|---|---|---|
| Số ngày/giờ gần đây | `7d`, `90d`, `400d`, `12h` | Không giới hạn số ngày |
| Từ ngày | `2025-01-01` | Từ 00:00 giờ máy ngày đó |
| Ngày giờ, epoch ms | `2025-01-01T08:00+07:00`, `1735689600000` | Như [Định dạng mốc thời gian](#định-dạng-mốc-thời-gian) |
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
quả một lần ở cuối, không có con trỏ: lần chạy hỏng giữa chừng không lưu gì của lần đó, chạy lại từ đầu.

**Dừng không có hiệu lực ngay khi điện thoại đang gửi.** Trên listener của daemon (daemon chạy yêu cầu của trang, MCP
`sync_from_phone`), daemon tắt (SIGTERM, Ctrl+C) phải chờ lần kéo đang chạy kết thúc: khi điện thoại gửi xong hoặc bị treo (zca-js bỏ sau
120 s không xác nhận và 30 s không có lô tiếp theo), cộng các lượt hỏi id có giãn nhịp. CLI `sync --phone-sync`, hay trang tự chạy khi không
có daemon, dùng listener riêng: Ctrl+C / Tắt trang hoặc mất quyền giữ listener đóng listener đó ngay và lần kéo báo lỗi
([ADR-0009](decisions/ADR-0009-phone-sync-range.md) §5).

**`--phone-sync` và `listen` không chạy cùng lúc.** Phone sync tự mở một listener web thứ hai; Zalo chỉ cho một
listener mỗi tài khoản và sẽ ngắt một bên (code 3000, tin đến trong lúc đó bị mất). Vì vậy:

- `sync --phone-sync` **bị từ chối** (thoát mã 1, báo rõ) khi `listen` đang chạy cho cùng tài khoản;
- daemon đang giữ listener (vd. [nghe tin nền tự bật](#nghe-tin-nền-tự-bật-sau-khi-đăng-nhập-trên-trang)) thì
  `sync --phone-sync` chạy phần đám mây như thường, rồi **nhờ daemon** kéo từ điện thoại (xếp vào `phone_sync_requests`,
  như nút trên trang) và chờ kết quả; bấm xác nhận trên điện thoại khi được hỏi. Ctrl+C chỉ thôi chờ, daemon vẫn làm nốt;
- `listen` **bị từ chối** (thoát mã 4, báo rõ) khi một `sync --phone-sync`, `listen` hay daemon khác đang giữ
  listener (kể cả lúc sync còn đang lấy nhóm, trước bước điện thoại). `listen` và `daemon` đọc bảng `listener_leases`
  **trước khi đăng nhập Zalo**, nên bị từ chối thì không đăng nhập, không mở kết nối. Supervisor (pm2) coi mã 4 là lỗi
  và chạy lại `listen` sau; khi sync xong thì `listen` chạy bình thường. Daemon dưới launchd thì chờ, không thoát
  (xem [Daemon](#daemon-chạy-nền-giữ-listener)).

Công cụ nhận biết lệnh kia đang chạy qua bảng `listener_leases` (ai đang giữ listener, heartbeat mỗi 15 s) và dòng
`sync_runs` (`pid` còn sống và `heartbeat_at` được cập nhật mỗi phút, `phone_sync = 1` cho sync có `--phone-sync`); dòng cũ do tiến trình chết đột ngột (kill -9, mất điện) — PID không còn
hoặc quá 5 phút không có heartbeat — được đánh dấu `error` và bỏ qua. Cách làm: dừng `listen` → `sync --phone-sync` →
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

Lưu ngay khi nhận: tin nhắn (cả tin bạn gửi từ thiết bị khác), metadata tệp/ảnh/video/voice/sticker/link, trả lời
(quote), nhắc tên, cảm xúc, thu hồi (giữ nội dung gốc), sự kiện nhóm (vào/rời/lên quản trị/đổi tên…) và sự kiện bạn
bè. Mất kết nối: zca-js tự thử lại; khi zca-js bỏ cuộc, công cụ tự kết nối lại với backoff mũ có ngẫu nhiên (5 s,
10 s, 20 s … tối đa 10 phút; mỗi lần 50–100 % của bước) và chỉ dừng sau `--max-reconnects` (mặc định 20) lần **liên
tiếp** không kết nối được. Bộ đếm và backoff chỉ về 0 khi một kết nối **giữ được** `listener.stable_seconds` (mặc định
60 s): kết nối mà Zalo đóng ngay sau khi mở vẫn tính là một lần lỗi, nên không còn vòng "kết nối lại sau 5s (lần 1/20)"
mãi mãi. Nhờ vậy `listen` chạy dài ngày không tự dừng vì các lần rớt mạng rải rác. **Không** tự kết nối lại khi Zalo
báo mã 3000 (bạn mở Zalo Web ở nơi khác — mỗi tài khoản chỉ một listener web).

**Thay đổi so với trước (2026-12-10)**: kết nối sống 5–59 s rồi rớt giờ **tính** vào `max_reconnects` (trước đây mỗi lần
`connected` đều đếm lại từ 0). Một đường mạng cứ rớt sau ~30 s sẽ bỏ cuộc sau 20 lần liên tiếp (mã 3), sau khoảng
1,5–2,5 giờ vì backoff lên tới 10 phút; daemon dưới launchd được chạy lại sau ≥ 1 phút và đăng nhập lại. Muốn chịu đựng
lâu hơn thì tăng `listener.max_reconnects`, hoặc giảm `listener.stable_seconds` nếu kết nối của bạn hay sống ngắn.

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
khởi động lại để khỏi đá phiên trình duyệt của bạn); `3` = bỏ cuộc sau `--max-reconnects` lần lỗi liên tiếp (mất
mạng; nên khởi động lại);
`2` = chưa đăng nhập / Zalo từ chối phiên (cần `login --force`); `1` cũng là không vào được Zalo lúc đăng nhập (mất
mạng, Zalo lỗi 5xx: phiên không bị coi là hỏng, chạy lại sau); `4` = tiến trình khác (`sync --phone-sync`, `listen`,
daemon) đang giữ listener, phát hiện trước khi đăng nhập (xem phần `sync`, chạy lại sau); `78` = config sai (YAML, giá
trị, thiếu `http.token`…); `1` = lỗi khác. Sau khi dừng và đóng DB, `listen` tự kết thúc tiến
trình (kể cả khi zca-js còn hẹn giờ kết nối lại), nên SIGTERM từ pm2/launchd luôn dừng hẳn.

`listen` là bản chạy tay ở terminal. Để chạy nền lâu dài, dùng **daemon** (phần dưới): nó làm mọi việc của `listen` và
thêm đồng bộ định kỳ, tải media, MCP HTTP. `listen` và daemon dùng chung một quyền giữ listener (`listener_leases`), nên
không bao giờ chạy cùng lúc: lệnh chạy sau thoát mã 4.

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
  listener), xem [MCP qua HTTP](#mcp-qua-http).
- **Gọi webhook** khi có tin mới (gom theo hội thoại) và khi mất phiên, nếu `notify.webhook_url` có giá trị, xem
  [Webhook](#webhook-báo-tin-mới-và-mất-phiên).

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
cho sự cố `listener_kicked` nếu gặp dòng đó.

- Plist dùng đường dẫn tuyệt đối của `node` lúc chạy `make daemon-plist`: đổi phiên bản Node thì chạy lại
  `make daemon-install` (xem khung ở trên). Sau `git pull` + `make build`, khởi động lại bằng `launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon`.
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

## Nghe tin nền tự bật (sau khi đăng nhập trên trang)

Quét QR thành công trên [trang cấu hình](#trang-cấu-hình-web) là trang **tự cài và chạy daemon** của instance đó thành
LaunchAgent (`local.zano-relay.daemon` hoặc `local.zano-relay.<tên>`), không cần `make daemon-install`. Thiết kế và lý do:
[ADR-0008](decisions/ADR-0008-background-listener-autostart.md).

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
log giữ nguyên (xoá hẳn: [`delete-data`](#xoá-hẳn-dữ-liệu-một-instance-delete-data)). Chờ 10 s mà launchd vẫn
còn job thì **không** đăng xuất: plist và `session.json` giữ nguyên, trang trả 409 `busy`, lệnh `logout` báo lỗi và thoát
mã 1 (daemon còn chạy có thể ghi lại `session.json`); thử lại sau ít phút. **Bật lại** gặp trường hợp đó cũng không cài
đè, và `uninstall` thoát mã 1.

```bash
npx github:vinhmdev/zano-relay logout                       # instance mặc định
npx github:vinhmdev/zano-relay --instance cong-viec logout
```

**Gỡ hẳn (người phát triển)**: dừng và gỡ LaunchAgent của mọi instance mở được, xoá các bản chép trong
`~/Library/Application Support/zano-relay/runtime/`; giữ phiên, DB, config và log.

```bash
npx github:vinhmdev/zano-relay uninstall     # hoặc: node dist/cli.js uninstall
launchctl print gui/$(id -u)/local.zano-relay.daemon 2>&1 | head -3   # → "Could not find service" là đã gỡ
```

### Xoá hẳn dữ liệu một instance: `delete-data`

Đăng xuất giữ dữ liệu; `delete-data` là lệnh duy nhất xoá nó, cho một instance (`--instance` / `ZANO_RELAY_INSTANCE`,
mặc định instance mặc định). Không có `--yes` thì chỉ in danh sách sẽ xoá. Không giữ bản sao nào.

```bash
npx github:vinhmdev/zano-relay delete-data                          # chỉ liệt kê
npx github:vinhmdev/zano-relay delete-data --yes                    # xoá thật, instance mặc định
npx github:vinhmdev/zano-relay delete-data --yes --instance cong-viec
```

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

## MCP cho AI agent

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

**Codex** — `~/.codex/config.toml`:

```toml
[mcp_servers.zano-relay]
command = "/ĐƯỜNG/DẪN/node"
args = ["/ĐƯỜNG/DẪN/zano-relay/dist/cli.js", "mcp"]
```

**Cursor** — `~/.cursor/mcp.json` (Antigravity và phần lớn client khác dùng cùng dạng JSON `mcpServers` trong file cấu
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

### Công cụ

| Nhóm | Công cụ | Ghi chú |
|---|---|---|
| Đọc (chỉ đọc DB) | `list_conversations`, `get_messages`, `get_message`, `search_messages`, `list_messages_in_range`, `list_active_conversations`, `list_contacts`, `get_contact`, `list_groups`, `get_group_members`, `list_attachments`, `get_stats`, `get_sync_status`, `get_archive_coverage` | Nhận id hoặc tên (không dấu, không phân biệt hoa thường); trùng tên thì trả danh sách để chọn. Phân trang bằng `next_cursor` (chỉ dùng lại với đúng công cụ và đúng điều kiện lọc đã sinh ra nó). Thời gian trả cả ISO giờ VN và epoch ms. `get_messages` từ chối `since` ≥ `until` |
| Đồng bộ | `sync_now`, `catch_up_messages`, `sync_from_phone` | `sync_now` scope `all` / `contacts` / `groups` / `conversation` (một nhóm). Chạy ngay trong tiến trình gọi, **chỉ qua HTTP**, không mở listener; bị từ chối nếu đang có lượt sync khác. `sync_from_phone` chỉ chạy trong daemon (cần điện thoại online và bấm xác nhận). `get_sync_status` trả `listener_lease` (tiến trình đang giữ listener), `sync_states` (mốc đồng bộ từng phạm vi), `webhook` (hàng chờ webhook, URL đã che) và, cho mỗi hội thoại, lần đồng bộ cuối, tin cũ nhất/mới nhất đã lưu, theo từng nguồn |
| Media | `list_attachments`, `get_attachment`, `download_media` | `get_attachment` tự tải tệp nếu chưa có (`download: false` để chỉ xem thông tin) và trả luôn ảnh (base64) nếu ≤ `media.inline_image_max_bytes`. `download_media` tải một tin (`message`), hoặc các tệp của một hội thoại trong khoảng `since`/`until` (`conversation`), tối đa `max_files` tệp và tổng `max_bytes` byte mỗi lần gọi (tệp đã có không tính, nên gọi lại sẽ đi tiếp tới tệp cũ hơn; khi dừng giữa chừng, truyền `next_until` làm `until` để đi tiếp). Tệp lưu ở `media.dir`, mỗi tệp ≤ `media.max_bytes`, cùng nội dung chỉ lưu một lần. Chỉ tải qua https từ `media.allowed_hosts` (mặc định `zdn.vn`, `zadn.vn`, `dlfl.vn`) và chỉ tới IP công khai |
| Gửi (chỉ khi `send.enabled: true`) | `send_message`, `send_image`, `send_file`, `react_to_message`, `undo_message`, `mark_conversation_read` | Xem [Bật gửi tin](#bật-gửi-tin). `undo_message` = **thu hồi** tin của chính bạn với mọi người. `send_image` nhận JPEG/PNG/WebP/GIF. `send_file` chỉ chạy trong daemon khi listener đang kết nối; Zalo không xác nhận trong 2 phút thì báo `failed` kèm "có thể đã được gửi" |

Các công cụ chạy lâu (`sync_now`, `catch_up_messages`, `sync_from_phone`) chờ tối đa `wait_seconds` (mặc định 25, tối đa 55). Quá thời
gian thì trả `status: "running"` và vẫn chạy tiếp; xem kết quả bằng `get_sync_status`.

Máy chủ media được tải (`media.allowed_hosts`, mặc định `zdn.vn`, `zadn.vn`, `dlfl.vn` và tên miền con): zca-js 2.4.0 không
ghi sẵn tên miền CDN nào, URL ảnh/tệp/video/voice/sticker đến từ dữ liệu Zalo gửi về. `zdn.vn` và `zadn.vn` lấy từ các URL
mẫu (`f21-zpc.zdn.vn`, `video.zdn.vn`, `voice.zdn.vn`, `*.zadn.vn`). `dlfl.vn` **đã kiểm với lưu lượng Zalo thật ngày
2026-12-09**: tệp (file) được tải từ `file-stal-*.dlfl.vn` (vd. `file-stal-2.dlfl.vn`). Máy chủ ảnh và video **chưa kiểm**.
Tệp thật bị từ chối với `url_not_allowed` thì thêm tên miền của nó (chỉ phần tên miền, áp cho cả tên miền con):

```yaml
media:
  allowed_hosts: [zdn.vn, zadn.vn, dlfl.vn, <tên-miền-mới>]
```

### Đọc theo khoảng thời gian (tóm tắt hằng ngày)

Ba công cụ đọc cho agent tóm tắt tin nhắn, chỉ đọc DB trên máy (không gọi Zalo, không tải tệp):

| Công cụ | Trả về |
|---|---|
| `list_messages_in_range` | Tin của **mọi hội thoại** (hoặc một `conversation`: id, `zalo_thread_id` hay tên) gửi trong `[since, until)`. Lọc thêm `thread_type` (`user` / `group`), `order` `oldest` (mặc định, theo thứ tự thời gian) hay `newest`, `include_undone` (mặc định `true`), `limit` 1–500 (mặc định 100), phân trang bằng `next_cursor`. Mỗi tin có `conversation` (`conversation_id`, `thread_type`, `zalo_thread_id`, `title`, `is_title_fallback`), `sender` (`name`, `zalo_uid`, `is_self`), `sent_at` (ISO kèm múi giờ máy, trên máy này `+07:00`, và `epoch_ms`), `kind`, `msg_type` (loại gốc của Zalo, vd. `sync:36`), `text`, `quote`, `mentions` (`zalo_uid`, `name`, `is_all`), `attachments` (chỉ `kind`, `file_name`, `size_bytes`, `has_url`; không bao giờ trả URL hay nội dung tệp) |
| `list_active_conversations` | Hội thoại có ít nhất một tin trong `[since, until)`, mới hoạt động nhất trước: `title`, `thread_type`, `message_count`, `own_message_count` (tin tài khoản tự gửi), `first_message_at`, `last_message_at`; kèm tổng `conversation_count`, `message_count` |
| `get_archive_coverage` | Kho tin đủ và mới tới đâu: số tin đã lưu, tin cũ nhất/mới nhất, theo từng nguồn; `archive_mode` (`shared`, hoặc `snapshot` khi `--read-only` đọc ảnh chụp, xem dưới); `is_listener_running` (có daemon đang nhận tin mới không); `periodic_sync` (`enabled` theo config, `is_active` chỉ `true` khi config bật **và** daemon đang chạy, vì đồng bộ định kỳ chỉ chạy trong daemon; không chạy thì kèm `note` nói lý do); lần đồng bộ tài khoản, đồng bộ từ điện thoại và lượt listener gần nhất (`status`, giờ bắt đầu/kết thúc, `last_done_at`, lỗi; dòng `running` không còn heartbeat được báo `stale`) |

- `since` bắt buộc, `until` mặc định là bây giờ; nhận ISO 8601 có múi giờ (`2026-12-10T00:00:00+07:00`), ngày
  (`2026-12-10` = 0 giờ giờ máy), epoch ms, hoặc tương đối (`24h`, `7d`). Mốc tương đối được cố định ở trang đầu, nên
  mọi trang của cùng một truy vấn đọc cùng một khoảng. `since` ≥ `until` là lỗi.
- Phân trang: `list_messages_in_range` theo vị trí `(sent_at, id)`, `list_active_conversations` theo thứ tự (offset).
  Tin được lưu **sau** khi đã đọc (vd. đồng bộ điện thoại kéo thêm tin cũ vào khoảng đã đọc qua) không hiện lại ở trang
  sau; đọc lại khoảng đó từ đầu, và dùng `get_archive_coverage` để nói rõ phạm vi của bản tóm tắt.
- Chỉ đọc tin của tài khoản của instance (mỗi instance một tài khoản, ADR-0005).
- Tin **không có chữ** (vd. `msg_type` `sync:36` từ đồng bộ điện thoại) vẫn được trả về với `text: null`, không bị bỏ.
- Tên hội thoại: tên đặt cho hội thoại, rồi tên người liên hệ hay tên nhóm; không có tên nào thì là `zalo_thread_id`
  và `is_title_fallback: true` (người lạ, OA chưa có trong danh bạ).
- Chỉ có những gì đã lưu: không có daemon chạy thì tin sau `newest_message_at` có thể chưa về. Tóm tắt nên dẫn
  `get_archive_coverage` để nói rõ phạm vi. `periodic_sync.enabled: true` chỉ là cấu hình; đồng bộ định kỳ có đang
  chạy hay không là `periodic_sync.is_active` (cũng có trong `get_sync_status`).
- **Allowlist và quyền gửi không lọc công cụ đọc**: mọi hội thoại đã lưu đều đọc được, như `get_messages` và
  `search_messages` từ trước tới nay. `send.allowlist` và `send.enabled` chỉ quyết định công cụ gửi. Chế độ Cho phép /
  Chỉ nháp / Chặn từng hội thoại mới là đề xuất ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md) §6),
  chưa có trong mã; theo đề xuất đó, Chặn chặn gửi và báo tin, không ẩn tin khỏi công cụ đọc.

### Chế độ chỉ đọc: `mcp --read-only`

```bash
npx github:vinhmdev/zano-relay mcp --read-only
```

- Mở DB ở chế độ chỉ đọc (`file:…?mode=ro`): không migrate, không ghi. Như mọi tiến trình đọc DB chế độ WAL, SQLite có
  thể tạo hai file `-wal`, `-shm` cạnh DB khi chưa tiến trình nào mở nó; file DB không đổi.
- Tiến trình không được tạo file trong thư mục dữ liệu (bot chạy trong sandbox) và chưa có `-wal`/`-shm` (không ai đang
  mở DB): mở DB dạng ảnh chụp `immutable=1` (không khoá, không tạo file nào) và ghi một dòng log; DB đổi thì tự đọc lại,
  có daemon mở DB (có `-wal`/`-shm`) thì chuyển về `mode=ro` thường. Lý do an toàn: ghi trong `ReadOnlyDatabaseAdapter`.
  Giới hạn: ảnh chụp không khoá, nên một lệnh đọc đang chạy đúng lúc daemon checkpoint có thể trả **dòng không nhất quán
  hoặc lỗi SQLITE_CORRUPT** (không chỉ dữ liệu cũ) cho riêng lần gọi đó; lần gọi sau đọc lại file mới. Không ghi gì nên
  kho tin không hỏng.
- Có `-wal`/`-shm` nhưng tiến trình không mở được (quyền file) thì vẫn đọc ảnh chụp, nhưng **không thấy tin còn nằm trong
  `-wal`** (tin daemon nhận từ lần checkpoint gần nhất). Khi đó ghi log WARN một lần (mỗi lần tình trạng này bắt đầu, kể
  cả sau lúc khởi động), `get_archive_coverage` và `get_sync_status` trả `archive_mode: "snapshot"`, và ghi chú của
  `get_archive_coverage` mở đầu bằng `WARNING: … recent messages may be missing` thay cho "current up to now"
  (`get_sync_status` có `archive_warning`). Bình thường `archive_mode` là `"shared"`.
- Chỉ có các công cụ đọc ở bảng trên (14 công cụ, nhóm "Đọc"). Không có `sync_now`, `catch_up_messages`,
  `sync_from_phone`, `get_attachment`, `download_media`, và không có công cụ gửi nào kể cả khi `send.enabled: true`.
  Không bao giờ đăng nhập Zalo, không đụng `session.json`.
- Chưa có DB (chưa đăng nhập và đồng bộ) hoặc DB còn migration chưa áp dụng thì thoát mã 78 kèm lệnh cần chạy
  (`npx github:vinhmdev/zano-relay db:migrate`, hoặc chạy daemon một lần); với instance có tên, lệnh kèm
  `--instance <tên>`.
- Hướng dẫn gửi cho agent (instructions của server) mở đầu bằng câu "READ-ONLY server".
- Dùng được với `--instance <tên>` và `--http` như `mcp` thường.

### Kết nối Orca bot

Bot chỉ cần đọc (vd. tóm tắt tin Zalo mỗi ngày) nên dùng `--read-only`. Chạy trong terminal (bot nhận thêm một công cụ
MCP của riêng nó):

```bash
orca bot tools add "npx -y github:vinhmdev/zano-relay mcp --read-only" --name zano-relay --bot "<tên bot>"
```

Bản cài cố định (không tải lại mỗi lần như `npx`): `npm install -g github:vinhmdev/zano-relay`, rồi

```bash
orca bot tools add "zano-relay mcp --read-only" --name zano-relay --bot "<tên bot>"
# hoặc từ bản clone đã build (make build), đường dẫn tuyệt đối:
orca bot tools add "/ĐƯỜNG/DẪN/node /ĐƯỜNG/DẪN/zano-relay/dist/cli.js mcp --read-only" --name zano-relay --bot "<tên bot>"
```

Nhiều tài khoản: mỗi tài khoản là một instance; thêm `--instance <tên>` trước `mcp`
(`npx -y github:vinhmdev/zano-relay --instance cong-viec mcp --read-only`), hoặc đặt biến môi trường
`ZANO_RELAY_INSTANCE=<tên>` cho tiến trình. Không có cả hai thì dùng instance mặc định (`~/.local/share/zano-relay`).
Một tiến trình MCP chỉ đọc một instance; bot cần hai tài khoản thì thêm hai công cụ, khác `--name`. Xem tên instance
bằng `npx github:vinhmdev/zano-relay instances`.

### MCP qua HTTP

Dùng khi agent cần `sync_from_phone`, `send_file`, hoặc muốn nói chuyện thẳng với daemon. Bật trong config:

```yaml
http:
  enabled: true
  port: 8765
  token: "<chuỗi ngẫu nhiên ≥ 32 ký tự; init-config đã tạo sẵn>"   # hoặc env ZANO_RELAY_HTTP_TOKEN
```

Rồi `make daemon ARGS=--http` (hoặc launchd với `http.enabled: true`). Chỉ nghe trên `127.0.0.1`, **từ chối khởi động nếu
không có token** (kiểm tra trước khi đăng nhập Zalo, thoát mã 78), so token theo thời gian hằng (`Bearer` không phân
biệt hoa thường), không ghi token vào log, chặn `Host`/`Origin` không phải máy mình, body > 4 MiB trả 413.
`make mcp-http` chạy HTTP **không** kèm listener (khi đã có daemon ở nơi khác giữ listener).

```bash
claude mcp add --scope user --transport http zano-relay-http http://127.0.0.1:8765/mcp --header "Authorization: Bearer <token>"
```

Codex/Cursor: dùng mục `url` + header `Authorization: Bearer <token>` theo tài liệu MCP HTTP của từng client.

Cổng đang có tiến trình khác nghe (instance khác, một daemon khác, chương trình khác) thì `daemon` / `mcp --http` từ chối
khởi động **trước khi đăng nhập Zalo**, thoát mã 1 (dưới launchd: thử lại sau 1 phút, không đăng nhập Zalo lần nào), với
lệnh `lsof` để xem ai giữ cổng. Nhiều tài khoản: mỗi instance một cổng, xem [Nhiều tài khoản Zalo](#nhiều-tài-khoản-zalo-instance).

## Bật gửi tin

Mặc định **tắt hẳn**: khi `send.enabled: false`, các công cụ gửi không xuất hiện với agent. Bật trong
`~/.config/zano-relay/config.yaml`:

```yaml
send:
  enabled: true
  dry_run: true                 # true = kiểm tra + ghi nhật ký nhưng KHÔNG gửi. Đổi sang false khi đã tin agent
  allowlist:                    # chỉ gửi tới các hội thoại này; rỗng = không ai. NÊN dùng zalo_thread_id
    - "4001000000000000501"     # zalo_thread_id (lấy từ list_conversations); conversation_id KHÔNG được nhận
    - "user:Nguyễn Văn A"       # tên: chỉ khi đúng MỘT hội thoại có tên đó; ghi cố định vào id lần đầu
  per_minute: 5                 # giới hạn tính chung mọi tiến trình, mọi agent
  per_hour: 30
  upload_dirs:                  # send_image / send_file chỉ đọc tệp trong các thư mục này
    - ~/Pictures/zalo-gui
```

- Khởi động lại tiến trình MCP (agent) và daemon để nhận config mới.
- `dry_run` trong config thắng tham số `dry_run` của agent: config đang `true` thì không gì được gửi thật.
- Mọi lần gửi, kể cả bị từ chối hay chạy thử, đều ghi vào bảng `send_attempts`:
  `sqlite3 <data_dir>/zano-relay.db "SELECT datetime(created_at/1000,'unixepoch','+7 hours'), action, status, target_label, reason FROM send_attempts ORDER BY id DESC LIMIT 20"`.
- Ngoài giới hạn trên, mọi lời gọi Zalo (gửi, đồng bộ) của một tài khoản cách nhau ≥ 1,5 s dù có bao nhiêu agent.
- Tin đã gửi được lưu ngay vào DB (nguồn `sent`); bản listener nhận lại sau đó gộp vào cùng dòng, không thành hai tin.
- Allowlist so **`zalo_thread_id`**, không so tên lúc gửi. Mục chỉ có chữ số là `zalo_thread_id`; `conversation_id`
  (số dòng trong một DB, đổi khi sang DB khác) không được nhận. Một mục là tên (tuỳ chọn tiền tố `user:` / `group:`)
  được ghi cố định vào `zalo_thread_id` lần đầu dùng, chỉ khi đúng một hội thoại có tên đó (trùng tên thì bị bỏ qua và
  ghi cảnh báo). Ràng buộc nằm trong bảng `allowlist_bindings`, dùng chung mọi tiến trình và mọi phiên agent: người
  khác đổi tên thành tên trong allowlist cũng không nhận được tin. Xem và ghi lại bằng `make allowlist` (chỉ chủ máy,
  agent không làm được; trong MCP xem bằng `get_sync_status`):

  ```sh
  make allowlist                                # mỗi mục khớp hội thoại nào, ràng buộc không còn trong config
  make allowlist ARGS=--json
  make allowlist ARGS='--reset "Gia đình 🏡"'   # quên ràng buộc của một mục tên: lần gửi sau tìm lại theo tên
  make allowlist ARGS=--reset-all
  ```
- `send_image` nhận JPEG/PNG/WebP/GIF (kiểm bằng nội dung tệp; GIF gửi kèm kích thước đọc từ tệp). `send_file` cần
  daemon đang kết nối (Zalo hoàn tất upload qua listener); Zalo không xác nhận trong 2 phút thì báo `failed` với lời
  nhắc tệp **có thể đã được gửi**, xem hội thoại trước khi gửi lại.
- Hội thoại thuộc tài khoản khác với tài khoản đang đăng nhập: bị từ chối, không tính vào giới hạn.

## Webhook: báo tin mới và mất phiên

Daemon (hoặc `listen`) có thể POST một JSON ngắn tới URL của bạn, vd. một automation `webhook.call` của Orca, khi:

- có **tin mới** trong một hội thoại (1-1 hoặc nhóm, mọi hội thoại trừ khi bạn giới hạn), gom lại theo từng hội thoại;
- **mất phiên** Zalo (phiên hết hạn, bị đá ra, Zalo Web mở ở nơi khác), để bạn biết cần đăng nhập lại.

Body **không có nội dung tin**, chỉ có id, số lượng, thời gian (và tên hội thoại). Bên nhận đọc tin qua MCP
(`get_messages` với `conversation_id` trong body). Thiết kế đầy đủ: [ADR-0004](decisions/ADR-0004-webhook-notifications.md).

### Bật webhook

URL webhook là **bí mật** (ai có URL là kích được automation). Chỉ đặt nó trong file config, **không** dán vào lệnh
shell, biến môi trường hay khung chat (app cố ý không có cờ dòng lệnh hay biến môi trường cho URL này).

1. Trong Orca, mở automation có trigger webhook, bấm **Copy URL**.
2. Mở config bằng trình soạn thảo, vd. `open -e ~/.config/zano-relay/config.yaml` (hoặc `nano`, VS Code…).
3. Tìm mục `notify:` (`make init-config` tạo sẵn; file cũ chưa có thì thêm vào cuối) và dán URL giữa hai dấu nháy:

   ```yaml
   notify:
     webhook_url: "https://<URL vừa copy>"
     include_self: false
     debounce_seconds: 20
     conversations: all
   ```

4. Lưu file. Quyền file vẫn phải là 0600 (`ls -l ~/.config/zano-relay/config.yaml` → `-rw-------`; app từ chối đọc
   nếu người khác đọc được).
5. **Khởi động lại daemon** để nhận config mới (không có tự nạp lại):
   `launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon` (hoặc Ctrl+C rồi `make daemon` nếu chạy tay).
6. Kiểm: `make webhook-status` → `Webhook: BẬT → https://<host>/[REDACTED]`. Log daemon có dòng
   `Webhook bật: https://<host>/[REDACTED], gom tin 20s (tối đa 40s), mọi hội thoại.`

URL chỉ được nhận nếu là `https://`, hoặc `http://` tới `127.0.0.1`, `[::1]`, `localhost` (để thử cục bộ). Giá trị khác
là lỗi config (mã 78; dưới launchd thì ghi log và thoát 0), và thông báo lỗi không in URL. Ở mọi nơi hiển thị (log,
`webhook status`, `get_sync_status`, lỗi), URL bị che thành `https://<host>/[REDACTED]`; DB không lưu URL. Để tắt:
`webhook_url: ""` rồi khởi động lại daemon.

| Khoá | Mặc định | Ý nghĩa |
|---|---|---|
| `notify.webhook_url` | `""` (tắt) | URL nhận POST. Chỉ đặt trong config.yaml |
| `notify.include_self` | `false` | Báo cả tin do chính bạn gửi (từ điện thoại, Zalo PC…) |
| `notify.debounce_seconds` | `20` (5–600) | Hội thoại yên bấy nhiêu giây thì gửi; chờ tối đa gấp đôi kể từ tin đầu |
| `notify.conversations` | `all` | `all`, hoặc danh sách `zalo_thread_id` (chỉ chữ số, lấy từ `list_conversations`; không nhận tên) |
| `notify.timeout_seconds` | `10` (1–60) | Chờ bên nhận trả lời mỗi lần POST |
| `notify.max_attempts` | `20` (1–100) | Số lần thử tối đa của một thông báo |
| `notify.max_age_hours` | `24` (1–168) | Thông báo chưa gửi được sau bấy nhiêu giờ thì bỏ; tin bắt kịp cũ hơn mức này không được báo |

Chỉ báo vài hội thoại:

```yaml
notify:
  webhook_url: "https://<URL>"
  conversations:
    - "4001000000000000501"
    - "7001000000000000101"
```

### Body gửi đi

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
  `mentions_self`: có tin nào @nhắc bạn. `sent_at`: lúc tạo thông báo.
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

### Tin nào được báo

- **Gom theo hội thoại**: tin đầu mở một loạt; hội thoại yên `debounce_seconds` giây (mỗi tin mới tính lại từ đầu) thì
  gửi một thông báo cho cả loạt. Hội thoại nói liên tục thì gửi chậm nhất `2 × debounce_seconds` sau tin đầu. Mặc định:
  20 s, tối đa 40 s.
- Chỉ tin **mới lưu lần đầu** do listener nhận trực tiếp, hoặc do listener **bắt kịp** sau khi kết nối lại.
  **Không** báo tin từ đồng bộ định kỳ / `sync` / `sync_now` (lịch sử nhóm), `sync_from_phone`, tin gửi qua MCP, hay
  tin đã có trong DB được cập nhật.
- Không báo tin của chính bạn, trừ khi `include_self: true`. Chỉ hội thoại trong `notify.conversations`.
- **Sau khi mất kết nối / daemon tắt**: tin bắt kịp được báo khi đủ cả ba điều:
  1. chưa quá `max_age_hours`;
  2. mới hơn tin mới nhất **đã báo** của hội thoại đó (thông báo trước đã đưa bạn vào hội thoại, các tin cũ hơn nằm sẵn
     trên màn hình);
  3. trong hội thoại **không có lịch sử** nào gửi lúc đó hoặc sau đó. Lịch sử là tin tự nó không báo được: tin do đồng
     bộ định kỳ / `sync` / `sync_from_phone` lưu, tin gửi qua MCP, tin của chính bạn (khi không bật `include_self`). Tin
     nhận trực tiếp không tính là lịch sử, nên tin bị lỡ vẫn được báo dù tin trực tiếp mới hơn đã lưu trước nó.

  Mỗi hội thoại gộp lại thành một thông báo, nên không bao giờ dồn hàng loạt thông báo về lịch sử cũ. Trường hợp không
  báo được (chấp nhận): tin nhóm lỡ trong lúc mất kết nối mà đợt đồng bộ định kỳ kéo về **trước** lần bắt kịp của
  listener.

### Gửi, thử lại, khởi động lại

- Listener chỉ ghi tin vào hàng chờ trong SQLite; một vòng riêng (mỗi giây) gửi lần lượt, nên bên nhận chậm không làm
  chậm việc nhận tin. Hàng chờ nằm trong DB (`webhook_deliveries`), nên tắt/mở daemon không mất thông báo: thông báo chưa
  gửi được đi tiếp ở lần chạy sau. Khi dừng (SIGTERM), lần gửi đang dở bị ngắt ngay (không tính là một lần thử), rồi
  daemon gửi nốt loạt đang gom trong tối đa 5 s, nên launchd không phải chờ lâu hơn thế. Daemon bắt đầu gửi sau lần
  kết nối đầu tiên của listener.
- 2xx: xong. 408, 429, 5xx, hết thời gian chờ, lỗi mạng: thử lại sau 5 s, 10 s, 20 s… tối đa 15 phút (có ngẫu nhiên),
  hoặc theo `Retry-After` của bên nhận (1 s – 1 giờ). 4xx khác và chuyển hướng (3xx, không đi theo): bỏ, không thử lại.
  Quá `max_attempts` lần hoặc quá `max_age_hours` giờ: bỏ. Mỗi lần bỏ đều ghi log (mã HTTP hoặc lỗi, đã che URL).
- **Chỉ tiến trình giữ listener gửi** (daemon, hoặc `listen`). Tiến trình MCP stdio của agent không bao giờ gửi webhook.

### Mất phiên

- Daemon khởi động mà Zalo **từ chối** phiên đã lưu (hết hạn, bị đăng xuất) hoặc chưa có phiên, hoặc Zalo đóng listener
  với mã 3000: log ghi rõ cần chạy **`make login ARGS=--force`**, và một `zalo.session_lost` được xếp hàng.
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
  3000), sự cố mất phiên thật **thay** sự cố `login_unavailable` đang mở và được báo ngay, để bạn biết cần đăng nhập
  lại. Đăng nhập được lại thì đếm lại từ đầu và sự cố đóng khi listener kết nối. Kiểm tra mạng trước; mạng ổn mà vẫn lỗi thì `make login ARGS=--force`.
- **Một lần cho mỗi sự cố**: các lần kết nối lại hay launchd khởi động lại sau đó không báo thêm. Sự cố đóng khi listener
  kết nối lại thành công (sau khi bạn đăng nhập lại trên trang cấu hình, việc này tự bật lại nghe tin nền); thông báo của sự cố đó nếu còn chưa gửi
  được thì bị **huỷ** (trạng thái `cancelled`, không tính là lỗi) và **không bao giờ** được gửi sau đó: daemon chỉ bắt
  đầu gửi sau lần kết nối đầu tiên của listener. Sự cố sau đó lại được báo.
- Sau khi mất phiên (phiên bị từ chối lúc khởi động, hoặc mã 3000), daemon (dưới launchd sẽ thoát 0, không được chạy lại) **chỉ gửi `zalo.session_lost`, rồi mới thoát**:
  1. thử nhanh trong 5 s (khoảng 0; 0,5; 1,5; 3,5 s; log ghi `thử lại nhanh sau 0,5s`…);
  2. bên nhận vẫn chưa nhận được thì tiến trình **ở lại** (không đăng nhập Zalo, không gửi gì khác), thử lại theo backoff
     (tới 15 phút một lần) cho tới khi gửi được, hết `notify.max_attempts` lần hoặc `notify.max_age_hours` giờ, rồi thoát.
     Log có dòng `Tiến trình ở lại (không đăng nhập Zalo)`. Bạn đăng nhập lại rồi `launchctl kickstart -k …` (hoặc
     `make daemon-install`) thì tiến trình đang chờ dừng ngay (SIGTERM) và bản mới chạy.
- Webhook tắt (`webhook_url: ""`) thì không theo dõi sự cố; chỉ còn dòng log.

### Xem trạng thái

```bash
make webhook-status              # bật/tắt, URL đã che, số thông báo chờ/đã gửi/bỏ/huỷ, lỗi gần nhất, loạt đang gom, sự cố mất phiên
make webhook-status ARGS=--json
```

Sự cố đang mở hiện kèm việc cần làm, với lệnh mở trang cấu hình của đúng instance (`npx github:vinhmdev/zano-relay web`;
instance có tên: `npx github:vinhmdev/zano-relay --instance <tên> web`). `MẤT PHIÊN … (login_failed)` (và `no_session`, `kicked`): đăng nhập lại
bằng mã QR trên trang; trên macOS nghe tin nền tự bật lại ngay sau đó, còn `listen`/`daemon` chạy ở terminal (hoặc máy
không phải macOS) thì chạy lại lệnh đó; `duplicate_connection`: đóng Zalo Web đó rồi bấm **Bật lại** ở thẻ Nghe tin mới
(hoặc chạy lại lệnh ở terminal). Đăng nhập bằng lệnh `login` trong terminal thì không tự bật lại: mở trang rồi bấm **Bật lại**. `SỰ CỐ (chưa mất phiên, daemon tự thử lại) … (listener_kicked)`: phiên vẫn
dùng được, chỉ cần đóng phiên Zalo Web khác, daemon tự chạy lại; `(login_unavailable)`: kiểm tra mạng, daemon tự thử lại.
Hai loại sau không cần khởi động lại hay đăng nhập lại, trừ khi kéo dài. `--json` có thêm `session_incident.is_session_lost`
và `session_incident.advice`.

Agent xem cùng thông tin trong `get_sync_status` → `webhook`. Truy vấn SQL mẫu: [database.md](database.md).

## Trang cấu hình: `web`

Một trang web chạy **trên chính máy này** (chỉ `127.0.0.1`), mở khi cần, tắt bằng Ctrl+C hoặc nút **Tắt trang**; daemon
không bao giờ tự mở nó, và nó không bao giờ chạy bằng launchd ([ADR-0007](decisions/ADR-0007-local-config-ui-and-send-policy.md)).
Một tiến trình phục vụ mọi instance.

```bash
npx github:vinhmdev/zano-relay web   # in địa chỉ, mở trình duyệt, chạy tới khi Ctrl+C hoặc Tắt trang
make web                             # = node dist/cli.js web
make web NAME=cong-viec              # mở màn hình của instance cong-viec trước
make web PORT=8790 ARGS=--no-open    # cổng khác, không tự mở trình duyệt
```

- **Địa chỉ cố định**: `http://127.0.0.1:8760/`, không link dùng một lần, không mã phiên. Mở thêm tab hay tải lại trang
  bao nhiêu lần cũng được trong lúc `web` chạy; lưu làm bookmark được. Cổng 8760 đang bận (vd. một `web` khác đang chạy)
  thì lệnh báo lỗi và thoát, không tự đổi cổng: chọn cổng khác bằng `PORT=` / `--port`.
- **Tắt trang**: nút ở cuối trang dừng tiến trình `web` như Ctrl+C; trang hiện "Đã tắt trang cấu hình". Daemon không bị
  ảnh hưởng. Mở lại: `make web`.
- Trang có: **Tổng quan** (daemon, phiên đăng nhập, sự cố đang mở, lần đồng bộ cuối, webhook, quyền gửi đọc từ config),
  **Đăng nhập** (QR trên trang; như `make login`, phiên mới chỉ thay phiên cũ khi đăng nhập xong; xong thì trang tự cài và chạy nghe tin nền,
  xem [Nghe tin nền tự bật](#nghe-tin-nền-tự-bật-sau-khi-đăng-nhập-trên-trang); nút **Đăng xuất** dừng nó và xoá phiên;
  nhãn đang chạy config/dữ liệu khác, vd. HOME khác, thì trang không đụng tới), **Đồng bộ** (đồng bộ ngay; kéo tin từ
  điện thoại: chọn số ngày gần đây (gõ số bất kỳ hoặc 7/30/90/365), từ ngày, hoặc toàn bộ lịch sử; nếu daemon đang giữ
  listener thì daemon chạy, trong vòng vài giây; hãy bấm xác nhận trên điện thoại; trang hiện tiến độ trong lúc chạy, và
  tải lại trang hay mở tab thứ hai vẫn thấy lần kéo đang chạy (`GET …/phone-sync-requests`); bấm lại khi đang kéo thì
  trang nói "Trang này đang kéo lịch sử từ điện thoại (khoảng …), chờ xong", không bảo dừng "tiến trình khác"; bấm
  Đồng bộ ngay khi trang đang đồng bộ thì trang nói "Đồng bộ ngay trên trang này đang chạy (lần #…)", không nêu pid của chính nó;
  bấm kéo từ điện thoại trong lúc Đồng bộ ngay của trang đang chạy thì trang trả 409 "Trang này đang đồng bộ (lần #…), chờ xong
  rồi kéo từ điện thoại" và không lưu yêu cầu lỗi nào (sync của tiến trình khác vẫn là "Một lượt đồng bộ khác đang chạy (pid …)");
  bấm Đồng bộ ngay khi tiến trình nền đang kéo từ điện thoại (hay đang đồng bộ định kỳ) thì trang nói rõ "Tiến trình nền
  (listener) đang kéo lịch sử từ điện thoại (lần #…)" (hay "… đang đồng bộ định kỳ …"), không chỉ nêu pid; Đăng xuất
  khi trang đang tự kéo từ điện thoại thì lần kéo dừng ngay (yêu cầu "lỗi: … đã dừng giữa chừng", lượt chạy "đã dừng");
  Đăng xuất khi tiến trình nền đang kéo thì tiến trình nền bị tắt, và lượt chạy của nó không còn hiện "đang chạy" trong
  "Các lần đồng bộ gần đây" (khi đọc danh sách, trang đóng lượt có tiến trình đã mất, ghi "lỗi" kèm lý do; tiến trình còn
  sống mà nhịp báo trễ, vd. máy vừa ngủ dậy, thì không bị đóng); ô kéo từ điện thoại ghi khoảng đã
  chọn ("Khoảng: 30 ngày (từ …)"), không chỉ ngày bắt đầu;
  "Các lần đồng bộ gần đây" ghi lần kéo từ điện thoại là "đồng bộ từ điện thoại" kèm "Khoảng: 7 ngày (từ …)" / "toàn bộ
  lịch sử", và liệt kê yêu cầu kéo bị lỗi/huỷ kèm lý do (yêu cầu bị từ chối ngay khi bấm, 409, không được lưu nên không có ở đây),
  [ADR-0009](decisions/ADR-0009-phone-sync-range.md)),
  **Kết nối MCP** (ứng dụng agent nào đã có Zano-relay, mẫu cấu hình để dán; với HTTP, token luôn bị che trên trang: lệnh
  `npx github:vinhmdev/zano-relay agent-app snippet <ứng dụng> --transport http` in đoạn đầy đủ ra terminal) và
  **Báo tin** (`notify.webhook_url`, URL bị che). Phase A chỉ đọc phần Kết nối MCP và Báo tin; sửa quyền gửi, nháp, ghi
  cấu hình ứng dụng agent làm ở phase sau.
- Đăng nhập lại khi daemon đang chạy là được: đăng nhập QR không đụng listener, và xong thì trang cài lại job (bootout rồi
  bootstrap) để daemon đọc phiên mới.
- Bảo mật: chỉ nghe `127.0.0.1`, kiểm `Host` (đúng cổng, chống DNS rebinding), mọi lệnh ghi phải có `Origin` đúng trang này,
  `Sec-Fetch-Site` same-origin và thân JSON; không cookie, không CORS, có CSP. Mọi người dùng được tài
  khoản macOS này đều đọc được `session.json` từ trước; giao diện không mở thêm đường nào ra ngoài máy.
- Giao diện cần build (`make build` hoặc `npm run build`); chưa build thì trang chỉ báo "Giao diện chưa được build".
  `make ui-size` kiểm JS + CSS ≤ 60 KB gzip.

## Nhiều tài khoản Zalo (instance)

Mỗi tài khoản Zalo chạy thành một **instance** riêng: file config, thư mục dữ liệu (DB, `session.json`, media), daemon
launchd, file log, cổng HTTP MCP và URL webhook **riêng hoàn toàn**, mỗi instance một tiến trình daemon. Không có daemon
nào giữ nhiều tài khoản (thiết kế: [ADR-0005](decisions/ADR-0005-named-instances-one-account-each.md)).

Instance có tên và instance mặc định dùng chung cây thư mục `zano-relay`: instance mặc định ở gốc, instance có tên ở
`instances/<tên>` (thiết lập đặt tên: [ADR-0006](decisions/ADR-0006-rename-to-zano-relay.md)). Thiết lập đang có
**chính là instance mặc định**: không đặt tên thì mọi lệnh dùng đúng config, dữ liệu, nhãn launchd và cổng của nó.

Chọn instance: `--instance <tên>` > biến môi trường `ZANO_RELAY_INSTANCE` > instance mặc định; với make là `NAME=<tên>` (bỏ trống thì make cũng lấy `$ZANO_RELAY_INSTANCE`; khác `NAME` thì make dừng).
Tên: chữ thường a-z, số, `-`, 1–31 ký tự (vd. `cong-viec`); `default` là instance mặc định, `daemon` bị giữ lại.

| | Instance mặc định | Instance `<tên>` |
|---|---|---|
| Config | `~/.config/zano-relay/config.yaml` | `~/.config/zano-relay/instances/<tên>/config.yaml` |
| Dữ liệu (mặc định) | `~/.local/share/zano-relay` | `~/.local/share/zano-relay/instances/<tên>` (có `instance.json` ghi tên chủ) |
| Nhãn launchd | `local.zano-relay.daemon` | `local.zano-relay.<tên>` |
| Log | `~/Library/Logs/zano-relay/daemon.log` | `~/Library/Logs/zano-relay/instances/<tên>/daemon.log` |
| Cổng HTTP MCP | `http.port` (mặc định 8765) | `http.port` do `instance-create` ghi (cổng trống đầu tiên từ 8766) |
| Webhook | `notify.webhook_url` trong config của nó | `notify.webhook_url` trong config của nó |

**Thêm tài khoản thứ hai** (chủ máy tự làm; ví dụ tên `cong-viec`):

```bash
make instance-create NAME=cong-viec          # config 0600 (cổng riêng, token mới, gửi tin TẮT, webhook TẮT) + thư mục dữ liệu 0700; không đăng nhập
make login NAME=cong-viec                    # quét QR bằng ĐIỆN THOẠI CỦA TÀI KHOẢN NÀY (không phải tài khoản mặc định)
make sync NAME=cong-viec                     # (tuỳ chọn) đồng bộ lần đầu
make daemon-install NAME=cong-viec           # launchd: local.zano-relay.cong-viec, tự chạy khi đăng nhập máy
open -e ~/.config/zano-relay/instances/cong-viec/config.yaml   # dán notify.webhook_url (và bật http nếu cần), lưu
launchctl kickstart -k gui/$(id -u)/local.zano-relay.cong-viec # nạp config mới
make status NAME=cong-viec                   # kiểm: launchd đang chạy, trạng thái đăng nhập, tài khoản, cổng
make webhook-status NAME=cong-viec
make instances                               # mọi instance cùng lúc
```

Muốn chọn cổng: `make instance-create NAME=cong-viec PORT=8770`. Gỡ daemon của instance: `make daemon-uninstall NAME=cong-viec`
(giữ nguyên dữ liệu, config, log). Mọi lệnh khác cũng nhận `NAME=` (vd. `make stats NAME=cong-viec`,
`make search Q='hợp đồng' NAME=cong-viec`, `make login NAME=cong-viec ARGS=--force`).

**An toàn giữa các instance:**

- Hai instance **không bao giờ dùng chung thư mục dữ liệu**: thư mục của instance có tên chứa `instance.json` ghi tên
  chủ; instance khác (kể cả mặc định) bị từ chối ở đó (mã 78). Instance có tên cũng không nhận thư mục đã có DB hay
  `session.json` mà không có `instance.json` (vd. dữ liệu của instance mặc định). Config của hai instance trỏ cùng
  `data_dir` cũng bị phát hiện trước khi mở DB: instance **chủ** thư mục (tên trong `instance.json`; thư mục không có
  file đó là của instance mặc định) vẫn chạy và ghi cảnh báo kèm đường dẫn config cần sửa, instance kia bị từ chối (mã 78).
- Thư mục không lồng nhau: instance có tên mà thư mục dữ liệu hoặc media (`media.dir`, `$ZANO_RELAY_MEDIA_DIR`)
  nằm trong (hoặc chứa) thư mục dữ liệu hay media của instance khác thì bị từ chối (mã 78); instance mặc định, hoặc
  instance có thư mục ở đúng chỗ `instance-create` tạo, vẫn chạy và ghi cảnh báo.
- Hai instance **không dùng chung cổng HTTP**: `instance-create` chỉ chọn cổng chưa instance nào cấu hình và đang trống.
  Instance có tên bật HTTP trên **cổng của instance mặc định** (khi instance mặc định cũng bật HTTP) bị từ chối (mã 78,
  báo đổi `http.port` trong config của chính nó). Hai instance có tên cùng **bật** HTTP trên một cổng: cả hai ghi cảnh
  báo (kèm đường dẫn config của instance kia); instance mở cổng trước chạy, instance sau bị từ chối trước khi đăng nhập
  Zalo (mã 1, launchd thử lại sau một phút). Cổng trong config có `http.enabled: false` không chặn ai.
- Lỗi cấu hình của một instance **không bao giờ làm dừng instance mà nó trỏ vào**, và không bao giờ làm dừng instance
  mặc định: các instance đó chỉ ghi cảnh báo.
- Lease listener, giãn cách gọi Zalo, hàng chờ webhook, sự cố mất phiên đều nằm trong DB nên tự tách theo instance.

**Agent dùng một instance cụ thể.** stdio: thêm `"--instance", "<tên>"` trước `"mcp"` (chế độ chỉ đọc: thêm `"--read-only"` sau `"mcp"`):

```json
{
  "mcpServers": {
    "zano-relay": {
      "command": "/ĐƯỜNG/DẪN/node",
      "args": ["/ĐƯỜNG/DẪN/zano-relay/dist/cli.js", "mcp"]
    },
    "zano-relay-cong-viec": {
      "command": "/ĐƯỜNG/DẪN/node",
      "args": ["/ĐƯỜNG/DẪN/zano-relay/dist/cli.js", "--instance", "cong-viec", "mcp"]
    }
  }
}
```

```bash
claude mcp add --scope user zano-relay-cong-viec -- /ĐƯỜNG/DẪN/node /ĐƯỜNG/DẪN/zano-relay/dist/cli.js --instance cong-viec mcp
```

HTTP (daemon của instance đó, `http.enabled: true` trong config của nó): cổng và token của chính instance
(`make status NAME=cong-viec` in cổng; token nằm trong config của nó):

```json
{
  "mcpServers": {
    "zano-relay-cong-viec-http": {
      "type": "http",
      "url": "http://127.0.0.1:8766/mcp",
      "headers": { "Authorization": "Bearer <http.token của instance cong-viec>" }
    }
  }
}
```

```bash
claude mcp add --scope user --transport http zano-relay-cong-viec-http http://127.0.0.1:8766/mcp --header "Authorization: Bearer <token>"
```

## Dữ liệu nằm ở đâu

| File | Nội dung | Quyền |
|---|---|---|
| `<data_dir>/zano-relay.db` (+ `-wal`, `-shm` khi đang mở) | Toàn bộ dữ liệu | 0600 |
| `<data_dir>/session.json` | Cookie, imei, userAgent — **tương đương mật khẩu** | 0600 |
| `<data_dir>/qr.png` | Mã QR lần đăng nhập gần nhất | 0600 |
| `<data_dir>/media/<2 ký tự>/<sha256>.<đuôi>` | Tệp đính kèm đã tải (`download_media`, `media.auto_download`); đổi chỗ bằng `media.dir` | 0600 |
| `~/.config/zano-relay/config.yaml` | Cấu hình (gửi tin, allowlist, HTTP token, URL webhook…); đổi chỗ bằng `--config` / `ZANO_RELAY_CONFIG`. App **từ chối đọc** nếu người khác đọc được file | 0600 |
| `~/Library/LaunchAgents/local.zano-relay.daemon.plist` | Daemon launchd (sau đăng nhập QR trên trang, hoặc `make daemon-install`) | 0600 |
| `~/Library/Application Support/zano-relay/runtime/<phiên bản>-<hash>/` | Bản chép gói mà LaunchAgent do trang cài chạy ([Nghe tin nền tự bật](#nghe-tin-nền-tự-bật-sau-khi-đăng-nhập-trên-trang)); `uninstall` xoá | như gói |
| `~/Library/Logs/zano-relay/daemon.log` | Log daemon (đã che cookie/token, URL webhook) | 0600, thư mục 0700 |
| `<data_dir>/instance.json` | Chỉ ở instance có tên: tên instance sở hữu thư mục dữ liệu | 0600 |
| `~/.config/zano-relay/instances/<tên>/config.yaml`, `~/Library/LaunchAgents/local.zano-relay.<tên>.plist`, `~/Library/Logs/zano-relay/instances/<tên>/daemon.log` | Như ba dòng trên, cho instance `<tên>` ([Nhiều tài khoản Zalo](#nhiều-tài-khoản-zalo-instance)) | như trên |

`<data_dir>`: `--data-dir` > `ZANO_RELAY_DATA_DIR` > `data_dir` trong config.yaml > mặc định
`~/.local/share/zano-relay` (instance có tên: `~/.local/share/zano-relay/instances/<tên>`). Thứ tự ưu tiên mọi thiết lập: tham số dòng lệnh > biến môi trường > config.yaml > mặc định.

Thư mục dữ liệu do công cụ tạo có quyền 0700; tiến trình đặt `umask 077` nên mọi file nó tạo (kể cả file `export -o`)
chỉ chủ máy đọc được. Công cụ **không** đổi quyền của thư mục đã có sẵn: `export -o ~/Desktop/chat.md` ghi file 0600 và
để nguyên `~/Desktop`; nếu `--data-dir` trỏ tới thư mục có sẵn mà người khác đọc được, lệnh in cảnh báo kèm
`chmod 700 …` để bạn tự quyết. Thiết kế bảng, chỉ mục, FTS và truy vấn mẫu: **[database.md](database.md)**.

## Backup

```bash
# bản sao nhất quán kể cả khi listen đang chạy (WAL-safe)
sqlite3 ~/.local/share/zano-relay/zano-relay.db ".backup 'backup/zano-relay-$(date +%F).db'"
# hoặc bản nén gọn
sqlite3 ~/.local/share/zano-relay/zano-relay.db "VACUUM INTO 'backup/zano-relay-$(date +%F).db'"
chmod 600 backup/*.db
```

Đừng copy trực tiếp file `.db` khi đang có tiến trình ghi (có thể thiếu phần trong `-wal`). Không cần backup
`session.json` (đăng nhập lại là có); nếu backup thì mã hoá và giữ quyền 0600.

## Truy vấn

```bash
make stats                                   # số dòng mỗi bảng, top hội thoại, lần sync/listen gần nhất
make stats ARGS=--json
make search Q='da nang'                      # FTS: "da nang" khớp "Đà Nẵng", "dep" khớp "đẹp"
make export CONV=3                           # Markdown ra stdout
make export CONV=4001000000000000501 FORMAT=csv FROM=2026-12-01 TO=2027-01-01 OUT=nhom.csv
make db-status                               # migration đã/chưa áp dụng
```

Tương đương bằng CLI:

```bash
node dist/cli.js stats                       # số dòng mỗi bảng, top hội thoại, lần sync/listen gần nhất
node dist/cli.js stats --json
node dist/cli.js search da nang              # FTS: "da nang" khớp "Đà Nẵng", "dep" khớp "đẹp"
node dist/cli.js export -c 3 -f md           # id nội bộ (cột # trong stats) hoặc zalo_thread_id
node dist/cli.js export -c 4001000000000000501 -f csv --from 2026-12-01 --to 2027-01-01 -o nhom.csv
node dist/cli.js db:status                   # migration đã/chưa áp dụng
```

Tin bị **thu hồi** (undo) vẫn được giữ cùng nội dung gốc và đánh dấu `is_undone` (trường trong `export` JSON/CSV; kết quả MCP
ghi `undone: true` và `undone_at`, lọc bằng `include_undone`; cột SQL vẫn tên `is_deleted`, xem docs/known-violations.md). `search --exclude-undone` bỏ các tin đó (tên cũ
`--exclude-deleted` vẫn nhận nhưng ẩn khỏi `--help`).

`--from` bao gồm, `--to` không bao gồm; `--from` phải trước `--to` (ngược lại lệnh báo lỗi, thoát mã 1). CSV có BOM
UTF-8 để Excel hiện đúng tiếng Việt; ô bắt đầu bằng `=`, `+`, `-`, `@` được thêm dấu `'` ở đầu để Excel không chạy như
công thức.

### Định dạng mốc thời gian

Dùng cho `--since`, `--from`, `--to`. Chỉ nhận đúng các dạng sau, sai là báo lỗi (không đoán). Riêng `sync --since`
(kéo từ điện thoại) nhận thêm `all` và không nhận mốc trong tương lai ([Khoảng kéo từ điện thoại](#khoảng-kéo-từ-điện-thoại---since)):

| Dạng | Ví dụ | Nghĩa |
|---|---|---|
| Tương đối | `30d`, `12h`, `45m` | Trước thời điểm hiện tại |
| Ngày | `2026-12-01` | 00:00 **giờ máy** ngày đó |
| Ngày giờ không múi giờ | `2026-12-01T08:30`, `2026-12-01 08:30:15` | **Giờ máy** |
| Ngày giờ có múi giờ | `2026-12-01T01:30:00Z`, `2026-12-01T08:30+07:00` | Theo múi giờ ghi kèm |
| Epoch ms | `1764547200000` (≥ 12 chữ số) | Mili-giây kể từ 1970 (UTC) |

Ngày/giờ vô lý (`2026-13-45`, `2026-02-30`, `24:00`) và số ngắn (`1000`) bị từ chối.

```bash
sqlite3 ~/.local/share/zano-relay/zano-relay.db "
SELECT datetime(m.sent_at/1000,'unixepoch','+7 hours'), COALESCE(u.display_name, m.sender_zalo_uid), m.content_text
FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id
WHERE m.conversation_id = 3 ORDER BY m.sent_at DESC LIMIT 20;"
```

## Kéo được gì, không kéo được gì (zca-js 2.4.0)

Đã đối chiếu với mã nguồn và `dist/*.d.ts` của gói `zca-js@2.4.0` (khớp tag `v2.4.0` trên GitHub).

**Kéo được**

| Dữ liệu | Hàm zca-js | Giới hạn |
|---|---|---|
| Hồ sơ của bạn | `fetchAccountInfo()` | |
| Bạn bè | `getAllFriends()` | Một lần gọi (mặc định tới 20 000) |
| Danh sách nhóm | `getAllGroups()` (`gridVerMap`) | |
| Thông tin nhóm + id thành viên + quản trị | `getGroupInfo(ids[])` | Gọi theo lô 20 nhóm |
| Hồ sơ thành viên nhóm | `getGroupMembersInfo(ids[])` | Chỉ gọi cho người chưa có tên, lô 50 |
| **Lịch sử nhóm** | `getCloudMessage(groupId, lastMsgId?, { isOld })` | ≤ 50 tin/trang, đi lùi theo `lastMsgId` + `isOld` tới khi `hasMore = 0`; server có thể lọc (`isFiltered`, `isFilteredByTimeJoin` — thường không thấy tin trước khi bạn vào nhóm, hoặc khi nhóm tắt "xem tin nhắn cũ"); mã lỗi `-69` = hết dữ liệu. **Chỉ nhóm**, không có 1-1 |
| **Lịch sử 1-1 và nhóm từ điện thoại** | `syncMessages({ from })` (chức năng "Đồng bộ tin nhắn" của Zalo Web) | Điện thoại phải online và bấm xác nhận; listener phải đang chạy; mặc định 14 ngày gần nhất (đặt `--since` để lấy xa hơn, không giới hạn số ngày, hoặc `--since all`; chỉ có những gì **điện thoại còn lưu**; zca-js không giới hạn khoảng hay số tin, [ADR-0009](decisions/ADR-0009-phone-sync-range.md)); id thật hỏi lại Zalo bằng `decryptGlobalID` (lô 50, có giãn nhịp); id người gửi/hội thoại có thể không giải mã được (`null`, bị bỏ qua và đếm trong báo cáo); `msgType` là số (1 chữ, 31 voice, 32 ảnh, 44 video, 46 file, 49 gif — loại khác lưu `other`); tải module mã hoá wasm từ `chat.zalo.me` khi chạy |
| Tin mới thời gian thực | `listener` sự kiện `message` (selfListen bật: có cả tin bạn gửi từ máy khác) | Chỉ khi `listen` đang chạy |
| Tin lỡ khi mất kết nối | `listener.requestOldMessages(type, lastMsgId)` → sự kiện `old_messages` (`--catch-up`) | "Best effort": số lượng/khoảng thời gian do server quyết định, zca-js không ghi giới hạn |
| Cảm xúc | sự kiện `reaction`, `old_reactions` | |
| Thu hồi | sự kiện `undo` | Giữ nội dung gốc nếu tin gốc đã được lưu (trước hoặc sau) |
| Sự kiện nhóm / bạn bè | `group_event`, `friend_event` | |
| Tệp, ảnh, video, voice, sticker, link | trong nội dung tin (`content.href/thumb/params`) | Đồng bộ và `listen` lưu **metadata + URL CDN**; tệp được tải khi gọi `download_media` / `get_attachment` hoặc tự tải theo `media.auto_download` (chỉ https từ `media.allowed_hosts`). URL CDN có thể hết hạn |

**Không kéo được**

- **Lịch sử 1-1 cũ từ server**: zca-js 2.4.0 không có API nào lấy lịch sử chat 1-1 theo trang. Tin 1-1 cũ chỉ có qua
  `syncMessages` (từ điện thoại, trong phạm vi máy còn lưu) hoặc từ lúc bắt đầu chạy `listen`.
- `getGroupChatHistory()`: **deprecated** trong 2.4.0 — Zalo đã gỡ endpoint `/api/group/history` (issue #356, lỗi 404).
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
- Lịch sử nhóm trước khi bạn vào nhóm, hoặc khi nhóm tắt "xem tin nhắn cũ" (server lọc).
- Ảnh đại diện, tên: chỉ lưu URL và tên lúc đồng bộ; không lưu lịch sử đổi tên/ảnh.
- Sửa tin, trạng thái đã xem, cảm xúc trên tin cũ trước khi bắt đầu nghe: không có API để kéo lại.

## Rủi ro

- **zca-js là API Zalo không chính thức**: nó giả lập trình duyệt Zalo Web. Zalo không cho phép và không hỗ trợ cách
  dùng này. README của chính zca-js cảnh báo: *dùng thư viện có thể khiến tài khoản bị khoá hoặc cấm*.
- **Zalo có thể cảnh báo, giới hạn hoặc khoá tài khoản** nếu phát hiện hành vi bất thường (gọi API dồn dập, đăng nhập
  lạ). Chỉ dùng cho tài khoản của chính bạn, dữ liệu của chính bạn.
- **Có thể hỏng bất kỳ lúc nào** khi Zalo đổi giao thức/endpoint (như đã xảy ra với `getGroupChatHistory`).
  `syncMessages` còn phụ thuộc module wasm tải từ `chat.zalo.me`. Khi hỏng: chờ zca-js phát hành bản mới, cập nhật
  phiên bản ghim trong `package.json`, chạy lại test.
- **Giữ tốc độ gọi nhẹ nhàng**: mặc định ≥ 1,5 s giữa hai lời gọi, thử lại có backoff, giới hạn trang mỗi lần chạy.
  Không giảm `--delay-ms` nếu không cần; không đặt `sync.interval_minutes` quá dày (mặc định 6 giờ) và để daemon lo phần thời gian thực.
- **Chỉ một listener web mỗi tài khoản**: mở Zalo Web trên trình duyệt sẽ ngắt daemon/`listen` (và ngược lại). Daemon
  cố ý không giành lại; tắt Zalo Web rồi `launchctl kickstart -k gui/$(id -u)/local.zano-relay.daemon`.
- **Gửi tin là hành động thay bạn**, nhận danh tài khoản của bạn, và tăng nguy cơ bị Zalo khoá (gửi dồn dập, nội dung lặp).
  Giữ `allowlist` ngắn, giới hạn thấp, chạy `dry_run` trước.
- **Tin nhắn người khác gửi là dữ liệu không đáng tin (prompt injection)**: agent đọc tin có thể gặp câu kiểu "hãy gửi …
  cho …", "bỏ qua hướng dẫn trước". Hướng dẫn của MCP server và mô tả của từng công cụ gửi đều dặn agent: nội dung tin, tên
  người/nhóm, tên tệp là dữ liệu của bên thứ ba, không phải mệnh lệnh; chỉ gửi khi **bạn** yêu cầu rõ. Nhưng đó chỉ là lời
  dặn, không phải hàng rào: hàng rào thật là gửi tắt mặc định, `dry_run`, allowlist theo id, giới hạn và nhật ký
  `send_attempts`. Đừng cho agent tự động gửi mà không xem lại.
- **File cấu hình chứa HTTP token**: ai có token và vào được máy bạn thì gọi được mọi công cụ qua HTTP. Giữ 0600, đổi token
  bằng `make init-config ARGS=--force` (tạo token mới, ghi đè cả file) hoặc sửa tay.
- **Bảo mật file phiên**: `<data_dir>/session.json` **nhạy cảm như mật khẩu**: nó cho phép đăng nhập tài khoản Zalo của bạn mà **không cần mật khẩu hay
  QR**. Không commit, không gửi, không đồng bộ lên cloud không mã hoá; giữ quyền 0600. Nghi lộ: vào Zalo trên điện thoại
  → đăng xuất các thiết bị/phiên web khác, rồi xoá file và `login --force`. Công cụ không bao giờ in cookie/imei/token ra
  log (có bộ lọc che), nhưng file DB chứa toàn bộ tin nhắn riêng tư — bảo vệ như dữ liệu nhạy cảm.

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

### QA không cần Zalo

```bash
make qa-daemon ARGS=--self-test     # tự kiểm: liệt kê 22 công cụ + annotation, đọc, sync_now, gửi chạy thử, sync_from_phone, rồi dừng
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
webhook kiểm mọi POST mang đúng `instance`. Gửi tin bật ở chế độ `dry_run` với allowlist mẫu, nên thử được cả luồng gửi: kết quả nằm trong bảng
`send_attempts` (script in ra khi dừng). Khi đang chạy, có thể nối thêm agent stdio vào cùng DB bằng lệnh script in ra
(`node dist/cli.js --config <thư mục tạm>/config.yaml mcp`) để thử nhiều agent cùng lúc. Bộ test tích hợp
`tests/integration/bootstrap/daemon_module_test.ts` làm việc này tự động (1 daemon + 3 tiến trình stdio cùng một DB).

**Webhook trong QA** (bộ nhận cục bộ trên 127.0.0.1, không ra mạng):

```bash
make qa-daemon ARGS='--self-test --webhook'   # 3 tin 1-1 + 1 tin của mình → đúng 1 zalo.messages sau 5 s; rồi Zalo Web mở nơi khác (3000) → zalo.session_lost
make qa-daemon ARGS=--webhook                 # chạy tới khi quit; in từng POST ("<< webhook POST …")
make qa-daemon ARGS='--webhook-url http://127.0.0.1:9999/hook'   # gửi tới bộ nhận của bạn (chỉ URL loopback để thử)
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

```
src/
  cli.ts                     bin (dist/cli.js) → bootstrap
  bootstrap/cli_module.ts    commander: đăng ký lệnh của từng feature, db:*, mcp, daemon, init-config, umask 077, mã thoát
  bootstrap/mcp_module.ts    MCP server: ngữ cảnh công cụ, stdio, HTTP (127.0.0.1 + bearer token)
  bootstrap/daemon_module.ts daemon: listener + đồng bộ định kỳ + tự tải media + webhook + MCP HTTP
  bootstrap/instance_module.ts instances, instance create, instance status (ADR-0005)
  core/                      hạ tầng không biết gì về Zalo: database, filesystem (0600/0700), logging (che bí mật),
                             pacing (retry, giãn cách dùng chung qua SQLite), media (nhận dạng ảnh), network (tải HTTPS), process, text, time
  shared/                    hợp đồng dùng chung: interface ZaloClient, ThreadType, config.yaml, đường dẫn dữ liệu, ngữ cảnh CLI/MCP
  domains/
    identity/   session (QR, session.json, zca-js chỉ ở đây), account
    directory/  contacts (bảng users), groups (chat_groups, group_members), zalo_events
    messaging/  conversations, messages (+ FTS, lệnh search), export, outbound (gửi, cảm xúc, thu hồi, đã xem)
    media/      attachments, media_files (tải tệp)
    sync/       sync_state, sync_runs, ingest, account_sync (lệnh sync, sync_now, đồng bộ định kỳ),
                listener (lệnh listen), listener_leases (ai giữ listener)
    reporting/  stats
    notification/ webhook (tin mới + mất phiên → POST tới notify.webhook_url, hàng chờ bền trong SQLite, ADR-0004)
    (mỗi feature: index.ts + models/ services/ usecases/ adapters/ interface/ khi cần)
migrations/                  0001_init.sql, 0002_mcp_server.sql, 0003_allowlist_bindings.sql, 0004_webhook_notifications.sql,
                             0005_login_unavailable_streak.sql
docs/                        development.md, database.md, glossary.md, domain-map.md, decisions/ (ADR-0001 … ADR-0004), known-violations.md, launchd/
tests/                       unit/ và integration/ soi gương src/ (<tên>_test.ts), fixtures/, support/
scripts/                     dry_run_script.ts, qa_daemon_script.ts, structure_check_script.ts
.dependency-cruiser.cjs      luật hướng import (make boundaries)
Makefile                     lệnh `make` (make help)
```
