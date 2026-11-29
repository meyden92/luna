import { type Browser, expect, type Page } from '@playwright/test';
import { inArray } from 'drizzle-orm';
import { assistantUsage } from '../../../src/db/schema/assistant';
import type { TestDb } from '../fixtures/db';
import { createUserThroughAdmin, signedInDevice, throwawayUser, userIdOf } from './admin-users';
import { untilHydrated } from './hydration';

// The Users a spec file's tests made, whose Assistant spend `deleteAssistantSpend` deletes. The instance-wide admin spec
// expects no spend this month, so every spec that makes the Assistant spend calls it in `test.afterEach`.
let bookedBy: string[] = [];

/** Deletes the usage the Users of `assistantUser` booked since the last call. */
export async function deleteAssistantSpend(db: TestDb): Promise<void> {
  if (bookedBy.length > 0) await db.delete(assistantUsage).where(inArray(assistantUsage.userId, bookedBy));
  bookedBy = [];
}

/** A new User, signed in on their own page, with the Assistant switch turned on unless `enabled` is false. */
export async function assistantUser(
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
