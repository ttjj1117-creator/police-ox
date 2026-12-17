import { expect, it } from "vitest";
import { syntheticRealPackage } from "./fixtures/lieutenant";
import { prepareWhitespaceRevision } from "../src/original/whitespace";
import { previewMerge } from "../src/original/validation";
import {
  initialOriginalState,
  defaultSelection,
  startSession,
  answer,
  finish,
  selectQuestions,
} from "../src/original/engine";
import { aggregateLearning } from "../src/original/review-analytics";
import { validateOriginalState } from "../src/original/storage";
import {
  buildEvents,
  applyEvents,
  emptyProjection,
} from "../src/original/sync/protocol";
function fixture() {
  const before = syntheticRealPackage("po"),
    after = structuredClone(before);
  after.questions[0].body.push({ type: "text", text: "TEST_ONLY" });
  before.questions[0].body.push({ type: "text", text: "TEST_ONLY" });
  const b = after.questions[0].body[after.questions[0].body.length - 1];
  if (b.type === "text") b.text = " TEST_ ONLY\n";
  return { before, after };
}
it("bumps package/question presentation versions while preserving grading, old snapshots and wrong-answer scope", async () => {
  const { before, after } = fixture(),
    state = initialOriginalState("real");
  state.data = {
    questions: before.questions,
    packages: [before],
    assets: before.assets,
  };
  const session = startSession(
    state,
    "real",
    { ...defaultSelection, limit: 1 },
    "study",
  );
  const q = session.questions[0],
    wrong = ([1, 2, 3, 4] as const).find(
      (n) => !q.officialAnswer.acceptedChoices.includes(n),
    )!;
  answer(state, session.id, wrong);
  finish(state, session.id);
  const records = structuredClone({
      sessions: state.sessions,
      attempts: state.attempts,
      marks: state.marks,
    }),
    analytics = aggregateLearning(state, "real");
  const oldDevice = structuredClone(state);
  const next = prepareWhitespaceRevision(before, after);
  expect(next.packageVersion).toBe(before.packageVersion + 1);
  expect(next.questions[0].gradingRevision).toBe(
    before.questions[0].gradingRevision,
  );
  expect(next.questions[0].revision).toBe(before.questions[0].revision + 1);
  state.data = (await previewMerge(state.data, next, "real")).data;
  expect(await validateOriginalState(state, "real")).toEqual(state);
  expect({
    sessions: state.sessions,
    attempts: state.attempts,
    marks: state.marks,
  }).toEqual(records);
  expect(
    selectQuestions(state, "real", {
      ...defaultSelection,
      filter: "incorrect",
    }).map((q) => q.id),
  ).toEqual([q.id]);
  expect(aggregateLearning(state, "real").overall).toEqual(analytics.overall);
  const event = buildEvents(oldDevice, state, {
    deviceId: "trial-pc",
    nextSequence: 1,
    baseCursor: 0,
    bankVersion: 0,
  }).events[0];
  const tablet = applyEvents(oldDevice, emptyProjection(), [
    { event, seq: 1, bankVersion: 1 },
  ]);
  expect(tablet.projection.bankConflicts).toEqual([]);
  expect(tablet.state.data).toEqual(state.data);
  expect(tablet.state.attempts).toEqual(records.attempts);
  expect(tablet.state.sessions).toEqual(records.sessions);
});
it("rejects same revisions, non-whitespace edits and combined answer/classification/QA/source changes", async () => {
  const { before, after } = fixture(),
    data = {
      questions: before.questions,
      packages: [before],
      assets: before.assets,
    };
  const same = structuredClone(after);
  same.packageVersion++;
  await expect(previewMerge(data, same, "real")).rejects.toThrow(/revision/);
  for (const kind of ["text", "answer", "qa", "classification", "source"]) {
    const next = prepareWhitespaceRevision(before, after),
      q = next.questions[0];
    if (kind === "text") q.body.push({ type: "text", text: "DIFFERENT" });
    if (kind === "answer") q.officialAnswer.acceptedChoices = [4];
    if (kind === "qa") q.qa.notes.push("changed");
    if (kind === "classification") q.classification = null;
    if (kind === "source") q.source.examName += "changed";
    await expect(previewMerge(data, next, "real")).rejects.toThrow(
      /gradingRevision/,
    );
    const previous = initialOriginalState("real");
    previous.data = data;
    const altered = structuredClone(previous);
    altered.data = {
      questions: next.questions,
      packages: [next],
      assets: next.assets,
    };
    const event = buildEvents(previous, altered, {
      deviceId: "trial-pc",
      nextSequence: 1,
      baseCursor: 0,
      bankVersion: 0,
    }).events[0];
    const received = applyEvents(previous, emptyProjection(), [
      { event, seq: 1, bankVersion: 1 },
    ]);
    expect(received.projection.bankConflicts).toHaveLength(1);
    expect(received.state.data).toEqual(previous.data);
  }
});
