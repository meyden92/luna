import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect } from '@playwright/test';
import { and, eq } from 'drizzle-orm';
import { auditLog } from '../../../src/db/schema/admin';
import { token } from '../../../src/db/schema/auth';
import { file, fileAnalysis } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { assistantRequestOf, assistantRequestsOf, steerAssistantUser } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { cardTitles, fileCards } from '../utils/files-screen';
import { untilHydrated } from '../utils/hydration';
import { meaninglessTitle, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { createToken, sharexPost } from '../utils/uploads';

// Analysis on upload against the stack's fake Anthropic service. Each test makes its own Users, since the switch is a
// per-User setting that starts off. The setup project has picked "No cap", so the Assistant exists. The instance-wide
// admin spec expects no spend this month, so each test deletes the usage its Users booked. The fake is steered and read
// by User id, since that is all the app sends besides the image. The Analysis queue is shared by the whole instance, so
// a request may wait behind other specs' delayed replies: the waits below are generous and the tests get time for them.

test.setTimeout(180_000);

const IMAGE = 'landscape-photo.jpg';

test.afterEach(async ({ db }) => {
  await deleteAssistantSpend(db);
});

async function fileRow(db: TestDb, id: string) {
  const [row] = await db.select().from(file).where(eq(file.id, id));
  if (!row) throw new Error(`No file ${id}`);
  return row;
}

test('an allowed image with a meaningless name gets a title and keywords, and is found by its description and its text', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'analysis');
  const prefix = uniquePrefix('analysis');
  const tag = randomBytes(3).toString('hex');
  const describedAs = `harbour${tag}`;
  const writtenOn = `EXIT${tag}`;
  await steerAssistantUser(stack, user.id, {
    reply: {
      title: `${prefix} Red lighthouse`,
      source: [], subject: ['Lighthouse', 'harbor, coast'],
      description: `A ${describedAs} at dusk.`,
      text: `${writtenOn} ONLY`,
    },
    usage: { input_tokens: 1_000_000, output_tokens: 0 },
  });

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: meaninglessTitle });
  const analysedTitle = `${prefix} Red lighthouse.jpg`;
  await expect.poll(async () => (await fileRow(db, uploaded!.id)).title, { timeout: 60_000 }).toBe(analysedTitle);

  const analysed = await fileRow(db, uploaded!.id);
  expect(analysed.originalName).toBe(uploaded!.title);
  expect(analysed.tags).toBe('web-upload,lighthouse,harbor coast');
  const [analysis] = await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded!.id));
  expect(analysis).toMatchObject({ setTitle: analysedTitle, setTags: ['lighthouse', 'harbor coast'], language: 'en' });

  const sent = await assistantRequestOf(stack, user.id);
  expect(sent.images).toEqual([{ media_type: 'image/jpeg', bytes: expect.any(Number) }]);
  expect(JSON.stringify(sent.body), 'a meaningless name is not sent').not.toContain(uploaded!.title.replace('.jpg', ''));

  const updates = await db
    .select({ after: auditLog.after })
    .from(auditLog)
    .where(and(eq(auditLog.model, 'File'), eq(auditLog.action, 'update'), eq(auditLog.recordId, uploaded!.id)));
  expect(JSON.stringify(updates)).toContain(analysedTitle);

  for (const word of [describedAs, writtenOn.toLowerCase()]) {
    await openOwnFiles(user.page, word, 1);
    expect(await cardTitles(user.page)).toEqual([analysedTitle]);
  }

  await adminPage.goto('/admin/settings/assistant');
  await expect(adminPage.getByText('Spent this month:').locator('strong')).not.toHaveText('0 $');
});

test('an image with a name that says something keeps it, gets keywords, and its name reaches the Assistant', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'analysis-named');
  const prefix = uniquePrefix('analysis-named');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Red lighthouse`, source: [], subject: ['lighthouse'], description: 'A lighthouse.', text: '' },
  });

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], {
    titleFor: () => `${prefix} Dramatic Red 1.jpg`,
  });
  await expect
    .poll(async () => (await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded!.id))).length, { timeout: 60_000 })
    .toBe(1);

  expect(await fileRow(db, uploaded!.id)).toMatchObject({ title: uploaded!.title, tags: 'web-upload,lighthouse', originalName: null });
  const sent = await assistantRequestOf(stack, user.id);
  expect(JSON.stringify(sent.body)).toContain(uploaded!.title);
});

test('nothing is sent with the switch off, through a Token that excludes it, private at upload, or for a non-image', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
  playwright,
}) => {
  const on = await assistantUser(adminPage, browser, db, 'withheld-on');
  // Never touched the switch, which is how every User starts.
  const off = await assistantUser(adminPage, browser, db, 'withheld-off', false);
  const sentinelUser = await assistantUser(adminPage, browser, db, 'withheld-sentinel');
  const prefix = uniquePrefix('withheld');
  const image = corpus.file(IMAGE);

  await uploadOwnFiles(off.page.request, prefix, [image], { titleFor: () => `${prefix} switch off.jpg` });
  await uploadOwnFiles(on.page.request, prefix, [image], { private: true, titleFor: () => `${prefix} private.jpg` });
  await uploadOwnFiles(on.page.request, prefix, [corpus.file('notes.txt')]);

  const tokenName = `${prefix}-token`;
  const key = await createToken(on.page, tokenName);
  const allow = on.page.getByRole('switch', { name: `Allow Assistant for ${tokenName}` });
  await untilHydrated(allow);
  await expect(allow).toBeChecked();
  await allow.click();
  await expect(allow).not.toBeChecked();
  await expect
    .poll(async () => (await db.select({ allow: token.allowAssistant }).from(token).where(eq(token.name, tokenName)))[0]?.allow)
    .toBe(false);
  const sharex = await sharexPost(
    playwright,
    stack.E2E_BASE_URL,
    { name: `${prefix} sharex.jpg`, mimeType: image.mimeType, buffer: readFileSync(image.path) },
    { bearer: key },
  );
  expect(sharex.status).toBe(200);

  // Every refusal is decided before its upload answers, so once a later allowed image has reached the fake, none of
  // the above can still be on its way.
  await uploadOwnFiles(sentinelUser.page.request, uniquePrefix('withheld-sentinel'), [image]);
  await assistantRequestOf(stack, sentinelUser.id);
  expect(await assistantRequestsOf(stack, on.id)).toEqual([]);
  expect(await assistantRequestsOf(stack, off.id)).toEqual([]);
});

test('a failed Analysis leaves the uploaded image as it was', async ({ adminPage, browser, db, stack, corpus }) => {
  const erroring = await assistantUser(adminPage, browser, db, 'analysis-error');
  const refused = await assistantUser(adminPage, browser, db, 'analysis-refused');
  await steerAssistantUser(stack, erroring.id, { status: 400 });
  await steerAssistantUser(stack, refused.id, { stop_reason: 'refusal', reply: 'I will not describe this.' });

  const uploads = [
    ...(await uploadOwnFiles(erroring.page.request, uniquePrefix('analysis-error'), [corpus.file(IMAGE)])),
    ...(await uploadOwnFiles(refused.page.request, uniquePrefix('analysis-refused'), [corpus.file(IMAGE)])),
  ];
  await assistantRequestOf(stack, erroring.id);
  await assistantRequestOf(stack, refused.id);

  // A later Analysis landing means the failed ones have long been handled. The refused User's next reply is a normal one.
  await steerAssistantUser(stack, refused.id, { reply: { title: 'Landed', source: [], subject: [], description: 'Landed.', text: '' } });
  const [landed] = await uploadOwnFiles(refused.page.request, uniquePrefix('analysis-fail-sentinel'), [corpus.file(IMAGE)], {
    titleFor: meaninglessTitle,
  });
  await expect.poll(async () => (await fileRow(db, landed!.id)).originalName, { timeout: 60_000 }).toBe(landed!.title);

  for (const uploaded of uploads) {
    const row = await fileRow(db, uploaded.id);
    expect(row).toMatchObject({ title: uploaded.title, tags: 'web-upload', originalName: null });
    expect(await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded.id))).toEqual([]);
  }
});

test('an image whose Analysis failed is listed under "Not analysed"', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'fail-listed');
  const prefix = uniquePrefix('analysis-fail-listed');
  await steerAssistantUser(stack, user.id, { status: 400 });
  const [failed] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: () => `${prefix} failed.jpg` });
  await assistantRequestOf(stack, user.id);

  await steerAssistantUser(stack, user.id, { reply: { title: `${prefix} landed`, source: [], subject: [], description: 'Landed.', text: '' } });
  const [landed] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: meaninglessTitle });
  await expect.poll(async () => (await fileRow(db, landed!.id)).title, { timeout: 60_000 }).toBe(`${prefix} landed.jpg`);

  await openOwnFiles(user.page, prefix, 2);
  const filter = user.page.getByRole('combobox', { name: 'Filter by Analysis' });
  await untilHydrated(filter);
  await filter.click();
  await user.page.getByRole('option', { name: 'Not analysed' }).click();
  await expect(fileCards(user.page)).toHaveCount(1);
  expect(await cardTitles(user.page)).toEqual([failed!.title]);
});
