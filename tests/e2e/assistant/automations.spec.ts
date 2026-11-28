import { randomBytes } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { flow, flowRun } from '../../../src/db/schema/automation';
import { file } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { steerAssistantUser } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { clickUntil } from '../utils/hydration';
import { createFolderThroughSidebar, folderIdOf, uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// The "A file is analysed" trigger against the fake Anthropic service. Each test makes its own User with the Assistant
// switch on and steers the fake by that User's id to return a known keyword, which only an Analysis can add to a file.
// The Analysis queue is shared by the whole instance, so the waits are generous.

test.setTimeout(180_000);

const IMAGE = 'landscape-photo.jpg';

test.afterEach(async ({ db }) => {
  await deleteAssistantSpend(db);
});

/** Builds "when <trigger>, only if tags contain <keyword>, move to <folder>" on the User's Automations screen and turns it on. */
async function createRule(
  page: Page,
  db: TestDb,
  rule: { name: string; trigger: 'A file is uploaded' | 'A file is analysed'; keyword: string; folder: string },
): Promise<string> {
  await page.goto('/automations');
  await clickUntil(page.getByRole('button', { name: 'New', exact: true }), page.getByRole('button', { name: /New automation/ }).first());
  const name = page.getByRole('textbox', { name: 'Automation name' });
  await expect(name).toHaveValue('New automation');
  await name.fill(rule.name);

  await page.getByRole('combobox', { name: 'Trigger' }).click();
  await page.getByRole('option', { name: rule.trigger }).click();

  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: 'Only if…' }).click();
  const field = page.getByRole('combobox', { name: 'Field to check' });
  // The select ignores a click before React has hydrated it, so open and choose again until it shows the choice.
  await expect(async () => {
    await field.click();
    await page.getByRole('option', { name: 'Tags' }).click({ timeout: 2_000 });
    await expect(field).toContainText('Tags', { timeout: 1_000 });
  }).toPass();
  await page.getByRole('textbox', { name: 'Text to look for' }).fill(rule.keyword);
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: 'Move to folder' }).click();
  await page.getByRole('combobox', { name: 'Destination folder' }).click();
  await page.getByRole('option', { name: rule.folder }).click();

  await page.getByRole('switch', { name: 'Turn this automation on or off' }).click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();

  let id = '';
  await expect
    .poll(async () => {
      const [row] = await db.select().from(flow).where(eq(flow.name, rule.name));
      if (!row) return false;
      id = row.id;
      if (!JSON.stringify(row.graph).includes('"field":"tags"')) return false;
      return row.enabled && row.triggerType === (rule.trigger === 'A file is analysed' ? 'analysed' : 'upload');
    })
    .toBe(true);
  return id;
}

const runsOf = (db: TestDb, flowId: string) => db.select().from(flowRun).where(eq(flowRun.flowId, flowId));

async function folderOf(db: TestDb, fileId: string): Promise<string | null | undefined> {
  const [row] = await db.select({ folderId: file.folderId }).from(file).where(eq(file.id, fileId));
  return row?.folderId;
}

test('a rule on "A file is analysed" sees the keyword the Assistant added, the same rule on "A file is uploaded" does not', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'analysed');
  const prefix = uniquePrefix('analysed');
  const keyword = `kw${randomBytes(3).toString('hex')}`;
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Harbour`, keywords: [keyword], description: 'A harbour.', text: '' },
  });

  await user.page.goto('/dashboard');
  await createFolderThroughSidebar(user.page, `${prefix} after`);
  await createFolderThroughSidebar(user.page, `${prefix} before`);
  const after = await folderIdOf(db, `${prefix} after`);
  const analysedRule = await createRule(user.page, db, {
    name: `${prefix} analysed`,
    trigger: 'A file is analysed',
    keyword,
    folder: `${prefix} after`,
  });
  const uploadedRule = await createRule(user.page, db, {
    name: `${prefix} uploaded`,
    trigger: 'A file is uploaded',
    keyword,
    folder: `${prefix} before`,
  });

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)]);
  await expect.poll(() => folderOf(db, uploaded!.id), { timeout: 90_000 }).toBe(after);

  // The upload rule ran at once, before the keyword existed, and found nothing to move.
  const [uploadRun] = await runsOf(db, uploadedRule);
  expect(JSON.stringify(uploadRun?.logs)).toContain('0/1 item(s) matched.');
  const [analysedRun] = await runsOf(db, analysedRule);
  expect(JSON.stringify(analysedRun?.logs)).toContain('1/1 item(s) matched.');
});

test('a non-image upload never starts a rule on "A file is analysed"', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'analysed-text');
  const prefix = uniquePrefix('analysed-text');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Harbour`, keywords: ['harbour'], description: 'A harbour.', text: '' },
  });

  await user.page.goto('/dashboard');
  await createFolderThroughSidebar(user.page, `${prefix} after`);
  const rule = await createRule(user.page, db, {
    name: `${prefix} analysed`,
    trigger: 'A file is analysed',
    keyword: 'harbour',
    folder: `${prefix} after`,
  });

  await uploadOwnFiles(user.page.request, prefix, [corpus.file('notes.txt')]);
  const [image] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)]);

  // The image's Analysis, queued after the text file's upload, has run once its Run shows; the text file never got one.
  await expect.poll(async () => (await runsOf(db, rule)).length, { timeout: 90_000 }).toBe(1);
  const [run] = await runsOf(db, rule);
  expect(JSON.stringify(run?.items)).toContain(image!.id);
});
