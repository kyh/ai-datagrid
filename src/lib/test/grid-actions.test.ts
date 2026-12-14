import assert from "node:assert/strict";
import { test } from "node:test";

import { applyRowUpdates } from "@/hooks/use-data-grid";
import {
  deletionTargets,
  isUserColumn,
  locateCells,
  normalizeWrite,
  prepareWrites,
  rangeCells,
} from "@/lib/grid-actions";
import { actionSchema } from "@/lib/workspace-action";

test("writes reject invalid rows, mistyped data and inaccessible system columns", () => {
  assert.equal(
    actionSchema.safeParse({ action: "write", cells: [{ row: 0, columnId: "A", value: "oops" }] })
      .success,
    false,
  );
  assert.equal(
    actionSchema.safeParse({ action: "open_table", route: "https://example.com" }).success,
    false,
  );
  assert.equal(isUserColumn("select"), false);
  assert.equal(isUserColumn("add-column"), false);
  assert.equal(normalizeWrite("12", { variant: "number" }), 12);
  assert.equal(normalizeWrite("Infinity", { variant: "number" }), undefined);
  assert.equal(normalizeWrite("true", { variant: "short-text" }), "true");
  assert.equal(normalizeWrite("no", { variant: "checkbox" }), false);
  assert.deepEqual(normalizeWrite(null, { variant: "multi-select", options: [] }), []);
  assert.equal(normalizeWrite("ghost", { variant: "select", options: [] }), undefined);
  assert.equal(normalizeWrite("https://example.com/a.pdf", { variant: "file" }), undefined);
});

test("reverse ranges use on-screen column order", () => {
  assert.deepEqual(
    [
      ...rangeCells(
        ["B", "A", "C"],
        { columnId: "A", rowIndex: 1 },
        { columnId: "B", rowIndex: 0 },
      ),
    ],
    ["0:B", "0:A", "1:B", "1:A"],
  );
});

test("late results follow sorted records and reject stale targets", () => {
  const rows = [{ original: { A: "one" } }, { original: { A: "two" } }];
  const cell = { columnId: "A", rowIndex: 0 };
  assert.deepEqual(locateCells(rows, rows.toReversed(), ["A"])(cell), { ...cell, rowIndex: 1 });
  assert.equal(locateCells(rows, rows.slice(1), ["A"])(cell), undefined);
  assert.equal(locateCells(rows, structuredClone(rows), ["A"])(cell), undefined);
  assert.equal(locateCells(rows, rows, ["B"])(cell), undefined);
});

test("a filtered edit preserves every hidden record", () => {
  const records = [{ A: "first" }, { A: "second" }, { A: "third" }];
  const next = applyRowUpdates(new Map([[2, [{ columnId: "A", value: "changed" }]]]), [], records);
  assert.deepEqual(next, [{ A: "first" }, { A: "second" }, { A: "changed" }]);
  assert.equal(next[0], records[0]);
});

test("column review rejects protected and missing ids as a batch", () => {
  const columns = [{ id: "select" }, { id: "A", meta: { label: "Owner" } }];
  assert.equal(deletionTargets(columns, ["A", "select"]), null);
  assert.equal(deletionTargets(columns, ["missing"]), null);
  assert.deepEqual(deletionTargets(columns, ["A", "A"])?.labels, ["Owner"]);
});

test("a turn can fill new rows and columns, then revisit the same row without losing cells", () => {
  const original = { A: "existing" };
  const appended = { A: "" };
  const rows = [{ original }, { original: appended }];
  const columns = [{ id: "A" }, { id: "B" }];
  const first = prepareWrites(rows, [original, appended], columns, [
    { columnId: "B", rowIndex: 0, value: "owner" },
    { columnId: "B", rowIndex: 1, value: "new owner" },
  ]);
  assert.equal(first.error, null);
  const committed = first.apply([original, appended]);
  for (const [i, revision] of first.revisions) {
    rows[i] = { original: revision };
  }
  const next = prepareWrites(rows, committed, columns, [
    { columnId: "A", rowIndex: 1, value: "revised" },
  ]);
  assert.equal(next.error, null);
  assert.deepEqual(next.apply(committed), [
    { A: "existing", B: "owner" },
    { A: "revised", B: "new owner" },
  ]);
  const changed = prepareWrites(rows, structuredClone(committed), columns, [
    { columnId: "A", rowIndex: 1, value: "overwrites user" },
  ]);
  assert.ok(changed.error);
});
