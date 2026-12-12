# Trang cấu hình Zano-relay (`apps/config_ui`)

Trang web cục bộ của `zano-relay web` ([ADR-0007](../../docs/decisions/ADR-0007-local-config-ui-and-send-policy.md) §15):
Preact 10 + `@preact/signals` + TypeScript, build bằng Vite ra `dist/ui/` ở gốc repo (`index.html`, một file JS và
một file CSS có hash). API duy nhất là hợp đồng [`contracts/config_ui_api.openapi.yaml`](../../contracts/config_ui_api.openapi.yaml).

Giai đoạn A: chọn instance, Tổng quan, Đăng nhập (QR), Đồng bộ, Kết nối (chỉ xem: app agent, đoạn cấu hình MCP có che
token, nút Sao chép cho stdio và lệnh terminal in bản đầy đủ cho HTTP, nơi nhận báo tin có che URL).

## Lệnh

Chạy riêng, không cần cài gì ở gốc repo:

```sh
npm --prefix apps/config_ui ci
npm --prefix apps/config_ui run dev:mock      # trang + API giả trên http://127.0.0.1:5173/ (địa chỉ thường, không ticket)
npm --prefix apps/config_ui run preview:mock  # build thật + API giả + đúng CSP của ADR-0007 §3, cổng 4173
npm --prefix apps/config_ui run check         # kiểu API sinh ra còn khớp + typecheck + test + build + kiểm tra gói
```

| Lệnh | Làm gì |
|---|---|
| `build` | `vite build` → `../../dist/ui/` (xoá thư mục đó trước) |
| `typecheck` | `tsc --noEmit` cho toàn bộ, rồi riêng `src/` chỉ với kiểu trình duyệt (không có kiểu Node) |
| `test` | Vitest + Testing Library + jsdom |
| `size` | `scripts/ui_bundle_check_script.ts`: đúng 1 JS + 1 CSS, JS + CSS ≤ 60 KB gzip, không có script/style nội tuyến, không lọt mã giả |
| `generate:api` | sinh lại `src/generated/config_ui_api.ts` từ hợp đồng (`openapi-typescript`) |
| `check:api` | báo lỗi nếu file sinh ra không khớp hợp đồng |
| `check:source` | `scripts/ui_source_check_script.ts`: luật import (xem dưới) |

## API giả (mock)

`tests/support/config_ui_api_fake.ts` là bản giả có trạng thái của hợp đồng, dùng chung cho `dev:mock`/`preview:mock`
(plugin Vite, chỉ chạy trong tiến trình Node của Vite, không vào gói) và cho test. Dữ liệu ở
`tests/fixtures/config_ui_api_fixture.ts`.

- Không ticket, không token (ADR-0007 §3 sửa ngày 10/12/2026): mở thẳng `http://127.0.0.1:5173/`. Mọi lệnh ghi phải là
  JSON (415 nếu không), như máy chủ thật.
- **Tắt trang** (`POST /shutdown`) tắt API giả như tắt `zano-relay web`: trang hiện "Đã tắt trang cấu hình". Bật lại:
  `http://127.0.0.1:5173/__mock/start`.
- Instance `default`: đã đăng nhập; Đăng nhập lại hỏi xác nhận (`force`), rồi QR chờ quét → đã quét → thành công, có nút
  khởi động lại tiến trình nền.
- Instance `cong-viec`: chưa đăng nhập, có sự cố mất phiên; lần QR đầu hết hạn, "Tạo mã mới" thì thành công; không có
  launchd nên không có nút khởi động lại.
- Instance `hong`: cấu hình lỗi, không mở được.
- Đổi tốc độ: `MOCK_LOGIN_STEP_MS` (mặc định 6000), `MOCK_SYNC_RUN_MS` (5000), `MOCK_PHONE_SYNC_STEP_MS` (4000),
  `MOCK_LATENCY_MS` (150).

## Bố cục

```
src/bootstrap/app_module.tsx          gốc ghép nối: adapter → màn hình, instance và tab đang chọn (nhớ trong localStorage)
src/core/http/api_client_adapter.ts   gọi /api/v1 (lệnh ghi luôn là JSON), lỗi theo hợp đồng, máy chủ tắt → màn hình đã tắt
src/shared/format/date_time_format_service.ts  hiển thị thời gian tiếng Việt
src/shared/interface/                 DetailDisclosureScreen (nút Chi tiết hoặc (i) che lệnh, đường dẫn, mã) và CopyButtonScreen
                                      (nút Sao chép): mọi màn hình dùng chung, không hiện code hay đường dẫn dài trên thẻ
src/domains/identity/session/         Đăng nhập (QR, trạng thái, tạo mã mới, khởi động lại tiến trình nền)
src/domains/instance/instances/       bộ chọn instance (mở trước instance `web` được chạy cho), Tổng quan
src/domains/instance/ui_process/      nút Tắt trang, màn hình "Đã tắt trang cấu hình"
src/domains/sync/account_sync/        Đồng bộ ngay, kéo lịch sử từ điện thoại, các lần gần đây
src/domains/integration/agent_apps/   Kết nối MCP (chỉ xem; token không bao giờ tới trang)
src/domains/notification/ping_targets/  Báo tin (chỉ xem, URL đã che)
src/generated/config_ui_api.ts        sinh từ hợp đồng; chỉ adapters/ được import
```

Luật giao diện của chủ dự án (12/12/2026): thẻ nói bằng lời trước, không hiện lệnh, đường dẫn, mã hay khoá cấu hình dài ngay
trên thẻ. Màn hình mới đặt chúng trong `DetailDisclosureScreen` (`kind="collapsed"` dưới một câu, `kind="info"` cạnh một giá
trị, `quickCopy` khi việc cần làm là sao chép lệnh), không tự viết khối code hay nút sao chép riêng. Điều phải thấy trước khi
làm (như "đừng thay cả file") vẫn để ngoài, ngay dưới bước. Một nhóm thẻ gập lại (**Chưa cài trên máy này**) dùng `<details>`.

Màn hình chỉ biết `models/` (kiểu + giao diện cổng); `bootstrap/` đưa adapter thật vào, test đưa bản giả.
`npm run check:source` giữ: `src/` không import gì ngoài `apps/config_ui/src` (nhất là `src/`
của repo), `generated/` chỉ qua `adapters/`, `interface/` không import `adapters/`.
