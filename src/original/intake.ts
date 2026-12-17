import type { HwpReference, OriginalPackage } from "./model";
import { canonicalExplanationValue } from "./explanations/contract";

export interface LieutenantAdministration {
  cohort: number;
  nominalYear: number;
  writtenTestDate: string;
  examCode: "lieut";
  track: "general";
}
export interface LieutenantSourceEvidence {
  questionHwp?: HwpReference;
  answerHwp?: HwpReference & { subjectColumn: string };
}
/** A detached intake view. It preserves the supplied IDs, answers, QA and text;
 * sidecar provenance never promotes a pending QA status to checked. */
export function attachLieutenantProvenance(
  pack: OriginalPackage,
  administration: LieutenantAdministration,
  evidence: ReadonlyMap<string, LieutenantSourceEvidence> = new Map(),
): OriginalPackage {
  if (administration.examCode !== "lieut" || administration.track !== "general")
    throw Error("경위 일반 인계 정보가 필요합니다.");
  const result = structuredClone(pack);
  for (const q of result.questions) {
    if (
      q.source.examCode !== "lieut" ||
      q.source.year !== Number(administration.writtenTestDate.slice(0, 4)) ||
      q.source.round !== String(administration.cohort)
    )
      throw Error(
        "실제 시행연도·기수 기반 원본 ID를 보존한 별도 경위 묶음이 필요합니다.",
      );
    const fields = {
      examDate: administration.writtenTestDate,
      recruitmentYear: administration.nominalYear,
      cohort: administration.cohort,
      recruitmentCategory: "general" as const,
      ...(evidence.get(q.id) ?? {}),
    };
    for (const [key, value] of Object.entries(fields)) {
      const prior = (q.source as unknown as Record<string, unknown>)[key];
      if (
        prior !== undefined &&
        canonicalExplanationValue(prior) !== canonicalExplanationValue(value)
      )
        throw Error(`questions.${q.id}.source.${key}: 인계 출처 충돌`);
    }
    Object.assign(q.source, fields);
  }
  return result;
}

export { inspectWhitespaceOnlyCorrection } from "./whitespace";
