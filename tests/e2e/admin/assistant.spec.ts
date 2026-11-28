import { expect, type Page } from '@playwright/test';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../../../src/db/schema/admin';
import { assistantSettings } from '../../../src/db/schema/assistant';
import { test } from '../fixtures/test';
import { untilHydrated } from '../utils/hydration';

// The Assistant's choice applies to the whole instance, and a later spec enables the Assistant by picking "No cap" itself,
// so this file runs in the `instance-wide` project (playwright.config.ts) and leaves the instance as it found it: no choice
// made yet unless one existed, in which case that row is put back.

test.describe.configure({ mode: 'serial' });

const OFF_NOTICE = 'The Assistant is off until you choose a Spending cap and save.';

async function openAssistantSettings(adminPage: Page) {
  await adminPage.goto('/admin/settings');
  await adminPage.getByRole('link', { name: /^Assistant / }).click();
  await expect(adminPage).toHaveTitle('Assistant settings | LunaShare');
}

async function save(adminPage: Page) {
  const button = adminPage.getByRole('button', { name: 'Save settings' });
  await untilHydrated(button);
  await button.click();
  await expect(adminPage.getByText('Assistant settings saved')).toBeVisible();
}

test('the Assistant stays off until a Spending cap is chosen, and the choice survives a reload and is audited', async ({
  adminPage,
  db,
}) => {
  const [before] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
  await db.delete(assistantSettings).where(eq(assistantSettings.id, 'default'));

  try {
    await openAssistantSettings(adminPage);
    // The stack supplies an Assistant key, so the form asks for the choice rather than pointing to the Vault.
    await expect(adminPage.getByText(OFF_NOTICE)).toBeVisible();
    await expect(adminPage.getByText('Spent this month:')).toContainText('0 $');
    await expect(adminPage.getByRole('button', { name: 'Monthly amount' })).toHaveAttribute('aria-pressed', 'false');
    await expect(adminPage.getByRole('button', { name: 'No cap' })).toHaveAttribute('aria-pressed', 'false');
    await expect(adminPage.getByRole('button', { name: 'Save settings' })).toBeDisabled();

    await adminPage.getByRole('button', { name: 'Sonnet 5.5' }).click();
    await adminPage.getByRole('button', { name: 'Monthly amount' }).click();
    await adminPage.getByLabel('Monthly cap (USD)').fill('12.50');
    await save(adminPage);

    await adminPage.reload();
    await expect(adminPage.getByText(OFF_NOTICE)).toHaveCount(0);
    await expect(adminPage.getByRole('button', { name: 'Sonnet 5.5' })).toHaveAttribute('aria-pressed', 'true');
    await expect(adminPage.getByRole('button', { name: 'Monthly amount' })).toHaveAttribute('aria-pressed', 'true');
    await expect(adminPage.getByLabel('Monthly cap (USD)')).toHaveValue('12.5');
    const [saved] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
    expect(saved).toMatchObject({ model: 'claude-sonnet-5-5', spendingCapUsd: 12.5 });

    await adminPage.getByRole('button', { name: 'No cap' }).click();
    await save(adminPage);
    await adminPage.reload();
    await expect(adminPage.getByRole('button', { name: 'No cap' })).toHaveAttribute('aria-pressed', 'true');
    const [uncapped] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
    expect(uncapped).toMatchObject({ model: 'claude-sonnet-5-5', spendingCapUsd: null });

    const audit = await db
      .select({ action: auditLog.action })
      .from(auditLog)
      .where(and(eq(auditLog.model, 'AssistantSettings'), eq(auditLog.recordId, 'default')));
    expect(audit.map((row) => row.action)).toEqual(expect.arrayContaining(['create', 'update']));
  } finally {
    await db.delete(assistantSettings).where(eq(assistantSettings.id, 'default'));
    if (before) await db.insert(assistantSettings).values(before);
  }
});
