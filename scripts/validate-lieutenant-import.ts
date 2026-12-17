import { readFile } from "node:fs/promises";
import { validatePackage, isEligible } from "../src/original/validation";
import {
  lieutenantSourceReady,
  ORIGINAL_EXAM_DATE_WINDOW,
} from "../src/original/exam-source";

const file = process.argv[2];
if (!file) throw Error("비공개 경위 반입 JSON 경로를 지정하세요.");
const pack = await validatePackage(
  JSON.parse(await readFile(file, "utf8")),
  "real",
);
if (
  !pack.questions.length ||
  pack.questions.some((q) => q.source.examCode !== "lieut")
)
  throw Error(
    "경위 일반 공채 전용 묶음이 필요합니다. 순경·시연을 혼합하지 마세요.",
  );
if (
  pack.questions.some(
    (q) => !["constitution", "criminal", "police"].includes(q.subjectId),
  )
)
  throw Error("대상 과목은 헌법·형사법·경찰학입니다.");
const groups = new Map<string, number>();
for (const q of pack.questions) {
  const key = JSON.stringify([
    q.source.examDate ?? null,
    q.source.year,
    q.source.round,
    q.source.recruitmentYear ?? null,
    q.source.cohort ?? null,
    q.subjectId,
  ]);
  groups.set(key, (groups.get(key) ?? 0) + 1);
}
const ready = pack.questions.filter(lieutenantSourceReady).length;
console.log(
  JSON.stringify(
    {
      valid: true,
      packageId: pack.packageId,
      packageVersion: pack.packageVersion,
      dateWindow: ORIGINAL_EXAM_DATE_WINDOW,
      questions: pack.questions.length,
      sourceReady: ready,
      playable: pack.questions.filter((q) => isEligible(q, "real")).length,
      held: pack.questions.filter((q) => !isEligible(q, "real")).length,
      textChecked: pack.questions.filter((q) => q.qa.textStatus === "checked")
        .length,
      answerChecked: pack.questions.filter(
        (q) => q.qa.answerStatus === "checked",
      ).length,
      multiple: pack.questions.filter(
        (q) => q.officialAnswer.kind === "multiple",
      ).length,
      allCorrect: pack.questions.filter(
        (q) => q.officialAnswer.kind === "all_correct",
      ).length,
      groups: [...groups].map(([key, count]) => ({
        source: JSON.parse(key),
        count,
      })),
      note: "구조·참조 검사 결과입니다. 공식 원문·정답 대조나 법률 검증을 대신하지 않습니다.",
    },
    null,
    2,
  ),
);
if (
  process.argv.includes("--require-source-ready") &&
  ready !== pack.questions.length
)
  process.exitCode = 1;
if (
  process.argv.includes("--require-qa-reviewed") &&
  pack.questions.some(
    (q) =>
      !lieutenantSourceReady(q) ||
      q.qa.textStatus !== "checked" ||
      q.qa.answerStatus !== "checked",
  )
)
  process.exitCode = 1;
