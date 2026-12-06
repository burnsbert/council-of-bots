import test from "node:test";
import assert from "node:assert/strict";
import { readList } from "../web/markdown-lists.js";

const read = (text, from = 0) => readList(text.split("\n"), from);
const texts = (list) => list.items.map((item) => item.text);

test("numbered items separated by blank lines stay one list", () => {
  // The shape of channel event 5224, which showed every item as 1.
  const list = read("1. First\n\n2. Second\n\n3. Third\n\nAfter the list");
  assert.equal(list.ordered, true);
  assert.equal(list.start, 1);
  assert.deepEqual(texts(list), ["First", "Second", "Third"]);
  assert.equal(list.next, 5, "the list ends before the paragraph after it");
});

test("bullets indented under a numbered item belong to that item", () => {
  // The shape of channel event 5109, which restarted at 1 after the bullets.
  const lines = ["1. Lost acknowledgment", "2. Inner TimeoutError", "   - A box lookup", "   - The run's limit", "3. The create path", "4. timeouts.md", "", "Proof: 15 of 15"];
  const list = readList(lines, 0);
  assert.deepEqual(texts(list), ["Lost acknowledgment", "Inner TimeoutError", "The create path", "timeouts.md"]);
  assert.deepEqual(list.items[1].body, ["- A box lookup", "- The run's limit"], "dedented, ready to render as a nested list");
  assert.deepEqual(list.items[0].body, []);
  assert.equal(list.next, 6);
});

test("indented continuation lines and blank lines inside an item stay with it", () => {
  const list = read("1. Start\n   more of the first\n\n   a second paragraph\n2. Next");
  assert.deepEqual(texts(list), ["Start", "Next"]);
  assert.deepEqual(list.items[0].body, ["more of the first", "", "a second paragraph"]);
});

test("a list keeps the number it starts at, and items all numbered 1 still count up", () => {
  const later = read("4. Four\n5. Five");
  assert.equal(later.start, 4);
  const ones = read("1. A\n\n1. B\n\n1. C");
  assert.equal(ones.start, 1);
  assert.equal(ones.items.length, 3, "one list, so the page numbers them 1, 2, 3");
});

test("a list ends at unindented text, or at a list of the other kind", () => {
  assert.equal(read("1. A\nNot indented").next, 1);
  const switched = read("1. A\n- bullet");
  assert.deepEqual(texts(switched), ["A"]);
  assert.equal(switched.next, 1);
  assert.equal(read("- A\n\n1. B").next, 1, "the blank line is left for the next block");
});

test("bulleted lists work the same way", () => {
  const list = read("- One\n  - nested\n\n- Two");
  assert.equal(list.ordered, false);
  assert.deepEqual(texts(list), ["One", "Two"]);
  assert.deepEqual(list.items[0].body, ["- nested"]);
});

test("a line that isn't a list item isn't read as one", () => {
  assert.equal(read("Just text"), null);
  assert.equal(read("1.5 is a number"), null);
  assert.equal(read(""), null);
});
