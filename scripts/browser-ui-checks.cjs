const assert = require('node:assert/strict');

// Measure the rendered foreground against all ancestor backgrounds, including alpha.
async function assertTextContrast(page, selector) {
  const failures = await page.locator(selector).evaluateAll(nodes => {
    const rgb = text => (text.match(/[\d.]+/g) || []).map(Number);
    const blend = (a, b) => a.slice(0, 3).map((value, i) => value * (a[3] ?? 1) + b[i] * (1 - (a[3] ?? 1)));
    const luminance = values => values.map(value => { value /= 255; return value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4; }).reduce((sum, value, i) => sum + value * [.2126, .7152, .0722][i], 0);
    return nodes.filter(node => node.checkVisibility() && !node.closest(':disabled')).flatMap(node => {
      const chain = []; for (let parent = node; parent; parent = parent.parentElement) chain.unshift(parent);
      const background = chain.reduce((color, parent) => blend(rgb(getComputedStyle(parent).backgroundColor), color), [255, 255, 255]);
      const foreground = blend(rgb(getComputedStyle(node).color), background), a = luminance(foreground), b = luminance(background);
      const ratio = (Math.max(a, b) + .05) / (Math.min(a, b) + .05);
      return ratio >= 4.5 ? [] : [{ text: node.textContent.trim(), ratio }];
    });
  });
  assert.deepEqual(failures, [], 'supporting text must remain readable with at least 4.5:1 contrast');
}
async function assertThemedSelect(page, label, screenshotPath) {
  const select=page.getByLabel(label,{exact:true}),before=await select.inputValue();
  await select.click();
  await page.waitForFunction(label=>Array.from(document.querySelectorAll('select')).find(node=>node.getAttribute('aria-label')===label)?.matches(':open'),label);
  const menu=await select.evaluate(node=>{
    const picker=getComputedStyle(node,'::picker(select)'),option=Array.from(node.options).find(option=>!option.disabled),bounds=option.getBoundingClientRect();
    return {background:picker.backgroundColor,radius:parseFloat(picker.borderRadius),visible:bounds.width>0&&bounds.height>0,
      inside:bounds.left>=0&&bounds.right<=innerWidth&&bounds.top>=0&&bounds.bottom<=innerHeight};
  });
  assert.equal(menu.background,'rgb(255, 254, 250)','expanded options use the warm paper theme, rather than an OS picker');
  assert.ok(menu.radius>=6&&menu.visible&&menu.inside,'the rounded menu renders visible options within the window');
  if(screenshotPath){await page.waitForTimeout(160);await page.screenshot({path:screenshotPath});}
  await page.keyboard.press('Escape');assert.equal(await select.inputValue(),before,'Escape cancels without changing the selection');
  assert.equal(await select.evaluate(node=>node===document.activeElement),true,'dismissal returns focus to the select');
}
async function assertMembershipLayout(page, prefix) {
  const dialog=page.getByRole('alertdialog');
  for(const width of [940,1280]){
    await page.setViewportSize({width,height:640});
    const layout=await dialog.evaluate(node=>{
      const caption=node.querySelector('.collection-selection-caption').getBoundingClientRect();
      const rows=Array.from(node.querySelectorAll('.collection-membership-row')).map(row=>{
        const text=row.querySelector('span'),name=text.getBoundingClientRect(),input=row.querySelector('input').getBoundingClientRect();
        const range=document.createRange();range.selectNodeContents(text);const first=range.getClientRects()[0];
        return {left:name.left,aligned:Math.abs(input.top+input.height/2-first.top-first.height/2)<3,fits:row.scrollWidth<=row.clientWidth};
      });
      const bounds=node.getBoundingClientRect();return {caption:caption.left,rows,fits:node.scrollWidth<=node.clientWidth,onScreen:bounds.top>=0&&bounds.bottom<=innerHeight};
    });
    assert.ok(layout.fits&&layout.onScreen,'membership dialog fits a short window');
    assert.ok(layout.rows.every(row=>row.aligned&&row.fits&&Math.abs(row.left-layout.caption)<2),'caption and group names share a text column, and checkboxes align with the first line');
    await page.screenshot({path:`.cache/${prefix}-${width}.png`});
  }
}
async function assertBoundedCollectionList(page,selector,prefix){
  for(const [width,height]of [[940,640],[1280,560]]){
    await page.setViewportSize({width,height});
    const layout=await page.locator(selector).evaluate(list=>{
      const dialog=list.closest('dialog'),box=dialog.getBoundingClientRect(),actions=dialog.querySelector(':scope>.actions,:scope>footer').getBoundingClientRect();
      return {scrolls:list.scrollHeight>list.clientHeight+1,listHeight:list.clientHeight,fits:box.top>=0&&box.bottom<=innerHeight,actionsFit:actions.bottom<=box.bottom&&actions.top>=box.top};
    });
    assert.ok(layout.scrolls&&layout.listHeight<=320&&layout.fits&&layout.actionsFit,'long collection lists scroll internally and keep actions visible');
    await page.screenshot({path:`.cache/${prefix}-${width}.png`});
  }
}
module.exports = { assertTextContrast,assertThemedSelect,assertMembershipLayout,assertBoundedCollectionList };
