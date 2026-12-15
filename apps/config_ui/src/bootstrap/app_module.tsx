import { render } from "preact";
import type { ComponentChildren } from "preact";
import { useEffect, useMemo, useState } from "preact/hooks";
import { signal } from "@preact/signals";
import type { Signal } from "@preact/signals";
import "./app_module.css";
import { ApiClientAdapter, ApiRequestError } from "../core/http/api_client_adapter.ts";
import { LoginApiAdapter, LoginScreen } from "../domains/identity/session/index.ts";
import {
  InstanceApiAdapter,
  InstanceSelectionService,
  InstanceStatusScreen,
  InstanceSwitcherScreen,
  InstanceUpgradeScreen,
} from "../domains/instance/instances/index.ts";
import type { InstanceSummary } from "../domains/instance/instances/index.ts";
import { UiOffScreen, UiProcessApiAdapter, UiShutdownScreen } from "../domains/instance/ui_process/index.ts";
import { SyncApiAdapter, SyncScreen } from "../domains/sync/account_sync/index.ts";
import { ListenerApiAdapter } from "../domains/sync/listener/index.ts";
import { SendSettingsApiAdapter } from "../domains/messaging/send_settings/index.ts";
import { AgentAppApiAdapter, AgentAppScreen } from "../domains/integration/agent_apps/index.ts";
import { PingTargetApiAdapter, PingTargetScreen } from "../domains/notification/ping_targets/index.ts";
import { DraftApiAdapter, DraftScreen } from "../domains/messaging/drafts/index.ts";
import { DetailDisclosureScreen } from "../shared/interface/detail_disclosure_screen.tsx";
import { SendAttemptApiAdapter, SendAttemptScreen } from "../domains/messaging/send_attempts/index.ts";
import { SendPolicyApiAdapter, SendPolicyScreen } from "../domains/messaging/send_policies/index.ts";

/** `on`: the `web` process answers. `stopped`: Tắt trang was pressed here. `gone`: it stopped answering (Ctrl+C). */
type UiState = "on" | "stopped" | "gone";
type ScreenTab = "overview" | "login" | "sync" | "drafts" | "policies" | "connections";

const SCREEN_TABS: ReadonlyArray<{ tab: ScreenTab; label: string }> = [
  { tab: "overview", label: "Tổng quan" },
  { tab: "login", label: "Đăng nhập" },
  { tab: "sync", label: "Đồng bộ" },
  { tab: "drafts", label: "Nháp" },
  { tab: "policies", label: "Quyền gửi" },
  { tab: "connections", label: "Kết nối" },
];

/** How long the page waits before asking once more whether the `web` process is gone (review finding 3). */
const RECHECK_DELAY_MS = 1_000;

const SELECTED_INSTANCE_KEY = "zano_relay_ui_instance";
const SELECTED_TAB_KEY = "zano_relay_ui_tab";

export interface AppModuleProps {
  /** Injected by tests; the browser's fetch otherwise. */
  fetchFn?: typeof fetch;
  /** Injected by tests; localStorage otherwise (the remembered instance and tab: conveniences only). */
  storage?: Storage | null;
}

function readPreference(storage: Storage | null, key: string): string | null {
  try {
    return storage?.getItem(key) ?? null;
  } catch {
    return null;
  }
}

function writePreference(storage: Storage | null, key: string, value: string): void {
  try {
    storage?.setItem(key, value);
  } catch {
    // a remembered tab is a convenience; without storage the page starts on the overview
  }
}

/** The address is stable (one port, ADR-0007 §1), so the remembered instance and tab survive a restart of `web`. */
function openLocalStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

interface AppState {
  uiState: Signal<UiState>;
  instances: Signal<InstanceSummary[] | null>;
  instancesError: Signal<string | null>;
  selectedInstance: Signal<string | null>;
  selectedTab: Signal<ScreenTab>;
  /** what Nâng cấp did, until the owner moves to another tab or instance */
  upgradeNotice: Signal<{ message: string; isListenerBack: boolean } | null>;
}

const CONNECTION_VIEWS = [
  { view: "apps", label: "Ứng dụng agent" },
  { view: "targets", label: "Báo tin" },
] as const;

/** The two halves of Kết nối, one at a time: a second row of choices instead of a seventh tab (360 px phones). */
function ConnectionViews({ renderApps, renderTargets }: { renderApps: () => ComponentChildren; renderTargets: () => ComponentChildren }) {
  const [view, setView] = useState<(typeof CONNECTION_VIEWS)[number]["view"]>("apps");
  return (
    <>
      <div class="segmented" role="tablist" aria-label="Ứng dụng agent và báo tin">
        {CONNECTION_VIEWS.map((item) => (
          <button
            key={item.view}
            type="button"
            role="tab"
            aria-selected={view === item.view}
            class={`segmented__item${view === item.view ? " segmented__item--on" : ""}`}
            onClick={() => setView(item.view)}
          >
            {item.label}
          </button>
        ))}
      </div>
      {view === "apps" ? renderApps() : renderTargets()}
    </>
  );
}

/**
 * Composition root: wires adapters into screens and holds the selected instance and tab. The page is a plain URL (no
 * ticket or token, ADR-0007 §3 as amended): it opens on the instance `web` was started for (NAME=), else the remembered
 * one, else the default. When the `web` process is gone (Tắt trang or Ctrl+C) it says so and how to start it again.
 */
export function AppModule({ fetchFn, storage }: AppModuleProps) {
  const wiring = useMemo(() => {
    const preferenceStorage = storage === undefined ? openLocalStorage() : storage;
    const storedTab = readPreference(preferenceStorage, SELECTED_TAB_KEY);
    const state: AppState = {
      uiState: signal<UiState>("on"),
      instances: signal<InstanceSummary[] | null>(null),
      instancesError: signal<string | null>(null),
      selectedInstance: signal<string | null>(null),
      selectedTab: signal<ScreenTab>(SCREEN_TABS.some((item) => item.tab === storedTab) ? (storedTab as ScreenTab) : "overview"),
      upgradeNotice: signal<{ message: string; isListenerBack: boolean } | null>(null),
    };
    let isRechecking = false;
    /**
     * One failed request can be a blip: GET /instances once more after RECHECK_DELAY_MS, and say the page is off only
     * when that cannot reach the server either. An HTTP error on the recheck means the server answers: the page stays.
     */
    const recheckUi = (): void => {
      if (state.uiState.value !== "on" || isRechecking) return;
      isRechecking = true;
      setTimeout(() => {
        instanceApi.listInstances().then(
          () => {
            isRechecking = false;
          },
          (failure: unknown) => {
            isRechecking = false;
            const isUnreachable = failure instanceof ApiRequestError && failure.status === 0;
            if (isUnreachable && state.uiState.value === "on") state.uiState.value = "gone";
          },
        );
      }, RECHECK_DELAY_MS);
    };
    const apiClient = new ApiClientAdapter({
      onUnreachable: recheckUi,
      ...(fetchFn === undefined ? {} : { fetchFn }),
    });
    const instanceApi = new InstanceApiAdapter(apiClient);
    let latestListRequest = 0;
    /**
     * GET /instances again and keep the selection when it can still be opened. Called whenever the page learns the
     * login state may have changed (QA F4): Làm mới, a finished QR login, a daemon restart, another instance chosen.
     * Only the latest answer is applied, so a slow reply never overwrites a newer one.
     */
    const loadInstances = (): void => {
      latestListRequest += 1;
      const request = latestListRequest;
      instanceApi.listInstances().then(
        (loaded) => {
          if (request !== latestListRequest) return;
          state.instances.value = loaded.instances;
          state.instancesError.value = null;
          state.selectedInstance.value = InstanceSelectionService.pickInstance(
            loaded.instances,
            state.selectedInstance.value,
            loaded.startInstance,
            readPreference(preferenceStorage, SELECTED_INSTANCE_KEY),
          );
        },
        (failure: unknown) => {
          if (request === latestListRequest) state.instancesError.value = failure instanceof Error ? failure.message : "Không tải được danh sách.";
        },
      );
    };
    return {
      state,
      preferenceStorage,
      loadInstances,
      stopLoading: (): void => {
        latestListRequest += 1;
      },
      instanceApi,
      uiProcess: new UiProcessApiAdapter(apiClient),
      loginApi: new LoginApiAdapter(apiClient),
      syncApi: new SyncApiAdapter(apiClient),
      listenerApi: new ListenerApiAdapter(apiClient),
      sendSettingsApi: new SendSettingsApiAdapter(apiClient),
      agentAppApi: new AgentAppApiAdapter(apiClient),
      pingTargetApi: new PingTargetApiAdapter(apiClient),
      draftApi: new DraftApiAdapter(apiClient),
      sendAttemptApi: new SendAttemptApiAdapter(apiClient),
      sendPolicyApi: new SendPolicyApiAdapter(apiClient),
    };
    // built once per mount: the props are fixed for the page's lifetime
  }, []);
  const { state } = wiring;

  useEffect(() => {
    wiring.loadInstances();
    return () => wiring.stopLoading();
  }, [wiring]);

  if (state.uiState.value !== "on") return <UiOffScreen isStoppedHere={state.uiState.value === "stopped"} />;

  const instances = state.instances.value;
  const instance = state.selectedInstance.value;
  const isUpgradeNeeded = instances?.find((item) => item.name === instance)?.is_upgrade_needed === true;
  // no tab of an instance that waits for Nâng cấp can load anything: the upgrade card takes their place
  const tab = isUpgradeNeeded ? null : state.selectedTab.value;

  const selectInstance = (name: string): void => {
    state.selectedInstance.value = name;
    state.upgradeNotice.value = null;
    writePreference(wiring.preferenceStorage, SELECTED_INSTANCE_KEY, name);
    wiring.loadInstances();
  };
  const selectTab = (next: ScreenTab): void => {
    state.selectedTab.value = next;
    state.upgradeNotice.value = null;
    writePreference(wiring.preferenceStorage, SELECTED_TAB_KEY, next);
  };

  return (
    <div class="app">
      <header class="app__header">
        <div class="app__brand">
          <span class="app__logo" aria-hidden="true">
            Z
          </span>
          <span class="app__name">Zano-relay</span>
        </div>
        {instances !== null && <InstanceSwitcherScreen instances={instances} selectedName={instance} onSelect={selectInstance} />}
      </header>
      <nav class="tabs" aria-label="Màn hình">
        {SCREEN_TABS.map((item) => (
          <button
            key={item.tab}
            type="button"
            class={`tabs__item${tab === item.tab ? " tabs__item--on" : ""}`}
            aria-current={tab === item.tab ? "page" : undefined}
            disabled={isUpgradeNeeded}
            onClick={() => selectTab(item.tab)}
          >
            {item.label}
          </button>
        ))}
      </nav>
      <main class="app__main">
        {state.instancesError.value !== null && <p class="notice notice--bad">{state.instancesError.value}</p>}
        {instances === null && state.instancesError.value === null && <p class="muted">Đang tải danh sách instance…</p>}
        {instances !== null && instance === null && (
          <div class="notice notice--warn stack">
            <p>Không mở được instance nào trên máy này. Chạy một lệnh trong Terminal để xem lỗi của từng instance.</p>
            <DetailDisclosureScreen
              summary="Xem lệnh"
              quickCopy={{ value: "npx github:vinhmdev/zano-relay instances", label: "Sao chép lệnh" }}
              items={[{ label: "Lệnh xem lỗi (chạy trong Terminal)", value: "npx github:vinhmdev/zano-relay instances", canCopy: false }]}
            />
          </div>
        )}
        {instance !== null && isUpgradeNeeded && (
          <InstanceUpgradeScreen
            key={instance}
            instance={instance}
            instanceApi={wiring.instanceApi}
            onUpgraded={(result) => {
              state.upgradeNotice.value = { message: result.message, isListenerBack: result.is_listener_reinstalled };
              wiring.loadInstances();
            }}
          />
        )}
        {state.upgradeNotice.value !== null && !isUpgradeNeeded && (
          <p class={`notice notice--${state.upgradeNotice.value.isListenerBack ? "ok" : "info"}`} role="status">
            {state.upgradeNotice.value.message}
          </p>
        )}
        {instance !== null && tab === "overview" && (
          <InstanceStatusScreen
            key={instance}
            instance={instance}
            instanceApi={wiring.instanceApi}
            onOpenLogin={() => selectTab("login")}
            onOpenDrafts={() => selectTab("drafts")}
            onRefresh={wiring.loadInstances}
            listenerApi={wiring.listenerApi}
            sendSettingsApi={wiring.sendSettingsApi}
          />
        )}
        {instance !== null && tab === "login" && (
          <LoginScreen key={instance} instance={instance} loginApi={wiring.loginApi} onSessionChanged={wiring.loadInstances} />
        )}
        {instance !== null && tab === "sync" && <SyncScreen key={instance} instance={instance} syncApi={wiring.syncApi} />}
        {instance !== null && tab === "drafts" && (
          <DraftScreen
            key={instance}
            instance={instance}
            draftApi={wiring.draftApi}
            onChanged={wiring.loadInstances}
            renderSendLog={(onOpenDraft) => <SendAttemptScreen instance={instance} sendAttemptApi={wiring.sendAttemptApi} onOpenDraft={onOpenDraft} />}
          />
        )}
        {instance !== null && tab === "policies" && (
          <SendPolicyScreen key={instance} instance={instance} sendPolicyApi={wiring.sendPolicyApi} />
        )}
        {instance !== null && tab === "connections" && (
          <div key={instance} class="screen">
            <ConnectionViews
              renderApps={() => <AgentAppScreen instance={instance} agentAppApi={wiring.agentAppApi} />}
              renderTargets={() => <PingTargetScreen instance={instance} pingTargetApi={wiring.pingTargetApi} listenerApi={wiring.listenerApi} />}
            />
          </div>
        )}
      </main>
      <footer class="app__footer muted small">
        <p>Trang chạy trên máy này. Tắt bằng nút dưới đây, hoặc Ctrl+C trong cửa sổ Terminal đã mở trang.</p>
        <UiShutdownScreen
          uiProcess={wiring.uiProcess}
          onStopped={() => {
            wiring.stopLoading();
            state.uiState.value = "stopped";
          }}
        />
      </footer>
    </div>
  );
}

const mountPoint = typeof document === "undefined" ? null : document.getElementById("app");
if (mountPoint !== null) render(<AppModule />, mountPoint);
