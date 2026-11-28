import { expect, test as setup } from '@playwright/test';
import { clientIpHeader, storageStatePath } from '../fixtures/users';
import { untilHydrated } from '../utils/hydration';

setup('admin turns the Assistant on by choosing "No cap"', async ({ browser }) => {
  const admin = await browser.newContext({ storageState: storageStatePath('admin'), extraHTTPHeaders: clientIpHeader() });
  const page = await admin.newPage();

  await page.goto('/admin/settings/assistant');
  const noCap = page.getByRole('button', { name: 'No cap' });
  await untilHydrated(noCap);
  await noCap.click();
  await page.getByRole('button', { name: 'Save settings' }).click();
  await expect(page.getByText('Assistant settings saved')).toBeVisible();
  await admin.close();
});
