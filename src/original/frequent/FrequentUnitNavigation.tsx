import { useMemo } from "react";
import { bookNodes, subjectLabels } from "../validation";
import { UNASSIGNED_BOOK_UNIT } from "./navigation";

type BookNode = (typeof bookNodes)[number];
export function FrequentUnitNavigation({
  subjectId,
  selectedId,
  expanded,
  onExpand,
  onSelect,
}: {
  subjectId: string;
  selectedId: string;
  expanded: string[];
  onExpand: (ids: string[]) => void;
  onSelect: (id: string) => void;
}) {
  const children = useMemo(() => {
    const result = new Map<string | null, BookNode[]>();
    for (const node of bookNodes) {
      if (subjectId && node.subjectId !== subjectId) continue;
      result.set(node.parentId, [...(result.get(node.parentId) ?? []), node]);
    }
    for (const group of result.values())
      group.sort((a, b) => a.order - b.order || a.id.localeCompare(b.id));
    return result;
  }, [subjectId]);
  const render = (node: BookNode) => {
    const nested = children.get(node.id) ?? [];
    const select = (
      <button
        type="button"
        aria-current={selectedId === node.id ? "true" : undefined}
        onClick={() => onSelect(node.id)}
      >
        {node.label}
      </button>
    );
    return (
      <li key={node.id}>
        {nested.length ? (
          <details
            open={expanded.includes(node.id)}
            onToggle={(event) => {
              const open = event.currentTarget.open;
              if (open === expanded.includes(node.id)) return;
              onExpand(
                open
                  ? [...expanded, node.id]
                  : expanded.filter((id) => id !== node.id),
              );
            }}
          >
            <summary>
              {!subjectId && node.parentId === null
                ? `${subjectLabels[node.subjectId]} · `
                : ""}
              {node.label}
            </summary>
            {select}
            <ul>{nested.map(render)}</ul>
          </details>
        ) : (
          select
        )}
      </li>
    );
  };
  return (
    <nav aria-label="빈출 기본서 목차" className="frequent-unit-tree">
      <h2>기본서 목차</h2>
      <button
        type="button"
        aria-current={!selectedId ? "true" : undefined}
        onClick={() => onSelect("")}
      >
        전체 단원
      </button>
      <button
        type="button"
        aria-current={selectedId === UNASSIGNED_BOOK_UNIT ? "true" : undefined}
        onClick={() => onSelect(UNASSIGNED_BOOK_UNIT)}
      >
        기본서 단원 미지정
      </button>
      <ul>{(children.get(null) ?? []).map(render)}</ul>
      <p className="frequent-meta">
        여러 단원에 연결된 문항은 각 단원에서 보이며, 같은 범위 안에서는 한 번만
        셉니다. 미지정 문항은 별도로 확인할 수 있습니다.
      </p>
    </nav>
  );
}
