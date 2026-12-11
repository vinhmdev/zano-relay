import type { InstanceSummary } from "../models/instance_summary_model.ts";

/** Which instance the page shows. Pure. */
export const InstanceSelectionService = {
  /**
   * The first of `preferredNames` that can be opened (in order: the one on screen, the one `web` was started for, the
   * remembered one), else the default instance, else the first that can be opened.
   */
  pickInstance(instances: readonly InstanceSummary[], ...preferredNames: ReadonlyArray<string | null>): string | null {
    const openable = instances.filter((item) => item.is_openable);
    const preferred = preferredNames.map((name) => openable.find((item) => item.name === name)).find((item) => item !== undefined);
    return (preferred ?? openable.find((item) => item.is_default) ?? openable[0])?.name ?? null;
  },
};
