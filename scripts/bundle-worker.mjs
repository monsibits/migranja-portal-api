import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const indexSource = readFileSync(join(root, "src/index.js"), "utf8");
const opsSource = readFileSync(join(root, "src/ops.js"), "utf8");
const emSource = readFileSync(join(root, "src/event_mode.js"), "utf8");
const p2Source = readFileSync(join(root, "src/phase2.js"), "utf8");
const p3Source = readFileSync(join(root, "src/phase3.js"), "utf8");
const p4Source = readFileSync(join(root, "src/phase4.js"), "utf8");
const p4sSource = readFileSync(join(root, "src/phase4-schedule.js"), "utf8");

let index = indexSource
  .replace(/^import \{ handleOps \} from "\.\/ops\.js";\n/m, "")
  .replace(/^import \{ handleEventMode \} from "\.\/event_mode\.js";\n/m, "")
  .replace(/^import \{ handlePhase2 \} from "\.\/phase2\.js";\n/m, "")
  .replace(/^import \{ handlePhase3, handleClientPortal, handleClientSlice2 \} from "\.\/phase3\.js";\n/m, "");
index = index.replace(/^import \{ handlePhase4 \} from "\.\/phase4\.js";\n/m, "");
index = index.replace(/^import \{ handlePhase4Schedule \} from "\.\/phase4-schedule\.js";\n/m, "");
index = index.replace(/^import \{ handlePhase4Report \} from "\.\/phase4-report\.js";\n/m, "");
if (index === indexSource) throw new Error("Could not strip imports from src/index.js");

const importRe = /^import \{[\s\S]*?\} from "\.\/index\.js";\n/m;
const ops = opsSource.replace(importRe, "").replace(/^export async function handleOps/m, "async function handleOps").replace(/^export async function eventProfitOne/m, "async function eventProfitOne");
const em = emSource.replace(importRe, "").replace(/^export async function handleEventMode/m, "async function handleEventMode");
const p2 = p2Source.replace(importRe, "").replace(/^export async function handlePhase2/m, "async function handlePhase2");

const outDir = join(root, "artifacts");
mkdirSync(outDir, { recursive: true });
const p3 = p3Source.replace(importRe, "").replace(/^export async function handlePhase3/m, "async function handlePhase3").replace(/^export async function handleClientPortal/m, "async function handleClientPortal").replace(/^export async function handleClientSlice2/m, "async function handleClientSlice2");
const pdfLine = 'import { cleanProofPdf } from "./proof-pdf.js";\n';
if (!p3.includes(pdfLine)) throw new Error("Could not strip PDF import from src/phase3.js");
const pdf = readFileSync(join(root, "src/proof-pdf.js"), "utf8").replace(/^export function cleanProofPdf/m, "function cleanProofPdf");
const p4s = p4sSource.replace(importRe, "").replace(/^export async function handlePhase4Schedule/m, "async function handlePhase4Schedule").replace(/^export async function p4sScheduleFor/m, "async function p4sScheduleFor").replace(/^export async function shiftOverlapError/m, "async function shiftOverlapError").replace(/^export async function p4sReportStaff/m, "async function p4sReportStaff");
const p4 = p4Source.replace(importRe, "").replace(/^export async function handlePhase4/m, "async function handlePhase4");
const p4r = readFileSync(join(root, "src/phase4-report.js"), "utf8").replace(/^import \{[\s\S]*?\} from "\.\/[^"]+";\n/gm, "").replace(/^export async function handlePhase4Report/m, "async function handlePhase4Report");
const access = readFileSync(join(root, "src/event-access.js"), "utf8").replace(/^export /gm, "");
const stripAccess = (src) => src.replace(/^import \{[^}]*\} from "\.\/event-access\.js";\n/m, "");
const out = `${index}\n${access}\n${stripAccess(ops)}\n${stripAccess(em)}\n${p2}\n${pdf}\n${p3.replace(pdfLine, "")}\n${p4}\n${p4s}\n${p4r}\n`;
const dest = join(outDir, "worker.js");
writeFileSync(dest, out);
process.stdout.write(`Wrote artifacts/worker.js (${out.length} bytes)\n`);
