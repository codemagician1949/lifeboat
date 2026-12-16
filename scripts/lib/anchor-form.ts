import type { Page } from "playwright-core";

/**
 * Fills the SDF test anchor's SEP-24 form and submits it. The form is a
 * React app that can re-render (and clear its inputs) while it finishes
 * loading, so: wait for the network to settle, check every value stuck,
 * and resubmit if the page still shows the empty form afterwards.
 */
export async function fillAnchorForm(page: Page, amount: string, tries = 3) {
  const values: Record<string, string> = {
    amount,
    name: "Adunni",
    surname: "Test",
    email: "adunni@example.com",
    bank: "Test Bank",
    account: "0123456789",
  };
  for (let i = 1; ; i++) {
    await page.locator("#amount").waitFor({ timeout: 90_000 });
    await page.waitForLoadState("networkidle").catch(() => {});
    await page.waitForTimeout(1000);
    for (const [id, v] of Object.entries(values)) {
      const el = page.locator(`#${id}`);
      if (await el.count()) {
        await el.fill(v);
        if ((await el.inputValue()) !== v) await el.pressSequentially(v);
      }
    }
    await page.getByRole("button", { name: /submit/i }).click();
    const done = await page
      .getByText(/transaction status|pending_user_transfer_start|waiting on the user/i)
      .first()
      .waitFor({ timeout: 20_000 })
      .then(() => true)
      .catch(() => false);
    if (done || page.isClosed()) return;
    if (i >= tries) throw new Error("the anchor form did not accept the submission");
    console.log("    (the anchor form reset before submitting; filling it again)");
  }
}
