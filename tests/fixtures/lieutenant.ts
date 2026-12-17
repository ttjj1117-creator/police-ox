import { demoData } from "../../src/original/demo";
import type { OriginalPackage } from "../../src/original/model";
import { expectedQuestionId } from "../../src/original/validation";
// Nonlegal demo content with synthetic source/QA metadata. Never an actual exam.
export function syntheticRealPackage(
  code: "po" | "lieut",
  full = false,
): OriginalPackage {
  const p = structuredClone(demoData().packages[0]);
  p.packageId = `TEST_ONLY_${code}`;
  p.dataKind = "real";
  if (!full)
    p.questions = [
      p.questions[0],
      p.questions.find((q) => q.subjectId === "criminal")!,
      p.questions.find((q) => q.subjectId === "police")!,
    ];
  for (const q of p.questions) {
    q.source = {
      ...q.source,
      examCode: code,
      year: 2024,
      round: "1",
      examName: "TEST_ONLY nonlegal fixture",
      questionPdf: { fileName: "TEST_ONLY_question.pdf", pages: [1] },
      answerPdf: {
        fileName: "TEST_ONLY_answer.pdf",
        pages: [1],
        subjectColumn: (
          {
            constitution: "헌법",
            criminal: "형사법",
            police: "경찰학",
          } as Record<string, string>
        )[q.subjectId],
      },
    };
    if (code === "lieut")
      Object.assign(q.source, {
        examDate: "2024-02-29",
        recruitmentYear: 2025,
        cohort: 74,
        recruitmentCategory: "general",
      });
    q.officialAnswer.status = "final";
    q.id = expectedQuestionId(q);
  }
  return p;
}
