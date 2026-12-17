import { test, expect } from "@playwright/test";
import { readFile } from "node:fs/promises";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import path from "node:path";
const trial = process.env.LIEUT_CORRECTION_TRIAL;
test("기존 계정의 비공개 정정본과 과거·신규 해설을 실제 브라우저 저장 경로에 보존한다", async ({
  page,
  context,
}) => {
  test.skip(!trial, "로컬 비공개 시험 묶음이 지정된 경우만 실행");
  test.setTimeout(180_000);
  const parts: any = {};
  for (const kind of ["questions", "explanations"]) {
    const raw = await readFile(path.join(trial!, `correction-${kind}.json`));
    const body = gzipSync(
      kind === "questions"
        ? JSON.stringify({
            ...JSON.parse(raw.toString("utf8")),
            correctionPlan: JSON.parse(
              await readFile(path.join(trial!, "correction-plan.json"), "utf8"),
            ),
          })
        : raw,
    );
    parts[kind] = {
      body,
      ref: {
        bytes: body.length,
        sha256: createHash("sha256").update(body).digest("hex"),
      },
    };
  }
  const releaseId = createHash("sha256")
    .update(`${parts.questions.ref.sha256}:${parts.explanations.ref.sha256}`)
    .digest("hex");
  const manifest = {
    version: 1,
    releaseId,
    questions: parts.questions.ref,
    explanations: parts.explanations.ref,
  };
  let privateRequests = 0;
  const external: string[] = [];
  await context.route("**/*", async (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
      return route.continue();
    if (url.origin !== "https://correction.example.invalid") {
      external.push(url.origin);
      return route.abort();
    }
    const headers = {
      "access-control-allow-origin": "*",
      "access-control-allow-headers": "authorization,apikey",
      "access-control-allow-methods": "GET,OPTIONS",
    };
    if (route.request().method() === "OPTIONS")
      return route.fulfill({ status: 204, headers });
    expect(route.request().headers().authorization).toBe(
      "Bearer TEST_ONLY_browser",
    );
    privateRequests++;
    if (url.pathname.endsWith("/current.json"))
      return route.fulfill({ json: manifest, headers });
    const kind = url.pathname.split("/").at(-1)?.replace(".json.gz", "");
    if (
      !kind ||
      !parts[kind] ||
      !url.pathname.includes(`/releases/${releaseId}/`)
    )
      return route.abort();
    return route.fulfill({
      body: parts[kind].body,
      contentType: "application/octet-stream",
      headers,
    });
  });
  await page.goto("/?view=original&mode=real");
  await page.getByRole("button", { name: "데이터·설정", exact: true }).click();
  await page
    .getByLabel("문제 JSON 가져오기", { exact: true })
    .setInputFiles(path.join(trial!, "baseline-po.json"));
  await page
    .getByRole("button", { name: "확인하고 적용", exact: true })
    .click();
  await expect(
    page.getByText("검증한 데이터를 저장했습니다.", { exact: true }),
  ).toBeVisible();
  await page.getByRole("button", { name: "일반 학습", exact: true }).click();
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  await page.getByRole("button", { name: "1번 선택", exact: true }).click();
  await page.getByRole("button", { name: "답 제출", exact: true }).click();
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await page.getByRole("button", { name: "학습 종료", exact: true }).click();
  await page
    .getByRole("button", { name: "학습 종료 확정", exact: true })
    .click();
  await page.getByRole("button", { name: "학습 홈으로", exact: true }).click();
  const result = await page.evaluate(async (releaseId) => {
    const load = (name: string) =>
      import(/* @vite-ignore */ `/src/original/${name}.ts`);
    const [
      { SyncAccountStore, accountStateKey, syncMetaKey, emptySyncLocal },
      { syncSharedCorrection },
      { ExplanationSyncRepository },
      { resolveExplanations },
      { resolveInstructorRecords },
    ] = await Promise.all([
      load("sync/local"),
      load("sync/shared-corrections"),
      load("explanations/sync"),
      load("explanations/analysis"),
      load("instructor/contract"),
    ]);
    const store = new SyncAccountStore(),
      repository = new ExplanationSyncRepository(),
      old = await store.readUnlinked();
    const config = {
        url: "https://correction.example.invalid",
        key: "sb_publishable_TEST_ONLY",
      },
      id = "11111111-1111-4111-8111-111111111111",
      owner = config.url + "|" + id;
    const auth = {
      access_token: "TEST_ONLY_browser",
      refresh_token: "TEST_ONLY_refresh",
      expires_at: 2_000_000_000,
      user: { id },
    };
    await store.setValue(accountStateKey(owner), { generation: 0, state: old });
    await store.setValue(syncMetaKey(owner), emptySyncLocal());
    const changed = await syncSharedCorrection(
      owner,
      auth,
      config,
      store,
      () => true,
      { approved: [releaseId], repository },
    );
    const after = await store.read(owner),
      libraries = await repository.read(owner);
    const entry = libraries.bundle.legacy.find((p: any) =>
      p.packageId.includes("spacing_v2_trial"),
    )!.explanations[0];
    const qOld = old.data.questions.find(
        (q: any) => q.id === entry.questionId,
      )!,
      qNew = after.state.data.questions.find(
        (q: any) => q.id === entry.questionId,
      )!;
    const past = await resolveExplanations(
        qOld,
        libraries.bundle.legacy,
        old.data.assets,
      ),
      current = await resolveExplanations(
        qNew,
        libraries.bundle.legacy,
        after.state.data.assets,
      );
    const instructor = libraries.bundle.instructor.find((p: any) =>
      p.packageId.includes("spacing_v2_trial"),
    )!.records[0];
    const iOld = old.data.questions.find(
        (q: any) => q.id === instructor.questionId,
      )!,
      iNew = after.state.data.questions.find(
        (q: any) => q.id === instructor.questionId,
      )!;
    const pastI = await resolveInstructorRecords(
        iOld,
        libraries.bundle.instructor,
        old.data.assets,
      ),
      currentI = await resolveInstructorRecords(
        iNew,
        libraries.bundle.instructor,
        after.state.data.assets,
      );
    const repeat = await syncSharedCorrection(
      owner,
      auth,
      config,
      store,
      () => true,
      { approved: [releaseId], repository },
    );
    const result = {
      changed,
      repeat,
      questions: after.state.data.questions.length,
      legacy: libraries.bundle.legacy.length,
      instructor: libraries.bundle.instructor.length,
      marker: after.meta.sharedCorrectionRelease === releaseId,
      gradeSame: after.state.data.questions.every(
        (q: any, i: number) =>
          q.gradingRevision === old.data.questions[i].gradingRevision,
      ),
      recordsSame:
        JSON.stringify([
          after.state.attempts,
          after.state.sessions,
          after.state.marks,
        ]) === JSON.stringify([old.attempts, old.sessions, old.marks]),
      past: past.some((r: any) => r.status !== "stale"),
      current: current.some(
        (r: any) => r.explanation.id === entry.id && r.status !== "stale",
      ),
      pastInstructor: pastI.some((r: any) => r.status !== "stale"),
      currentInstructor: currentI.some(
        (r: any) => r.record.id === instructor.id && r.status !== "stale",
      ),
    };
    await repository.close();
    await store.close();
    return result;
  }, releaseId);
  expect(result).toEqual({
    changed: true,
    repeat: false,
    questions: 1000,
    legacy: 2,
    instructor: 2,
    marker: true,
    gradeSame: true,
    recordsSame: true,
    past: true,
    current: true,
    pastInstructor: true,
    currentInstructor: true,
  });
  expect(privateRequests).toBe(3);
  expect(external).toEqual([]);
});
