import assert from "node:assert/strict";
import { test } from "node:test";
import { boundaryRows } from "../src/table-representatives.js";

const rows = [
  "【表格行】资格类别：A1 | 子类型：常规 | 区间：2～4",
  "【表格行】资格类别：A1 | 子类型：合作渠道 | 区间：2～4",
  "【表格行】资格类别：A1 | 子类型：特例 | 区间：3～4",
  "【表格行】资格类别：A10 | 子类型：常规 | 区间：6～8",
  "【表格行】资格类别：A10 | 子类型：合作渠道 | 区间：6～8",
];

test("representative rows preserve each requested category's base and exceptional ranges", () => {
  const selected = boundaryRows(rows.join("\n"), "A1 的范围和合作渠道分别是什么？");
  assert.deepEqual(selected, [rows[1], rows[2]]);
  assert.deepEqual(boundaryRows(rows.join("\n"), "A10 的范围？"), [rows[3]]);
});

test("tables without repeated numeric values stay on the ordinary passage ranking path", () => {
  const distinct = rows.map((row, index) => row.replace(/\d+～\d+$/, `${index}～${index + 1}`));
  const nonnumeric = rows.map(row => row.replace(/\d+～\d+$/, "按场景设置"));
  assert.deepEqual(boundaryRows(distinct.join("\n"), "A1 的范围？"), []);
  assert.deepEqual(boundaryRows(nonnumeric.join("\n"), "A1 的范围？"), []);
});
