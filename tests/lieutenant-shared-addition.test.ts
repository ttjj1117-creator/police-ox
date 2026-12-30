import { expect, it } from "vitest";
import {
  initialOriginalState,
  startSession,
  defaultSelection,
} from "../src/original/engine";
import {
  emptySyncLocal,
  type AccountSnapshot,
} from "../src/original/sync/local";
import {
  prepareSharedLieutenantAddition,
  canCheckSharedAddition,
} from "../src/original/sync/shared-additions";
import { syntheticRealPackage } from "./fixtures/lieutenant";

const release = "a".repeat(64),
  approved = [release];
function setup() {
  const po = syntheticRealPackage("po"),
    p = syntheticRealPackage("lieut");
  const state = initialOriginalState("real");
  state.data = { questions: [...po.questions], assets: [], packages: [po] };
  state.marks[po.questions[0].id] = true;
  const snapshot: AccountSnapshot = {
    generation: 1,
    state,
    meta: emptySyncLocal(),
  };
  const shared = {
    questions: [...po.questions, ...p.questions],
    assets: [],
    packages: [po, p],
  };
  return { snapshot, shared, p };
}
it("never activates existing-account additions until an exact reviewed private release is approved", async () => {
  const { snapshot, shared } = setup();
  expect(canCheckSharedAddition(snapshot, [])).toBe(false);
  expect(
    await prepareSharedLieutenantAddition(
      snapshot,
      shared,
      release,
      () => true,
    ),
  ).toBe(snapshot);
  expect(
    await prepareSharedLieutenantAddition(
      snapshot,
      shared,
      "b".repeat(64),
      () => true,
      approved,
    ),
  ).toBe(snapshot);
});
it("does not replay an installed release or move its marker back to a late older release", async () => {
  const { snapshot, shared } = setup(),
    latest = "b".repeat(64),
    history = [release, latest];
  snapshot.meta.sharedLibraryRelease = latest;
  expect(canCheckSharedAddition(snapshot, history)).toBe(false);
  expect(
    await prepareSharedLieutenantAddition(
      snapshot,
      shared,
      release,
      () => true,
      history,
    ),
  ).toBe(snapshot);
  expect(
    await prepareSharedLieutenantAddition(
      snapshot,
      shared,
      latest,
      () => true,
      history,
    ),
  ).toBe(snapshot);
});
it("adds only separate lieutenant packages, preserves personal records and queues one bank event", async () => {
  const { snapshot, shared } = setup(),
    before = structuredClone(snapshot);
  shared.packages[0].questions[0].body = [
    { type: "text", text: "TEST_ONLY unauthorized PO replacement" },
  ];
  // The PO objects above share references in this fixture; detach the real local snapshot.
  const input = before;
  const next = await prepareSharedLieutenantAddition(
    input,
    shared,
    release,
    () => true,
    approved,
  );
  expect(next.state.data.questions).toHaveLength(6);
  expect(
    next.state.data.questions.filter((q) => q.source.examCode === "po"),
  ).toEqual(before.state.data.questions);
  expect(next.state.marks).toEqual(before.state.marks);
  expect(next.state.attempts).toEqual(before.state.attempts);
  expect(next.state.sessions).toEqual(before.state.sessions);
  expect(next.meta.outbox.map((event) => event.kind)).toEqual(["bank"]);
  expect(next.meta.sharedLibraryRelease).toBe(release);
  expect(input).toEqual(before);
});
it("keeps explicit question and package deletions from reviving", async () => {
  const { snapshot, shared, p } = setup();
  snapshot.state.removedQuestionIds = [p.questions[0].id];
  snapshot.state.data.questions.push({
    ...structuredClone(p.questions[0]),
    lifecycle: "retired",
  });
  snapshot.meta.projection.questionTombstones = [p.questions[1].id];
  const next = await prepareSharedLieutenantAddition(
    snapshot,
    shared,
    release,
    () => true,
    approved,
  );
  expect(
    next.state.data.questions
      .filter((q) => q.source.examCode === "lieut" && q.lifecycle === "active")
      .map((q) => q.id),
  ).toEqual([p.questions[2].id]);
  expect(
    next.state.data.questions.find((q) => q.id === p.questions[0].id)
      ?.lifecycle,
  ).toBe("retired");
  expect(next.state.removedQuestionIds).toEqual(
    snapshot.state.removedQuestionIds,
  );
  const blocked = setup();
  blocked.snapshot.meta.projection.packageTombstones = [blocked.p.packageId];
  expect(
    (
      await prepareSharedLieutenantAddition(
        blocked.snapshot,
        blocked.shared,
        release,
        () => true,
        approved,
      )
    ).state.data,
  ).toEqual(blocked.snapshot.state.data);
});
it("leaves a complete bank and its marker to the pinned correction validator", async () => {
  const { snapshot, shared, p } = setup();
  snapshot.state.data.packages.push(structuredClone(p));
  snapshot.state.data.questions.push(...structuredClone(p.questions));
  shared.packages[1].questions[0].revision++;
  const before = structuredClone(snapshot);
  expect(
    await prepareSharedLieutenantAddition(
      snapshot, shared, release, () => true, approved, approved,
    ),
  ).toBe(snapshot);
  expect(snapshot).toEqual(before);
  expect(snapshot.meta.sharedLibraryRelease).toBeUndefined();
  expect(canCheckSharedAddition(snapshot, approved)).toBe(true);
  expect(canCheckSharedAddition(
    { ...snapshot, meta: { ...snapshot.meta, sharedCorrectionRelease: release } },
    approved,
  )).toBe(false);
  await expect(
    prepareSharedLieutenantAddition(
      snapshot, shared, release, () => true, approved, ["b".repeat(64)],
    ),
  ).rejects.toThrow(/개인 경위/);
});
it("protects a private edit and rolls back the whole candidate on conflict", async () => {
  const { snapshot, shared, p } = setup();
  snapshot.state.data.questions.push({
    ...structuredClone(p.questions[0]),
    revision: 2,
  });
  const before = structuredClone(snapshot);
  // A partial bank must still reject conflicting input even with both approvals.
  await expect(
    prepareSharedLieutenantAddition(
      snapshot, shared, release, () => true, approved, approved,
    ),
  ).rejects.toThrow(/개인 경위/);
  expect(snapshot).toEqual(before);
});
it("defers active learning, pending private bank changes and account transitions", async () => {
  const { snapshot, shared } = setup();
  snapshot.meta.outbox = [{ kind: "bank" } as any];
  expect(
    await prepareSharedLieutenantAddition(
      snapshot,
      shared,
      release,
      () => true,
      approved,
    ),
  ).toBe(snapshot);
  snapshot.meta.outbox = [];
  let checks = 0;
  expect(
    await prepareSharedLieutenantAddition(
      snapshot,
      shared,
      release,
      () => ++checks === 1,
      approved,
    ),
  ).toBe(snapshot);
  const learning = setup();
  startSession(learning.snapshot.state, "real", defaultSelection, "study");
  expect(canCheckSharedAddition(learning.snapshot, approved)).toBe(false);
  const conflicted = setup();
  conflicted.snapshot.meta.projection.bankConflicts = [{} as any];
  expect(canCheckSharedAddition(conflicted.snapshot, approved)).toBe(false);
});
it("rejects an approved marker with no separate lieutenant package or pending source QA", async () => {
  const { snapshot, shared, p } = setup();
  const before = structuredClone(snapshot);
  await expect(
    prepareSharedLieutenantAddition(
      snapshot,
      { ...shared, packages: [] },
      release,
      () => true,
      approved,
    ),
  ).rejects.toThrow(/별도 경위/);
  p.questions[0].qa.textStatus = "pending";
  await expect(
    prepareSharedLieutenantAddition(
      snapshot,
      shared,
      release,
      () => true,
      approved,
    ),
  ).rejects.toThrow(/검수/);
  expect(snapshot).toEqual(before);
});
