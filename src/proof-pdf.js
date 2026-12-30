// Preserve byte offsets by replacing simple metadata objects with spaces.
function latin(bytes) {
  let s = "";
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return s;
}

const isSpace = (c) => c !== undefined && /[\x00\t\n\f\r ]/.test(c);
const isDelim = (c) => c !== undefined && /[\x00\t\n\f\r ()<>\[\]{}/%]/.test(c);
const fail = () => { throw new Error("complex pdf"); };

function parse(s) {
  let pos = s.indexOf("\n");
  if (pos < 0) pos = s.indexOf("\r");
  if (pos < 0) fail();
  const objects = new Map();
  const trailers = [];

  function next() {
    while (pos < s.length) {
      if (isSpace(s[pos])) { pos++; continue; }
      if (s[pos] === "%") {
        while (pos < s.length && s[pos] !== "\n" && s[pos] !== "\r") pos++;
        continue;
      }
      break;
    }
    const start = pos;
    if (pos >= s.length) return { type: "eof", value: "", start, end: pos };
    const c = s[pos++];
    if (c === "(") {
      let depth = 1;
      while (pos < s.length && depth) {
        const ch = s[pos++];
        if (ch === "\\") pos++;
        else if (ch === "(") depth++;
        else if (ch === ")") depth--;
      }
      if (depth) fail();
      return { type: "string", value: s.slice(start, pos), start, end: pos };
    }
    if (c === "<" || c === ">") {
      if (s[pos] === c) {
        pos++;
        return { type: c === "<" ? "<<" : ">>", value: "", start, end: pos };
      }
      if (c === ">") fail();
      const end = s.indexOf(">", pos);
      if (end < 0) fail();
      pos = end + 1;
      return { type: "string", value: s.slice(start, pos), start, end: pos };
    }
    if (c === "[" || c === "]" || c === "{" || c === "}") return { type: c, value: c, start, end: pos };
    if (c === "/") {
      while (pos < s.length && !isDelim(s[pos])) pos++;
      const value = s.slice(start + 1, pos).replace(/#([0-9a-fA-F]{2})/g, (_, h) => String.fromCharCode(parseInt(h, 16)));
      return { type: "name", value, start, end: pos };
    }
    while (pos < s.length && !isDelim(s[pos])) pos++;
    const value = s.slice(start, pos);
    return { type: /^[+-]?(\d+\.?\d*|\.\d+)$/.test(value) ? "number" : "word", value, start, end: pos };
  }

  function peek() {
    const saved = pos;
    const t = next();
    pos = saved;
    return t;
  }

  function value(t = next(), depth = 0) {
    if (depth > 60) fail();
    if (t.type === "<<") {
      const entries = [];
      while (true) {
        const k = next();
        if (k.type === ">>") break;
        if (k.type !== "name" || entries.some((e) => e.key === k.value)) fail();
        const v = value(next(), depth + 1);
        entries.push({ key: k.value, start: k.start, end: v.end, value: v });
      }
      return { type: "dict", entries, start: t.start, end: pos };
    }
    if (t.type === "[") {
      const items = [];
      while (true) {
        const n = next();
        if (n.type === "]") break;
        if (n.type === "eof") fail();
        items.push(value(n, depth + 1));
      }
      return { type: "array", items, start: t.start, end: pos };
    }
    if (t.type === "number" && /^\d+$/.test(t.value)) {
      const saved = pos;
      const g = next();
      if (g.type === "number" && /^\d+$/.test(g.value)) {
        const r = next();
        if (r.type === "word" && r.value === "R") {
          return { type: "ref", key: `${Number(t.value)} ${Number(g.value)}`, start: t.start, end: r.end };
        }
      }
      pos = saved;
      return t;
    }
    if (["string", "name", "number"].includes(t.type)) return t;
    if (t.type === "word" && ["true", "false", "null"].includes(t.value)) return t;
    return fail();
  }

  while (true) {
    const t = next();
    if (t.type === "eof") break;
    if (t.type === "word" && t.value === "xref") {
      while (true) {
        const n = peek();
        if (n.type === "word" && n.value === "trailer") break;
        if (n.type === "eof") fail();
        if (!(n.type === "number" || (n.type === "word" && /^[fn]$/.test(n.value)))) fail();
        next();
      }
      continue;
    }
    if (t.type === "word" && t.value === "trailer") {
      const d = value();
      if (d.type !== "dict") fail();
      trailers.push(d);
      continue;
    }
    if (t.type === "word" && t.value === "startxref") {
      if (next().type !== "number") fail();
      continue;
    }
    if (t.type === "number" && /^\d+$/.test(t.value)) {
      const g = next(), obj = next();
      if (g.type !== "number" || obj.type !== "word" || obj.value !== "obj") fail();
      const key = `${Number(t.value)} ${Number(g.value)}`;
      if (objects.has(key)) fail();
      const v = value();
      let end = next();
      let stream = false;
      if (end.type === "word" && end.value === "stream") {
        if (v.type !== "dict") fail();
        if (s.slice(pos, pos + 2) === "\r\n") pos += 2;
        else if (s[pos] === "\n" || s[pos] === "\r") pos++;
        else fail();
        const len = get(v, "Length");
        let stop;
        if (len && len.type === "number" && /^\d+$/.test(len.value)) {
          const after = pos + Number(len.value);
          const m = /^(?:\r\n|\r|\n)?endstream(?![^\x00\t\n\f\r ()<>\[\]{}/%])/.exec(s.slice(after, after + 12));
          if (!m) fail();
          stop = after + m[0].length;
        } else {
          // Indirect stream lengths: accept only a single unambiguous terminator.
          const at = s.indexOf("endstream", pos);
          if (at < 0) fail();
          stop = at + "endstream".length;
        }
        pos = stop;
        stream = true;
        end = next();
      }
      if (end.type !== "word" || end.value !== "endobj") fail();
      objects.set(key, { key, value: v, stream, start: v.start, end: end.start });
      if (v.type === "dict" && name(get(v, "Type")) === "XRef") trailers.push(v);
      continue;
    }
    fail();
  }
  return { objects, trailers };
}

function get(d, key) {
  return d && d.type === "dict" ? d.entries.find((e) => e.key === key)?.value : undefined;
}
function name(v) { return v && v.type === "name" ? v.value : null; }

function walk(v, fn) {
  if (!v) return;
  fn(v);
  if (v.type === "dict") v.entries.forEach((e) => walk(e.value, fn));
  if (v.type === "array") v.items.forEach((e) => walk(e, fn));
}

function stripMetadata(s) {
  if (s.split("%%EOF").length !== 2) fail();
  const { objects, trailers } = parse(s);
  if (!trailers.length) fail();
  const targets = new Set();
  const removals = [];

  function remove(entry, kind) {
    const v = entry.value;
    if (v.type === "null") { removals.push(entry); return; }
    if (v.type !== "ref") fail();
    const obj = objects.get(v.key);
    if (!obj || obj.value.type !== "dict") fail();
    if (kind === "Info") {
      if (obj.stream) fail();
      for (const e of obj.value.entries) {
        if (!["string"].includes(e.value.type)) fail();
      }
    } else {
      if (!obj.stream) fail();
      // Do not leave indirect metadata values behind.
      for (const e of obj.value.entries) if (e.value.type === "ref") fail();
    }
    targets.add(obj.key);
    removals.push(entry);
  }

  const inspect = (root) => walk(root, (v) => {
    if (v.type !== "dict") return;
    const type = name(get(v, "Type"));
    if (["ObjStm", "Sig", "DocTimeStamp"].includes(type) || get(v, "Encrypt") || get(v, "Prev") || get(v, "XRefStm") || get(v, "ByteRange")) fail();
    for (const e of v.entries) if (e.key === "Metadata") remove(e, "Metadata");
  });
  for (const t of trailers) {
    inspect(t);
    for (const e of t.entries) if (e.key === "Info") remove(e, "Info");
  }
  for (const o of objects.values()) {
    if (o.value.type === "dict" && name(get(o.value, "Type")) === "Metadata" && !targets.has(o.key)) {
      const v = o.value;
      if (!o.stream || v.entries.some((e) => e.value.type === "ref")) fail();
      targets.add(o.key);
    }
    inspect(o.value);
  }
  if (!targets.size && !removals.length) return s;

  // Metadata must not also be used as document content.
  const removalSet = new Set(removals);
  for (const t of trailers) {
    const root = get(t, "Root");
    if (!root || root.type !== "ref" || targets.has(root.key)) fail();
  }
  const all = [...trailers, ...[...objects.values()].map((o) => o.value)];
  const allowedRefs = new Set(removals.map((e) => e.value));
  for (const root of all) {
    walk(root, (v) => { if (v.type === "ref" && targets.has(v.key) && !allowedRefs.has(v)) fail(); });
  }

  const edits = [];
  for (const e of removalSet) edits.push({ start: e.start, end: e.end, text: "" });
  for (const k of targets) {
    const o = objects.get(k);
    edits.push({ start: o.start, end: o.end, text: o.stream ? "null" : "<<>>" });
  }
  // Xref stream dictionaries were already inspected; none of the edits overlap normally.
  edits.sort((a, b) => a.start - b.start);
  const parts = [];
  let last = 0;
  for (const e of edits) {
    if (e.start < last || e.text.length > e.end - e.start) fail();
    parts.push(s.slice(last, e.start), e.text.padEnd(e.end - e.start, " "));
    last = e.end;
  }
  parts.push(s.slice(last));
  return parts.join("");
}

export function cleanProofPdf(bytes) {
  const full = latin(bytes);
  const eof = full.lastIndexOf("%%EOF");
  if (eof < 0) throw new Error("missing pdf end");
  let end = eof + 5;
  if (full.slice(end, end + 2) === "\r\n") end += 2;
  else if (full[end] === "\n" || full[end] === "\r") end += 1;
  const truncated = full.slice(0, end);
  try {
    const cleaned = stripMetadata(truncated);
    const out = new Uint8Array(cleaned.length);
    for (let i = 0; i < cleaned.length; i++) out[i] = cleaned.charCodeAt(i);
    return { bytes: out, metadata: "stripped" };
  } catch {
    return { bytes: bytes.slice(0, end), metadata: "truncated-only" };
  }
}
