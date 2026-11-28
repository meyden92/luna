import { expect, type Page } from '@playwright/test';
import { clickUntil, untilHydrated } from './hydration';

/**
 * Steps of the Automations screen's builder. A User without automations sees a second "New automation" button in the
 * empty state, so a spec waits for the name field of the new automation, never for that button.
 */

/** Opens the Automations screen, creates an automation and gives it `name`. */
export async function newAutomation(page: Page, name: string): Promise<void> {
  await page.goto('/automations');
  const create = page.getByRole('button', { name: 'New', exact: true });
  await untilHydrated(create);
  await create.click();
  // Another automation's pane may already be open; typing waits until the new one has replaced it.
  const field = page.getByRole('textbox', { name: 'Automation name' });
  await expect(field).toHaveValue('New automation');
  await field.fill(name);
}

/** Picks `option` in the builder's select named `select`. */
export async function chooseOption(page: Page, select: string, option: string): Promise<void> {
  const field = page.getByRole('combobox', { name: select });
  const choice = page.getByRole('option', { name: option });
  await clickUntil(field, choice);
  await choice.click();
  await expect(field).toContainText(option);
}

/** Appends the step named `item` in the "Add step" menu. */
export async function addStep(page: Page, item: string): Promise<void> {
  await page.getByRole('button', { name: 'Add step' }).click();
  await page.getByRole('menuitem', { name: item }).click();
}

export async function turnAutomationOn(page: Page): Promise<void> {
  await page.getByRole('switch', { name: 'Turn this automation on or off' }).click();
  await expect(page.getByText('On', { exact: true })).toBeVisible();
}
