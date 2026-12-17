import type { OriginalData } from "../model";
import { activeSession } from "../engine";
import { lieutenantSourceReady } from "../exam-source";
import { validateOriginalState } from "../storage";
import { canonical } from "../../domain/schema";
import { mergeMigrationBank } from "./protocol";
import { queueChanges, type AccountSnapshot } from "./local";

// Exact private release approved after independent review and isolated intake checks.
// No question, explanation, credential, or study record is bundled in this list.
export const approvedLieutenantReleases: readonly string[] = [
  "60812fcbef36f21761b6036b5a18dcbfb0878350310c2f46664f3175d15cdf82",
  "da3c934787389fa776a503b7a191aafec7f5d76b5347cd10ab11383c868ed9c5",
];

export function canCheckSharedAddition(
  snapshot: AccountSnapshot,
  approved: readonly string[] = approvedLieutenantReleases,
): boolean {
  return (
    approved.length > 0 &&
    approved.indexOf(snapshot.meta.sharedLibraryRelease ?? "") <
      approved.length - 1 &&
    !activeSession(snapshot.state) &&
    !snapshot.meta.outbox.some((event) => event.kind === "bank") &&
    !snapshot.meta.projection.bankConflicts.length
  );
}

/** Additive intake, never a replacement of personal questions or study records.
 * Caller downloads through SharedLibrary's authenticated, digest-checked path. */
export async function prepareSharedLieutenantAddition(
  snapshot: AccountSnapshot,
  shared: OriginalData,
  releaseId: string,
  current: () => boolean,
  approved: readonly string[] = approvedLieutenantReleases,
): Promise<AccountSnapshot> {
  if (
    !current() ||
    !approved.includes(releaseId) ||
    approved.indexOf(releaseId) <=
      approved.indexOf(snapshot.meta.sharedLibraryRelease ?? "") ||
    !canCheckSharedAddition(snapshot, approved)
  )
    return snapshot;
  const blockedPackages = new Set(snapshot.meta.projection.packageTombstones);
  const sourcePackages = shared.packages.filter(
    (pack) =>
      pack.questions.length &&
      pack.questions.every((q) => q.source.examCode === "lieut"),
  );
  if (!sourcePackages.length)
    throw Error("검수된 별도 경위 공유 묶음이 없습니다.");
  const packages = sourcePackages.filter(
    (pack) => !blockedPackages.has(pack.packageId),
  );
  if (
    packages.some((pack) =>
      pack.questions.some(
        (q) =>
          !lieutenantSourceReady(q) ||
          q.qa.textStatus !== "checked" ||
          q.qa.answerStatus !== "checked" ||
          !["constitution", "criminal", "police"].includes(q.subjectId),
      ),
    )
  )
    throw Error("공유 경위 자료의 일반 분야·시행일·과목 검수가 필요합니다.");
  const questions = packages.flatMap((pack) => pack.questions);
  const removed = [
    ...new Set([
      ...(snapshot.state.removedQuestionIds ?? []),
      ...snapshot.meta.projection.questionTombstones,
    ]),
  ];
  const blockedQuestions = new Set(removed);
  const existing = new Map(snapshot.state.data.questions.map((q) => [q.id, q]));
  for (const q of questions)
    if (
      !blockedQuestions.has(q.id) &&
      existing.has(q.id) &&
      canonical(existing.get(q.id)) !== canonical(q)
    )
      throw Error(
        "기존 개인 경위 문항과 공유 자료가 다릅니다. 기존 자료를 보존하고 반입 검토가 필요합니다.",
      );
  const assetIds = new Set(
    packages.flatMap((pack) => pack.assets.map((asset) => asset.assetId)),
  );
  const data = mergeMigrationBank(
    snapshot.state.data,
    {
      questions,
      packages,
      assets: shared.assets.filter((asset) => assetIds.has(asset.assetId)),
    },
    { ...snapshot.meta.projection, questionTombstones: removed },
  );
  const state = { ...snapshot.state, data };
  await validateOriginalState(state, "real");
  if (!current()) return snapshot;
  const changed = canonical(data) !== canonical(snapshot.state.data);
  return {
    ...snapshot,
    state,
    meta: {
      ...(changed
        ? queueChanges(snapshot.state, state, snapshot.meta)
        : snapshot.meta),
      revision: snapshot.meta.revision,
      sharedLibraryRelease: releaseId,
    },
  };
}
