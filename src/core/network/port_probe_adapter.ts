import net from "node:net";

/**
 * Whether a TCP port can be bound on `host` right now: binds a throwaway server and closes it at once. EADDRINUSE
 * (and EACCES) → false; any other error is rethrown. A free answer can be stale a moment later; the real bind still
 * reports its own error.
 */
async function isPortFree(host: string, port: number): Promise<boolean> {
  return new Promise<boolean>((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code === "EADDRINUSE" || err.code === "EACCES") resolve(false);
      else reject(err);
    });
    server.listen({ host, port, exclusive: true }, () => server.close(() => resolve(true)));
  });
}

/** TCP port availability on this machine. */
export const PortProbeAdapter = { isPortFree } as const;
