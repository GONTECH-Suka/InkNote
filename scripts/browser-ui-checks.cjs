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
module.exports = { assertTextContrast };
