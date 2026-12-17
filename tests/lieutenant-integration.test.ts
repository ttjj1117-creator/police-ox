import { describe, expect, it } from "vitest";
import { emptyData } from "../src/original/demo";
import {
  expectedQuestionId,
  isEligible,
  previewMerge,
  validatePackage,
} from "../src/original/validation";
import {
  answer,
  defaultSelection,
  examAvailability,
  finish,
  initialOriginalState,
  selectQuestions,
  startSession,
} from "../src/original/engine";
import { validateOriginalState } from "../src/original/storage";
import { aggregateLearning } from "../src/original/review-analytics";
import {
  examSourceLabel,
  ORIGINAL_EXAM_DATE_WINDOW,
} from "../src/original/exam-source";
import {
  questionFingerprint,
  sourceKey,
} from "../src/original/explanations/contract";
import {
  analyzeUnifiedFrequentIssues,
  buildFrequentIssuesIndex,
} from "../src/original/frequent/analysis";

import { syntheticRealPackage } from "./fixtures/lieutenant";
async function combined(full = false) {
  const po = syntheticRealPackage("po", full),
    lieut = syntheticRealPackage("lieut", full);
  const baseline = (await previewMerge(emptyData(), po, "real")).data;
  const merged = await previewMerge(baseline, lieut, "real");
  const state = initialOriginalState("real");
  state.data = merged.data;
  return { po, lieut, baseline, merged, state };
}

describe("lieutenant intake and source identity", () => {
  it("adds independently keyed originals while preserving every existing PO byte and fingerprint", async () => {
    const { po, lieut, baseline, merged } = await combined();
    expect(merged).toMatchObject({ added: 3, updated: 0, held: 0 });
    for (const q of po.questions) {
      const stored = merged.data.questions.find((x) => x.id === q.id)!;
      expect(stored).toEqual(q);
      expect(await questionFingerprint(stored)).toBe(
        await questionFingerprint(q),
      );
    }
    expect(baseline.questions).toEqual(po.questions);
    expect(sourceKey(po.questions[0])).not.toBe(sourceKey(lieut.questions[0]));
    expect(lieut.questions[0].id).toBe("lieut_const_2024_1_1");
    expect(examSourceLabel(lieut.questions[0])).toContain("2024년 시행");
    expect(examSourceLabel(lieut.questions[0])).toContain("2025년도");
    expect(examSourceLabel(lieut.questions[0])).toContain("74기");
  });
  it.each(["2023-02-29", "2022-03-25", "2026-08-23"])(
    "rejects an impossible or out-of-window actual date %s",
    async (date) => {
      const p = syntheticRealPackage("lieut");
      for (const q of p.questions) {
        q.source.examDate = date;
        q.source.year = Number(date.slice(0, 4));
        q.id = expectedQuestionId(q);
      }
      await expect(validatePackage(p, "real")).rejects.toThrow(/examDate/);
    },
  );
  it.each([ORIGINAL_EXAM_DATE_WINDOW.from, ORIGINAL_EXAM_DATE_WINDOW.through])(
    "includes date boundary %s rather than filtering the nominal recruitment year",
    async (date) => {
      const p = syntheticRealPackage("lieut");
      for (const q of p.questions) {
        q.source.examDate = date;
        q.source.year = Number(date.slice(0, 4));
        q.source.recruitmentYear = q.source.year + 1;
        q.id = expectedQuestionId(q);
      }
      expect(
        (await validatePackage(p, "real")).questions.every((q) =>
          isEligible(q, "real"),
        ),
      ).toBe(true);
    },
  );
  it("rejects nominal-year IDs, mismatched cohort rounds and conflicting administrations across packages", async () => {
    const p = syntheticRealPackage("lieut");
    p.questions[0].source.year = 2025;
    p.questions[0].id = expectedQuestionId(p.questions[0]);
    await expect(validatePackage(p, "real")).rejects.toThrow(/시행연도/);
    const round = syntheticRealPackage("lieut");
    round.questions[0].source.round = "75";
    round.questions[0].id = expectedQuestionId(round.questions[0]);
    await expect(validatePackage(round, "real")).rejects.toThrow(/cohort/);
    const old = syntheticRealPackage("lieut");
    const data = (await previewMerge(emptyData(), old, "real")).data;
    const conflicting = syntheticRealPackage("lieut");
    conflicting.packageId = "TEST_ONLY_conflict";
    conflicting.questions = conflicting.questions.slice(0, 1);
    conflicting.questions[0].source.questionNumber = 999;
    conflicting.questions[0].id = expectedQuestionId(conflicting.questions[0]);
    conflicting.questions[0].source.examDate = "2024-03-01";
    await expect(previewMerge(data, conflicting, "real")).rejects.toThrow(
      /시행일.*衝突|시행일.*충돌/,
    );
    expect(data.questions).toEqual(old.questions);
  });
  it("keeps incomplete imports held and never enables other subjects or demo crossover", async () => {
    const p = syntheticRealPackage("lieut");
    delete p.questions[0].source.examDate;
    expect((await previewMerge(emptyData(), p, "real")).held).toBe(1);
    expect(isEligible(p.questions[1], "demo")).toBe(false);
    const other = structuredClone(p.questions[1]);
    other.subjectId = "criminology";
    expect(isEligible(other, "real")).toBe(false);
  });
});

describe("mixed exam learning and preservation", () => {
  it("keeps the default PO scope and selects lieutenant or combined banks explicitly", async () => {
    const { state } = await combined();
    expect(
      selectQuestions(state, "real", {
        ...defaultSelection,
        subjectId: "",
      }).map((q) => q.source.examCode),
    ).toEqual(["po", "po", "po"]);
    expect(
      selectQuestions(state, "real", {
        ...defaultSelection,
        subjectId: "",
        examCode: "lieut",
      }),
    ).toHaveLength(3);
    expect(
      selectQuestions(state, "real", {
        ...defaultSelection,
        subjectId: "",
        examCode: "all",
      }),
    ).toHaveLength(6);
    expect(
      selectQuestions(state, "demo", { ...defaultSelection, examCode: "all" }),
    ).toHaveLength(0);
    expect(() =>
      startSession(
        state,
        "real",
        { ...defaultSelection, examCode: "all", year: "2024", round: "1" },
        "round",
      ),
    ).toThrow(/시험 종류/);
    const session = startSession(
      state,
      "real",
      { ...defaultSelection, examCode: "lieut", year: "2024", round: "1" },
      "round",
    );
    expect(session.questions).toHaveLength(1);
    expect(session.questions[0].id).toBe("lieut_const_2024_1_1");
  });
  it("retains PO wrong answers, marks and completed snapshots through import and backup validation", async () => {
    const po = syntheticRealPackage("po"),
      state = initialOriginalState("real");
    state.data = (await previewMerge(emptyData(), po, "real")).data;
    const session = startSession(
      state,
      "real",
      { ...defaultSelection, limit: 1 },
      "study",
    );
    const q = session.questions[0];
    const wrong = ([1, 2, 3, 4] as const).find(
      (n) => !q.officialAnswer.acceptedChoices.includes(n),
    )!;
    answer(state, session.id, wrong);
    finish(state, session.id);
    state.marks[q.id] = true;
    const records = structuredClone({
      attempts: state.attempts,
      sessions: state.sessions,
      marks: state.marks,
    });
    state.data = (
      await previewMerge(state.data, syntheticRealPackage("lieut"), "real")
    ).data;
    expect(await validateOriginalState(state, "real")).toEqual(state);
    expect({
      attempts: state.attempts,
      sessions: state.sessions,
      marks: state.marks,
    }).toEqual(records);
    expect(
      selectQuestions(state, "real", {
        ...defaultSelection,
        filter: "incorrect",
      }).map((q) => q.id),
    ).toEqual([q.id]);
    expect(
      selectQuestions(state, "real", {
        ...defaultSelection,
        filter: "incorrect",
        examCode: "lieut",
      }),
    ).toHaveLength(0);
    expect(aggregateLearning(state, "real").overall.N).toBe(3);
    expect(
      aggregateLearning(state, "real", {
        subjectId: "",
        year: "",
        round: "",
        examCode: "lieut",
      }).overall.N,
    ).toBe(3);
    expect(
      aggregateLearning(state, "real", {
        subjectId: "",
        year: "",
        round: "",
        examCode: "all",
      }).overall.N,
    ).toBe(6);
  });
  it("keeps lieutenant questions out of the 100-question PO mock and rejects a forged mixed-exam backup", async () => {
    const { state } = await combined(true);
    expect(
      examAvailability(state, "real", defaultSelection).every((a) =>
        a.candidates.every((q) => q.source.examCode === "po"),
      ),
    ).toBe(true);
    expect(() =>
      startSession(
        state,
        "real",
        { ...defaultSelection, examCode: "lieut" },
        "exam",
      ),
    ).toThrow(/순경/);
    const session = startSession(state, "real", defaultSelection, "exam");
    expect(session.questions).toHaveLength(100);
    expect(session.questions.every((q) => q.source.examCode === "po")).toBe(
      true,
    );
    const po = session.questions[0];
    session.questions[0] = state.data.questions.find(
      (q) =>
        q.source.examCode === "lieut" &&
        q.subjectId === po.subjectId &&
        q.source.questionNumber === po.source.questionNumber,
    )!;
    await expect(validateOriginalState(state, "real")).rejects.toThrow(
      /시험 종류/,
    );
  });
  it("handles missing explanations and frequent connections without fabricating them", async () => {
    const { state } = await combined();
    const index = await buildFrequentIssuesIndex({
      questions: state.data.questions,
      assets: [],
      namespace: "real",
      ownerKey: "TEST_ONLY",
      legacyPackages: [],
      instructorPackages: [],
      handoff: null,
    });
    const all = analyzeUnifiedFrequentIssues(index);
    expect(all.total).toBe(6);
    expect(all.covered).toBe(0);
    expect(all.rows).toEqual([]);
    const scoped = analyzeUnifiedFrequentIssues(index, {
      subjectId: "",
      unitId: "",
      examCode: "lieut",
      year: "2024",
      round: "1",
    });
    expect(scoped.total).toBe(3);
    expect(scoped.rows).toEqual([]);
    expect(
      state.data.questions.every(
        (q) => !("judgments" in q) && !("explanation" in q),
      ),
    ).toBe(true);
  });
});
