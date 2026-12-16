import { expect, type Page } from "@playwright/test";

/** A player of the seeded club who has an unplayed board in the running tournament "Autumn Rapid". */
export const ME = { id: "demo-p5", name: "Emma" };
/** Test PIN of the seeded club only; the folder is wiped on every run. */
export const PIN = "4821";
export const RUNNING = "/tournaments/demo-t2";

/** Makes this browser the given player: picks the face on /me and sets the PIN (first time) or enters it. */
export async function claim(page: Page, player = ME) {
  await page.goto(`/me?player=${player.id}`);
  await page.locator('input[name="pin"]').fill(PIN);
  const confirm = page.locator('input[name="confirm"]');
  if (await confirm.count()) await confirm.fill(PIN);
  await page.locator('form:has(input[name="pin"]) button[type="submit"]').click();
  await expect(page).not.toHaveURL(/\/me/);
}

/** True when the page scrolls sideways: the layout is wider than the screen. */
export const overflows = (page: Page) => page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth + 1);

/** A device nobody claimed: "Just browsing" on the picker, which the proxy would otherwise send it to once. */
export async function browse(page: Page) {
  await page.goto("/me");
  await page.getByRole("button", { name: "Just browsing" }).click();
  await expect(page).not.toHaveURL(/\/me/);
}
