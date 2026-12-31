'use strict';

module.exports = async function handleSimDialogs(page) {
  // Opening Day can legitimately pause for a notice or IL call-up.
  // Use the normal actions and fail on unexpected dialogs.
  // Read the source title because display CSS uppercases the visible text.
  for (let n = 0; await page.locator('.modal').isVisible(); n++) {
    const title = await page.locator('.modal-title').textContent();
    console.log('Opening Day dialog:', title);
    if (n >= 20) throw new Error('Opening Day dialogs did not clear');
    const action = /^Roster decision .* to the IL$/.test(title) ? 'Let the AI Decide' : 'Continue';
    const button = page.locator('.modal-actions').getByRole('button', { name: action, exact: true });
    if (!await button.isVisible() || title === 'Simulation Error') throw new Error('Unexpected dialog: ' + title);
    await button.click();
    // showSimHalts schedules the next dialog on the following timer tick.
    await page.evaluate(() => new Promise(resolve => setTimeout(resolve, 0)));
  }
};
