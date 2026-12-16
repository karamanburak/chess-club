import { expect, test } from "@playwright/test";
import { claim, ME, overflows, RUNNING } from "./helpers";

/** Layout checks on a phone with a touch screen (Pixel 7, 412 px wide). */

test.describe.configure({ mode: "serial" });

for (const path of ["/", "/tournaments", "/tournaments/new", RUNNING, "/players", "/games", "/challenges", "/stats", "/hall-of-fame", "/pairing"]) {
  test(`${path} fits the phone screen`, async ({ page }) => {
    await claim(page);
    await page.goto(path);
    await expect(page.locator("main")).toBeVisible();
    expect(await overflows(page)).toBe(false);
  });
}

test("home: the quote leads, then the player's own numbers; the long lists are short", async ({ page }) => {
  await claim(page);
  await page.goto("/");
  // boundingBox() does not wait: while the page still streams in, the element exists but is hidden and measures as null.
  await expect(page.locator("blockquote").first()).toBeVisible();
  await expect(page.getByText("Your Elo")).toBeVisible();
  const quote = await page.locator("blockquote").first().boundingBox();
  const elo = await page.getByText("Your Elo").boundingBox();
  expect(quote && elo && quote.y < elo.y).toBe(true);
  // Five ranking rows, plus the player's own when it is further down.
  const rows = await page.locator("section", { has: page.getByRole("heading", { name: "Rankings" }) }).locator("tbody tr:visible").count();
  expect(rows).toBeGreaterThanOrEqual(5);
  expect(rows).toBeLessThanOrEqual(6);
});

test("tournament: result buttons are thumb-sized and the own board is marked", async ({ page }) => {
  await claim(page);
  await page.goto(RUNNING);
  const mine = page.locator("ul > li", { has: page.locator(".badge", { hasText: /^you$/ }) }).first();
  await expect(mine).toBeVisible();
  await expect(mine).toContainText(ME.name);
  for (const name of ["White wins", "Draw", "Black wins"]) {
    const box = await mine.getByRole("button", { name }).boundingBox();
    expect(box!.height).toBeGreaterThanOrEqual(40);
    expect(box!.width).toBeGreaterThanOrEqual(40);
  }
});

test("bottom bar: tournaments have a tab", async ({ page }) => {
  await claim(page);
  await page.goto("/");
  const bar = page.getByRole("navigation", { name: /mobile|phone|main/i }).last();
  await bar.getByRole("link", { name: "Tournaments" }).click();
  await expect(page).toHaveURL(/\/tournaments$/);
});
