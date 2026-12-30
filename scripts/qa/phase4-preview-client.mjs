import fs from "node:fs";
import target, { requirePreview } from "../test-target.mjs";
import { qaRateHeaders } from "./qa-rate-key.mjs";
requirePreview("phase4-preview-client.mjs");
export const API = target.api;
export const ORIGIN = target.site;
const byEmail = {};
let lastEmail = "";
const credFile = process.env.PREVIEW_CREDENTIALS_FILE || new URL("../../.sample-staff-preview", import.meta.url);
for (const line of fs.readFileSync(credFile, "utf8").split(/\r?\n/)) {
  const em = line.match(/^\s*Email:\s*(\S+)/i);
  if (em) { lastEmail = em[1].trim(); continue; }
  const pw = line.match(/^\s*Password:\s*(\S+)/i);
  if (pw && lastEmail) { byEmail[lastEmail] = pw[1].trim(); lastEmail = ""; }
}
export function credentials(role) {
  const pat = { owner: /qa-owner|owner/i, admin: /ana|admin/i, staff: /carlo/i }[role];
  const email = Object.keys(byEmail).find((x) => pat.test(x));
  return { email, password: byEmail[email] };
}
export async function login(role) {
  const res = await fetch(`${API}/api/auth/login`, {
    method: "POST", headers: { "Content-Type": "application/json", Origin: ORIGIN },
    body: JSON.stringify(credentials(role))
  });
  if (!res.ok) throw new Error(`${role} login failed ${res.status}`);
  return (await res.json()).token;
}
export async function req(token, method, path, body) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { Origin: ORIGIN, ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(body !== undefined ? { "Content-Type": "application/json" } : {}), ...qaRateHeaders() },
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  return { status: res.status, data: await res.json().catch(() => ({})), headers: res.headers };
}
