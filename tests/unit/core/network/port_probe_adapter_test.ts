import { test } from "node:test";
import assert from "node:assert/strict";
import net from "node:net";
import { PortProbeAdapter } from "../../../../src/core/network/port_probe_adapter.ts";

test("a port someone listens on is not free; once closed it is", async () => {
  const server = net.createServer();
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  const { port } = server.address() as net.AddressInfo;
  try {
    assert.equal(await PortProbeAdapter.isPortFree("127.0.0.1", port), false);
  } finally {
    await new Promise<void>((r) => server.close(() => r()));
  }
  assert.equal(await PortProbeAdapter.isPortFree("127.0.0.1", port), true);
  // the probe itself leaves nothing bound behind
  assert.equal(await PortProbeAdapter.isPortFree("127.0.0.1", port), true);
});
