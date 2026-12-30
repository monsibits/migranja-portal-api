import { requirePreview } from "../test-target.mjs";
requirePreview("qa-rate-key.mjs");
import fs from "node:fs";

// Preview test scripts send this header so they use the QA rate bucket.
// The key lives in a gitignored file and is never logged.
export function qaRateHeaders() {
  const file = "/workspace/migranja-portal-api/.qa-rate-key";
  if (!fs.existsSync(file)) return {};
  const key = fs.readFileSync(file, "utf8").trim();
  return key ? { "X-QA-Rate-Key": key } : {};
}
