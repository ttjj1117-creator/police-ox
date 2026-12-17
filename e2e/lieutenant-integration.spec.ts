import { test, expect, type Page } from "@playwright/test";
import { syntheticRealPackage } from "../tests/fixtures/lieutenant";

async function navigate(page: Page, name: string) {
  const target = page.getByRole("button", { name, exact: true });
  if (
    !(await target.isVisible()) &&
    (await page.getByRole("button", { name: "메뉴", exact: true }).isVisible())
  )
    await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await target.click();
}
async function importPackage(page: Page, code: "po" | "lieut") {
  await navigate(page, "데이터·설정");
  await page.getByLabel("문제 JSON 가져오기", { exact: true }).setInputFiles({
    name: `TEST_ONLY_${code}.json`,
    mimeType: "application/json",
    buffer: Buffer.from(JSON.stringify(syntheticRealPackage(code))),
  });
  await page
    .getByRole("button", { name: "확인하고 적용", exact: true })
    .click();
  await expect(
    page.getByText("검증한 데이터를 저장했습니다.", { exact: true }),
  ).toBeVisible();
}

async function testState(page: Page): Promise<any> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const request = indexedDB.open("police-ox-storage", 1);
        request.onerror = () => reject(request.error);
        request.onsuccess = () => {
          const db = request.result;
          const get = db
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

test.use({ viewport: { width: 1280, height: 800 } });

test("순경 기본 화면과 기록을 유지하며 경위 일반을 가져와 해설 없이 채점하고 별도 회차로 연다", async ({
  page,
}, testInfo) => {
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto("/?view=original&mode=real");
  await importPackage(page, "po");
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
  const beforeImport = await testState(page);
  await importPackage(page, "lieut");
  const afterImport = await testState(page);
  expect(afterImport.attempts).toEqual(beforeImport.attempts);
  expect(afterImport.sessions).toEqual(beforeImport.sessions);
  expect(afterImport.marks).toEqual(beforeImport.marks);
  await navigate(page, "일반 학습");
  const kind = page.getByLabel("시험 종류", { exact: true });
  await expect(kind).toHaveValue("po");
  await kind.selectOption("lieut");
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  await expect(page.getByText(/경위 공채 일반 · 2024년 시행/)).toBeVisible();
  await expect(page.getByText(/2025년도 · 74기/)).toBeVisible();
  await page.getByRole("button", { name: "1번 선택", exact: true }).click();
  await page.getByRole("button", { name: "답 제출", exact: true }).click();
  await page.locator(".explanation-panel > summary").click();
  await expect(
    page.getByText(/이 문항에 등록된 해설이 없습니다/).first(),
  ).toBeVisible();
  await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await page.getByRole("button", { name: "학습 종료", exact: true }).click();
  await page
    .getByRole("button", { name: "학습 종료 확정", exact: true })
    .click();
  await expect(page.getByText("정답/문항", { exact: true })).toBeVisible();
  const completed = await testState(page);
  expect(
    completed.attempts.map((attempt: any) => attempt.questionId).sort(),
  ).toEqual(["const_2024_1_1", "lieut_const_2024_1_1"]);
  await page.getByRole("button", { name: "학습 홈으로", exact: true }).click();
  await navigate(page, "학습 현황");
  const progressKind = page.getByLabel("현황 시험 종류", { exact: true });
  await expect(progressKind).toHaveValue("po");
  await progressKind.selectOption("lieut");
  await expect(page.locator(".learning-applied-scope")).toContainText(
    "경위 공채 일반",
  );
  await navigate(page, "회차별 풀이");
  await page.getByLabel("시험 종류", { exact: true }).selectOption("lieut");
  await page
    .getByRole("combobox", { name: "연도", exact: true })
    .selectOption("2024");
  await page
    .getByRole("combobox", { name: "회차", exact: true })
    .selectOption("1");
  await expect(
    page.getByRole("button", { name: "시작하기", exact: true }),
  ).toBeEnabled();
  for (const width of [1280, 800, 565]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
    await page.screenshot({
      path: testInfo.outputPath(`lieutenant-scope-${width}.png`),
      fullPage: true,
    });
  }
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  await expect(page.getByText(/경위 공채 일반 · 2024년 시행/)).toBeVisible();
  expect(
    await page.evaluate(
      () => document.documentElement.scrollWidth - window.innerWidth,
    ),
  ).toBeLessThanOrEqual(1);
  await page.screenshot({
    path: testInfo.outputPath("lieutenant-quiz-565.png"),
    fullPage: true,
  });
  expect(errors).toEqual([]);
});
