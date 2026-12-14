/**
 * The Cloud review switch ("Duyệt nháp trong Cloud của tôi", `cloud_review.enabled` in config.yaml): whether the daemon
 * posts draft notices to the owner's own "Cloud của tôi" and acts on his replies there (ADR-0007 §7.2). Off by default;
 * read from the file at every tick of the daemon, so the page's change applies without a restart.
 */
export interface CloudReviewSettings {
  isEnabled: boolean;
  /** the config.yaml it lives in; when it does not exist the switch is off */
  configFile: string;
}
