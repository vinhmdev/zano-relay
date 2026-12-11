/** The `zano-relay web` process itself, as the page sees it: it can be asked to stop (Tắt trang). */
export interface UiProcess {
  /** POST /shutdown; resolves with the server's message once it has answered (it stops right after). */
  shutdown(): Promise<string>;
}
