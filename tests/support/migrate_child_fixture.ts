// Child process for the concurrent-migration test: open + migrate the db given as argv[2]
// as soon as the start time in argv[3] is reached, then print the versions it applied.
import { DatabaseAdapter } from "../../src/core/database/database_adapter.ts";
import { MigrationAdapter } from "../../src/core/database/migration_adapter.ts";

const file = process.argv[2];
const startAt = Number(process.argv[3]);
if (!file) throw new Error("usage: migrate_child_fixture.ts <db> <startAtMs>");
while (Date.now() < startAt) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 1);
const db = DatabaseAdapter.openDatabase(file);
const applied = MigrationAdapter.migrate(db);
const n = (db.prepare("SELECT COUNT(*) AS n FROM sqlite_master WHERE name = 'messages'").get() as { n: number }).n;
db.close();
process.stdout.write(JSON.stringify({ applied, hasMessages: n }));
