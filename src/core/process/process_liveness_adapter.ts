/** Whether a process with this pid exists (EPERM = exists but owned by someone else). */
function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Operating-system process checks. */
export const ProcessLivenessAdapter = { isPidAlive } as const;
