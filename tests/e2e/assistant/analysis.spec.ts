import { randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { type Browser, expect, type Page } from '@playwright/test';
import { and, eq, inArray } from 'drizzle-orm';
import { auditLog } from '../../../src/db/schema/admin';
import { assistantUsage } from '../../../src/db/schema/assistant';
import { token } from '../../../src/db/schema/auth';
import { file, fileAnalysis } from '../../../src/db/schema/files';
import type { TestDb } from '../fixtures/db';
import { test } from '../fixtures/test';
import { createUserThroughAdmin, signedInDevice, throwawayUser, userIdOf } from '../utils/admin-users';
import { assistantRequestContaining, assistantRequestsContaining, steerAssistant } from '../utils/assistant-fake';
import { cardTitles } from '../utils/files-screen';
import { untilHydrated } from '../utils/hydration';
import { openOwnFiles, uniquePrefix, uploadOwnFiles } from '../utils/own-files';
import { createToken, sharexPost } from '../utils/uploads';

// Analysis on upload against the stack's fake Anthropic service. Each test makes its own Users, since the switch is a
// per-User setting that starts off. The setup project has picked "No cap", so the Assistant exists. The instance-wide
// admin spec expects no spend this month, so each test deletes the usage its Users booked.

const IMAGE = 'landscape-photo.jpg';

let bookedBy: string[] = [];

test.afterEach(async ({ db }) => {
  if (bookedBy.length > 0) await db.delete(assistantUsage).where(inArray(assistantUsage.userId, bookedBy));
  bookedBy = [];
});

/** A new User, signed in on their own page, with the Assistant switch turned on unless `enabled` is false. */
async function assistantUser(
  adminPage: Page,
  browser: Browser,
  db: TestDb,
  label: string,
  enabled = true,
): Promise<{ page: Page; id: string }> {
  const account = throwawayUser(label);
  await adminPage.goto('/admin/users');
  await createUserThroughAdmin(adminPage, account);
  const id = await userIdOf(db, account.email);
  bookedBy.push(id);
  const page = await signedInDevice(browser, account);

  await page.goto('/settings');
  const toggle = page.getByRole('switch', { name: 'Analyse new images' });
  await untilHydrated(toggle);
  await expect(toggle).not.toBeChecked();
  if (enabled) {
    await toggle.click();
    await expect(page.getByText('Assistant settings saved')).toBeVisible();
    await expect(toggle).toBeChecked();
  }
  return { page, id };
}

async function fileRow(db: TestDb, id: string) {
  const [row] = await db.select().from(file).where(eq(file.id, id));
  if (!row) throw new Error(`No file ${id}`);
  return row;
}

test('an allowed image gets a title and keywords, and is found by its description and its text', async ({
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
  await steerAssistant(stack, prefix, {
    reply: {
      title: `${prefix} Red lighthouse`,
      keywords: ['Lighthouse', 'harbor, coast'],
      description: `A ${describedAs} at dusk.`,
      text: `${writtenOn} ONLY`,
    },
    usage: { input_tokens: 1_000_000, output_tokens: 0 },
  });

  const [uploaded] = await uploadOwnFiles(user.page.request, prefix, [corpus.file(IMAGE)]);
  const analysedTitle = `${prefix} Red lighthouse.jpg`;
  await expect.poll(async () => (await fileRow(db, uploaded!.id)).title, { timeout: 15_000 }).toBe(analysedTitle);

  const analysed = await fileRow(db, uploaded!.id);
  expect(analysed.originalName).toBe(uploaded!.title);
  expect(analysed.tags).toBe('web-upload,lighthouse,harbor coast');
  const [analysis] = await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded!.id));
  expect(analysis).toMatchObject({ setTitle: analysedTitle, setTags: ['lighthouse', 'harbor coast'], language: 'en' });

  const sent = await assistantRequestContaining(stack, prefix);
  expect(sent.images).toEqual([{ media_type: 'image/jpeg', bytes: expect.any(Number) }]);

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
  const sentinel = uniquePrefix('withheld-sentinel');
  await uploadOwnFiles(on.page.request, sentinel, [image]);
  await assistantRequestContaining(stack, sentinel);
  expect(await assistantRequestsContaining(stack, prefix)).toEqual([]);
});

test('a failed Analysis leaves the uploaded image as it was', async ({ adminPage, browser, db, stack, corpus }) => {
  const user = await assistantUser(adminPage, browser, db, 'analysis-fail');
  const erroring = uniquePrefix('analysis-error');
  const refused = uniquePrefix('analysis-refused');
  await steerAssistant(stack, erroring, { status: 400 });
  await steerAssistant(stack, refused, { stop_reason: 'refusal', reply: 'I will not describe this.' });

  const uploads = [
    ...(await uploadOwnFiles(user.page.request, erroring, [corpus.file(IMAGE)])),
    ...(await uploadOwnFiles(user.page.request, refused, [corpus.file(IMAGE)])),
  ];
  await assistantRequestContaining(stack, erroring);
  await assistantRequestContaining(stack, refused);

  // A later Analysis landing means the failed ones have long been handled.
  const sentinel = uniquePrefix('analysis-fail-sentinel');
  const [landed] = await uploadOwnFiles(user.page.request, sentinel, [corpus.file(IMAGE)]);
  await expect.poll(async () => (await fileRow(db, landed!.id)).originalName, { timeout: 15_000 }).toBe(landed!.title);

  for (const uploaded of uploads) {
    const row = await fileRow(db, uploaded.id);
    expect(row).toMatchObject({ title: uploaded.title, tags: 'web-upload', originalName: null });
    expect(await db.select().from(fileAnalysis).where(eq(fileAnalysis.fileId, uploaded.id))).toEqual([]);
  }
});
