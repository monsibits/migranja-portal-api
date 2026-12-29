import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const indexSource = readFileSync(join(root, "src/index.js"), "utf8");
const opsSource = readFileSync(join(root, "src/ops.js"), "utf8");
const emSource = readFileSync(join(root, "src/event_mode.js"), "utf8");
const p2Source = readFileSync(join(root, "src/phase2.js"), "utf8");

let index = indexSource
  .replace(/^import \{ handleOps \} from "\.\/ops\.js";\n/m, "")
  .replace(/^import \{ handleEventMode \} from "\.\/event_mode\.js";\n/m, "")
  .replace(/^import \{ handlePhase2 \} from "\.\/phase2\.js";\n/m, "");
if (index === indexSource) throw new Error("Could not strip imports from src/index.js");

const importRe = /^import \{[\s\S]*?\} from "\.\/index\.js";\n/m;
const ops = opsSource.replace(importRe, "").replace(/^export async function handleOps/m, "async function handleOps");
const em = emSource.replace(importRe, "").replace(/^export async function handleEventMode/m, "async function handleEventMode");
const p2 = p2Source.replace(importRe, "").replace(/^export async function handlePhase2/m, "async function handlePhase2");

const outDir = join(root, "artifacts");
mkdirSync(outDir, { recursive: true });
const out = `${index}\n${ops}\n${em}\n${p2}\n`;
const dest = join(outDir, "worker.js");
writeFileSync(dest, out);
process.stdout.write(`Wrote artifacts/worker.js (${out.length} bytes)\n`);
