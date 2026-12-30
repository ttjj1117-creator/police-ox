import { z } from "zod";
import type { Question } from "../model";
import { activeSession } from "../engine";
import { validateOriginalState } from "../storage";
import { isWhitespaceOnlyQuestionRevision } from "../whitespace";
import {
  canonicalExplanationValue as canonical,
  type Explanation,
  targetText,
  questionFingerprint,
  validateExplanationPackage,
} from "../explanations/contract";
import {
  type InstructorRecord,
  validateInstructorPackage,
} from "../instructor/contract";
import {
  ExplanationSyncRepository,
  parseExplanationBundle,
} from "../explanations/sync";
import {
  parseSharedQuestions,
  SharedLibrary,
  type CorrectionManifest,
} from "./shared-library";
import { mergeMigrationBank } from "./protocol";
import {
  queueChanges,
  type AccountSnapshot,
  type SyncAccountStore,
} from "./local";
import type { AuthSession, CloudConfig } from "./transport";

// No operation can activate until independently reviewed private bytes are pinned.
export const approvedCorrectionReleases: readonly string[] = [
  "60812fcbef36f21761b6036b5a18dcbfb0878350310c2f46664f3175d15cdf82",
  "da3c934787389fa776a503b7a191aafec7f5d76b5347cd10ab11383c868ed9c5",
  "5ba6bb746a74e176279397b62061525c03311ad6cc4adf17f7e2c6a8b78571eb",
];
const id = z.string().min(1).max(200),
  digest = z.string().regex(/^[a-f0-9]{64}$/),
  kind = z.enum(["legacy", "instructor"]);
export const correctionPlanSchema = z
  .object({
    format: z.literal("police-shared-correction-plan"),
    version: z.literal(1),
    questions: z
      .array(
        z
          .object({
            id,
            before: digest,
            after: digest,
            mode: z.enum([
              "unchanged",
              "whitespace",
              "statement-split",
              "choice-columns",
            ]),
          })
          .strict(),
      )
      .min(1),
    packages: z
      .array(z.object({ id, before: digest, after: digest }).strict())
      .min(1),
    libraries: z.array(
      z
        .object({
          kind,
          id,
          sha256: digest,
          role: z.enum(["baseline", "rebound"]),
          baselineId: id.nullable(),
        })
        .strict(),
    ),
    bindings: z.array(
      z
        .object({
          kind,
          beforePackageId: id,
          beforeRecordId: id,
          afterPackageId: id,
          afterRecordId: id,
        })
        .strict(),
    ),
  })
  .strict();
export type CorrectionPlan = z.infer<typeof correctionPlanSchema>;
export async function correctionHash(value: unknown) {
  return [
    ...new Uint8Array(
      await crypto.subtle.digest(
        "SHA-256",
        new TextEncoder().encode(canonical(value)),
      ),
    ),
  ]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}
function check(condition: unknown, message: string): asserts condition {
  if (!condition) throw Error(`정정 반입 중단: ${message}`);
}
function unique<T>(rows: T[], key: (r: T) => string) {
  const m = new Map(rows.map((r) => [key(r), r]));
  check(m.size === rows.length, "중복된 정정 식별자");
  return m;
}
export function canCheckCorrection(
  s: AccountSnapshot,
  approved: readonly string[] = approvedCorrectionReleases,
) {
  return (
    approved.length > 0 &&
    approved.indexOf(s.meta.sharedCorrectionRelease ?? "") <
      approved.length - 1 &&
    s.state.data.questions.length > 0 &&
    !activeSession(s.state) &&
    !s.meta.outbox.some((e) => e.kind === "bank") &&
    !s.meta.projection.bankConflicts.length
  );
}
export function assertStatementSplit(before: Question, after: Question) {
  check(
    before.source.examCode === "lieut" && before.qa.textStatus !== "checked",
    "보류 중 경위 원문의 보기 분리만 허용 — 활성 문항은 별도 기록 호환 검토 필요",
  );
  check(
    after.revision === before.revision + 1 &&
      after.gradingRevision === before.gradingRevision + 1,
    "보기 구조 변경의 버전 증가 필요",
  );
  check(
    canonical({
      ...after,
      body: before.body,
      revision: before.revision,
      gradingRevision: before.gradingRevision,
    }) === canonical(before),
    "보기 밖의 선택지·정답·출처·QA 변경",
  );
  check(before.body.length === after.body.length, "보기 외 블록 변경");
  let changed = 0;
  for (let i = 0; i < before.body.length; i++) {
    const a = before.body[i],
      b = after.body[i];
    if (canonical(a) === canonical(b)) continue;
    changed++;
    check(
      a.type === "statements" && b.type === "statements",
      "보기 항목 분리만 허용",
    );
    check(
      canonical(b.entries.map((e) => e.label)) ===
        canonical(["가", "나", "다", "라"]),
      "보기 순서 변경",
    );
    const reading = (entries: { label: string; text: string }[]) =>
      entries
        .map((e) => e.label + "." + e.text)
        .join("")
        .replace(/\p{White_Space}/gu, "");
    check(
      a.entries.length < b.entries.length &&
        reading(a.entries) === reading(b.entries),
      "보기 읽기 문자열 변경",
    );
  }
  check(changed === 1, "한 보기 블록만 분리해야 함");
}
/** Preserve a source table whose column headings were incorrectly encoded as a body statement. */
export function assertChoiceColumns(before: Question, after: Question) {
  check(
    before.source.examCode === "lieut" && before.qa.textStatus !== "checked",
    "보류 중 경위 표 정정만 허용",
  );
  check(
    after.revision === before.revision + 1 &&
      after.gradingRevision === before.gradingRevision + 1,
    "표 구조 정정 버전 증가 필요",
  );
  check(
    canonical({
      ...after,
      body: before.body,
      choices: before.choices,
      revision: before.revision,
      gradingRevision: before.gradingRevision,
    }) === canonical(before),
    "표 밖 문항·정답·분류·QA 변경",
  );
  const header = before.body.at(-1),
    labels = ["가.", "나.", "다.", "라."];
  check(
    header?.type === "statements" &&
      header.entries.length === 1 &&
      (header.entries[0].label + "." + header.entries[0].text).replace(
        /\p{White_Space}/gu,
        "",
      ) === labels.join(""),
    "열 제목이 아닌 본문 제거",
  );
  check(
    canonical(before.body.slice(0, -1)) === canonical(after.body),
    "발문 변경",
  );
  check(
    before.choices.length === 4 && after.choices.length === 4,
    "4행 표 필요",
  );
  for (let i = 0; i < 4; i++) {
    const a = before.choices[i],
      b = after.choices[i];
    check(
      a.number === i + 1 &&
        b.number === a.number &&
        a.blocks.length === 1 &&
        b.blocks.length === 1,
      "선택지 행 순서 변경",
    );
    const old = a.blocks[0],
      next = b.blocks[0];
    check(
      old.type === "text" && next.type === "statements",
      "표의 열 역할 구조 필요",
    );
    const cells = old.text.trim().split(/\s+/u);
    check(
      cells.length === 4 &&
        canonical(next.entries.map((e) => e.label)) === canonical(labels) &&
        canonical(next.entries.map((e) => e.text)) === canonical(cells),
      "표 열 제목·16개 셀·좌우 순서 변경",
    );
  }
}
// Normalize only visible prose in the comparison copy. Target strings are
// recomputed and checked against the corresponding question on each side.
function comparableRecord(record: Explanation | InstructorRecord) {
  const { id, questionRevision, questionFingerprint, ...rest } = record;
  const strip = (value: string) => value.replace(/\p{White_Space}/gu, "");
  if ("explanation" in rest) {
    const { expectedText, ...content } = rest;
    return { ...content, explanation: strip(content.explanation) };
  }
  return {
    ...rest,
    scope: {
      kind: rest.scope.kind,
      targets: rest.scope.targets.map((target) => target.selector),
    },
    blocks: rest.blocks.map((block) =>
      block.type === "text"
        ? { ...block, text: strip(block.text) }
        : { ...block, alt: strip(block.alt) },
    ),
  };
}

export async function prepareCorrection(
  s: AccountSnapshot,
  planValue: unknown,
  questionValue: unknown,
  explanationValue: unknown,
) {
  const plan = correctionPlanSchema.parse(planValue),
    data = await parseSharedQuestions(questionValue),
    bundle = await parseExplanationBundle(explanationValue);
  const qp = unique(plan.questions, (r) => r.id),
    pp = unique(plan.packages, (r) => r.id),
    old = new Map(s.state.data.questions.map((q) => [q.id, q]));
  check(
    qp.size === data.questions.length && pp.size === data.packages.length,
    "계획 밖의 문제 또는 패키지",
  );
  const blocked = new Set([
    ...(s.state.removedQuestionIds ?? []),
    ...s.meta.projection.questionTombstones,
  ]);
  for (const q of data.questions) {
    const p = qp.get(q.id);
    check(p && p.after === (await correctionHash(q)), "수정 문항 hash 불일치");
    if (blocked.has(q.id)) continue;
    const before = old.get(q.id);
    check(before, "기준 문항 없음 — 신규 추가로 대체하지 않음");
    const current = await correctionHash(before);
    if (current === p.after) continue;
    check(current === p.before, "개인 문항 수정 또는 기준 버전 충돌");
    if (p.mode === "unchanged")
      check(p.before === p.after, "미변경 문항 내용 변경");
    else if (p.mode === "whitespace")
      check(
        isWhitespaceOnlyQuestionRevision(before, q),
        "공백 외 내용·정답·QA 승격",
      );
    else if (p.mode === "statement-split") assertStatementSplit(before, q);
    else assertChoiceColumns(before, q);
  }
  for (const p of data.packages) {
    const proof = pp.get(p.packageId);
    check(
      proof && proof.after === (await correctionHash(p)),
      "패키지 hash 불일치",
    );
    if (s.meta.projection.packageTombstones.includes(p.packageId)) continue;
    const prior = s.state.data.packages.find(
      (v) => v.packageId === p.packageId,
    );
    check(prior, "기준 패키지 없음");
    const hash = await correctionHash(prior);
    check(
      hash === proof.before || hash === proof.after,
      "개인 패키지 수정 충돌",
    );
  }
  const libraryMap = unique(plan.libraries, (r) => canonical([r.kind, r.id]));
  check(
    libraryMap.size === bundle.legacy.length + bundle.instructor.length,
    "계획 밖 해설 패키지",
  );
  for (const k of ["legacy", "instructor"] as const)
    for (const p of bundle[k]) {
      const proof = libraryMap.get(canonical([k, p.packageId]));
      check(
        proof && proof.sha256 === (await correctionHash(p)),
        "해설 패키지 hash 불일치",
      );
      if (proof.role === "rebound") {
        check(
          proof.baselineId && proof.baselineId !== p.packageId,
          "기존 해설 교체 금지",
        );
        const baseline = bundle[k].find(
          (b) => b.packageId === proof.baselineId,
        );
        check(
          baseline &&
            libraryMap.get(canonical([k, baseline.packageId]))?.role ===
              "baseline",
          "과거 해설 묶음 누락",
        );
        for (const field of k === "legacy"
          ? ["bases", "issues"]
          : ["documents", "assets"])
          check(
            canonical((p as any)[field]) ===
              canonical((baseline as any)[field]),
            "해설 근거·원본 이미지·문서 변경",
          );
      }
    }
  const mapped = unique(plan.bindings, (b) =>
    canonical([b.kind, b.afterPackageId, b.afterRecordId]),
  );
  for (const b of plan.bindings) {
    const field = b.kind === "legacy" ? "explanations" : "records";
    const bp = bundle[b.kind].find((p) => p.packageId === b.beforePackageId),
      ap = bundle[b.kind].find((p) => p.packageId === b.afterPackageId);
    check(
      libraryMap.get(canonical([b.kind, b.afterPackageId]))?.baselineId ===
        b.beforePackageId,
      "해설 기준 패키지 불일치",
    );
    const a = (bp as any)?.[field].find((r: any) => r.id === b.beforeRecordId),
      n = (ap as any)?.[field].find((r: any) => r.id === b.afterRecordId);
    check(a && n && a.id !== n.id, "기존 해설 ID 덮어쓰기 또는 결합 누락");
    check(
      canonical(comparableRecord(a)) === canonical(comparableRecord(n)),
      "해설 문장·판정·검수 상태 변경",
    );
    const q = old.get(a.questionId);
    check(q, "과거 해설 기준 문항 없음");
    if ((await correctionHash(q)) === qp.get(q.id)?.before) {
      check(
        a.questionFingerprint ===
          (await questionFingerprint(q, s.state.data.assets)) &&
          a.gradingRevision === q.gradingRevision,
        "과거 해설 hash·채점 버전 불일치",
      );
      if (b.kind === "legacy")
        check(
          targetText(q, a.selector) === a.expectedText,
          "이전 해설 연결 불일치",
        );
      else
        for (const t of a.scope.targets)
          check(
            targetText(q, t.selector) === t.expectedText,
            "이전 강사 해설 연결 불일치",
          );
    }
  }
  const merged = mergeMigrationBank(s.state.data, data, {
    ...s.meta.projection,
    questionTombstones: [...blocked],
  });
  const state = { ...s.state, data: merged };
  await validateOriginalState(state, "real");
  for (const k of ["legacy", "instructor"] as const)
    for (const p of bundle[k])
      if (libraryMap.get(canonical([k, p.packageId]))?.role === "rebound") {
        const records =
          k === "legacy" ? (p as any).explanations : (p as any).records;
        for (const r of records)
          check(
            mapped.has(canonical([k, p.packageId, r.id])),
            "검수되지 않은 새 해설 결합",
          );
        // Deleted originals retain their old definition, so validate new bindings against the pinned release.
        if (k === "legacy")
          await validateExplanationPackage(
            p,
            "real",
            data.questions,
            data.assets,
          );
        else
          await validateInstructorPackage(
            p,
            "real",
            data.questions,
            data.assets,
          );
      }
  return { state, bundle };
}

export interface CorrectionSyncOptions {
  channel?: "existing" | "separate";
  approved?: readonly string[];
  source?: SharedLibrary;
  repository?: ExplanationSyncRepository;
}
export async function syncSharedCorrection(
  owner: string,
  auth: AuthSession,
  config: CloudConfig,
  store: SyncAccountStore,
  current: () => boolean,
  options: CorrectionSyncOptions = {},
) {
  const approved = options.approved ?? approvedCorrectionReleases;
  check(owner === `${config.url}|${auth.user.id}`, "계정 불일치");
  const guard = async () => check(current(), "계정 변경 또는 오프라인");
  await guard();
  if (!canCheckCorrection(await store.read(owner), approved)) return false;
  const source = options.source ?? new SharedLibrary(config, auth),
    manifest =
      options.channel === "separate"
        ? await source.getCorrectionManifest()
        : await source.getManifest();
  await guard();
  if (!manifest || !approved.includes(manifest.releaseId)) return false;
  let plan: unknown, questions: unknown, explanations: unknown;
  if (options.channel === "separate") {
    [plan, questions, explanations] = await Promise.all([
      source.getCorrectionPart(manifest as CorrectionManifest, "plan"),
      source.getCorrectionPart(manifest as CorrectionManifest, "questions"),
      source.getCorrectionPart(manifest as CorrectionManifest, "explanations"),
    ]);
  } else {
    const [raw, bundle] = await Promise.all([
      source.getPart(manifest, "questions"),
      source.getPart(manifest, "explanations"),
    ]);
    await parseSharedQuestions(raw); // Validate unrelated source packages too; only the plan's subset is corrected.
    const envelope = z
      .object({
        packages: z.array(z.unknown()),
        correctionPlan: correctionPlanSchema,
      })
      .strict()
      .parse(raw);
    const ids = new Set(envelope.correctionPlan.packages.map((p) => p.id));
    plan = envelope.correctionPlan;
    questions = {
      packages: envelope.packages.filter((p) =>
        ids.has((p as { packageId: string }).packageId),
      ),
    };
    explanations = bundle;
  }
  const repository = options.repository ?? new ExplanationSyncRepository();
  try {
    for (let retry = 0; retry < 3; retry++) {
      await guard();
      const before = await store.read(owner);
      if (
        !canCheckCorrection(before, approved) ||
        approved.indexOf(manifest.releaseId) <=
          approved.indexOf(before.meta.sharedCorrectionRelease ?? "")
      )
        return false;
      const prepared = await prepareCorrection(
        before,
        plan,
        questions,
        explanations,
      );
      await guard();
      await repository.appendShared(owner, prepared.bundle, guard);
      await guard();
      // Libraries append first: a later bank CAS failure leaves the old bank and old explanations valid.
      const meta =
        canonical(before.state.data) === canonical(prepared.state.data)
          ? before.meta
          : queueChanges(before.state, prepared.state, before.meta);
      try {
        await store.write(
          owner,
          {
            ...before,
            state: prepared.state,
            meta: {
              ...meta,
              revision: before.meta.revision,
              sharedCorrectionRelease: manifest.releaseId,
            },
          },
          before.generation,
        );
        return true;
      } catch (error) {
        if (
          retry === 2 ||
          !(error instanceof Error) ||
          !/다른 탭/.test(error.message)
        )
          throw error;
      }
    }
    return false;
  } finally {
    if (!options.repository) await repository.close();
  }
}
