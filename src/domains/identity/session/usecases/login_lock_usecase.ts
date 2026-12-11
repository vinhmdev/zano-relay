import { LoginLockAdapter } from "../adapters/login_lock_adapter.ts";
import { LoginInProgressError } from "../models/qr_login_state_model.ts";

/** Take the instance's login lock or refuse with LoginInProgressError naming the process that holds it. */
function acquire(dataDir: string): void {
  const holder = LoginLockAdapter.acquire(dataDir);
  if (holder !== null) {
    throw new LoginInProgressError(`Đang có một lần đăng nhập QR khác cho instance này (pid ${holder}): `
      + `chờ nó xong (hoặc Ctrl+C ở đó) rồi thử lại. Khoá: ${LoginLockAdapter.lockFile(dataDir)}.`);
  }
}

function release(dataDir: string): void {
  LoginLockAdapter.release(dataDir);
}

/** The per-instance login lock as the CLI `login` and the config UI use it. */
export const LoginLockUseCase = { acquire, release } as const;
