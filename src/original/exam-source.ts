import type { HwpReference, Namespace, Question } from "./model";

// Inclusive administration-date window of the existing PO bank (2022/1–2026/2).
// Recruitment year is display metadata; supplied cohort-based round IDs stay intact.
export const ORIGINAL_EXAM_DATE_WINDOW = {
  from: "2022-03-26",
  through: "2026-08-22",
} as const;
export const examLabels: Record<string, string> = {
  po: "순경 공채",
  lieut: "경위 공채 일반",
  demo: "시연",
  all: "전체 시험",
};
export function validExamDate(date: string): boolean {
  return (
    /^\d{4}-\d{2}-\d{2}$/.test(date) &&
    Number.isFinite(Date.parse(date)) &&
    new Date(date).toISOString().slice(0, 10) === date
  );
}
export function lieutenantSourceReady(q: Question): boolean {
  const s = q.source;
  return (
    s.examCode === "lieut" &&
    s.recruitmentCategory === "general" &&
    !!s.examDate &&
    validExamDate(s.examDate) &&
    s.examDate >= ORIGINAL_EXAM_DATE_WINDOW.from &&
    s.examDate <= ORIGINAL_EXAM_DATE_WINDOW.through &&
    Number(s.examDate.slice(0, 4)) === s.year &&
    (s.round === String(s.cohort) || s.round === "1") &&
    Number.isInteger(s.recruitmentYear) &&
    s.recruitmentYear! >= 1900 &&
    Number.isInteger(s.cohort) &&
    s.cohort! > 0
  );
}
export function matchesExamSelection(
  q: Question,
  namespace: Namespace,
  code?: string,
): boolean {
  if (namespace === "demo")
    return (
      q.source.examCode === "demo" &&
      (!code || code === "all" || code === "demo")
    );
  return code === "all" || q.source.examCode === (code || "po");
}
export function examSourceLabel(q: Question): string {
  const s = q.source;
  if (s.examCode !== "lieut") return `${s.year}년 ${s.round}차`;
  return `${examLabels.lieut} · ${s.year}년 시행${s.examDate ? ` (${s.examDate})` : ""}${s.recruitmentYear ? ` · ${s.recruitmentYear}년도` : ""}${s.cohort ? ` · ${s.cohort}기` : ""}`;
}
export function validateExamAdministrations(questions: Question[]): void {
  const rounds = new Map<string, string>(),
    cohorts = new Map<number, string>();
  for (const q of questions) {
    const s = q.source,
      at = `questions.${q.id}.source`;
    for (const reference of [s.questionHwp, s.answerHwp])
      if (reference && !validHwpReference(reference))
        throw Error(
          `${at}: HWP 원본 해시와 정확한 스트림·레코드 위치가 필요합니다.`,
        );
    if (s.examDate !== undefined && !validExamDate(s.examDate))
      throw Error(
        `${at}.examDate: 실제 시행일은 유효한 YYYY-MM-DD여야 합니다.`,
      );
    if (s.examCode !== "lieut") {
      if (
        s.recruitmentCategory !== undefined ||
        s.recruitmentYear !== undefined ||
        s.cohort !== undefined ||
        s.questionHwp !== undefined ||
        s.answerHwp !== undefined
      )
        throw Error(
          `${at}: 경위 채용 정보는 순경·시연 출처에 붙일 수 없습니다.`,
        );
      continue;
    }
    if (s.examDate) {
      if (Number(s.examDate.slice(0, 4)) !== s.year)
        throw Error(
          `${at}.year: 명목 채용연도가 아닌 실제 시행연도를 사용하세요.`,
        );
      if (
        s.examDate < ORIGINAL_EXAM_DATE_WINDOW.from ||
        s.examDate > ORIGINAL_EXAM_DATE_WINDOW.through
      )
        throw Error(
          `${at}.examDate: 기존 순경 기출의 실제 시행일 범위를 벗어납니다.`,
        );
      if (s.round !== String(s.cohort) && s.round !== "1")
        throw Error(
          `${at}.round: 인계된 기수 기반 회차와 cohort가 일치해야 합니다. 기존 1 회차 ID도 보존합니다.`,
        );
    }
    if (!lieutenantSourceReady(q)) continue; // Older incomplete imports remain held.
    const identity = JSON.stringify([
      s.examDate,
      s.recruitmentYear,
      s.cohort,
      s.recruitmentCategory,
    ]);
    const roundKey = JSON.stringify([s.examCode, s.year, s.round]);
    if (rounds.has(roundKey) && rounds.get(roundKey) !== identity)
      throw Error(`${at}: 같은 시험 회차의 시행일·채용연도·기수 충돌입니다.`);
    if (cohorts.has(s.cohort!) && cohorts.get(s.cohort!) !== roundKey)
      throw Error(`${at}.cohort: 같은 기수가 다른 시행 회차에 중복됐습니다.`);
    rounds.set(roundKey, identity);
    cohorts.set(s.cohort!, roundKey);
  }
}

export function validHwpReference(ref: HwpReference): boolean {
  const start = /^(BodyText|ViewText)\/Section(\d+)#(\d+)$/.exec(
      ref.recordStart,
    ),
    end = /^(BodyText|ViewText)\/Section(\d+)#(\d+)$/.exec(ref.recordEnd);
  return (
    !!ref.fileName.trim() &&
    !/[\\/]/.test(ref.fileName) &&
    /\.hwp$/i.test(ref.fileName) &&
    /^[a-f0-9]{64}$/.test(ref.sha256) &&
    !!start &&
    !!end &&
    start[1] === end[1] &&
    (Number(start[2]) < Number(end[2]) ||
      (start[2] === end[2] && Number(start[3]) <= Number(end[3])))
  );
}
export function hasQuestionEvidence(q: Question): boolean {
  return (
    !!q.source.questionPdf ||
    (q.source.examCode === "lieut" &&
      !!q.source.questionHwp &&
      validHwpReference(q.source.questionHwp))
  );
}
export function hasAnswerEvidence(q: Question): boolean {
  return (
    !!q.source.answerPdf ||
    (q.source.examCode === "lieut" &&
      !!q.source.answerHwp &&
      validHwpReference(q.source.answerHwp))
  );
}
