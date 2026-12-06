// The existing Git integration may still use legacy branch builds.
// Use the CLI for isolated previews until automatic Preview Builds are configured.
if (process.env.WORKERS_CI && process.env.WORKERS_CI_BRANCH !== "main") {
  throw new Error("Automatic Cloudflare branch builds are disabled by this project. Use wrangler preview locally.");
}
