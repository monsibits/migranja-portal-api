import fs from "node:fs";
import crypto from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { handleClientPortal, handlePhase3 } from "../../../src/phase3.js";

export function localClientPortal() {
  const db = new DatabaseSync(":memory:");
  for (const name of fs.readdirSync(new URL("../../../migrations/", import.meta.url)).filter((n) => n.endsWith(".sql")).sort()) {
    db.exec(fs.readFileSync(new URL(`../../../migrations/${name}`, import.meta.url), "utf8"));
  }
  const DB = {
    prepare(sql) {
      let args = [];
      const st = {
        bind(...a) { args = a; return st; },
        async first() { return db.prepare(sql).get(...args) || null; },
        async all() { return { results: db.prepare(sql).all(...args) }; },
        async run() { return db.prepare(sql).run(...args); }
      };
      return st;
    },
    async batch(list) { const out = []; for (const s of list) out.push(await s.run()); return out; }
  };
  const env = { DB, PREVIEW_MODE: "1" };
  const now = new Date().toISOString();
  db.prepare("INSERT INTO quotes (id, number, client_name, items, status, created_at, is_sample) VALUES ('q1','Q-1','Sample Client','[]','sent',?,1)").run(now);
  const token = crypto.randomBytes(32).toString("base64url");
  const hash = crypto.createHash("sha256").update(token).digest("hex");
  db.prepare("INSERT INTO client_links (id, token_hash, quote_id, expires_at, is_sample, created_at) VALUES ('00000000-0000-0000-0000-000000000001',?,'q1',?,1,?)")
    .run(hash, new Date(Date.now() + 30 * 86400000).toISOString(), now);
  async function view(body = { token }, ip = "192.0.2.10", environment = env, extraHeaders = {}) {
    const request = new Request("https://preview.example/api/client/view", {
      method: "POST",
      headers: { "Content-Type": "application/json", Origin: "https://migranja-preview.pages.dev", "CF-Connecting-IP": ip, ...extraHeaders },
      body: JSON.stringify(body)
    });
    const res = await handleClientPortal(request, environment, new URL(request.url));
    return { status: res.status, data: await res.json() };
  }
  return { db, env, token, view, handlePhase3 };
}
