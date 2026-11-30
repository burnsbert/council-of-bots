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
import { createHash } from "node:crypto";
import {
  parsePersona,
  formatPersonaMarkdown,
  templatePersonas,
  resolveTemperament,
  agentPersonaInstructions,
} from "../src/persona.js";

test("no temperament omits the instruction layer while preserving the selected persona", () => {
  const none = resolveTemperament("none");
  assert.equal(none.prompt, "");
  assert.equal(
    agentPersonaInstructions(null, none),
    "Bring a thoughtful, practical generalist perspective.",
  );
  const content = formatPersonaMarkdown({
    name: "Quinn",
    body: "Review architecture.",
    temperament: "none",
  });
  assert.equal(parsePersona(content).temperament, "none");
  const instructions = agentPersonaInstructions(parsePersona(content), none);
  assert.match(instructions, /Review architecture/);
  assert.doesNotMatch(
    instructions,
    /Session temperament:|Adopt .* temperament|takes precedence over conflicting tone/,
  );
});

test("persona temperament round trips and all current defaults are explicit", () => {
  const content = formatPersonaMarkdown({
    name: "Quinn",
    body: "Investigate the issue.",
    temperament: "exploratory",
  });
  assert.equal(parsePersona(content).temperament, "exploratory");
  assert.equal(
    parsePersona("# Quinn\nOld custom file").temperament,
    "analytical",
  );
  assert.throws(
    () => parsePersona("---\nname: Quinn\ntemperament: reckless\n---\nText"),
    /Unknown temperament/,
  );
  assert.throws(
    () =>
      formatPersonaMarkdown({
        name: "Quinn",
        body: "Text",
        temperament: "reckless",
      }),
    /Unknown temperament/,
  );
  const roster = templatePersonas({ includeContent: true });
  assert.equal(roster.length, 28);
  for (const p of roster) {
    assert.ok(
      p.subtitle && p.subtitle.length <= 60,
      `${p.name} has a concise subtitle`,
    );
    assert.match(p.content, /^temperament: /m);
    assert.equal(resolveTemperament(p.temperament).id, p.temperament);
  }
  for (const removed of ["julia", "susan", "lucy", "albert", "marco", "blake"])
    assert.ok(!roster.some((p) => p.id === `${removed}.md`));
  for (const added of [
    "celeste",
    "bard",
    "ada",
    "victor",
    "joe",
    "tess",
    "ruth",
    "simon",
    "leon",
    "nadia",
  ])
    assert.ok(roster.some((p) => p.id === `${added}.md`));
});

test("subtitles survive structured and raw persona parsing while legacy files remain valid", () => {
  const content = formatPersonaMarkdown({
    name: "Quinn",
    subtitle: 'Rules & "Logic"',
    focus: 'Clear "what-if" scenarios: C:\\path\\check',
    body: "Reason carefully.",
  });
  const parsed = parsePersona(content);
  assert.equal(parsed.subtitle, 'Rules & "Logic"');
  assert.equal(parsed.focus, 'Clear "what-if" scenarios: C:\\path\\check');
  const reparsed = parsePersona(
    formatPersonaMarkdown({
      name: parsed.name,
      subtitle: parsed.subtitle,
      focus: parsed.focus,
      temperament: parsed.temperament,
      body: "Reason carefully.",
    }),
  );
  assert.equal(reparsed.subtitle, 'Rules & "Logic"');
  assert.equal(reparsed.focus, 'Clear "what-if" scenarios: C:\\path\\check');
  assert.equal(parsePersona("# Quinn\nOlder persona").subtitle, undefined);
});

test("library migration updates untouched defaults, retires originals, and preserves edits and deletions", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-persona-migration-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["src", "personas", "persona-templates"])
    mkdirSync(join(root, dir));
  const modulePath = join(root, "src", "persona.mjs");
  copyFileSync(new URL("../src/persona.js", import.meta.url), modulePath);
  writeFileSync(
    join(root, "src", "config.js"),
    `export const home = ${JSON.stringify(join(root, "data"))};`,
  );
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
  const previous = {};
  for (const name of ["Ward", "Susan", "Lucy", "Yui", "Hugo"]) {
    const filename = `${name.toLowerCase()}.md`;
    const original = `# ${name}\nOriginal instructions\n`;
    previous[filename] = createHash("sha256").update(original).digest("hex");
    if (name !== "Hugo")
      writeFileSync(
        join(root, "personas", filename),
        original.replaceAll("\n", "\r\n") +
          (["Lucy", "Yui"].includes(name) ? "Custom addition" : ""),
      );
  }
  writeFileSync(
    join(root, "persona-templates", "migration.json"),
    JSON.stringify({ revision: 2, previous }),
  );
  for (const name of ["Ward", "Yui", "Hugo", "Joe"])
    writeFileSync(
      join(root, "persona-templates", `${name.toLowerCase()}.md`),
      formatPersonaMarkdown({
        name,
        body: "New instructions",
        temperament: "supportive",
      }),
    );
  const dir = join(root, "personas");
  writeFileSync(
    join(dir, ".initialized"),
    JSON.stringify({ seeded: Object.keys(previous) }),
  );
  const { listPersonas, seedPersonas } = await import(
    pathToFileURL(modulePath).href
  );
  const roster = listPersonas({ dir, includeContent: true });
  assert.equal(roster.find((p) => p.name === "Ward").temperament, "supportive");
  assert.ok(!existsSync(join(dir, "susan.md")));
  assert.match(readFileSync(join(dir, "lucy.md"), "utf8"), /Custom addition/);
  assert.match(readFileSync(join(dir, "yui.md"), "utf8"), /Custom addition/);
  assert.ok(!existsSync(join(dir, "hugo.md")));
  assert.ok(existsSync(join(dir, "joe.md")));
  assert.equal(JSON.parse(readFileSync(join(dir, ".initialized"))).revision, 2);
  assert.deepEqual(seedPersonas(dir).updated, []);
  assert.deepEqual(seedPersonas(dir, { restoreMissing: true }).copied, [
    "hugo.md",
  ]);
  assert.ok(!existsSync(join(dir, "susan.md")));
});

test("HTTP joins snapshot default and overridden temperaments across restart without changing the persona", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-temperament-api-"));
  const options = { root, port: 0, personasDir: join(root, "library") };
  let app = await startServer(options);
  t.after(async () => {
    await app.close();
    rmSync(root, { recursive: true, force: true });
  });
  const roomId = app.store.create({ title: "Temperaments" }).room.id;
  const request = async (body) => {
    const response = await fetch(`${app.url}/api/rooms/${roomId}/join`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${app.control}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ engine: "Codex", model: "test", ...body }),
    });
    return { status: response.status, data: await response.json() };
  };
  const library = await (await fetch(`${app.url}/api/personas`)).json();
  assert.equal(library.temperaments.length, 7);
  const persona = library.personas.find((p) => p.id === "yui.md");
  const original = readFileSync(persona.path, "utf8");
  const invalid = await request({ persona, temperament: "reckless" });
  assert.equal(invalid.status, 400);
  assert.equal(app.store.snapshot(roomId).members.length, 0);
  const overridden = (await request({ persona, temperament: "challenging" }))
    .data;
  assert.equal(overridden.temperament.id, "challenging");
  assert.equal(overridden.persona.temperament, "perfectionist");
  assert.match(
    overridden.agentInstructions,
    /takes precedence over conflicting tone/,
  );
  assert.match(overridden.agentInstructions, /Adopt a challenging temperament/);
  assert.match(
    readFileSync(join(overridden.workspace, "TEMPERAMENT.md"), "utf8"),
    /Adopt a challenging temperament/,
  );
  assert.equal(readFileSync(persona.path, "utf8"), original);
  app.store.leave(overridden.member.id, "test");
  const defaulted = (await request({ persona })).data;
  assert.equal(defaulted.temperament.id, "perfectionist");
  app.store.leave(defaulted.member.id, "test");
  const noTemperament = await request({ persona, temperament: "none" });
  assert.equal(noTemperament.status, 200);
  assert.equal(noTemperament.data.temperament.id, "none");
  assert.equal(noTemperament.data.temperament.prompt, "");
  assert.equal(noTemperament.data.persona.temperament, "perfectionist");
  assert.doesNotMatch(
    noTemperament.data.agentInstructions,
    /Session temperament:|Adopt .* temperament/,
  );
  assert.equal(
    existsSync(join(noTemperament.data.workspace, "TEMPERAMENT.md")),
    false,
  );
  assert.equal(readFileSync(persona.path, "utf8"), original);
  await app.close();
  app = await startServer(options);
  const members = app.store.snapshot(roomId).members;
  assert.equal(
    members.find((m) => m.id === noTemperament.data.member.id).temperament.id,
    "none",
  );
  assert.equal(
    members.find((m) => m.id === overridden.member.id).temperament.prompt,
    overridden.temperament.prompt,
  );
  assert.equal(
    members.find((m) => m.id === defaulted.member.id).temperament.id,
    "perfectionist",
  );
});

test("legacy library imports once without overwriting edits or restoring deleted defaults", async (t) => {
  const root = mkdtempSync(join(tmpdir(), "council-persona-import-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const dir of ["src", "souls", "personas", "persona-templates"])
    mkdirSync(join(root, dir));
  const modulePath = join(root, "src", "persona.mjs");
  copyFileSync(new URL("../src/persona.js", import.meta.url), modulePath);
  writeFileSync(
    join(root, "src", "config.js"),
    `export const home = ${JSON.stringify(join(root, "data"))};`,
  );
  writeFileSync(join(root, "package.json"), '{"type":"module"}');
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
  const dir = join(root, "data", "personas");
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
    name: "Quinn",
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
