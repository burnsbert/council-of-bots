import test from "node:test";
import assert from "node:assert/strict";
import { archivedFilter, loadSearchOptions, saveSearchOption, splitArchived } from "../web/archived-filter.js";

const items = [
  { id: "a", title: "Active one" },
  { id: "b", title: "Old one", archived: true },
  { id: "c", title: "Active two", archived: false },
  { id: "d", title: "Old two", archived: 1 },
];
const ids = (list) => list.map((i) => i.id);

test("archived items are hidden unless include archived is on, whatever is typed", () => {
  for (const query of ["", "   ", "one"]) {
    assert.deepEqual(ids(archivedFilter(items, { query, includeArchived: false })), ["a", "c"], JSON.stringify(query));
    assert.deepEqual(ids(archivedFilter(items, { query })), ["a", "c"], `${JSON.stringify(query)}: off by default`);
  }
  assert.deepEqual(ids(archivedFilter(items)), ["a", "c"]);
});

test("with include archived on, archived items are listed in their original order, even with nothing typed", () => {
  for (const query of ["", "   ", "one"]) assert.deepEqual(ids(archivedFilter(items, { query, includeArchived: true })), ["a", "b", "c", "d"], JSON.stringify(query));
});

test("an empty list stays empty", () => {
  assert.deepEqual(archivedFilter([], { query: "x" }), []);
});

// A stand-in for localStorage.
const memory = (initial = {}) => { const data = { ...initial }; return { getItem: (k) => (k in data ? data[k] : null), setItem: (k, v) => { data[k] = String(v); } }; };
const broken = { getItem() { throw new Error("storage is blocked"); }, setItem() { throw new Error("storage is blocked"); } };

test("the search options start as archived off and contents on, and stick once changed", () => {
  assert.deepEqual(loadSearchOptions(memory()), { includeArchived: false, matchContents: true });
  const storage = memory();
  saveSearchOption(storage, "includeArchived", true);
  assert.deepEqual(loadSearchOptions(storage), { includeArchived: true, matchContents: true }, "only the changed option moves");
  saveSearchOption(storage, "matchContents", false);
  assert.deepEqual(loadSearchOptions(storage), { includeArchived: true, matchContents: false }, "a saved off sticks even where the default is on");
  saveSearchOption(storage, "includeArchived", false);
  assert.deepEqual(loadSearchOptions(storage), { includeArchived: false, matchContents: false });
});

test("blocked or unreadable storage falls back to the defaults and never throws", () => {
  assert.deepEqual(loadSearchOptions(broken), { includeArchived: false, matchContents: true });
  assert.doesNotThrow(() => saveSearchOption(broken, "includeArchived", true));
  assert.deepEqual(loadSearchOptions(undefined), { includeArchived: false, matchContents: true });
  assert.deepEqual(loadSearchOptions(memory({ "council-search-include-archived": "garbage" })), { includeArchived: false, matchContents: true });
});

test("conversations and work channels list open items first, then an Archived group, each in order", () => {
  const { open, archived } = splitArchived(items);
  assert.deepEqual(ids(open), ["a", "c"]);
  assert.deepEqual(ids(archived), ["b", "d"]);
  assert.deepEqual(splitArchived([]), { open: [], archived: [] });
  assert.deepEqual(ids(splitArchived(items.slice(0, 1)).open), ["a"]);
  assert.deepEqual(splitArchived(items.slice(0, 1)).archived, [], "no archived items, no group");
});
