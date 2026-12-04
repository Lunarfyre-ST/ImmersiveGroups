const assert=require('node:assert/strict');
module.exports=async(context,url)=>{
 const page=await context.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(url);await page.waitForFunction(()=>window.ImmersiveGroups?.getStatus().status==='ready');
 const shell=page.locator('.ig-settings-shell'),notice=page.locator('[data-ig-mode-notice]'),indicator=page.locator('.ig-hidden-customized');
 // Existing users stay in Advanced and see the one-time notice.
 assert.equal(await shell.getAttribute('data-ui-mode'),'advanced');
 assert.equal(await notice.isVisible(),true);
 await notice.locator('[data-ig-mode-notice-dismiss]').click();assert.equal(await notice.isVisible(),false);
 assert.equal(await page.evaluate(()=>ctx.extensionSettings.ImmersiveGroups.uiModeNoticeDismissed),true);
 // Customize one Advanced-only setting, then switch to Simple.
 await page.locator('#ig-tab-sprites').click();
 await page.locator('#prome-sprite-shadow').evaluate(n=>n.closest('details')&&(n.closest('details').open=true));
 await page.locator('#prome-sprite-shadow-offsetx-counter').fill('7');await page.locator('#prome-sprite-shadow-offsetx-counter').blur();
 assert.equal(await page.locator('#prome-sprite-shadow-offsetx').isVisible(),true);
 await page.locator('[data-ig-mode=simple]').click();
 assert.equal(await shell.getAttribute('data-ui-mode'),'simple');
 assert.equal(await page.evaluate(()=>ctx.extensionSettings.ImmersiveGroups.uiMode),'simple');
 assert.equal(await page.locator('#prome-sprite-shadow-offsetx').isVisible(),false);
 assert.equal(await page.locator('#prome-enable-vn').isVisible(),true);
 assert.equal(await page.locator('#prome-sprite-shadow').isVisible(),true);
 await indicator.waitFor({state:'visible'});assert.match(await indicator.textContent(),/\d+ customized settings? hidden · Switch to Advanced/);
 // Hidden values stay saved; the indicator returns to Advanced.
 await indicator.click();
 assert.equal(await shell.getAttribute('data-ui-mode'),'advanced');assert.equal(await indicator.isVisible(),false);
 assert.equal(await page.locator('#prome-sprite-shadow-offsetx-counter').inputValue(),'7');
 // Dependent controls dim while their master toggle is off.
 await page.locator('#prome-sprite-shadow').uncheck();
 assert.equal(await page.locator('[data-ig-depends="#prome-sprite-shadow"]').first().evaluate(n=>n.classList.contains('ig-dependent-off')),true);
 await page.locator('#prome-sprite-shadow').check();
 await page.close();
 // Fresh installs start in Simple with no notice.
 const fresh=await context.newPage();fresh.on('pageerror',e=>errors.push(e.message));await fresh.goto(`${url}/?fresh`);await fresh.waitForFunction(()=>window.ImmersiveGroups?.getStatus().status==='ready');
 assert.equal(await fresh.locator('.ig-settings-shell').getAttribute('data-ui-mode'),'simple');
 assert.equal(await fresh.locator('[data-ig-mode-notice]').isVisible(),false);
 await fresh.close();assert.deepEqual(errors,[]);
 console.log('PASS: Simple/Advanced mode, notice, hidden-customization indicator and dependent dimming.');
};
