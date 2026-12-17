import { expect, it } from "vitest";
import { syntheticRealPackage } from "./fixtures/lieutenant";
import { assertChoiceColumns } from "../src/original/sync/shared-corrections";
function fixture() {
  const a = syntheticRealPackage("lieut").questions[0];
  a.qa.textStatus = "pending";
  a.body = [
    { type: "text", text: "TEST_ONLY neutral table" },
    { type: "statements", entries: [{ label: "가", text: "나. 다. 라." }] },
  ];
  a.officialAnswer.acceptedChoices = [4];
  for (const c of a.choices)
    c.blocks = [
      {
        type: "text",
        text: [1, 2, 3, 4].map((n) => `CELL_${c.number}_${n}`).join(" "),
      },
    ];
  const b = structuredClone(a);
  b.revision++;
  b.gradingRevision++;
  b.body = b.body.slice(0, -1);
  for (const c of b.choices)
    c.blocks = [
      {
        type: "statements",
        entries: ["가.", "나.", "다.", "라."].map((label, i) => ({
          label,
          text: `CELL_${c.number}_${i + 1}`,
        })),
      },
    ];
  return { a, b };
}
it("preserves the exact 4x4 cells, row order, stem and answer while assigning headings to each choice", () => {
  const { a, b } = fixture();
  expect(() => assertChoiceColumns(a, b)).not.toThrow();
  expect(b.officialAnswer).toEqual(a.officialAnswer);
});
it.each(["header", "cell", "row", "stem", "answer", "qa", "active", "version"])(
  "rejects table migration changing %s",
  (field) => {
    const { a, b } = fixture();
    const block = b.choices[0].blocks[0];
    if (field === "header" && block.type === "statements")
      block.entries[0].label = "나.";
    if (field === "cell" && block.type === "statements")
      block.entries.reverse();
    if (field === "row") b.choices.reverse();
    if (field === "stem") b.body = [{ type: "text", text: "DIFFERENT" }];
    if (field === "answer") b.officialAnswer.acceptedChoices = [1];
    if (field === "qa") b.qa.textStatus = "checked";
    if (field === "active") a.qa.textStatus = "checked";
    if (field === "version") b.gradingRevision--;
    expect(() => assertChoiceColumns(a, b)).toThrow(/정정 반입 중단/);
  },
);
