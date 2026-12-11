import { PrivateFileAdapter } from "../../../../core/filesystem/private_file_adapter.ts";
import type { Logger } from "../../../../core/logging/logger_adapter.ts";
import type { Paths } from "../../../../shared/config/data_path_config.ts";
import type { SessionCredentials, ZaloClient } from "../../../../shared/zalo/zalo_client_model.ts";
import { QrRenderService } from "../services/qr_render_service.ts";
import { PersistSessionUseCase } from "./persist_session_usecase.ts";

/**
 * Interactive QR login: QR to the terminal and data/qr.png (0600). The credentials Zalo sends midway are only kept in
 * memory; session.json is written once the login succeeded (PersistSessionUseCase, atomic), so a login that fails
 * midway leaves the saved session as it was. No copy of the old session is kept.
 */
async function execute(paths: Paths, log: Logger, terminalQr: boolean): Promise<ZaloClient> {
  const { ZcaClientAdapter } = await import("../adapters/zca_client_adapter.ts");
  const got: { creds: SessionCredentials | null } = { creds: null };
  const client = await ZcaClientAdapter.loginWithQr({
    onQr: (png) => {
      PrivateFileAdapter.writePrivateFile(paths.qrFile, png);
      const art = terminalQr ? QrRenderService.renderQrPng(png) : null;
      if (art) process.stdout.write(`\n${art}\n\n`);
      process.stdout.write(`Mở Zalo trên điện thoại → Quét mã QR. Ảnh QR cũng được lưu ở ${paths.qrFile} (hết hạn sau ~100 giây).\n`);
    },
    onScanned: (name) => process.stdout.write(`Đã quét bởi "${name}", hãy bấm xác nhận trên điện thoại…\n`),
    onExpired: () => process.stdout.write("Mã QR hết hạn, đang tạo mã mới…\n"),
    onCredentials: (creds) => { got.creds = creds; },
  }, log);
  PersistSessionUseCase.execute(client, paths, log, got.creds);
  return client;
}

export const LoginWithQrUseCase = { execute } as const;
