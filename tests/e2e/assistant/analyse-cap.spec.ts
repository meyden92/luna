import { expect } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { assistantSettings, assistantUsage } from '../../../src/db/schema/assistant';
import { flow } from '../../../src/db/schema/automation';
import { fileAnalysis } from '../../../src/db/schema/files';
import { test } from '../fixtures/test';
import { assistantRequestsOf } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { untilHydrated } from '../utils/hydration';
import { cardOf, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// Assistant calls with the Spending cap reached. The cap is instance-wide and every other spec's Analyses run under it, so
// this file runs in the `instance-wide` project (playwright.config.ts) and puts the cap and the month's spend back. Its
// tests run one after another, so neither reads the cap the other set as the one to put back.

test.describe.configure({ mode: 'serial' });

test('Analyse tells the User the Spending cap is reached and sends nothing', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'analyse-cap', false);
  const prefix = uniquePrefix('analyse-cap');
  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file('landscape-photo.jpg')]);

  const [before] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
  try {
    await db.update(assistantSettings).set({ spendingCapUsd: 1 }).where(eq(assistantSettings.id, 'default'));
    await db.insert(assistantUsage).values({
      id: crypto.randomUUID(),
      kind: 'analysis',
      userId: user.id,
      model: before!.model,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 1,
    });

    await openOwnFiles(user.page, prefix, 1);
    await cardOf(user.page, uploaded!.title).getByRole('button', { name: 'Select', exact: true }).click();
    await user.page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Analyse' }).click();

    await expect(user.page.getByText(/Spending cap of .* is reached/)).toBeVisible();
    expect(await assistantRequestsOf(stack, user.id)).toEqual([]);
    expect(await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded!.id))).toEqual([]);
  } finally {
    await db.update(assistantSettings).set({ spendingCapUsd: before!.spendingCapUsd }).where(eq(assistantSettings.id, 'default'));
    await deleteAssistantSpend(db);
  }
});

test('an Automation from a sentence is refused with the Spending cap message and sends nothing', async ({
  adminPage,
  browser,
  db,
  stack,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'sentence-cap', false);

  const [before] = await db.select().from(assistantSettings).where(eq(assistantSettings.id, 'default'));
  try {
    await db.update(assistantSettings).set({ spendingCapUsd: 1 }).where(eq(assistantSettings.id, 'default'));
    await db.insert(assistantUsage).values({
      id: crypto.randomUUID(),
      kind: 'sentence',
      userId: user.id,
      model: before!.model,
      inputTokens: 0,
      outputTokens: 0,
      costUsd: 1,
    });

    await user.page.goto('/automations');
    const field = user.page.getByRole('textbox', { name: 'Describe an automation' });
    await untilHydrated(field);
    await field.fill('Tag every upload');
    await user.page.getByRole('button', { name: 'Write automation' }).click();

    await expect(
      user.page.getByRole('list', { name: 'Problems with this sentence' }).getByText(/Spending cap of .* is reached/),
    ).toBeVisible();
    expect(await assistantRequestsOf(stack, user.id)).toEqual([]);
    expect(await db.select().from(flow).where(eq(flow.ownerId, user.id))).toEqual([]);
  } finally {
    await db.update(assistantSettings).set({ spendingCapUsd: before!.spendingCapUsd }).where(eq(assistantSettings.id, 'default'));
    await deleteAssistantSpend(db);
  }
});
