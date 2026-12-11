# Tìm và xuất tin nhắn

Trang này nói cách xem thống kê, tìm tin và xuất một hội thoại ra tệp từ terminal. Agent làm các việc này qua
[công cụ MCP](mcp-tools.md).

## Xem thống kê

```bash
npx github:vinhmdev/zano-relay stats
npx github:vinhmdev/zano-relay stats --json
```

Lệnh in số dòng mỗi bảng, các hội thoại nhiều tin nhất (cột `#` là id của hội thoại) và các lần đồng bộ, nghe tin gần
nhất. `--top 20` hiện 20 hội thoại thay cho 10.

## Tìm tin

```bash
npx github:vinhmdev/zano-relay search da nang
npx github:vinhmdev/zano-relay search hợp đồng --limit 50 --exclude-undone
```

Gõ không dấu vẫn tìm ra: `da nang` khớp "Đà Nẵng", `dep` khớp "đẹp". Mặc định trả 20 kết quả. `--exclude-undone` bỏ
các tin đã bị thu hồi.

## Xuất một hội thoại

```bash
npx github:vinhmdev/zano-relay export -c 3 -f md
npx github:vinhmdev/zano-relay export -c 4001000000000000501 -f csv --from 2026-12-01 --to 2027-01-01 -o nhom.csv
```

| Tuỳ chọn | Ý nghĩa |
|---|---|
| `-c`, `--conversation` | Bắt buộc. Id của hội thoại (cột `#` trong `stats`) hoặc `zalo_thread_id` |
| `-f`, `--format` | `json` (mặc định), `csv` hoặc `md` |
| `--from` | Từ thời điểm này, tính cả mốc này |
| `--to` | Tới thời điểm này, không tính mốc này. Phải sau `--from` |
| `-o`, `--out` | Ghi ra tệp (quyền 0600). Không có thì in ra màn hình |

Tin đã bị thu hồi vẫn được giữ cùng nội dung gốc, có trường `is_undone` trong tệp JSON và CSV. Tệp CSV có BOM UTF-8 để
Excel hiện đúng tiếng Việt. Ô bắt đầu bằng `=`, `+`, `-`, `@` được thêm dấu `'` ở đầu để Excel không chạy như công thức.

## Định dạng mốc thời gian

Dùng cho `--from`, `--to` và `sync --since`. Zano-relay chỉ nhận đúng các dạng sau, sai là báo lỗi:

| Dạng | Ví dụ | Nghĩa |
|---|---|---|
| Tương đối | `30d`, `12h`, `45m` | Trước thời điểm hiện tại |
| Ngày | `2026-12-01` | 00:00 giờ máy ngày đó |
| Ngày giờ không múi giờ | `2026-12-01T08:30`, `2026-12-01 08:30:15` | Giờ máy |
| Ngày giờ có múi giờ | `2026-12-01T01:30:00Z`, `2026-12-01T08:30+07:00` | Theo múi giờ ghi kèm |
| Epoch ms | `1764547200000` (từ 12 chữ số) | Mili giây kể từ 1970 (UTC) |

Ngày giờ không có thật (`2026-13-45`, `2026-02-30`, `24:00`) và số ngắn (`1000`) bị từ chối. Riêng `sync --since` (kéo
từ điện thoại) nhận thêm `all` và không nhận mốc trong tương lai.

## Truy vấn bằng SQL

Tin nhắn nằm trong tệp SQLite, đọc được bằng `sqlite3` có sẵn trên macOS. Ví dụ 20 tin mới nhất của hội thoại số 3 ở
instance mặc định:

```bash
sqlite3 ~/.local/share/zano-relay/zano-relay.db "
SELECT datetime(m.sent_at/1000,'unixepoch','+7 hours'), COALESCE(u.display_name, m.sender_zalo_uid), m.content_text
FROM messages m LEFT JOIN users u ON u.id = m.sender_user_id
WHERE m.conversation_id = 3 ORDER BY m.sent_at DESC LIMIT 20;"
```

Thiết kế bảng và thêm truy vấn mẫu: [Cơ sở dữ liệu](database.md).
