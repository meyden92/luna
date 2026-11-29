import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { expect, type Page } from '@playwright/test';
import { and, eq, like } from 'drizzle-orm';
import { token } from '../../../src/db/schema/auth';
import { file, fileAnalysis } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { assistantRequestOf, assistantRequestsOf, steerAssistantUser } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { fileCards } from '../utils/files-screen';
import { clickUntil, untilHydrated } from '../utils/hydration';
import { cardOf, meaninglessTitle, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { previewOf } from '../utils/preview';
import { createToken, sharexPost } from '../utils/uploads';

// Analysis on request: finding the images without one, "Analyse" from the selection bar and the Preview, and what a
// second Analysis keeps. Each test makes its own User. The Analysis queue is shared by the whole instance, so the waits are
// generous. The Spending cap refusal changes instance-wide state and is in analyse-cap.spec.ts.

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

const analysisRows = (db: TestDb, id: string) => db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, id));

async function selectCard(page: Page, title: string) {
  await cardOf(page, title).getByRole('button', { name: 'Select', exact: true }).click();
}

test('"Not analysed" lists the images without an Analysis and Analyse in the selection bar empties it', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  // The switch is off, so the uploads are never analysed on their own.
  const user = await assistantUser(adminPage, browser, db, 'analyse-filter', false);
  const prefix = uniquePrefix('analyse-filter');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Analysed`, source: [], subject: ['harbour'], description: 'A harbour.', text: '' },
  });
  const uploads = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE), corpus.file(IMAGE), corpus.file('notes.txt')], {
    titleFor: (entry) => `${prefix} ${randomBytes(2).toString('hex')} ${entry.name}`,
  });
  const images = uploads.slice(0, 2);

  await openOwnFiles(user.page, prefix, 3);
  const filter = user.page.getByRole('combobox', { name: 'Filter by Analysis' });
  await untilHydrated(filter);
  await filter.click();
  await user.page.getByRole('option', { name: 'Not analysed' }).click();
  await expect(fileCards(user.page)).toHaveCount(2);
  await expect(user.page.getByText(`2 files matching “${prefix}”`)).toBeVisible();

  for (const image of images) await selectCard(user.page, image.title);
  await user.page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Analyse' }).click();
  await expect(user.page.getByText('Analysing 2 images')).toBeVisible();

  // Each file leaves the view as its Analysis lands, and the count follows.
  await expect(fileCards(user.page)).toHaveCount(0, { timeout: 90_000 });
  await expect(user.page.getByText(`0 files matching “${prefix}”`)).toBeVisible();
  for (const image of images) expect(await analysisRows(db, image.id)).toHaveLength(1);
  expect(await analysisRows(db, uploads[2]!.id)).toHaveLength(0);
});

test('Analyse reaches a private image, and a file that is not an image is reported as skipped', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'analyse-private');
  const prefix = uniquePrefix('analyse-private');
  const [privateImage] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { private: true });
  const [notes] = await uploadOwnFiles(user.page.request, prefix, [corpus.file('notes.txt')]);

  // Private at upload: nothing was sent.
  await openOwnFiles(user.page, prefix, 2);
  expect(await analysisRows(db, privateImage!.id)).toHaveLength(0);

  await selectCard(user.page, privateImage!.title);
  await selectCard(user.page, notes!.title);
  await user.page.getByRole('toolbar', { name: 'Selected files' }).getByRole('button', { name: 'Analyse' }).click();
  await expect(user.page.getByText('Analysing 1 image, 1 skipped (not an image)')).toBeVisible();

  const sent = await assistantRequestOf(stack, user.id);
  expect(sent.images).toHaveLength(1);
  await expect.poll(async () => (await analysisRows(db, privateImage!.id)).length, { timeout: 90_000 }).toBe(1);
  expect(await analysisRows(db, notes!.id)).toHaveLength(0);
});

test('analysing again keeps a title the User changed, does not bring back a removed keyword, and swaps the other keywords', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'analyse-again', false);
  const prefix = uniquePrefix('analyse-again');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} First`, source: [], subject: ['alpha', 'beta', 'gamma'], description: 'First look.', text: '' },
  });
  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: meaninglessTitle });

  // The Preview of an image without an Analysis offers "Analyse".
  await user.page.goto(`/dashboard?file=${uploaded!.id}`);
  const unanalysed = previewOf(user.page, uploaded!.title);
  await expect(unanalysed).toBeVisible();
  const analyse = unanalysed.getByRole('region', { name: 'Analysis' }).getByRole('button', { name: 'Analyse', exact: true });
  await clickUntil(analyse, user.page.getByText('Analysing 1 image'));
  await expect.poll(async () => (await fileRow(db, uploaded!.id)).title, { timeout: 90_000 }).toBe(`${prefix} First.jpg`);
  expect((await fileRow(db, uploaded!.id)).tags).toBe('web-upload,alpha,beta,gamma');

  // The User renames the file, removes "beta" and adds a keyword of their own.
  const mine = `${prefix} Mine.jpg`;
  await db.update(file).set({ title: mine, tags: 'web-upload,alpha,gamma,mine' }).where(eq(file.id, uploaded!.id));
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Second`, source: [], subject: ['beta', 'delta'], description: 'Second look.', text: '' },
  });

  await user.page.goto(`/dashboard?file=${uploaded!.id}`);
  const again = previewOf(user.page, mine).getByRole('region', { name: 'Analysis' }).getByRole('button', { name: 'Analyse again' });
  await clickUntil(again, user.page.getByText('Analysing 1 image'));
  await expect.poll(async () => (await analysisRows(db, uploaded!.id))[0]?.description, { timeout: 90_000 }).toBe('Second look.');

  const row = await fileRow(db, uploaded!.id);
  expect(row.title).toBe(mine);
  expect(row.tags).toBe('web-upload,mine,delta');
});

test('after Restore, analysing again leaves the restored name alone', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'analyse-restored');
  const prefix = uniquePrefix('analyse-restored');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} First`, source: [], subject: ['alpha'], description: 'First look.', text: '' },
  });
  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: meaninglessTitle });
  const analysedTitle = `${prefix} First.jpg`;
  await expect.poll(async () => (await fileRow(db, uploaded!.id)).title, { timeout: 90_000 }).toBe(analysedTitle);

  await user.page.goto(`/dashboard?file=${uploaded!.id}`);
  const restore = previewOf(user.page, analysedTitle).getByRole('region', { name: 'Analysis' }).getByRole('button', { name: 'Restore' });
  await untilHydrated(restore);
  await restore.click();
  await expect.poll(async () => (await fileRow(db, uploaded!.id)).title).toBe(uploaded!.title);

  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Second`, source: [], subject: ['beta'], description: 'Second look.', text: '' },
  });
  const again = previewOf(user.page, uploaded!.title)
    .getByRole('region', { name: 'Analysis' })
    .getByRole('button', { name: 'Analyse again' });
  await clickUntil(again, user.page.getByText('Analysing 1 image'));
  await expect.poll(async () => (await analysisRows(db, uploaded!.id))[0]?.description, { timeout: 90_000 }).toBe('Second look.');
  expect((await fileRow(db, uploaded!.id)).title).toBe(uploaded!.title);
});

test('Analyse reaches an image uploaded through a Token that excludes the Assistant', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
  playwright,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'analyse-token');
  const prefix = uniquePrefix('analyse-token');
  await steerAssistantUser(stack, user.id, {
    reply: { title: `${prefix} Analysed`, source: [], subject: ['harbour'], description: 'A harbour.', text: '' },
  });

  const tokenName = `${prefix}-token`;
  const key = await createToken(user.page, tokenName);
  const allow = user.page.getByRole('switch', { name: `Allow Assistant for ${tokenName}` });
  await untilHydrated(allow);
  await allow.click();
  await expect(allow).not.toBeChecked();
  await expect
    .poll(async () => (await db.select({ allow: token.allowAssistant }).from(token).where(eq(token.name, tokenName)))[0]?.allow)
    .toBe(false);
  const image = corpus.file(IMAGE);
  const title = `${prefix} sharex.jpg`;
  const sharex = await sharexPost(
    playwright,
    stack.E2E_BASE_URL,
    { name: title, mimeType: image.mimeType, buffer: readFileSync(image.path) },
    { bearer: key },
  );
  expect(sharex.status).toBe(200);
  const [uploaded] = await db
    .select()
    .from(file)
    .where(and(eq(file.ownerId, user.id), like(file.title, `${prefix}%`)));
  expect(await analysisRows(db, uploaded!.id)).toHaveLength(0);

  await user.page.goto(`/dashboard?file=${uploaded!.id}`);
  const analyse = previewOf(user.page, uploaded!.title)
    .getByRole('region', { name: 'Analysis' })
    .getByRole('button', { name: 'Analyse', exact: true });
  await clickUntil(analyse, user.page.getByText('Analysing 1 image'));
  await expect.poll(async () => (await analysisRows(db, uploaded!.id)).length, { timeout: 90_000 }).toBe(1);
  expect((await assistantRequestsOf(stack, user.id)).length).toBe(1);
});
