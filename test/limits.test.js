import test from "node:test";
import assert from "node:assert/strict";
import worker from "../src/index.js";

// The local database has no daily limit, so this one fails the way Cloudflare's does.
const failing = (message) => {
  const fail = async () => { throw new Error(message); };
  const s = { bind: () => s, first: fail, all: fail, run: fail };
  return { prepare: () => s, batch: fail };
};
const call = (path, message) => worker.fetch(new Request(`https://w.dev${path}`, { headers: { authorization: "Bearer secret" } }), { TRIGGER_TOKEN: "secret", DB: failing(message) });

test("the database's daily limit gets its own answer", async () => {
  for (const kind of ["read", "write"]) {
    const message = `D1_ERROR: Your account has exceeded D1's free tier daily row ${kind} limit. Upgrade to a paid plan or wait until tomorrow (midnight UTC) to continue.`;
    for (const path of ["/app/data", "/status"]) {
      const r = await call(path, message);
      assert.equal(r.status, 503);
      assert.equal((await r.json()).limit, "day");
    }
  }
});

test("other database errors are not taken for the limit", async () => {
  await assert.rejects(call("/app/data", "D1_ERROR: no such table: users"), /no such table/);
});
