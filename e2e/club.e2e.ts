import { expect, test } from "@playwright/test";
import { browse, claim, ME, RUNNING } from "./helpers";

test.describe.configure({ mode: "serial" });

test("a guest sees the club's home page and the rankings", async ({ page }) => {
  await browse(page);
  await page.goto("/");
  await expect(page.getByText("Active players")).toBeVisible();
  await expect(page.getByRole("heading", { name: "Rankings" })).toBeVisible();
  await expect(page.getByText("Your Elo")).toHaveCount(0);
});

test("a player claims the device with a PIN and gets their own numbers", async ({ page }) => {
  await claim(page);
  await page.goto("/");
  await expect(page.getByText("Your Elo")).toBeVisible();
  await expect(page.getByText("Your rank")).toBeVisible();
});

test("the player's own board stands out in the tournament and takes a result", async ({ page }) => {
  await claim(page);
  await page.goto(RUNNING);
  // The desktop table: the row with the "you" badge is the own board.
  const mine = page.locator("table tr", { has: page.locator(".badge", { hasText: /^you$/ }) }).first();
  await expect(mine).toBeVisible();
  await expect(mine).toContainText(ME.name);

  const whiteWins = mine.getByRole("button", { name: "White wins" });
  await expect(whiteWins).toHaveAttribute("aria-pressed", "false");
  await whiteWins.click();
  await expect(whiteWins).toHaveAttribute("aria-pressed", "true");

  // Stored, not only shown: it is still there after a reload.
  await page.reload();
  const again = page.locator("table tr", { has: page.locator(".badge", { hasText: /^you$/ }) }).first();
  await expect(again.getByRole("button", { name: "White wins" })).toHaveAttribute("aria-pressed", "true");
});

test("a board of two other players is read-only", async ({ page }) => {
  await claim(page);
  await page.goto(RUNNING);
  const rows = page.locator("table").first().locator("tbody tr");
  const other = rows.filter({ hasNot: page.locator(".badge", { hasText: /^you$/ }) }).filter({ has: page.locator("a[href^='/players/']") }).first();
  await expect(other).toBeVisible();
  await expect(other.getByRole("button", { name: "White wins" })).toHaveCount(0);
});

test("a challenge is sent and waits in the player's list", async ({ page }) => {
  await claim(page);
  await page.goto("/challenges");
  const form = page.locator('form:has(#f-place)');
  await form.getByRole("combobox").first().fill("Felix");
  await form.getByRole("option", { name: /Felix/ }).click();
  await form.locator('input[name="date"]').fill("2031-05-20");
  await form.locator('input[name="time"]').fill("18:30");
  await form.locator("#f-place").fill("Club room");
  await form.getByRole("button", { name: "10+0" }).click();
  await form.getByRole("button", { name: "Send challenge" }).click();
  await expect(page.getByText("Challenge sent.")).toBeVisible();
  await expect(page.locator("main")).toContainText("Felix");
  await expect(page.locator("main")).toContainText("Club room");

  // The next challenge starts with the same room and time control.
  await page.reload();
  await expect(page.locator("#f-place")).toHaveValue("Club room");
});

test("the games list filters by kind", async ({ page }) => {
  await browse(page);
  await page.goto("/games");
  await page.locator("main").getByRole("link", { name: "Tournaments", exact: true }).click();
  await expect(page).toHaveURL(/kind=tournament/);
  await expect(page.locator("table tbody tr").first()).toBeVisible();
});

test("the reminder route answers only to the scheduler's secret", async ({ request }) => {
  expect((await request.get("/api/cron/reminders")).status()).toBe(401);
  expect((await request.get("/api/cron/reminders", { headers: { authorization: "Bearer wrong-secret-wrong-secret" } })).status()).toBe(401);
  const ok = await request.get("/api/cron/reminders", { headers: { authorization: "Bearer e2e-only-0123456789abcdef" } });
  expect(ok.status()).toBe(200);
  // No push keys in the test instance: nothing is sent, and the route says why.
  expect(await ok.json()).toEqual({ sent: 0, reason: "push keys missing" });
});
