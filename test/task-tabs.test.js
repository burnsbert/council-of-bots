import test from "node:test";
import assert from "node:assert/strict";
import { taskFinished, taskStatusLabels } from "../web/channel-tasks.js";

test("completed and cancelled tasks go on the Completed tasks tab, every other task on Active tasks", () => {
  const finished = Object.keys(taskStatusLabels).filter((status) => taskFinished({ status }));
  assert.deepEqual(finished, ["completed", "cancelled"]);
  for (const status of ["open", "assigned", "in_progress", "blocked", "handoff_pending"])
    assert.equal(taskFinished({ status }), false, `${status} is active`);
});
