import { expect, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { flow } from '../../../src/db/schema/automation';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { assistantRequestContaining, steerAssistant } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { untilHydrated } from '../utils/hydration';
import { createFolderThroughSidebar, folderIdOf, uniquePrefix } from '../utils/own-files';

// An Automation written from a sentence, against the fake Anthropic service. Each test makes its own User, with the
// image switch off since no image is sent, and puts a marker unique to the test into the sentence, which steers what
// the fake writes back for that sentence only.

test.setTimeout(180_000);

test.afterEach(async ({ db }) => {
  await deleteAssistantSpend(db);
});

const SENTENCE = { name: 'Describe an automation' } as const;

async function writeFromSentence(page: Page, sentence: string): Promise<void> {
  await page.goto('/automations');
  const field = page.getByRole('textbox', SENTENCE);
  await untilHydrated(field);
  await field.fill(sentence);
  await page.getByRole('button', { name: 'Write automation' }).click();
}

const flowsOf = (db: TestDb, ownerId: string) => db.select().from(flow).where(eq(flow.ownerId, ownerId));

/** Expects the problems listed under the sentence, the sentence kept for editing, and no Automation stored. */
async function expectRefused(page: Page, db: TestDb, ownerId: string, sentence: string, problem: string | RegExp): Promise<void> {
  // Long enough for the app to give up on a slow reply, which takes 8 seconds.
  await expect(page.getByRole('list', { name: 'Problems with this sentence' }).getByText(problem)).toBeVisible({ timeout: 15_000 });
  await expect(page.getByRole('textbox', SENTENCE)).toHaveValue(sentence);
  expect(await flowsOf(db, ownerId)).toEqual([]);
}

test('a fitting sentence creates a switched-off Automation with a Question and an existing folder, and opens it', async ({
  adminPage,
  browser,
  db,
  stack,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'sentence-fit', false);
  const marker = uniquePrefix('sentence-fit');
  const folderName = `${marker} Invoices`;
  await user.page.goto('/dashboard');
  await createFolderThroughSidebar(user.page, folderName);
  const folderId = await folderIdOf(db, folderName);

  const name = `${marker} Invoices`;
  const question = 'Is this an invoice?';
  await steerAssistant(stack, marker, {
    reply: {
      problems: [],
      automation: {
        name,
        triggerType: 'analysed',
        steps: [
          { type: 'route-folder', config: { folderId } },
          { type: 'question', config: { question } },
        ],
      },
    },
  });

  const sentence = `Move invoices to ${folderName} ${marker}`;
  await writeFromSentence(user.page, sentence);

  await expect(user.page.getByRole('textbox', { name: 'Automation name' })).toHaveValue(name);
  await expect(user.page.getByRole('switch', { name: 'Turn this automation on or off' })).not.toBeChecked();
  await expect(user.page.getByText(`if the Assistant answers yes to “${question}”`)).toBeVisible();

  const [row] = await flowsOf(db, user.id);
  expect(row).toMatchObject({ name, enabled: false, triggerType: 'analysed' });
  const graph = row!.graph as { nodes: { type: string; config: Record<string, unknown> }[] };
  expect(graph.nodes.map((node) => [node.type, node.config])).toEqual([
    ['trigger', { triggerType: 'analysed' }],
    ['question', { question }],
    ['route-folder', { folderId }],
  ]);

  const request = await assistantRequestContaining(stack, sentence);
  expect(request.body.metadata).toEqual({ user_id: user.id });
  expect(JSON.stringify(request.body)).toContain(folderName);
});

test('a sentence naming a folder that does not exist creates nothing and says so', async ({ adminPage, browser, db, stack }) => {
  const user = await assistantUser(adminPage, browser, db, 'sentence-folder', false);
  const marker = uniquePrefix('sentence-folder');
  const problem = `There is no folder “${marker} Taxes”.`;
  await steerAssistant(stack, marker, { reply: { problems: [problem], automation: null } });

  const sentence = `Move receipts to ${marker} Taxes`;
  await writeFromSentence(user.page, sentence);
  await expectRefused(user.page, db, user.id, sentence, problem);
});

test('a sentence asking for something no step can do creates nothing and says so', async ({ adminPage, browser, db, stack }) => {
  const user = await assistantUser(adminPage, browser, db, 'sentence-nostep', false);
  const marker = uniquePrefix('sentence-nostep');
  const problem = `No step can send an email ${marker}.`;
  await steerAssistant(stack, marker, { reply: { problems: [problem], automation: null } });

  const sentence = `Email me every upload ${marker}`;
  await writeFromSentence(user.page, sentence);
  await expectRefused(user.page, db, user.id, sentence, problem);
});

test("a reply naming another User's folder is rejected as a problem", async ({ adminPage, browser, db, stack, workerPage }) => {
  const user = await assistantUser(adminPage, browser, db, 'sentence-foreign', false);
  const marker = uniquePrefix('sentence-foreign');
  const foreignName = `${marker} not yours`;
  await workerPage.goto('/dashboard');
  await createFolderThroughSidebar(workerPage, foreignName);
  const foreignId = await folderIdOf(db, foreignName);
  await steerAssistant(stack, marker, {
    reply: {
      problems: [],
      automation: { name: marker, triggerType: 'upload', steps: [{ type: 'route-folder', config: { folderId: foreignId } }] },
    },
  });

  const sentence = `Move uploads elsewhere ${marker}`;
  await writeFromSentence(user.page, sentence);
  await expectRefused(user.page, db, user.id, sentence, 'Step 1 moves files to a folder that is not one of yours.');
});

test('a reply slower than the request may wait ends with a "try again" message', async ({ adminPage, browser, db, stack }) => {
  const user = await assistantUser(adminPage, browser, db, 'sentence-slow', false);
  const marker = uniquePrefix('sentence-slow');
  await steerAssistant(stack, marker, { delay_ms: 12_000 });

  const sentence = `Tag every upload ${marker}`;
  await writeFromSentence(user.page, sentence);
  await expectRefused(user.page, db, user.id, sentence, 'The Assistant took too long to answer. Try again.');
});
