import type { OriginalPackage, Question } from "./model";
import { canonical } from "../domain/schema";

/** Strict spacing-review gate; not a revision, import, grading or binding bypass. */
export function inspectWhitespaceOnlyCorrection(
  before: OriginalPackage,
  after: OriginalPackage,
): { questionIds: string[]; paths: string[] } {
  const old = structuredClone(before),
    next = structuredClone(after),
    paths: string[] = [],
    ids = new Set<string>();
  const strip = (text: string) => text.replace(/\p{White_Space}/gu, "");
  const normalize = (pack: OriginalPackage, isNext: boolean) => {
    for (const [qi, q] of pack.questions.entries()) {
      const original = before.questions[qi];
      const groups = [
        { blocks: q.body, prior: original?.body, path: `questions.${qi}.body` },
        ...q.choices.map((choice, ci) => ({
          blocks: choice.blocks,
          prior: original?.choices[ci]?.blocks,
          path: `questions.${qi}.choices.${ci}.blocks`,
        })),
      ];
      for (const group of groups)
        for (const [bi, block] of group.blocks.entries()) {
          const prior = group.prior?.[bi];
          if (block.type === "text") {
            if (isNext && prior?.type === "text" && prior.text !== block.text) {
              paths.push(`${group.path}.${bi}.text`);
              ids.add(q.id);
            }
            block.text = strip(block.text);
          } else if (block.type === "statements")
            for (const [ei, entry] of block.entries.entries()) {
              if (
                isNext &&
                prior?.type === "statements" &&
                prior.entries[ei]?.text !== entry.text
              ) {
                paths.push(`${group.path}.${bi}.entries.${ei}.text`);
                ids.add(q.id);
              }
              entry.text = strip(entry.text);
            }
        }
    }
  };
  normalize(old, false);
  normalize(next, true);
  if (canonical(old) !== canonical(next))
    throw Error(
      "띄어쓰기 정정 범위 위반: 비공백 문자 또는 텍스트 외 필드가 바뀌었습니다.",
    );
  return { questionIds: [...ids], paths };
}

/** A presentation-only revision must preserve every non-text field, including QA,
 * grading revision, sources and classification. Same-revision content is still rejected. */
export function isWhitespaceOnlyQuestionRevision(
  before: Question,
  after: Question,
): boolean {
  if (
    after.revision <= before.revision ||
    after.gradingRevision !== before.gradingRevision
  )
    return false;
  const wrap = (q: Question) => ({ questions: [q] }) as OriginalPackage;
  try {
    inspectWhitespaceOnlyCorrection(
      wrap(before),
      wrap({ ...after, revision: before.revision }),
    );
    return true;
  } catch {
    return false;
  }
}
export function prepareWhitespaceRevision(
  before: OriginalPackage,
  corrected: OriginalPackage,
): OriginalPackage {
  const changed = inspectWhitespaceOnlyCorrection(before, corrected),
    result = structuredClone(corrected);
  if (!changed.questionIds.length) return result;
  const ids = new Set(changed.questionIds);
  result.packageVersion++;
  for (const q of result.questions) if (ids.has(q.id)) q.revision++;
  return result;
}
