import { test, expect, type Page } from "@playwright/test";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
const dir = process.env.LIEUT_V4_TRIAL;
const hash = (v: unknown) =>
  createHash("sha256").update(JSON.stringify(v)).digest("hex");
async function state(page: Page): Promise<any> {
  return page.evaluate(
    () =>
      new Promise((resolve, reject) => {
        const r = indexedDB.open("police-ox-storage", 1);
        r.onerror = () => reject(r.error);
        r.onsuccess = () => {
          const db = r.result,
            q = db
              .transaction("states")
              .objectStore("states")
              .get("original:real");
          q.onsuccess = () => {
            resolve(q.result.state);
            db.close();
          };
          q.onerror = () => reject(q.error);
        };
      }),
  );
}
async function navigate(page: Page, name: string) {
  const b = page.getByRole("button", { name, exact: true });
  if (
    !(await b.isVisible()) &&
    (await page.getByRole("button", { name: "메뉴", exact: true }).isVisible())
  )
    await page.getByRole("button", { name: "메뉴", exact: true }).click();
  await b.click();
}
async function choose(page: Page, file: string, apply = true) {
  await navigate(page, "데이터·설정");
  await page
    .getByLabel("문제 JSON 가져오기", { exact: true })
    .setInputFiles(path.join(dir!, file));
  if (apply) {
    await page
      .getByRole("button", { name: "확인하고 적용", exact: true })
      .click();
    await expect(
      page.getByText("검증한 데이터를 저장했습니다.", { exact: true }),
    ).toBeVisible();
  }
}
test("v4의 열 제목·16개 셀을 렌더하고 600문항을 기록 보존 상태로 반입한다", async ({
  page,
  context,
}) => {
  test.skip(!dir, "비공개 v4 경로가 지정된 격리 검수에서만 실행");
  test.setTimeout(120_000);
  const external: string[] = [],
    errors: string[] = [];
  await context.route("**/*", (route) => {
    const host = new URL(route.request().url()).hostname;
    if (host === "127.0.0.1" || host === "localhost") return route.continue();
    external.push(host);
    return route.abort();
  });
  page.on("pageerror", (e) => errors.push(e.name));
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto("/?view=original&mode=real");
  await choose(page, "baseline-po.json");
  await navigate(page, "일반 학습");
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
  expect(before.attempts.length).toBe(1);
  await choose(page, "render-only.json", false);
  const preview = page.getByRole("region", {
    name: "가져오기 미리보기",
    exact: true,
  });
  await preview.locator("details > summary").click();
  const expected = JSON.parse(
    await readFile(path.join(dir!, "render-expectations.json"), "utf8"),
  );
  const rendered = await preview.evaluate(async (root) => {
    const rows = [...root.querySelectorAll(".original-result-choice")];
    const matrix = rows.map((row) =>
      [...row.querySelectorAll(".original-statements > p")].map((p) => [
        p.querySelector("b")?.textContent ?? "",
        p.querySelector("span")?.textContent ?? "",
      ]),
    );
    const sha = async (v: unknown) =>
      [
        ...new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(JSON.stringify(v)),
          ),
        ),
      ]
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
    return {
      rows: rows.length,
      cells: matrix.flat().length,
      matrixSha256: await sha(matrix),
      stemSha256: await sha(
        root.querySelector(".original-content")?.textContent ?? "",
      ),
      rowNumbers: rows.map((r) =>
        Number(r.querySelector(":scope > b")?.textContent?.replace(".", "")),
      ),
    };
  });
  expect(rendered).toEqual({
    rows: 4,
    cells: 16,
    matrixSha256: expected.matrixSha256,
    stemSha256: expected.stemSha256,
    rowNumbers: [1, 2, 3, 4],
  });
  await expect(preview.getByText(/보관 전용/)).toBeVisible();
  for (const width of [1280, 800, 565, 360]) {
    await page.setViewportSize({ width, height: 900 });
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - window.innerWidth,
      ),
    ).toBeLessThanOrEqual(1);
  }
  await preview.getByRole("button", { name: "취소", exact: true }).click();
  for (let cohort = 72; cohort <= 76; cohort++)
    await choose(page, `cohort-${cohort}.json`);
  const after = await state(page);
  expect(after.data.questions.length).toBe(1600);
  expect(hash([after.sessions, after.attempts, after.marks])).toBe(
    hash([before.sessions, before.attempts, before.marks]),
  );
  expect(
    hash(after.data.questions.filter((q: any) => q.source.examCode === "po")),
  ).toBe(hash(before.data.questions));
  const table = after.data.questions.find(
    (q: any) => q.id === "lieut_police_2023_73_22",
  );
  expect(table.officialAnswer.acceptedChoices).toEqual([4]);
  expect(table.qa.textStatus).toBe("pending");
  await navigate(page, "일반 학습");
  await page.getByLabel("시험 종류", { exact: true }).selectOption("lieut");
  await expect(
    page.getByRole("button", { name: "시작하기", exact: true }),
  ).toBeDisabled();
  const missing = await page.evaluate(async (question) => {
    const load = (name: string) =>
      import(/* @vite-ignore */ `/src/original/${name}.ts`);
    const [a, b] = await Promise.all([
      load("explanations/analysis"),
      load("instructor/contract"),
    ]);
    return {
      legacy: (await a.resolveExplanations(question, [], [])).length,
      instructor: (await b.resolveInstructorRecords(question, [], [])).length,
    };
  }, table);
  expect(missing).toEqual({ legacy: 0, instructor: 0 });
  expect(external.length).toBe(0);
  expect(errors).toEqual([]);
});
