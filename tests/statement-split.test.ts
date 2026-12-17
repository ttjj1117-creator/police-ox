import { expect, it } from "vitest";
import { syntheticRealPackage } from "./fixtures/lieutenant";
import { assertStatementSplit } from "../src/original/sync/shared-corrections";
function fixture() {
  const before = syntheticRealPackage("lieut").questions[0];
  before.qa.textStatus = "pending";
  before.body = [
    { type: "text", text: "TEST_ONLY" },
    {
      type: "statements",
      entries: [
        { label: "가", text: "A나.B" },
        { label: "다", text: "C라.D" },
      ],
    },
  ];
  const after = structuredClone(before);
  after.revision++;
  after.gradingRevision++;
  after.body[1] = {
    type: "statements",
    entries: [
      { label: "가", text: "A" },
      { label: "나", text: "B" },
      { label: "다", text: "C" },
      { label: "라", text: "D" },
    ],
  };
  return { before, after };
}
it("allows only the reviewed inline-label split with identical reading order, choices, answer and metadata", () => {
  const { before, after } = fixture();
  expect(() => assertStatementSplit(before, after)).not.toThrow();
  expect(after.choices).toEqual(before.choices);
  expect(after.officialAnswer).toEqual(before.officialAnswer);
});
it.each(["order", "text", "choice", "answer", "qa", "grade", "active"])(
  "rejects statement split with changed %s",
  (field) => {
    const { before, after } = fixture();
    if (field === "order" && after.body[1].type === "statements")
      after.body[1].entries.reverse();
    if (field === "text" && after.body[1].type === "statements")
      after.body[1].entries[0].text = "DIFFERENT";
    if (field === "choice")
      after.choices[0].blocks = [{ type: "text", text: "DIFFERENT" }];
    if (field === "answer") after.officialAnswer.acceptedChoices = [4];
    if (field === "qa") after.qa.textStatus = "checked";
    if (field === "active") before.qa.textStatus = "checked";
    if (field === "grade") after.gradingRevision = before.gradingRevision;
    expect(() => assertStatementSplit(before, after)).toThrow(/정정 반입 중단/);
  },
);
