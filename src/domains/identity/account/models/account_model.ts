/** A Zalo account that logged in through this tool. Stored in `accounts`. */
export interface Account {
  id: number;
  zaloUid: string;
  name: string | null;
  lastLoginAt: number | null;
}
