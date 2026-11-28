import { expect } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { assistantSettings, assistantUsage } from '../../../src/db/schema/assistant';
import { fileAnalysis } from '../../../src/db/schema/files';
import { test } from '../fixtures/test';
import { assistantRequestsOf } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { cardOf, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// Analyse with the Spending cap reached. The cap is instance-wide and every other spec's Analyses run under it, so this
// file runs in the `instance-wide` project (playwright.config.ts) and puts the cap and the month's spend back.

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
