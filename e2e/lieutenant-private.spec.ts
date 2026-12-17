import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";

// Opt-in local intake audit. No source text, credentials or private fixture is bundled.
const intake = process.env.LIEUT_PRIVATE_INTAKE;
const poFile = process.env.LIEUT_PRIVATE_PO;
async function navigate(page: Page, name: string) {
  const button = page.getByRole("button", { name, exact: true });
  if (
    !(await button.isVisible()) &&
    (await page.getByRole("button", { name: "메뉴", exact: true }).isVisible())
  )
    await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await button.click();
}
async function state(page: Page): Promise<any> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("police-ox-storage", 1);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result,
            get = db
              .transaction("states")
              .objectStore("states")
              .get("original:real");
          get.onsuccess = () => {
            resolve(get.result.state);
            db.close();
          };
          get.onerror = () => reject(get.error);
        };
      }),
  );
}
async function importFile(page: Page, file: string) {
  await navigate(page, "데이터·설정");
  await page.getByLabel("문제 JSON 가져오기", { exact: true }).setInputFiles({
    name: path.basename(file),
    mimeType: "application/json",
    buffer: await readFile(file),
  });
  await page
    .getByRole("button", { name: "확인하고 적용", exact: true })
    .click();
  await expect(
    page.getByText("검증한 데이터를 저장했습니다.", { exact: true }),
  ).toBeVisible();
}
test("비공개 실제 순경 1000+경위 600 반입은 QA 대기를 유지하고 기존 풀이 기록을 보존한다", async ({
  page,
  context,
}) => {
  test.skip(!intake || !poFile, "비공개 경로가 지정된 격리 검수에서만 실행");
  test.setTimeout(120_000);
  const errors: string[] = [],
    external: string[] = [];
  page.on("pageerror", (e) => errors.push(e.message));
  await context.route("**/*", (route) => {
    const url = new URL(route.request().url());
    if (url.hostname === "127.0.0.1" || url.hostname === "localhost")
      return route.continue();
    external.push(url.origin);
    return route.abort();
  });
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/?view=original&mode=real");
  await importFile(page, poFile!);
  await navigate(page, "일반 학습");
  await expect(page.getByLabel("시험 종류", { exact: true })).toHaveCount(0);
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  await page.getByRole("button", { name: "1번 선택", exact: true }).click();
  await page.getByRole("button", { name: "답 제출", exact: true }).click();
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await page.getByRole("button", { name: "학습 종료", exact: true }).click();
  await page
    .getByRole("button", { name: "학습 종료 확정", exact: true })
    .click();
  await page.getByRole("button", { name: "학습 홈으로", exact: true }).click();
  const before = await state(page);
  for (let cohort = 72; cohort <= 76; cohort++)
    await importFile(page, path.join(intake!, `lieut-${cohort}.json`));
  const after = await state(page);
  expect(after.data.questions).toHaveLength(1600);
  expect(
    after.data.questions.filter((q: any) => q.source.examCode === "po"),
  ).toEqual(before.data.questions);
  expect(after.attempts).toEqual(before.attempts);
  expect(after.sessions).toEqual(before.sessions);
  expect(after.marks).toEqual(before.marks);
  if (process.env.LIEUT_SPACING_TRIAL) {
    for (let i = 0; i < 6; i++)
      await importFile(
        page,
        path.join(process.env.LIEUT_SPACING_TRIAL, `questions-${i}.json`),
      );
    const corrected = await state(page);
    expect(corrected.attempts).toEqual(after.attempts);
    expect(corrected.sessions).toEqual(after.sessions);
    expect(corrected.marks).toEqual(after.marks);
    expect(
      corrected.data.questions.filter(
        (q: any, i: number) => q.revision !== after.data.questions[i].revision,
      ),
    ).toHaveLength(1039);
    expect(
      corrected.data.questions.every(
        (q: any, i: number) =>
          q.gradingRevision === after.data.questions[i].gradingRevision,
      ),
    ).toBe(true);
  }
  expect(
    after.data.questions
      .filter((q: any) => q.source.examCode === "lieut")
      .every((q: any) => q.qa.textStatus === "pending"),
  ).toBe(true);
  await expect(page.getByText(/999문항 · 보류 601문항/)).toBeVisible();
  await navigate(page, "회차별 풀이");
  const exam = page.getByLabel("시험 종류", { exact: true });
  await expect(exam).toHaveValue("po");
  await exam.selectOption("lieut");
  const year = page.getByRole("combobox", { name: "연도", exact: true }),
    round = page.getByRole("combobox", { name: "회차", exact: true });
  await expect(year.locator("option")).toHaveCount(6);
  await expect(round.locator("option")).toHaveText([
    "전체 회차",
    "72기",
    "73기",
    "74기",
    "75기",
    "76기",
  ]);
  await year.selectOption("2024");
  await round.selectOption("74");
  await expect(
    page.getByRole("button", { name: "시작하기", exact: true }),
  ).toBeDisabled();
  for (const width of [1280, 800, 565]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
  }
  expect(errors).toEqual([]);
  expect(external).toEqual([]);
});
