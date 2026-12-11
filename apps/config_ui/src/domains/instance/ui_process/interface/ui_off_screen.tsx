export interface UiOffScreenProps {
  /** true: the owner pressed Tắt trang; false: the server stopped answering (Ctrl+C in the terminal). */
  isStoppedHere: boolean;
}

/** Shown once the `zano-relay web` process is gone: the page is off, and how to start it again. */
export function UiOffScreen({ isStoppedHere }: UiOffScreenProps) {
  return (
    <main class="ui-off" role="alert">
      <div class="card ui-off__card">
        <h1 class="ui-off__title">Đã tắt trang cấu hình</h1>
        <p>
          {isStoppedHere ? "Đã tắt theo nút Tắt trang." : "Không kết nối được tới trang cấu hình: nó đã tắt (Ctrl+C) hoặc chưa chạy."}{" "}
          {/* the page cannot know whether the daemon runs, only that turning the page off never touches it */}
          Tiến trình nền (daemon) không bị ảnh hưởng.
        </p>
        <p>
          Mở lại: chạy <code>npx github:vinhmdev/zano-relay web</code> (hoặc <code>make web</code>) trong terminal, rồi tải lại trang này.
        </p>
        <p>
          <button type="button" class="button" onClick={() => globalThis.location?.reload()}>
            Tải lại trang
          </button>
        </p>
      </div>
    </main>
  );
}
