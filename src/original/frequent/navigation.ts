import { bookNodes, units } from "../validation";
import type { Question } from "../model";

export const UNASSIGNED_BOOK_UNIT = "book:unassigned";
const nodes = new Map(bookNodes.map((node) => [node.id, node]));

export function hasFrequentBookUnit(question: Question): boolean {
  return !!question.classification?.bookUnitIds.some(
    (id) => nodes.get(id)?.subjectId === question.subjectId,
  );
}

export function frequentUnitPath(id: string): string[] {
  if (!id) return ["전체 단원"];
  if (id === UNASSIGNED_BOOK_UNIT) return ["기본서 단원 미지정"];
  const result: string[] = [],
    seen = new Set<string>();
  let current = nodes.get(id);
  while (current && !seen.has(current.id)) {
    seen.add(current.id);
    result.unshift(current.label);
    current = current.parentId ? nodes.get(current.parentId) : undefined;
  }
  if (result.length) return result;
  const unit = units.find((unit) => unit.code === id);
  return unit ? [unit.group, unit.title] : ["이전 선택 단원"];
}

export function frequentSearchKey(value: string): string {
  return value.normalize("NFKC").toLocaleLowerCase("ko").replace(/\s+/gu, "");
}

export function filterFrequentTitles<
  T extends { title: string; aliases: string[] },
>(rows: T[], search: string): T[] {
  const key = frequentSearchKey(search);
  return key
    ? rows.filter((row) =>
        [row.title, ...row.aliases].some((title) =>
          frequentSearchKey(title).includes(key),
        ),
      )
    : rows;
}

export const frequentUnitSubject = (id: string) =>
  nodes.get(id)?.subjectId ??
  units.find((unit) => unit.code === id)?.subjectId ??
  "";
