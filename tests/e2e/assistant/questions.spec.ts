import { expect, type Page } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { flow, flowRun } from '../../../src/db/schema/automation';
import { file } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { assistantRequestsContaining, assistantRequestsOf, steerAssistant } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { clickUntil } from '../utils/hydration';
import { uniquePrefix, uploadOwnFiles } from '../utils/own-files';

// The Question step against the fake Anthropic service. Each test makes its own User with the Assistant switch on and
// writes a Question carrying a marker unique to the test, which steers the fake's answer for that Question only; the
// Analysis every allowed upload also gets keeps the fake's default reply.

test.setTimeout(180_000);

const IMAGE = 'landscape-photo.jpg';
const TAG = 'e2e-asked';

test.afterEach(async ({ db }) => {
  await deleteAssistantSpend(db);
});

/** Builds "when a file is uploaded, if the Assistant answers yes to <question>, add the tag e2e-asked" and turns it on. */
async function createQuestionRule(page: Page, db: TestDb, rule: { name: string; question: string }): Promise<string> {
  await page.goto('/automations');
  await clickUntil(page.getByRole('button', { name: 'New', exact: true }), page.getByRole('button', { name: /New automation/ }).first());
  const name = page.getByRole('textbox', { name: 'Automation name' });
  await expect(name).toHaveValue('New automation');
  await name.fill(rule.name);

  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: 'Ask the Assistant…' }).click();
  await page.getByRole('textbox', { name: 'Question for the Assistant' }).fill(rule.question);
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: 'Add tags' }).click();
  const tagInput = page.getByRole('textbox', { name: 'Add a tag' });
  await tagInput.fill(TAG);
  await tagInput.press('Enter');
  await expect(page.getByRole('button', { name: `Remove ${TAG}` })).toBeVisible();
  await expect(page.getByText(`if the Assistant answers yes to “${rule.question}”`)).toBeVisible();

  await page.getByRole('switch', { name: 'Turn this automation on or off' }).click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();

  let id = '';
  await expect
    .poll(async () => {
      const [row] = await db.select().from(flow).where(eq(flow.name, rule.name));
      if (!row) return false;
      id = row.id;
      const graph = JSON.stringify(row.graph);
      return row.enabled && graph.includes(rule.question) && graph.includes(TAG);
    })
    .toBe(true);
  return id;
}

const runsOf = (db: TestDb, flowId: string) => db.select().from(flowRun).where(eq(flowRun.flowId, flowId));

/** Waits for the Automation's one Run to end and returns it. */
async function finishedRun(db: TestDb, flowId: string) {
  await expect
    .poll(async () => (await runsOf(db, flowId)).map((run) => run.status), { timeout: 90_000 })
    .toEqual([expect.stringMatching(/^(success|failed)$/)]);
  const [run] = await runsOf(db, flowId);
  return run!;
}

async function tagsOf(db: TestDb, fileId: string): Promise<string[]> {
  const [row] = await db.select({ tags: file.tags }).from(file).where(eq(file.id, fileId));
  return row?.tags ? row.tags.split(',').filter(Boolean) : [];
}

/** Opens the Automation's only Run on its Runs section and returns the list of its steps. */
async function openOnlyRun(page: Page, name: string) {
  await page.goto('/automations');
  await clickUntil(page.getByRole('button', { name: new RegExp(`^${name}`) }), page.getByRole('textbox', { name: 'Automation name' }));
  await expect(page.getByRole('textbox', { name: 'Automation name' })).toHaveValue(name);
  await clickUntil(
    page.getByRole('button', { name: 'Runs', exact: true }),
    page.getByRole('button', { name: 'Runs', exact: true, expanded: true }),
  );
  await page.getByRole('button', { name: /file$/ }).click();
  return page.getByRole('list', { name: 'Steps of this run' });
}

test('an image that gets a yes reaches the next step, and the Run shows the answer and its reason', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'question-yes');
  const marker = uniquePrefix('question-yes');
  const reason = `It shows a landscape ${marker}.`;
  await steerAssistant(stack, marker, { reply: { answer: true, reason } });
  const name = `${marker} rule`;
  const rule = await createQuestionRule(user.page, db, { name, question: `Is this a landscape? ${marker}` });

  const [image] = await uploadOwnFiles(user.page.request, marker, [corpus.file(IMAGE)]);
  const run = await finishedRun(db, rule);
  expect(run.status).toBe('success');
  expect(await tagsOf(db, image!.id)).toContain(TAG);

  const steps = await openOnlyRun(user.page, name);
  await expect(steps.getByText('1/1 file(s) got a yes.')).toBeVisible();
  await expect(steps.getByText(`yes (${reason})`, { exact: false })).toBeVisible();
});

test('an image that gets a no stops there, and the Run shows the no', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'question-no');
  const marker = uniquePrefix('question-no');
  const reason = `It shows no invoice ${marker}.`;
  await steerAssistant(stack, marker, { reply: { answer: false, reason } });
  const name = `${marker} rule`;
  const rule = await createQuestionRule(user.page, db, { name, question: `Is this an invoice? ${marker}` });

  const [image] = await uploadOwnFiles(user.page.request, marker, [corpus.file(IMAGE)]);
  const run = await finishedRun(db, rule);
  expect(run.status).toBe('success');
  expect(await tagsOf(db, image!.id)).not.toContain(TAG);

  const steps = await openOnlyRun(user.page, name);
  await expect(steps.getByText('0/1 file(s) got a yes.')).toBeVisible();
  await expect(steps.getByText(`no (${reason})`, { exact: false })).toBeVisible();
});

test('a file that is not an image creates no Run of an Automation with a Question', async ({ adminPage, browser, db, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'question-text');
  const marker = uniquePrefix('question-text');
  const rule = await createQuestionRule(user.page, db, { name: `${marker} rule`, question: `Is this a landscape? ${marker}` });

  const [text] = await uploadOwnFiles(user.page.request, marker, [corpus.file('notes.txt')]);
  const [image] = await uploadOwnFiles(user.page.request, marker, [corpus.file(IMAGE)]);

  // Uploads dispatch in order, so once the image's Run exists the text file's turn has passed without one.
  const run = await finishedRun(db, rule);
  expect(JSON.stringify(run.items)).toContain(image!.id);
  expect(JSON.stringify(run.items)).not.toContain(text!.id);
});

test('an image private at upload fails the Run, saying it may not be sent, and never reaches the Assistant', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'question-private');
  const marker = uniquePrefix('question-private');
  const name = `${marker} rule`;
  const rule = await createQuestionRule(user.page, db, { name, question: `Is this a landscape? ${marker}` });

  const [image] = await uploadOwnFiles(user.page.request, marker, [corpus.file(IMAGE)], { private: true });
  const run = await finishedRun(db, rule);
  expect(run.status).toBe('failed');
  expect(run.error).toContain('may not be sent to the Assistant');
  expect(await tagsOf(db, image!.id)).not.toContain(TAG);
  expect(await assistantRequestsContaining(stack, marker)).toHaveLength(0);
  expect(await assistantRequestsOf(stack, user.id)).toHaveLength(0);

  const steps = await openOnlyRun(user.page, name);
  await expect(steps.getByText('failed')).toBeVisible();
  await expect(steps.getByText(/may not be sent to the Assistant/)).toBeVisible();
});

test('a Question the Assistant gives no answer to fails the Run and says so', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'question-fail');
  const marker = uniquePrefix('question-fail');
  // A 4xx, since the app's client retries 429 and 5xx.
  await steerAssistant(stack, marker, { status: 400 });
  const name = `${marker} rule`;
  const rule = await createQuestionRule(user.page, db, { name, question: `Is this a landscape? ${marker}` });

  const [image] = await uploadOwnFiles(user.page.request, marker, [corpus.file(IMAGE)]);
  const run = await finishedRun(db, rule);
  expect(run.status).toBe('failed');
  expect(run.error).toContain('The Assistant gave no answer');
  expect(await tagsOf(db, image!.id)).not.toContain(TAG);
  expect(await assistantRequestsContaining(stack, marker)).toHaveLength(1);
});
