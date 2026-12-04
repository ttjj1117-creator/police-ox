import { expect, it } from "vitest";
import questions from "./fixtures/explanations/questions.demo.json";
import type { Question } from "../src/original/model";
import { bookNodes } from "../src/original/validation";
import { matchesFrequentUnit } from "../src/original/frequent/analysis";
import {
  filterFrequentTitles,
  frequentUnitPath,
  hasFrequentBookUnit,
  UNASSIGNED_BOOK_UNIT,
} from "../src/original/frequent/navigation";

it("normalizes spacing and compatibility characters in titles and aliases without reordering or duplicating rows", () => {
  const rows = [
    { title: "위법 수집 증거", aliases: ["증거 배제"], id: 1 },
    { title: "위법수집증거 예외", aliases: [], id: 2 },
  ];
  expect(filterFrequentTitles(rows, " 위법\t수집증거 ")).toEqual(rows);
  expect(filterFrequentTitles(rows, "증 거 배 제")).toEqual([rows[0]]);
  expect(filterFrequentTitles(rows, " ")).toBe(rows);
  expect(
    filterFrequentTitles([{ title: "ABC 1", aliases: [] }], "ａｂｃ１"),
  ).toHaveLength(1);
});

it("keeps all assigned book units, ancestor matches and unassigned questions without guessing from study-unit metadata", () => {
  const q = structuredClone(questions.questions[0]) as Question;
  const nodes = bookNodes.filter(
    (node) => node.subjectId === q.subjectId && node.parentId,
  );
  const first = nodes[0],
    second = nodes.find((node) => node.id !== first.id)!;
  q.classification!.bookUnitIds = [first.id, second.id, first.id];
  expect(hasFrequentBookUnit(q)).toBe(true);
  expect(matchesFrequentUnit(q, first.id)).toBe(true);
  expect(matchesFrequentUnit(q, second.id)).toBe(true);
  expect(matchesFrequentUnit(q, first.parentId!)).toBe(true);
  expect(matchesFrequentUnit(q, UNASSIGNED_BOOK_UNIT)).toBe(false);
  expect(frequentUnitPath(first.id).at(-1)).toBe(first.label);
  const other = bookNodes.find((node) => node.subjectId !== q.subjectId)!;
  q.classification!.bookUnitIds = ["TEST_ONLY_missing", other.id];
  expect(matchesFrequentUnit(q, UNASSIGNED_BOOK_UNIT)).toBe(true);
  // A confirmed study unit alone does not invent a basic-book position.
  q.classification!.bookUnitIds = [];
  expect(matchesFrequentUnit(q, UNASSIGNED_BOOK_UNIT)).toBe(true);
  q.classification = null;
  expect(matchesFrequentUnit(q, UNASSIGNED_BOOK_UNIT)).toBe(true);
  expect(matchesFrequentUnit(q, "")).toBe(true);
});
