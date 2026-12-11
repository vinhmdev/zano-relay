# Zano-relay (machine name zano-relay) — gõ `make` (hoặc `make help`) để xem các lệnh.
# Chạy được với GNU Make 3.81 có sẵn trên macOS.

SHELL := /bin/sh
.DEFAULT_GOAL := help
# Recipe lỗi thì xoá file đích dở dang (vd. dist/cli.js tsc vẫn ghi ra khi có lỗi kiểu),
# để lần chạy sau build lại thay vì chạy bản hỏng.
.DELETE_ON_ERROR:

NODE    ?= node
NPM     ?= npm
CLI_JS  := dist/cli.js

# Biến người dùng truyền vào (xem `make help`). Đặt giá trị ngay trong file (:=) để make bỏ qua biến
# môi trường trùng tên (vd. DATA_DIR hay Q export cho công cụ khác); chỉ giá trị gõ trên dòng lệnh
# `make ... BIẾN=giá-trị` mới ghi đè được.
SINCE    := 30d
FORMAT   := md
Q        :=
CONV     :=
OUT      :=
FROM     :=
TO       :=
DATA_DIR :=
ARGS     :=
NAME     :=
PORT     :=
USER_VARS := Q CONV FORMAT OUT FROM TO SINCE DATA_DIR ARGS NAME PORT

# An toàn khi trích dẫn:
# - Make tự export biến đặt trên dòng lệnh vào môi trường của recipe, và khi đó nó *expand* giá trị,
#   nên `Q='$(shell ...)'` sẽ bị chạy. unexport tắt việc đó.
# - Giá trị chỉ được đưa vào recipe qua $(value ...) (không expand) bọc trong nháy đơn, dấu ' bên trong
#   được thoát thành '\''. Shell nhận nguyên văn: dấu cách, dấu tiếng Việt, " $ ` ; | đều là chữ thường.
# - ARGS cố ý không bọc nháy để tách được nhiều tuỳ chọn: ARGS='--top 5 --json'.
unexport $(USER_VARS)
shq = '$(subst ','\'',$(value $(1)))'

# NAME=<instance> (ADR-0005): một tài khoản Zalo mỗi instance. Bỏ trống thì lấy $ZANO_RELAY_INSTANCE (như CLI);
# cả hai đều trống hoặc NAME=default = instance mặc định (đúng như trước đây). Đặt cả hai mà khác nhau là lỗi.
# Kiểm tra ngay khi đọc Makefile (trước mọi recipe), vì tên đi vào nhãn launchd, đường dẫn và tên file.
# Biến môi trường không được đi tiếp vào recipe (unexport): CLI chỉ nhận instance qua --instance, nên lệnh launchd
# (nhãn, plist) và lệnh CLI trong cùng một recipe không bao giờ nhắm hai instance khác nhau.
INSTANCE_ENV := $(value ZANO_RELAY_INSTANCE)
unexport ZANO_RELAY_INSTANCE
ifneq ($(value NAME),)
ifneq ($(INSTANCE_ENV),)
ifneq ($(value NAME),$(INSTANCE_ENV))
$(error NAME=$(value NAME) khác $$ZANO_RELAY_INSTANCE=$(INSTANCE_ENV): bỏ một trong hai, hoặc đặt cùng một tên)
endif
endif
INSTANCE_NAME := $(value NAME)
INSTANCE_FROM := NAME
else
INSTANCE_NAME := $(INSTANCE_ENV)
INSTANCE_FROM := $$ZANO_RELAY_INSTANCE
endif
ifneq ($(INSTANCE_NAME),)
ifneq ($(shell printf '%s' $(call shq,INSTANCE_NAME) | grep -Eqx '[a-z0-9][a-z0-9-]{0,30}' && echo ok),ok)
$(error $(INSTANCE_FROM) không hợp lệ: chỉ chữ thường a-z, số và dấu gạch ngang, 1–31 ký tự, bắt đầu bằng chữ hoặc số (vd. NAME=cong-viec))
endif
ifeq ($(INSTANCE_NAME),daemon)
$(error $(INSTANCE_FROM)=daemon được giữ lại cho job launchd của instance mặc định)
endif
endif
# PORT: cùng khoảng và cùng câu báo lỗi với CLI (http.port, --port)
ifneq ($(value PORT),)
ifneq ($(shell p=$(call shq,PORT); printf '%s' "$$p" | grep -Eqx '[0-9]{1,5}' && [ "$$p" -ge 1024 ] && [ "$$p" -le 65535 ] && echo ok),ok)
$(error Cổng HTTP phải trong khoảng 1024–65535 (đang là PORT=$(value PORT)))
endif
endif
# rỗng = instance mặc định
INSTANCE := $(if $(filter-out default,$(INSTANCE_NAME)),$(INSTANCE_NAME))

# DATA_DIR rỗng → không truyền --data-dir, CLI tự dùng $$ZANO_RELAY_DATA_DIR > data_dir trong config > ~/.local/share/zano-relay
# NAME rỗng → không truyền --instance: instance mặc định
CLI = $(NODE) $(CLI_JS)$(if $(INSTANCE), --instance $(INSTANCE))$(if $(value DATA_DIR), --data-dir $(call shq,DATA_DIR))

# dist/cli.js là file thật: chỉ build lại khi mã nguồn, migration, package.json hoặc tsconfig đổi
BUILD_INPUTS := $(shell find src migrations -type f \( -name '*.ts' -o -name '*.sql' \)) \
                $(shell [ -d apps/config_ui ] && find apps/config_ui -type f -not -path '*/node_modules/*') \
                package.json package-lock.json $(wildcard tsconfig*.json)

.PHONY: help install build test lint typecheck boundaries structure unused check dry-run qa-daemon clean \
        login sync sync-phone listen stats search export db-migrate db-status \
        init-config allowlist webhook-status mcp mcp-http daemon daemon-plist daemon-install daemon-uninstall \
        instances instance-create status web ui-size ui-check \
        _need-q _need-conv _need-darwin _need-name _need-instance-config

# launchd (macOS): mẫu trong docs/launchd/, bản đã điền đường dẫn ghi ra dist/ (ADR-0006). Instance mặc định: nhãn
# local.zano-relay.daemon, mẫu local.zano-relay.daemon.plist, log ~/Library/Logs/zano-relay; instance có tên (ADR-0005):
# nhãn local.zano-relay.<NAME>, mẫu local.zano-relay.instance.plist, config/log dưới zano-relay/instances/<NAME>.
LAUNCHD_LABEL  := $(if $(INSTANCE),local.zano-relay.$(INSTANCE),local.zano-relay.daemon)
PLIST_TEMPLATE := $(if $(INSTANCE),docs/launchd/local.zano-relay.instance.plist,docs/launchd/local.zano-relay.daemon.plist)
PLIST_OUT      := dist/$(LAUNCHD_LABEL).plist
LAUNCH_AGENTS  := $(HOME)/Library/LaunchAgents
DAEMON_LOG_DIR := $(HOME)/Library/Logs/zano-relay$(if $(INSTANCE),/instances/$(INSTANCE))
INSTANCE_CONFIG := $(HOME)/.config/zano-relay/instances/$(INSTANCE)/config.yaml

help: ## Hiện danh sách lệnh (mặc định)
	@echo "Cách dùng: make <lệnh> [BIẾN=giá trị ...]"
	@echo
	@echo "Lệnh:"
	@awk 'BEGIN { FS = ":[^#]*## " } /^[a-z][a-z0-9-]*:[^#]*## / { printf "  %-17s %s\n", $$1, $$2 }' $(MAKEFILE_LIST)
	@echo
	@echo "Biến:"
	@echo "  Q=...        từ khoá cho search (bắt buộc), vd. Q='đà nẵng'"
	@echo "  CONV=...     hội thoại cho export (bắt buộc): cột # trong stats hoặc zalo_thread_id"
	@echo "  FORMAT=md    định dạng export: md | json | csv (mặc định md)"
	@echo "  OUT=...      file đích cho export (quyền 0600); bỏ trống thì in ra màn hình"
	@echo "  FROM= TO=    khoảng thời gian cho export: FROM bao gồm, TO không bao gồm (30d, 2026-12-01, ...)"
	@echo "  SINCE=30d    khoảng kéo cho sync-phone, không giới hạn số ngày: 90d, 2025-01-01, all = mọi tin điện thoại còn giữ (mặc định 30d)"
	@echo "  DATA_DIR=... thư mục dữ liệu (--data-dir); bỏ trống thì \$$ZANO_RELAY_DATA_DIR > data_dir trong config > ~/.local/share/zano-relay"
	@echo "  ARGS=...     tuỳ chọn thêm cho lệnh của app, vd. ARGS='--top 5 --json', ARGS=-v, ARGS=--force"
	@echo "  NAME=...     instance (một tài khoản Zalo, ADR-0005); bỏ trống = \$$ZANO_RELAY_INSTANCE, rồi instance mặc định. Dùng được với mọi lệnh của app"
	@echo "  PORT=...     cổng HTTP MCP cho instance-create (bỏ trống = cổng trống đầu tiên từ 8766); cổng của trang cấu hình cho web (bỏ trống = 8760)"
	@echo
	@echo "Ví dụ:"
	@echo "  make install && make login && make sync"
	@echo "  make init-config && make daemon         # daemon giữ listener + tự đồng bộ (Ctrl+C để dừng)"
	@echo "  make qa-daemon ARGS=--self-test         # QA: daemon với client Zalo giả, không cần tài khoản"
	@echo "  make qa-daemon ARGS='--self-test --webhook'  # QA: + bộ nhận webhook cục bộ (tin mới, mất phiên)"
	@echo "  make webhook-status                     # webhook: hàng chờ, lỗi gần nhất, mất phiên"
	@echo "  make allowlist ARGS='--reset \"Gia đình\"'  # xem / ghi lại ràng buộc tên trong send.allowlist"
	@echo "  make search Q='trời đẹp'"
	@echo "  make sync-phone SINCE=60d              # hoặc SINCE=2025-01-01, SINCE=all (toàn bộ, có thể mất nhiều phút)"
	@echo "  make export CONV=3 FORMAT=csv OUT=\"\$$HOME/Desktop/nhóm A.csv\" FROM=2026-12-01"
	@echo "  make stats DATA_DIR=\"\$$HOME/Zalo data\" ARGS='--top 5'"
	@echo "  make instance-create NAME=cong-viec && make login NAME=cong-viec && make daemon-install NAME=cong-viec"
	@echo "  make instances                          # mọi instance: config, dữ liệu, cổng, launchd, đăng nhập"
	@echo "  make status NAME=cong-viec"
	@echo "  make web                                # trang cấu hình trên trình duyệt, http://127.0.0.1:8760/ (Ctrl+C hoặc nút Tắt trang để tắt)"

# ---------- cài đặt / phát triển ----------

install: ## Cài thư viện đúng theo package-lock (npm ci); prepare cài thêm thư viện của apps/config_ui rồi build dist/
	$(NPM) ci

build: ## Biên dịch TypeScript ra dist/ (luôn build lại)
	$(NPM) run build

# Kiểm tra biến bắt buộc phải chạy *trước* khi build, kể cả với make -j: thêm làm prerequisite
# order-only của dist/cli.js (không làm build lại, chỉ ép thứ tự) khi đang gọi search/export.
BUILD_GUARDS := $(if $(filter search,$(MAKECMDGOALS)),_need-q) $(if $(filter export,$(MAKECMDGOALS)),_need-conv)

$(CLI_JS): $(BUILD_INPUTS) | $(BUILD_GUARDS)
	@test -d node_modules -a -d apps/config_ui/node_modules || { echo "Chưa cài thư viện: chạy 'make install' trước." >&2; exit 1; }
	@echo "dist/ cũ hoặc chưa có → build lại" >&2
	@$(NPM) run build >&2

test: $(CLI_JS) ## Chạy toàn bộ test (node:test); build trước vì test stdio chạy dist/cli.js thật
	$(NPM) test

lint: ## Kiểm tra mã bằng eslint
	$(NPM) run lint

typecheck: ## Kiểm tra kiểu (tsc --noEmit)
	$(NPM) run typecheck

boundaries: ## Kiểm tra hướng import giữa các lớp/feature (dependency-cruiser)
	$(NPM) run -s boundaries

structure: ## Kiểm tra vị trí file, tên snake_case, hậu tố vai trò, export chính, test soi gương
	$(NPM) run -s structure

unused: ## Tìm file, export, dependency không dùng (knip, rồi knip --production: export chỉ test dùng cũng bị bắt)
	$(NPM) run -s unused

ui-check: ## Kiểm giao diện cấu hình (apps/config_ui): kiểu API khớp hợp đồng, luật import, typecheck, test, build, dung lượng
	$(NPM) run -s ui:check

check: typecheck lint boundaries structure unused test ui-check ## typecheck + lint + boundaries + structure + unused (knip + knip --production) + build (nếu cũ) + test + ui-check

dry-run: $(CLI_JS) ## Chạy thử toàn trình với client giả, không gọi Zalo (ARGS=--keep để giữ thư mục dữ liệu)
	$(NPM) run dry-run$(if $(value ARGS), -- $(ARGS))

qa-daemon: $(CLI_JS) ## QA không cần Zalo: daemon + MCP HTTP với client giả (ARGS=--self-test | --keep | '--port N' | --webhook | '--webhook-url URL'); NAME=qa1 chạy như instance qa1
	@$(NODE) scripts/qa_daemon_script.ts$(if $(INSTANCE), --instance $(INSTANCE)) $(ARGS)

clean: ## Xoá dist/ (không đụng data/ hay node_modules/)
	rm -rf dist

# ---------- dùng app ----------
# Recipe chạy im (@) để stdout chỉ có kết quả của CLI (an toàn khi `make export ... > file`).
# Xem đúng lệnh sẽ chạy: make -n <lệnh> ...

login: $(CLI_JS) ## Đăng nhập bằng QR (ARGS=--force để đăng nhập lại)
	@$(CLI) login $(ARGS)

sync: $(CLI_JS) ## Đồng bộ bạn bè, nhóm, hội thoại, lịch sử nhóm
	@$(CLI) sync $(ARGS)

sync-phone: $(CLI_JS) ## Đồng bộ thêm tin từ điện thoại (SINCE=30d | 2025-01-01 | all); điện thoại phải bấm xác nhận
	@$(CLI) sync --phone-sync --since $(call shq,SINCE) $(ARGS)

listen: $(CLI_JS) ## Nghe tin nhắn thời gian thực, có --catch-up (Ctrl+C để dừng)
	@$(CLI) listen --catch-up $(ARGS)

stats: $(CLI_JS) ## Thống kê số dòng, top hội thoại, các lần sync/listen
	@$(CLI) stats $(ARGS)

search: _need-q $(CLI_JS) ## Tìm tin nhắn: make search Q='đà nẵng'
	@$(CLI) search $(ARGS) -- $(call shq,Q)

export: _need-conv $(CLI_JS) ## Xuất hội thoại: make export CONV=3 FORMAT=csv OUT=nhom.csv [FROM=... TO=...]
	@$(CLI) export -c $(call shq,CONV) -f $(call shq,FORMAT)$(if $(value FROM), --from $(call shq,FROM))$(if $(value TO), --to $(call shq,TO))$(if $(value OUT), -o $(call shq,OUT)) $(ARGS)

db-migrate: $(CLI_JS) ## Áp dụng migration còn thiếu
	@$(CLI) db:migrate $(ARGS)

db-status: $(CLI_JS) ## Liệt kê migration đã/chưa áp dụng
	@$(CLI) db:status $(ARGS)

# ---------- MCP và daemon ----------
# Cấu hình agent nên gọi thẳng `node <repo>/dist/cli.js mcp` (đường dẫn tuyệt đối, xem docs/development.md);
# `make mcp` tiện để thử tay. stdout chỉ chứa giao thức MCP, mọi log ra stderr.

init-config: $(CLI_JS) ## Tạo ~/.config/zano-relay/config.yaml mẫu (0600, gửi tin TẮT); ARGS=--force ghi đè
	@$(CLI) init-config $(ARGS)

allowlist: $(CLI_JS) ## Xem send.allowlist khớp hội thoại nào; ARGS=--json | ARGS='--reset "<mục>"' | ARGS=--reset-all
	@$(CLI) allowlist $(ARGS)

webhook-status: $(CLI_JS) ## Hàng chờ webhook (notify.webhook_url, URL được che), lỗi gần nhất, sự cố mất phiên; ARGS=--json
	@$(CLI) webhook status $(ARGS)

mcp: $(CLI_JS) ## MCP server qua stdio cho agent (chỉ đọc + gửi nếu bật; không bao giờ mở listener)
	@$(CLI) mcp $(ARGS)

mcp-http: $(CLI_JS) ## MCP server qua HTTP trên 127.0.0.1 (cần http.token), không listener
	@$(CLI) mcp --http $(ARGS)

# ---------- giao diện cấu hình (ADR-0007) ----------

web: $(CLI_JS) ## Trang cấu hình trên trình duyệt, http://127.0.0.1:8760/ chỉ máy này (PORT= cổng khác; ARGS=--no-open); Ctrl+C hoặc nút Tắt trang để tắt. Không chạy bằng launchd
	@$(CLI) web$(if $(value PORT), --port $(call shq,PORT)) $(ARGS)

ui-size: ## Kiểm tra dung lượng giao diện đã build (dist/ui: JS + CSS ≤ 60 KB gzip)
	$(NPM) run -s ui:size

# ---------- instance (ADR-0005: mỗi tài khoản Zalo một instance, dữ liệu tách hẳn) ----------

instances: $(CLI_JS) ## Liệt kê instance: config, thư mục dữ liệu, cổng, nhãn launchd + đang chạy?, đã đăng nhập? (ARGS=--json)
	@$(NODE) $(CLI_JS) instances $(ARGS)

instance-create: _need-name $(CLI_JS) ## Tạo instance mới (config + thư mục dữ liệu, không đăng nhập): make instance-create NAME=x [PORT=8766]
	@$(NODE) $(CLI_JS) instance create $(INSTANCE)$(if $(value PORT), --port $(value PORT)) $(ARGS)

status: $(CLI_JS) ## Trạng thái một instance (NAME=x; bỏ trống = mặc định): config, dữ liệu, cổng, launchd, đăng nhập (ARGS=--json)
	@$(CLI) instance status $(ARGS)

daemon: $(CLI_JS) ## Tiến trình nền duy nhất giữ listener, tự đồng bộ định kỳ (ARGS=--http để thêm MCP HTTP)
	@$(CLI) daemon $(ARGS)

daemon-plist: $(CLI_JS) _need-darwin ## Điền mẫu launchd ra dist/<nhãn>.plist (không cài); NAME=x cho instance x
	@node_bin=$$(command -v $(NODE)) || { echo "Không tìm thấy $(NODE) trong PATH" >&2; exit 1; }; \
	case "$$node_bin$(CURDIR)$(DAEMON_LOG_DIR)" in *[\|\&\<\>]*) echo "Đường dẫn chứa | & < > — không điền mẫu được" >&2; exit 1 ;; esac; \
	sed -e "s|@NODE@|$$node_bin|g" -e "s|@NODE_DIR@|$$(dirname "$$node_bin")|g" -e "s|@CLI_JS@|$(CURDIR)/$(CLI_JS)|g" \
	    -e "s|@WORKDIR@|$(CURDIR)|g" -e "s|@LOG_DIR@|$(DAEMON_LOG_DIR)|g"$(if $(INSTANCE), -e "s|@LABEL@|$(LAUNCHD_LABEL)|g" -e "s|@INSTANCE@|$(INSTANCE)|g") $(PLIST_TEMPLATE) > $(PLIST_OUT) && \
	plutil -lint $(PLIST_OUT) >&2 && echo "$(PLIST_OUT)"

daemon-install: _need-instance-config daemon-plist ## Cài + chạy daemon bằng launchd (tự khởi động khi đăng nhập máy); NAME=x cho instance x. CHỦ MÁY tự chạy
	@mkdir -p -m 700 "$(DAEMON_LOG_DIR)" && chmod 700 "$(DAEMON_LOG_DIR)"
	@test -e "$(DAEMON_LOG_DIR)/daemon.log" || (umask 077 && : > "$(DAEMON_LOG_DIR)/daemon.log")
	@chmod 600 "$(DAEMON_LOG_DIR)/daemon.log"
	@mkdir -p "$(LAUNCH_AGENTS)"
	@if launchctl print gui/$$(id -u)/$(LAUNCHD_LABEL) >/dev/null 2>&1; then \
	  launchctl bootout gui/$$(id -u)/$(LAUNCHD_LABEL); fi
	install -m 600 $(PLIST_OUT) "$(LAUNCH_AGENTS)/$(LAUNCHD_LABEL).plist"
	launchctl bootstrap gui/$$(id -u) "$(LAUNCH_AGENTS)/$(LAUNCHD_LABEL).plist"
	@echo "Đã cài. Trạng thái: launchctl print gui/$$(id -u)/$(LAUNCHD_LABEL) | head; log: $(DAEMON_LOG_DIR)/daemon.log" >&2

daemon-uninstall: _need-darwin ## Dừng và gỡ daemon khỏi launchd (giữ nguyên dữ liệu, log, config); NAME=x cho instance x
	@if launchctl print gui/$$(id -u)/$(LAUNCHD_LABEL) >/dev/null 2>&1; then \
	  launchctl bootout gui/$$(id -u)/$(LAUNCHD_LABEL); else echo "launchd không có $(LAUNCHD_LABEL) (đã gỡ?)" >&2; fi
	rm -f "$(LAUNCH_AGENTS)/$(LAUNCHD_LABEL).plist"

# Kiểm tra biến bắt buộc trước khi build/chạy (đọc nguyên văn, không expand)
_need-q:
	@q=$(call shq,Q); case "$$q" in *[![:space:]]*) ;; *) echo "Lỗi: thiếu từ khoá. Ví dụ: make search Q='đà nẵng'" >&2; exit 2 ;; esac

_need-conv:
	@c=$(call shq,CONV); case "$$c" in *[![:space:]]*) ;; *) echo "Lỗi: thiếu CONV (id hội thoại: cột # trong 'make stats' hoặc zalo_thread_id). Ví dụ: make export CONV=3 FORMAT=csv" >&2; exit 2 ;; esac
	@case $(call shq,FORMAT) in md|json|csv) ;; *) echo "Lỗi: FORMAT phải là md, json hoặc csv." >&2; exit 2 ;; esac

_need-darwin:
	@test "$$(uname -s)" = Darwin || { echo "launchd chỉ có trên macOS" >&2; exit 2; }

_need-name:
	@test -n "$(INSTANCE)" || { echo "Lỗi: thiếu NAME (tên instance mới, khác default). Ví dụ: make instance-create NAME=cong-viec" >&2; exit 2; }

# instance có tên phải được tạo (instance-create) trước khi cài launchd; instance mặc định không cần (config tuỳ chọn)
_need-instance-config:
	$(if $(INSTANCE),@test -f "$(INSTANCE_CONFIG)" || { echo "Lỗi: instance $(INSTANCE) chưa có $(INSTANCE_CONFIG). Chạy: make instance-create NAME=$(INSTANCE)" >&2; exit 2; })
