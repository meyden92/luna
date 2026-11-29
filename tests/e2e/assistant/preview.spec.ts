import { randomBytes } from 'node:crypto';
import { expect } from '@playwright/test';
import { eq } from 'drizzle-orm';
import { file } from '../../../src/db/schema/files';
import { test } from '../fixtures/test';
import { clientIpHeader } from '../fixtures/users';
import { steerAssistantUser } from '../utils/assistant-fake';
import { assistantUser, deleteAssistantSpend } from '../utils/assistant-user';
import { cardTitles } from '../utils/files-screen';
import { meaninglessTitle, openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { previewOf } from '../utils/preview';

// What an Analysis shows once it has landed: live on the cards and in the Preview, the Restore of the Original name, and
// what the shared pages leave out. The fake answers after a delay, so the Files screen is open before the Analysis lands.
// The Analysis queue is shared by the whole instance, so an Analysis may wait behind other specs' delayed replies: the
// waits are generous and the tests get time for them.

test.setTimeout(120_000);

const IMAGE = 'landscape-photo.jpg';
// Kept short, since a delayed Analysis holds one of the two Analysis slots the whole instance shares.
const ANALYSIS_DELAY_MS = 3_000;

test.afterEach(async ({ db }) => {
  await deleteAssistantSpend(db);
});

function analysisFor(prefix: string) {
  const tag = randomBytes(3).toString('hex');
  return {
    title: `${prefix} Red lighthouse`,
    analysedTitle: `${prefix} Red lighthouse.jpg`,
    description: `A harbour${tag} at dusk.`,
    text: `EXIT${tag} ONLY`,
  };
}

test('an Analysis lands on the card without a reload', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'preview-card');
  const prefix = uniquePrefix('preview-card');
  const found = analysisFor(prefix);
  const image = corpus.file(IMAGE);
  const title = meaninglessTitle(image);
  // The meaningless name is what the search finds before the Analysis; as a keyword it keeps the card in the search after.
  const searchFor = title.replace('.jpg', '');
  await steerAssistantUser(stack, user.id, {
    reply: { title: found.title, source: [], subject: ['lighthouse', searchFor], description: found.description, text: found.text },
    delay_ms: ANALYSIS_DELAY_MS,
  });

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [image], { titleFor: () => title });
  await openOwnFiles(user.page, searchFor, 1);
  expect(await cardTitles(user.page)).toEqual([uploaded!.title]);

  await expect.poll(() => cardTitles(user.page), { timeout: 60_000 }).toEqual([found.analysedTitle]);
});

test('the Preview shows the Analysis live, copies the found text, and Restore brings the uploaded name back', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'preview-restore');
  const prefix = uniquePrefix('preview-restore');
  const found = analysisFor(prefix);
  await steerAssistantUser(stack, user.id, {
    reply: { title: found.title, source: [], subject: ['lighthouse'], description: found.description, text: found.text },
    delay_ms: ANALYSIS_DELAY_MS,
  });
  await user.page.context().grantPermissions(['clipboard-read', 'clipboard-write']);

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: meaninglessTitle });
  await user.page.goto(`/dashboard?file=${uploaded!.id}`);
  const unanalysed = previewOf(user.page, uploaded!.title);
  await expect(unanalysed).toBeVisible();
  // No Analysis yet: the section offers only "Analyse".
  const offer = unanalysed.getByRole('region', { name: 'Analysis' });
  await expect(offer.getByRole('button', { name: 'Analyse', exact: true })).toBeVisible();
  await expect(offer.getByRole('button', { name: 'Restore' })).toHaveCount(0);

  const preview = previewOf(user.page, found.analysedTitle);
  await expect(preview).toBeVisible({ timeout: 60_000 });
  const analysis = preview.getByRole('region', { name: 'Analysis' });
  await expect(analysis.getByText(found.description)).toBeVisible();
  await expect(analysis.getByText(found.text)).toBeVisible();
  await expect(analysis.getByText(uploaded!.title)).toBeVisible();

  await analysis.getByRole('button', { name: 'Copy text' }).click();
  expect(await user.page.evaluate(() => navigator.clipboard.readText())).toBe(found.text);

  await analysis.getByRole('button', { name: 'Restore' }).click();
  await expect(previewOf(user.page, uploaded!.title)).toBeVisible();
  await expect(analysis.getByRole('button', { name: 'Restore' })).toHaveCount(0);
  await expect
    .poll(async () => (await db.select().from(file).where(eq(file.id, uploaded!.id)))[0])
    .toMatchObject({
      title: uploaded!.title,
      originalName: null,
    });

  await user.page.reload();
  const reloaded = previewOf(user.page, uploaded!.title);
  await expect(reloaded).toBeVisible();
  await expect(reloaded.getByRole('region', { name: 'Analysis' }).getByText(found.description)).toBeVisible();
  await expect(reloaded.getByRole('region', { name: 'Analysis' }).getByRole('button', { name: 'Restore' })).toHaveCount(0);
});

test('the shared page, embed and oEmbed of an analysed image carry its title and nothing else the Assistant found', async ({
  adminPage,
  browser,
  db,
  stack,
  corpus,
}) => {
  const user = await assistantUser(adminPage, browser, db, 'preview-shared');
  const prefix = uniquePrefix('preview-shared');
  const found = analysisFor(prefix);
  await steerAssistantUser(stack, user.id, {
    reply: { title: found.title, source: [], subject: ['lighthouse'], description: found.description, text: found.text },
  });

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)], { titleFor: meaninglessTitle });
  await expect
    .poll(async () => (await db.select().from(file).where(eq(file.id, uploaded!.id)))[0]?.title, { timeout: 60_000 })
    .toBe(found.analysedTitle);

  const visitor = await browser.newContext({ extraHTTPHeaders: clientIpHeader() });
  try {
    const viewUrl = `${stack.E2E_BASE_URL}/view/${uploaded!.id}`;
    const oembed = await visitor.request.get(`${stack.E2E_BASE_URL}/api/oembed`, { params: { url: viewUrl, format: 'json' } });
    expect(oembed.status()).toBe(200);

    const page = await visitor.newPage();
    const htmlOf = async (path: string) => {
      await page.goto(`${stack.E2E_BASE_URL}${path}`, { waitUntil: 'networkidle' });
      return page.content();
    };
    const served = [
      { name: 'oEmbed', body: await oembed.text() },
      { name: 'view page', body: await htmlOf(`/view/${uploaded!.id}`) },
      { name: 'embed', body: await htmlOf(`/embed/${uploaded!.id}`) },
    ];
    for (const { name, body } of served) {
      expect(body, `${name} has the title`).toContain(found.analysedTitle);
      expect(body, `${name} leaves out the description`).not.toContain(found.description);
      expect(body, `${name} leaves out the found text`).not.toContain(found.text);
    }
  } finally {
    await visitor.close();
  }
});
