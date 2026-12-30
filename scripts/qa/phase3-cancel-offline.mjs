import { requirePreview } from "../test-target.mjs";
requirePreview("phase3-cancel-offline.mjs");
import assert from "node:assert/strict";
import fs from "node:fs";
import vm from "node:vm";

const source = fs.readFileSync(new URL("../../src/ops.js", import.meta.url), "utf8");
const start = source.indexOf("function cancellationReason(");
const end = source.indexOf("async function listPayments(", start);
assert(start >= 0 && end > start);
const context = {
  Request, URL, console: { error() {} },
  requireOrigin: () => true,
  requireBody: () => null,
  readJson: (r) => r.json(),
  json: (body, status) => Response.json(body, { status }),
  isoNow: () => new Date().toISOString(),
  CONTRACT_STATUSES: ["draft", "sent", "signed", "cancelled"],
  vOneOf: (value) => ({ value }),
  attachCents() {},
  CONTRACT_MONEY: [],
  auditStmt: () => ({})
};
vm.createContext(context);
vm.runInContext(source.slice(start, end), context);

const failingDb = { prepare() { throw new Error("simulated database failure"); } };
const send = (body, db = failingDb) => context.patchContract("c1", new Request("https://preview.example/api/contracts/c1", {
  method: "PATCH", body: JSON.stringify(body)
}), { DB: db, PREVIEW_MODE: "1" }, { id: "owner" });

for (const extra of [{}, { reason: "" }, { reason: "   " }, { reason: "\t\n" }]) {
  const r = await send({ status: "cancelled", ...extra });
  assert.equal(r.status, 422);
  assert.equal((await r.json()).code, "cancel_reason_required");
}
await assert.rejects(() => send({ status: "cancelled", reason: "Client cancelled" }), /simulated database failure/);

const signedDb = {
  prepare(sql) {
    const st = { bind() { return st; }, async first() {
      if (sql.includes("FROM contracts")) return { id: "c1", status: "signed" };
      throw new Error("unexpected write or query: " + sql);
    } };
    return st;
  },
  async batch() { throw new Error("unexpected batch"); }
};
assert.equal((await send({ status: "cancelled", reason: "   " }, signedDb)).status, 422);
console.log("PASS  Blank cancellation reasons return 422, including when the database fails");
