import { expect, it } from "vitest";
import { syntheticRealPackage } from "./fixtures/lieutenant";
import {
  attachLieutenantProvenance,
  inspectWhitespaceOnlyCorrection,
} from "../src/original/intake";
import {
  expectedQuestionId,
  isEligible,
  validatePackage,
} from "../src/original/validation";
import { validHwpReference } from "../src/original/exam-source";
import { responseResult } from "../src/original/engine";

const admin = {
  cohort: 74,
  nominalYear: 2025,
  writtenTestDate: "2024-08-03",
  examCode: "lieut",
  track: "general",
} as const;
function intake() {
  const p = syntheticRealPackage("lieut");
  for (const q of p.questions) {
    q.source.round = "74";
    q.id = expectedQuestionId(q);
    delete q.source.examDate;
    delete q.source.cohort;
    delete q.source.recruitmentYear;
    delete q.source.recruitmentCategory;
    q.source.questionPdf = null;
    q.source.answerPdf = null;
    q.qa.textStatus = "pending";
    q.qa.answerStatus = "pending";
  }
  return p;
}
const ref = {
  fileName: "TEST_ONLY.hwp",
  sha256: "a".repeat(64),
  recordStart: "ViewText/Section1#45",
  recordEnd: "ViewText/Section1#73",
};
it("attaches truthful detached metadata while preserving supplied cohort IDs, QA, answers and text", async () => {
  const p = intake(),
    before = structuredClone(p),
    evidence = new Map(
      p.questions.map((q) => [
        q.id,
        {
          questionHwp: ref,
          answerHwp: {
            ...ref,
            subjectColumn: (
              {
                constitution: "헌법",
                criminal: "형사법",
                police: "경찰학",
              } as any
            )[q.subjectId],
          },
        },
      ]),
    );
  const next = attachLieutenantProvenance(p, admin, evidence);
  expect(p).toEqual(before);
  await validatePackage(next, "real");
  for (const [i, q] of next.questions.entries()) {
    expect(q.id).toBe(before.questions[i].id);
    expect(q.qa).toEqual(before.questions[i].qa);
    expect(q.officialAnswer).toEqual(before.questions[i].officialAnswer);
    expect(q.body).toEqual(before.questions[i].body);
    expect(isEligible(q, "real")).toBe(false);
    q.qa.textStatus = "checked";
    q.qa.answerStatus = "checked";
    expect(isEligible(q, "real")).toBe(true); // Synthetic evidence only; actual QA is never promoted.
  }
  await validatePackage(next, "real");
  expect(() =>
    attachLieutenantProvenance(
      next,
      { ...admin, writtenTestDate: "2024-08-04" },
      evidence,
    ),
  ).toThrow(/충돌/);
  expect(() =>
    attachLieutenantProvenance(p, { ...admin, cohort: 75 }, evidence),
  ).toThrow(/기수/);
});
it("rejects forged, backwards or cross-stream HWP locators and PO crossover", async () => {
  expect(validHwpReference(ref)).toBe(true);
  for (const invalid of [
    { ...ref, fileName: "../file.hwp" },
    { ...ref, sha256: "x".repeat(64) },
    { ...ref, recordStart: "ViewText/Section1#74" },
    { ...ref, recordEnd: "BodyText/Section1#73" },
  ])
    expect(validHwpReference(invalid)).toBe(false);
  const po = syntheticRealPackage("po");
  po.questions[0].source.questionHwp = ref;
  await expect(validatePackage(po, "real")).rejects.toThrow(/경위/);
});
it("preserves multiple accepted choices and keeps all-correct out of normal/OX grading", async () => {
  const p = syntheticRealPackage("lieut"),
    q = p.questions[0];
  q.officialAnswer.kind = "multiple";
  q.officialAnswer.acceptedChoices = [1, 4];
  await validatePackage(p, "real");
  expect(responseResult(1, q.officialAnswer.acceptedChoices)).toBe("correct");
  expect(responseResult(4, q.officialAnswer.acceptedChoices)).toBe("correct");
  expect(responseResult(2, q.officialAnswer.acceptedChoices)).toBe("incorrect");
  q.officialAnswer.kind = "all_correct";
  q.officialAnswer.acceptedChoices = [];
  await validatePackage(p, "real");
  expect(isEligible(q, "real")).toBe(false);
});
it("accepts whitespace edits only in textual body/choices, without mutating the baseline", () => {
  const p = syntheticRealPackage("po"),
    next = structuredClone(p),
    before = structuredClone(p);
  const block = next.questions[0].body.find((b) => b.type === "text")!;
  if (block.type !== "text") throw Error("fixture");
  block.text = " \n" + block.text.replace(/ /g, "\u00a0") + "\t";
  const result = inspectWhitespaceOnlyCorrection(p, next);
  expect(result.questionIds).toEqual([p.questions[0].id]);
  expect(result.paths).toHaveLength(1);
  expect(p).toEqual(before);
});
it.each([
  "punctuation",
  "answer",
  "id",
  "revision",
  "qa",
  "source",
  "exportedAt",
  "choiceNumber",
])("rejects spacing review that changes %s", (kind) => {
  const p = syntheticRealPackage("po"),
    next = structuredClone(p),
    q = next.questions[0];
  if (kind === "punctuation") q.body = [{ type: "text", text: "TEST_ONLY!" }];
  if (kind === "answer") q.officialAnswer.acceptedChoices = [4];
  if (kind === "id") q.id += "_changed";
  if (kind === "revision") q.revision++;
  if (kind === "qa") q.qa.textStatus = "pending";
  if (kind === "source") q.source.examName += " ";
  if (kind === "exportedAt") next.exportedAt = "2026-12-17T00:00:00Z";
  if (kind === "choiceNumber") q.choices[0].number = 2;
  expect(() => inspectWhitespaceOnlyCorrection(p, next)).toThrow(
    /정정 범위 위반/,
  );
});
