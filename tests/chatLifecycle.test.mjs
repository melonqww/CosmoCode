import test from "node:test";
import assert from "node:assert/strict";
import { ARCHIVE_RETENTION_MS, CONTEXT_COMPACTION_THRESHOLD, archiveRecord, restoreRecord, maintainArchive, archiveDaysLeft, createDemoSteps, recoverRun, formatDuration } from "../src/lib/chatLifecycle.ts";
const start = Date.UTC(2026, 8, 30, 12);

test("archive survives until the exact 20-day boundary and expires at that boundary", () => {
  const archived = archiveRecord({ id: "archived", archived: false }, start);
  const active = { id: "active", archived: false };
  const input = [archived, active];
  assert.equal(maintainArchive(input, start + ARCHIVE_RETENTION_MS - 1), input);
  assert.deepEqual(maintainArchive(input, start + ARCHIVE_RETENTION_MS), [active]);
  assert.equal(archiveDaysLeft(archived, start), 20);
  assert.equal(archiveDaysLeft(archived, start + ARCHIVE_RETENTION_MS - 1), 1);
});
test("legacy archived chats receive one timestamp instead of being deleted", () => {
  const result = maintainArchive([{ id: "legacy", archived: true }], start);
  assert.equal(result[0].archivedAt, start);
  assert.equal(maintainArchive(result, start + 86400000), result);
});
test("restoring cancels expiry; a new archive starts a fresh retention period", () => {
  const first = archiveRecord({ archived: false }, start);
  assert.equal(archiveRecord(first, start + 1000).archivedAt, start);
  const restored = restoreRecord(first);
  assert.equal(restored.archivedAt, undefined);
  assert.equal(maintainArchive([restored], start + ARCHIVE_RETENTION_MS * 2).length, 1);
  assert.equal(archiveRecord(restored, start + 5000).archivedAt, start + 5000);
});
test("demo pauses at context threshold, reduces usage and resumes before completing", () => {
  for (const limit of [32000, 64000, 96000, 128000]) {
    const steps = createDemoSteps(start, limit, 0);
    const pauseIndex = steps.findIndex((step) => step.status === "compacting");
    assert.ok(pauseIndex > 0);
    assert.ok(steps[pauseIndex].contextUsed >= limit * CONTEXT_COMPACTION_THRESHOLD);
    const pauseEvents = steps[pauseIndex].events;
    assert.equal(pauseEvents.at(-1).kind, "compaction");
    assert.equal(pauseEvents.at(-1).status, "running");
    assert.equal(steps[pauseIndex + 1].status, "running");
    assert.ok(steps[pauseIndex + 1].contextUsed < steps[pauseIndex].contextUsed);
    assert.equal(steps.at(-1).status, "completed");
    assert.ok(steps.at(-1).events.every((event) => event.status === "completed"));
    assert.equal(steps.at(-1).at, 8000);
    assert.ok(steps.at(-1).answer);
    assert.equal(steps[0].events[0].status, "running", "past snapshots are immutable");
  }
});
test("reloading an unfinished run marks it interrupted without counting offline time", () => {
  const run = { startedAt: start, updatedAt: start + 2600, status: "compacting", demo: true };
  const recovered = recoverRun(run, start + 3600000);
  assert.equal(recovered.status, "interrupted");
  assert.equal(recovered.finishedAt, start + 2600);
  const completed = { ...run, status: "completed", finishedAt: start + 8000 };
  assert.equal(recoverRun(completed), completed);
  assert.equal(formatDuration(187000), "3 мин 7 с");
});
