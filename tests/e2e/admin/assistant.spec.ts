import { expect, type Page } from '@playwright/test';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../../../src/db/schema/admin';
import { assistantSettings } from '../../../src/db/schema/assistant';
import { file, fileAnalysis } from '../../../src/db/schema/files';
import { test } from '../fixtures/test';
import { assistantRequestOf, assistantRequestsOf, steerAssistantUser } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { openAccountMenu, untilHydrated } from '../utils/hydration';
import { meaninglessTitle, uniquePrefix, uploadOwnFiles } from '../utils/own-files';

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

    await expect(adminPage.getByRole('button', { name: 'Replace meaningless names' })).toHaveAttribute('aria-pressed', 'true');

    await adminPage.getByRole('button', { name: 'Sonnet 5.5' }).click();
    await adminPage.getByRole('button', { name: 'Never change titles' }).click();
    await adminPage.getByRole('button', { name: 'Monthly amount' }).click();
    await adminPage.getByLabel('Monthly cap (USD)').fill('12.50');
    await save(adminPage);

    await adminPage.reload();
    await expect(adminPage.getByText(OFF_NOTICE)).toHaveCount(0);
    await expect(adminPage.getByRole('button', { name: 'Sonnet 5.5' })).toHaveAttribute('aria-pressed', 'true');
    await expect(adminPage.getByRole('button', { name: 'Monthly amount' })).toHaveAttribute('aria-pressed', 'true');
    await expect(adminPage.getByLabel('Monthly cap (USD)')).toHaveValue('12.5');
    await expect(adminPage.getByRole('button', { name: 'Never change titles' })).toHaveAttribute('aria-pressed', 'true');
    const [saved] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
    expect(saved).toMatchObject({ model: 'claude-sonnet-5-5', spendingCapUsd: 12.5, replaceTitles: false });

    await adminPage.getByRole('button', { name: 'No cap' }).click();
    await save(adminPage);
    await adminPage.reload();
    await expect(adminPage.getByRole('button', { name: 'No cap' })).toHaveAttribute('aria-pressed', 'true');
    const [uncapped] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
    expect(uncapped).toMatchObject({ model: 'claude-sonnet-5-5', spendingCapUsd: null, replaceTitles: false });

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

test('a User gets the Assistant controls on the next page after the cap choice, and none before it', async ({ adminPage, db }) => {
  const [before] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
  await db.delete(assistantSettings).where(eq(assistantSettings.id, 'default'));
  // The admin is a User too: this tab has already seen the Assistant off when the admin makes the choice.
  const userSwitch = adminPage.getByRole('switch', { name: 'Analyse new images' });

  try {
    await adminPage.goto('/settings');
    await expect(adminPage.getByRole('heading', { name: 'Uploads & ShareX' })).toBeVisible();
    await expect(userSwitch).toHaveCount(0);

    await openAssistantSettings(adminPage);
    const noCap = adminPage.getByRole('button', { name: 'No cap' });
    await untilHydrated(noCap);
    await noCap.click();
    await save(adminPage);

    // Status answers are held back, so a page drawn from the status this tab had before the save would show no switch for a while.
    await adminPage.route('**/_serverFn/**', async (route) => {
      const response = await route.fetch();
      if ((await response.text()).includes('"enabled"')) await new Promise((resolve) => setTimeout(resolve, 3_000));
      await route.fulfill({ response });
    });
    await openAccountMenu(adminPage);
    await adminPage.getByRole('menuitem', { name: 'Settings' }).click();
    await expect(adminPage.getByRole('heading', { name: 'Uploads & ShareX' })).toBeVisible({ timeout: 10_000 });
    await expect(userSwitch).toBeVisible({ timeout: 1_000 });
    await adminPage.unroute('**/_serverFn/**');

    await adminPage.goto('/settings');
    await expect(userSwitch).toBeVisible();
  } finally {
    await db.delete(assistantSettings).where(eq(assistantSettings.id, 'default'));
    if (before) await db.insert(assistantSettings).values(before);
  }
});

test('without the cap choice nothing is sent, not even for a User whose switch is on', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  test.setTimeout(120_000);
  const user = await assistantUser(adminPage, browser, db, 'no-choice');
  const image = corpus.file('landscape-photo.jpg');
  const [before] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
  await db.delete(assistantSettings).where(eq(assistantSettings.id, 'default'));

  try {
    const [withheld] = await uploadOwnFiles(user.page.request, uniquePrefix('no-choice'), [image]);
    await db.insert(assistantSettings).values(before!);

    // The refusal is decided before the upload answers, so once a later image of the same User has been analysed,
    // the first one can no longer be on its way.
    const [sentinel] = await uploadOwnFiles(user.page.request, uniquePrefix('no-choice-sentinel'), [image]);
    await assistantRequestOf(stack, user.id);
    await expect
      .poll(async () => (await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, sentinel!.id))).length, { timeout: 60_000 })
      .toBe(1);
    expect(await assistantRequestsOf(stack, user.id)).toHaveLength(1);
    expect(await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, withheld!.id))).toEqual([]);
  } finally {
    await db.delete(assistantSettings).where(eq(assistantSettings.id, 'default'));
    if (before) await db.insert(assistantSettings).values(before);
    await deleteAssistantSpend(db);
  }
});

test('with titles off, an Analysis adds its keywords but leaves even a meaningless title alone', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  test.setTimeout(120_000);
  const user = await assistantUser(adminPage, browser, db, 'titles-off');
  const prefix = uniquePrefix('titles-off');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Red lighthouse`, source: [], subject: ['lighthouse'], description: 'A lighthouse.', text: '' },
  });
  const [before] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));

  try {
    await db.update(assistantSettings).set({ replaceTitles: false }).where(eq(assistantSettings.id, 'default'));
    const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file('landscape-photo.jpg')], {
      titleFor: meaninglessTitle,
    });
    await expect
      .poll(async () => (await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded!.id))).length, { timeout: 60_000 })
      .toBe(1);

    const [row] = await db.select().from(file).where(eq(file.id, uploaded!.id));
    expect(row).toMatchObject({ title: uploaded!.title, tags: 'web-upload,lighthouse', originalName: null });
  } finally {
    await db.update(assistantSettings).set({ replaceTitles: before!.replaceTitles }).where(eq(assistantSettings.id, 'default'));
    await deleteAssistantSpend(db);
  }
});
