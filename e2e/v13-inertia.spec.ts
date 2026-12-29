import { expect, test, type CDPSession, type Page } from "@playwright/test";

test.use({
  hasTouch: true,
  isMobile: true,
  viewport: { width: 1280, height: 800 },
});

async function begin(page: Page) {
  await page.goto("/?view=original&mode=demo");
  await page.getByRole("button", { name: "일반 학습", exact: true }).click();
  await page.getByRole("button", { name: "시작하기", exact: true }).click();
  const paper = page.locator('.ink-surface[data-ink-surface="paper"]');
  await expect(paper).toHaveAttribute("data-ink-ready", "true");
  // Give every demo question and even a short answer sheet room to coast.
  await page.addStyleTag({
    content: `
      .original-paper, .original-answer-panel { min-height: 3200px }
      .original-paper::before {
        content: ""; display: block; width: 100%; height: 160px;
      }
    `,
  });
  await page.evaluate(() => scrollTo(0, 0));
  return page.context().newCDPSession(page);
}

function contact(
  cdp: CDPSession,
  type: "touchStart" | "touchMove",
  x: number,
  y: number,
) {
  return cdp.send("Input.dispatchTouchEvent", {
    type,
    touchPoints: [{ id: 1, x, y }],
  });
}

function release(
  cdp: CDPSession,
  type: "touchEnd" | "touchCancel" = "touchEnd",
) {
  return cdp.send("Input.dispatchTouchEvent", { type, touchPoints: [] });
}

async function drag(cdp: CDPSession, x: number, y: number, dx = 0, dy = -210) {
  await contact(cdp, "touchStart", x, y);
  for (let i = 1; i <= 6; i++)
    await contact(cdp, "touchMove", x + (i * dx) / 6, y + (i * dy) / 6);
}

const top = (page: Page) => page.evaluate(() => window.scrollY);

async function assertStopped(page: Page) {
  const offset = await top(page);
  await page.waitForTimeout(160);
  expect(await top(page)).toBe(offset);
}

test("손을 떼면 지면이 감속하고 새 손 접촉에서 멈춰 반대 방향 이동을 즉시 받는다", async ({
  page,
}) => {
  const cdp = await begin(page);
  await drag(cdp, 600, 650);
  const dragged = await top(page);
  expect(dragged).toBeGreaterThan(160);
  await release(cdp);
  await expect.poll(() => top(page)).toBeGreaterThan(dragged + 35);
  await contact(cdp, "touchStart", 600, 380);
  await assertStopped(page);
  const stopped = await top(page);
  await contact(cdp, "touchMove", 600, 480);
  expect(await top(page)).toBeLessThan(stopped - 70);
  await release(cdp, "touchCancel");
  await assertStopped(page);
  await expect(
    page.locator(".original-choice-button[aria-pressed=true]"),
  ).toHaveCount(0);
  await expect(page.locator("g[data-ink-stroke]")).toHaveCount(0);
});

test("모바일에서 정지 후 놓기와 손가락 추가는 관성을 시작하지 않는다", async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  const cdp = await begin(page);
  await drag(cdp, 180, 660);
  expect(await top(page)).toBeGreaterThan(160);
  await page.waitForTimeout(220);
  await release(cdp);
  await assertStopped(page);
  await drag(cdp, 180, 660);
  await cdp.send("Input.dispatchTouchEvent", {
    type: "touchStart",
    touchPoints: [
      { id: 1, x: 180, y: 450 },
      { id: 2, x: 270, y: 450 },
    ],
  });
  await release(cdp);
  await assertStopped(page);
  expect(await page.evaluate(() => visualViewport!.scale)).toBe(1);
});

test("표의 가로 관성과 답안표의 세로 관성이 배경과 다른 문항에 전달되지 않는다", async ({
  page,
}) => {
  const cdp = await begin(page);
  const table = page.locator(".original-paper").evaluate((paper) => {
    const wrap = document.createElement("div");
    wrap.className = "original-table-wrap";
    const grid = document.createElement("table");
    grid.className = "original-table";
    grid.style.minWidth = "3600px";
    grid.style.height = "100px";
    grid.insertRow().insertCell().textContent = "가로 이동 시연";
    wrap.append(grid);
    paper.prepend(wrap);
    const rect = wrap.getBoundingClientRect();
    return { x: rect.x + rect.width / 2, y: rect.y + 50 };
  });
  const { x, y } = await table;
  const left = () =>
    page
      .locator(".original-paper .original-table-wrap")
      .first()
      .evaluate((el) => el.scrollLeft);
  await drag(cdp, x, y, -210, -20);
  const dragged = await left();
  expect(dragged).toBeGreaterThan(160);
  await release(cdp);
  await expect.poll(left).toBeGreaterThan(dragged + 30);
  expect(await page.evaluate(() => [scrollX, scrollY])).toEqual([0, 0]);
  await page.getByRole("button", { name: /^답안표/ }).click();
  const panel = page.locator(".quiz-answer-surface");
  await expect(panel).toBeVisible();
  const box = (await panel.boundingBox())!;
  const panelTop = () => panel.evaluate((el) => el.scrollTop);
  await drag(cdp, box.x + box.width / 2, box.y + box.height - 75);
  const panelDrag = await panelTop();
  expect(panelDrag).toBeGreaterThan(160);
  await release(cdp);
  await expect.poll(panelTop).toBeGreaterThan(panelDrag + 30);
  expect(await top(page)).toBe(0);
  await panel.evaluate((el) => {
    el.scrollTop = el.scrollHeight;
  });
  await drag(cdp, box.x + box.width / 2, box.y + box.height - 75);
  await release(cdp);
  await assertStopped(page);
  expect(await top(page)).toBe(0);
  await page.getByRole("button", { name: "답안표 닫기", exact: true }).click();
  await assertStopped(page);
  await expect(page.locator(".original-movement")).toContainText("1 /");
});

test("같은 세션에서 다음 문항으로 넘어가면 이전 문항의 이동이 끝난다", async ({
  page,
}) => {
  const cdp = await begin(page);
  await page
    .getByRole("button", { name: "모르겠음 제출", exact: true })
    .click();
  const next = page.getByRole("button", { name: "다음 문항", exact: true });
  await expect(next).toBeEnabled();
  await page.evaluate(() => scrollTo(0, 0));
  await drag(cdp, 600, 650);
  const dragged = await top(page);
  await release(cdp);
  await expect.poll(() => top(page)).toBeGreaterThan(dragged + 35);
  // Change the question without a new pointerdown masking a stale frame.
  await next.evaluate((el: HTMLButtonElement) => el.click());
  await expect(page.locator(".original-movement")).toContainText("2 /");
  await expect.poll(() => top(page)).toBe(0);
  await assertStopped(page);
});

test("번호에서 시작한 드래그는 답을 고르지 않고 다음 유효한 탭을 받는다", async ({
  page,
}) => {
  const cdp = await begin(page);
  const first = page.getByRole("button", { name: "1번 선택", exact: true });
  await first.evaluate((node) => node.scrollIntoView({ block: "center" }));
  const box = (await first.boundingBox())!;
  await drag(cdp, box.x + box.width / 2, box.y + box.height / 2);
  const dragged = await top(page);
  await release(cdp);
  await expect.poll(() => top(page)).toBeGreaterThan(dragged + 30);
  await expect(first).toHaveAttribute("aria-pressed", "false");
  await page
    .getByRole("button", { name: /^답안표 0\// })
    .evaluate((el: HTMLButtonElement) => el.click());
  await expect(page.locator(".quiz-answer-surface")).toBeVisible();
  await assertStopped(page);
  await page.getByRole("button", { name: "답안표 닫기", exact: true }).click();
  await first.evaluate((node) => node.scrollIntoView({ block: "center" }));
  await first.tap();
  await expect(first).toHaveAttribute("aria-pressed", "true");
  await expect(page.locator(".original-feedback")).toHaveCount(0);
});

test("감속 중 펜·키보드·휠·화면 회전은 이전 이동을 즉시 종료한다", async ({
  page,
}) => {
  const cdp = await begin(page);
  const coast = async () => {
    await page.evaluate(() => scrollTo(0, 0));
    await drag(cdp, 400, 630);
    const offset = await top(page);
    await release(cdp);
    await expect.poll(() => top(page)).toBeGreaterThan(offset + 30);
  };
  await coast();
  for (const [type, x] of [
    ["mousePressed", 400],
    ["mouseMoved", 460],
    ["mouseReleased", 500],
  ] as const) {
    await cdp.send("Input.dispatchMouseEvent", {
      type,
      x,
      y: 420,
      button: "left",
      buttons: type === "mouseReleased" ? 0 : 1,
      pointerType: "pen",
      force: type === "mouseReleased" ? 0 : 0.5,
      clickCount: 1,
    });
    if (type === "mousePressed") await assertStopped(page);
  }
  const stroke = page.locator("g[data-ink-stroke] path");
  await expect(stroke).toHaveCount(1);
  const path = await stroke.getAttribute("d");
  await coast();
  await page.keyboard.press("Shift");
  await assertStopped(page);
  await coast();
  await page.mouse.move(600, 420);
  const before = await top(page);
  await page.mouse.wheel(0, -110);
  await expect.poll(() => top(page)).toBeLessThan(before);
  await assertStopped(page);
  await coast();
  await page.setViewportSize({ width: 800, height: 1280 });
  await page.evaluate(
    () =>
      new Promise<void>((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(() => resolve())),
      ),
  );
  await assertStopped(page);
  await expect(stroke).toHaveAttribute("d", path!);
});
