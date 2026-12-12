# Chuẩn viết tài liệu Zano-relay

Chuẩn này áp cho `README.md`, mọi tệp trong `docs/` và các tệp cộng đồng ở gốc repo. Sửa tài liệu nào thì đối chiếu
với chuẩn này trước khi đẩy lên. Chuẩn rút từ hướng dẫn của GitHub và khung Diátaxis, chỉ giữ phần hợp với một công cụ
dòng lệnh và MCP server nhỏ, một người bảo trì. Nguồn và phần đã bỏ ở cuối tệp.

## Người đọc và ngôn ngữ

| Người đọc | Cần gì | Ở đâu | Ngôn ngữ |
|---|---|---|---|
| Người dùng | Cài, đăng nhập, nối agent, xử lý sự cố | `README.md`, hướng dẫn và tra cứu trong `docs/` | Tiếng Việt |
| Người phát triển | Chạy từ mã nguồn, kiểm thử, sửa mã | `docs/development.md`, `docs/database.md` | Tiếng Việt |
| Người giữ kiến trúc | Luật cấu trúc, tên gọi, quyết định | `docs/glossary.md`, `docs/domain-map.md`, `docs/decisions/`, `docs/known-violations.md` | Tiếng Anh, theo [ADR-0001](decisions/ADR-0001-adopt-structure-constitution.md) |

Tên lệnh, tên tuỳ chọn, tên khoá config, tên công cụ MCP giữ nguyên tiếng Anh như trong mã. Tên khái niệm theo
[glossary](glossary.md): một khái niệm một tên trong mọi tệp.

## README

README chỉ giữ những gì người dùng cần để bắt đầu. GitHub hiện README ở trang đầu repo, nên câu nào không giúp người
đọc làm được việc thì đưa vào `docs/` hoặc bỏ.

Các mục, đúng thứ tự này:

1. `# Zano-relay`, rồi một câu mô tả: công cụ làm gì, cho ai. Giữ câu này khớp mục About của repo trên GitHub.
2. Một khung `> [!WARNING]` về rủi ro tài khoản do dùng API Zalo không chính thức. Đây là khung cảnh báo duy nhất
   của README.
3. `## Yêu cầu`: phiên bản Node.js, hệ điều hành của tính năng chỉ chạy trên macOS.
4. `## Bắt đầu`: các bước đánh số từ chạy lệnh tới khi có tin nhắn trên máy.
5. `## Kết nối agent (MCP)`: cấu hình đầy đủ, cấu hình chỉ đọc, bảng tuỳ chọn của lệnh `mcp`.
6. `## Đăng xuất và xoá dữ liệu`.
7. `## Tài liệu`: liên kết tới [mục lục tài liệu](README.md) và vài trang người dùng hay cần nhất.
8. `## Hỗ trợ và bảo mật`: báo lỗi qua GitHub Issues, báo lỗ hổng theo `SECURITY.md`.
9. `## Giấy phép`: luôn là mục cuối.

README không có:

- Lịch sử dự án, tên cũ, ghi chú cách đọc tên, quyết định nội bộ, mã việc, mã ADR.
- Câu kể điều không cần làm (ví dụ "Không cần clone repo").
- Lệnh `make`, đường dẫn `dist/cli.js`, chi tiết cách mã chạy. Những phần đó thuộc `docs/development.md`.
- Huy hiệu (badge), ảnh trang trí.

Giữ README dưới 150 dòng. Dài hơn thì chuyển phần ít dùng sang `docs/`.

## Tài liệu trong docs/

Mỗi trang thuộc đúng một loại theo [Diátaxis](https://diataxis.fr/). Một trang cần hai loại thì tách thành hai trang
và liên kết qua lại.

| Loại | Để người đọc | Cách viết | Trang hiện có |
|---|---|---|---|
| Hướng dẫn làm việc (how-to) | Làm xong một việc cụ thể | Tên trang nói việc đó. Điều kiện trước, rồi các bước đánh số, rồi cách kiểm kết quả. Không giải thích dài | `connect-agent.md`, `config-page.md`, `background-listener.md`, `multiple-accounts.md`, `send-messages.md`, `send-permissions.md`, `webhook.md`, `search-and-export.md`, `data-and-backup.md` |
| Tra cứu (reference) | Tra một sự thật | Bảng và danh sách, theo cấu trúc của sản phẩm. Không hướng dẫn, không bàn luận | `mcp-tools.md`, `webhook-reference.md`, `database.md` |
| Giải thích (explanation) | Hiểu vì sao, giới hạn ở đâu | Văn xuôi ngắn, nêu lý do và hệ quả | `limits-and-risks.md`, `webhook-delivery.md`, `decisions/` |
| Hướng dẫn cho người mới (tutorial) | Học bằng cách làm | Chưa có trang riêng. Mục **Bắt đầu** của README làm việc này | Không có |

Quy định chung:

- `docs/README.md` là mục lục. Thêm, đổi tên hay xoá trang nào thì sửa mục lục trong cùng lần sửa.
- Tên tệp tiếng Anh, chữ thường, nối bằng gạch ngang: `send-messages.md`. Riêng ADR theo mẫu
  `decisions/ADR-NNNN-ten-ngan.md`.
- Trang tài liệu nằm thẳng trong `docs/`, không lồng thư mục con (trừ `decisions/`, `proposals/`, `launchd/`). Test
  `tests/unit/shared/config/app_config_test.ts` đọc các trang ở cấp này để bắt tên khoá config sai.
- Mỗi sự thật nằm ở một trang. Trang khác cần thì liên kết tới, không chép lại.
- `docs/proposals/` giữ bản đề xuất đã trình chủ dự án. Đó là hồ sơ, không phải hướng dẫn: không sửa theo mã mới, không
  liên kết từ README.

## Cấu trúc một trang

- Mở đầu bằng `#` tên trang, rồi một hai câu nói trang giúp làm gì. Không có câu dẫn kiểu "Tài liệu này trình bày".
- Đề mục bắt đầu từ `##`, không nhảy cấp. Giữa hai đề mục liền nhau phải có chữ. Đề mục cùng cấp không trùng tên.
- Đề mục viết hoa chữ đầu như câu thường: `## Bật gửi tin`, không viết `## Bật Gửi Tin`.
- Đổi đề mục thì tìm và sửa mọi liên kết tới đề mục đó (`grep -rn '#ten-de-muc' README.md docs`). GitHub sinh neo từ
  đề mục: chữ thường, dấu cách thành gạch ngang, bỏ dấu câu, giữ chữ có dấu tiếng Việt.

## Câu chữ

Theo luật viết tiếng Việt của Phòng (skill `van-phong`, mức chung):

- Câu mệnh lệnh, chủ động, ngắn: "Bấm **Đăng xuất**", không viết "Người dùng tiến hành bấm nút Đăng xuất".
- Không xưng "bạn". Viết câu mệnh lệnh, hoặc gọi theo vai: chủ tài khoản, người phát triển, agent.
- Câu trên 35 từ thì tách.
- Không gạch dài (—) làm nhịp câu. Dùng dấu phẩy, dấu chấm, ngoặc đơn.
- In đậm chỉ cho tên nút, thẻ, mục trên giao diện, giữ đúng chữ trên giao diện: **Bật lại**, **Tắt trang**.
- Không emoji, không ký hiệu trang trí.
- Bước bắt buộc thì nói thẳng là phải làm, không viết "có thể", "nên".
- Không bịa: lệnh, tuỳ chọn, giá trị mặc định, đường dẫn phải đối chiếu với mã ở nhánh `main` hoặc với `--help`.
  Điều chưa kiểm thì ghi rõ "chưa kiểm".

## Lệnh và khối mã

- Lệnh cho người dùng luôn viết đầy đủ dạng `npx github:vinhmdev/zano-relay LỆNH`. Không viết `zano-relay LỆNH` trần,
  không dùng `make` hay `node dist/cli.js` ngoài `docs/development.md`.
- Mọi khối mã ghi ngôn ngữ sau ba dấu huyền: `bash`, `json`, `yaml`, `toml`, `text`.
- Không có dấu nhắc `$` trước lệnh, để chép là chạy được. Kết quả lệnh đặt trong khối `text` riêng.
- Giải thích đặt trước khối mã. Chú thích `#` ngắn ở cuối dòng chỉ dùng khi các dòng lệnh cần phân biệt nhau.
- Chỗ người đọc phải thay viết HOA, nối bằng gạch ngang, và nói thay bằng gì ngay trước hoặc sau khối mã:
  `npx github:vinhmdev/zano-relay --instance TÊN-INSTANCE web`. Không dùng `<...>`.
- Đường dẫn, tên tệp, tên khoá config, tên công cụ MCP đặt trong dấu huyền: `config.yaml`, `send.enabled`,
  `get_messages`.
- Khối `yaml` phải là YAML hợp lệ và chỉ dùng khoá có thật: test của repo đọc các khối này và báo khoá lạ.

## Bảng, khung lưu ý, liên kết

- Bảng chỉ cho dữ liệu dạng bảng. Mọi ô có giá trị; ô trống ghi "Không có".
- Khung lưu ý của GitHub (`> [!NOTE]`, `> [!WARNING]`…) dùng ít: tối đa hai khung một trang, không đặt hai khung liền
  nhau, mỗi khung một hai câu.
- Liên kết trong repo dùng đường dẫn tương đối: `[Bật gửi tin](send-messages.md)`. Chữ của liên kết nói nơi tới, nằm
  trên một dòng. Một trang không lặp cùng một liên kết.
- Không chụp màn hình để thể hiện lệnh hay kết quả lệnh. Ảnh giao diện (nếu có) đặt trong `docs/images/`, có chữ mô tả
  thay ảnh.

## Tệp cộng đồng

| Tệp | Có | Nội dung |
|---|---|---|
| `README.md` | Có | Như mục README ở trên |
| `LICENSE` | Có | MIT |
| `SECURITY.md` | Có | Phiên bản còn nhận bản vá, cách báo lỗ hổng riêng tư, các tệp nhạy cảm trên máy |
| `CHANGELOG.md` | Có | Thay đổi theo từng phiên bản, viết cho người dùng |
| `CONTRIBUTING.md` | Chưa | Thêm khi repo nhận đóng góp từ người ngoài. Hiện người phát triển đọc `docs/development.md` |
| `CODE_OF_CONDUCT.md` | Chưa | Thêm cùng lúc với `CONTRIBUTING.md` |
| `.github/ISSUE_TEMPLATE/` | Chưa | Thêm khi có người ngoài báo lỗi thường xuyên |

## Ghi chép thay đổi và bản phát hành

- `CHANGELOG.md` theo [Keep a Changelog](https://keepachangelog.com/en/1.1.0/): mục `## [Chưa phát hành]` ở đầu,
  rồi mỗi phiên bản một mục `## [X.Y.Z] - YYYY-MM-DD`, chia nhóm **Thêm**, **Đổi**, **Sửa**, **Bỏ**.
- Mỗi dòng nói điều người dùng thấy khác đi, không nói tên hàm, mã commit hay vòng duyệt.
- Phiên bản theo [Semantic Versioning](https://semver.org/). Số trong `package.json`, tên tag `vX.Y.Z` và mục trong
  `CHANGELOG.md` phải khớp.
- Ghi chú của GitHub Release chép từ mục của phiên bản đó trong `CHANGELOG.md`, thêm cách cài.
- Sửa tính năng nào thì sửa tài liệu của tính năng đó và thêm dòng vào `## [Chưa phát hành]` trong cùng commit.

## Kiểm trước khi đẩy

1. Mọi lệnh, tuỳ chọn, giá trị mặc định trong phần sửa đã đối chiếu với mã ở `main`.
2. Mọi liên kết tương đối mở được, mọi neo `#...` có đề mục tương ứng.
3. README vẫn đúng thứ tự mục và dưới 150 dòng.
4. Mục lục `docs/README.md` có đủ các trang.
5. `npm test` qua: test đọc tài liệu để bắt khoá config sai và tên cũ đã bỏ.
6. Chạy bộ soát văn phong của skill `van-phong` trên các tệp tiếng Việt đã sửa.

## Nguồn và phần không áp dụng

Nguồn đã đọc ngày 11/12/2026:

- GitHub Docs, [About READMEs](https://docs.github.com/en/repositories/managing-your-repositorys-settings-and-features/customizing-your-repository/about-readmes):
  README nói dự án làm gì, vì sao hữu ích, bắt đầu thế nào, tìm trợ giúp ở đâu, ai bảo trì; dùng liên kết tương đối;
  tài liệu dài để ngoài README.
- GitHub Docs, [Style guide](https://docs.github.com/en/contributing/style-guide-and-content-model/style-guide):
  đề mục, khung lưu ý, khối mã, lệnh không có dấu nhắc, chỗ thay viết HOA, liên kết, bảng, ảnh.
- GitHub Docs, [About the content model](https://docs.github.com/en/contributing/style-guide-and-content-model/about-the-content-model):
  thứ tự khái niệm, tra cứu, thao tác, xử lý sự cố.
- GitHub Docs, [Basic writing and formatting syntax](https://docs.github.com/en/get-started/writing-on-github/getting-started-with-writing-and-formatting-on-github/basic-writing-and-formatting-syntax):
  cú pháp khung lưu ý, liên kết tương đối, cách GitHub sinh neo đề mục.
- GitHub Docs, [About community profiles for public repositories](https://docs.github.com/en/communities/setting-up-your-project-for-healthy-contributions/about-community-profiles-for-public-repositories):
  các tệp cộng đồng GitHub kiểm.
- [Diátaxis](https://diataxis.fr/): bốn loại tài liệu và cách tách chúng.
- [standard-readme](https://github.com/RichardLitt/standard-readme/blob/main/spec.md): thứ tự mục của README,
  giấy phép là mục cuối.
- [Keep a Changelog 1.1.0](https://keepachangelog.com/en/1.1.0/) và [Semantic Versioning](https://semver.org/).

Không áp dụng, và lý do:

- Mục lục trong README (standard-readme): README dưới 150 dòng, và GitHub đã có nút Outline sinh mục lục từ đề mục.
- Huy hiệu, ảnh banner (standard-readme): không giúp người dùng làm việc gì.
- Mục Maintainers, Thanks (standard-readme): repo một người bảo trì, đã có trong thông tin repo.
- Dòng mã dưới 60 ký tự (style guide của GitHub): cấu hình MCP dạng JSON dài hơn, cắt dòng làm sai JSON. Giữ dưới khoảng
  120 ký tự.
- Viết đề mục khái niệm dạng "About ..." (content model của GitHub): tài liệu tiếng Việt, tên trang nói thẳng chủ đề.
- Wiki của GitHub cho tài liệu dài: tài liệu nằm trong `docs/` để đi cùng mã, cùng commit, cùng test.
- `CONTRIBUTING.md`, `CODE_OF_CONDUCT.md`, mẫu issue: chưa cần, như bảng tệp cộng đồng ở trên.
