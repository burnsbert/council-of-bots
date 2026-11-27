import test from "node:test";
import assert from "node:assert/strict";
import {
  mkdtempSync,
  mkdirSync,
  copyFileSync,
  writeFileSync,
  readFileSync,
  existsSync,
  rmSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { startServer } from "../src/server.js";

test("legacy library imports once without overwriting edits or restoring deleted defaults", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-persona-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["src", "souls", "personas", "persona-templates"])
    mkdirSync(join(root, dir));
  const modulePath = join(root, "src", "persona.mjs");
  copyFileSync(new URL("../src/persona.js", import.meta.url), modulePath);
  const original = "# Lucy\nOriginal default";
  const custom = "# Lucy\nCustomized legacy persona";
  writeFileSync(join(root, "persona-templates", "lucy.md"), original);
  writeFileSync(
    join(root, "persona-templates", "blake.md"),
    "# Blake\nDefault",
  );
  writeFileSync(join(root, "souls", "lucy.md"), custom);
  writeFileSync(join(root, "souls", "ada.md"), "# Ada\nLegacy custom");
  writeFileSync(join(root, "personas", "ada.md"), "# Ada\nNewer edit");
  writeFileSync(
    join(root, "souls", ".initialized"),
    JSON.stringify({ seeded: ["lucy.md", "blake.md"] }),
  );
  const { seedPersonas, listPersonas } = await import(
    pathToFileURL(modulePath).href
  );
  const dir = join(root, "personas");
  seedPersonas(dir);
  assert.equal(readFileSync(join(dir, "lucy.md"), "utf8"), custom);
  assert.equal(readFileSync(join(dir, "ada.md"), "utf8"), "# Ada\nNewer edit");
  assert.equal(existsSync(join(dir, "blake.md")), false);
  assert.equal(readFileSync(join(root, "souls", "lucy.md"), "utf8"), custom);
  rmSync(join(dir, "lucy.md"));
  seedPersonas(dir);
  assert.equal(existsSync(join(dir, "lucy.md")), false);
  assert.deepEqual(
    listPersonas({ dir }).map((p) => p.name),
    ["Ada"],
  );
  seedPersonas(dir, { restoreMissing: true });
  assert.equal(readFileSync(join(dir, "lucy.md"), "utf8"), original);
});

test("legacy API requests and stored personas remain readable after restart", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-persona-api-"));
  const options = { root, port: 0, soulsDir: join(root, "library") };
  let app = await startServer(options);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const request = async (path, body) => {
    const response = await fetch(app.url + "/api" + path, {
      method: body ? "POST" : "GET",
      headers: {
        Authorization: `Bearer ${app.control}`,
        "Content-Type": "application/json",
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    assert.ok(response.ok, await response.clone().text());
    return response.json();
  };
  const oldLibrary = await request("/souls");
  const library = await request("/personas");
  assert.deepEqual(oldLibrary.souls, library.personas);
  const created = await request("/souls", {
    name: "Ada",
    body: "Legacy client",
  });
  assert.ok(
    (await request("/personas")).personas.some((p) => p.id === created.id),
  );
  const room = app.store.create({ title: "Compatibility" });
  const joined = await request(`/rooms/${room.room.id}/join`, {
    engine: "Codex",
    model: "test",
    soul: { content: "# Lucy\nLegacy snapshot", filename: "SOUL.md" },
  });
  assert.equal(joined.member.name, "Lucy");
  assert.deepEqual(joined.member.persona, joined.member.soul);
  assert.equal(
    readFileSync(join(joined.workspace, "PERSONA.md"), "utf8"),
    "# Lucy\nLegacy snapshot",
  );
  await app.close();
  app = await startServer(options);
  const member = app.store
    .snapshot(room.room.id)
    .members.find((m) => m.id === joined.member.id);
  assert.equal(member.persona.filename, "SOUL.md");
  assert.equal(
    app.store.get("SELECT content FROM souls WHERE memberId=?", member.id)
      .content,
    "# Lucy\nLegacy snapshot",
  );
});
