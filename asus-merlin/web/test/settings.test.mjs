import assert from "node:assert/strict";
import { test } from "node:test";
import { defaults, fieldsFor, formatNotes, parseNotes } from "../src/settings.ts";

const decode = (raw) => JSON.parse(Buffer.from(raw, "base64url").toString("utf8"));

test("notes: base64url JSON round trip keeps quotes and non-ASCII text", () => {
  const notes = { 0: { icon: "phone", text: "我的 \"iPhone\"" }, 2: { icon: "office", text: "公司 ~ Wi-Fi?" },
    4: { icon: "server", text: "VPS (Tencent-GZRS)" } };
  const raw = formatNotes(notes);
  // Plain base64 of this has +, / and =; the stored form has only letters, digits, - and _.
  assert.match(Buffer.from(JSON.stringify(notes)).toString("base64"), /\+.*\/.*=$/);
  assert.match(raw, /^[A-Za-z0-9_-]+$/);
  assert.deepEqual(decode(raw), notes);
  assert.deepEqual(parseNotes(raw), notes);
});

test("notes: unreadable input, unknown icons and empty entries", () => {
  for (const raw of ["", "not base64!", btoa("[1,2]"), btoa("null")]) assert.deepEqual(parseNotes(raw), {});
  assert.deepEqual(parseNotes(btoa(JSON.stringify({ 1: { icon: "rocket", text: 7 }, x: { icon: "phone" }, 2: "a" }))),
    { 1: { icon: "globe", text: "" } });
  // A note keeps its spaces while typing; saving trims it and drops what is left empty.
  const typing = { 0: { icon: "globe", text: "我的 " }, 1: { icon: "laptop", text: "" }, 2: { icon: "globe", text: " " } };
  assert.deepEqual(decode(formatNotes(typing)), typing);
  assert.deepEqual(decode(formatNotes(typing, true)), { 0: { icon: "globe", text: "我的" }, 1: { icon: "laptop", text: "" } });
  assert.equal(formatNotes({ 3: { icon: "globe", text: "" } }), "");
});

test("notes: saved with 保存并应用 only, trimmed", () => {
  const s = { ...defaults, po0fw_token: "pgnfw_TEST", po0fw_notes: formatNotes({ 2: { icon: "office", text: " 公司 " } }) };
  assert.deepEqual(decode(fieldsFor(1, s).po0fw_notes), { 2: { icon: "office", text: "公司" } });
  assert.equal(fieldsFor(1, { ...s, po0fw_notes: "" }).po0fw_notes, "");
  assert.equal("po0fw_notes" in fieldsFor(4, { ...s, po0fw_notify: "bark", po0fw_bark_url: "https://example.test/k" }), false);
});
