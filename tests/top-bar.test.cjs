const { test } = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const { loadModule } = require('./helpers/load-module.cjs');

const dist = path.join(__dirname, '../liquid-glass@thinkingcoding1231.gmail.com/dist');
const { centeredBarWidth } = loadModule(path.join(dist, 'topBarManager.js'), {
  Main: {}, St: {}, AdaptiveTextColor: class { },
});

// GNOME Shell's Panel.vfunc_allocate (ui/panel.js), left to right.
function allocate(width, left, center, right, centerOffset) {
  const sideWidth = Math.max(0, (width - center + centerOffset) / 2);
  const leftBox = [0, Math.min(Math.floor(sideWidth), left)];
  const centerBox = [Math.ceil(sideWidth), Math.ceil(sideWidth) + center];
  const rightBox = [Math.max(width - Math.min(Math.floor(sideWidth), right), 0), width];
  return { leftBox, centerBox, rightBox };
}

test('the shrunk bar gives every box its natural width without overlap, with or without a dock at a side', () => {
  // [left, center, right] natural widths, and the offset of a dock fixed to the left (+) or right (-) side.
  for (const [left, center, right] of [[250, 0, 260], [180, 120, 300], [301.5, 90, 40.25]]) {
    for (const centerOffset of [0, 64, -64]) {
      const width = centeredBarWidth(left, center, right, centerOffset);
      const { leftBox, centerBox, rightBox } = allocate(width, left, center, right, centerOffset);
      const label = `${left}/${center}/${right}, offset ${centerOffset}`;
      assert.ok(leftBox[1] - leftBox[0] >= Math.floor(left), `left box clipped: ${label}`);
      assert.ok(rightBox[1] - rightBox[0] >= Math.floor(right), `right box clipped: ${label}`);
      assert.ok(leftBox[1] <= centerBox[0] && centerBox[1] <= rightBox[0], `boxes overlap: ${label}`);
    }
  }
});

const { withoutPart, withPart } = loadModule(path.join(dist, 'topBarManager.js'), {
  Main: {}, St: {}, AdaptiveTextColor: class { },
});

// Blur my Shell 80's update_panel_border_radius() (components/panel/panel_style.js), run on notify::style.
function blurMyShellPanel(radius) {
  const panel = { style: null, writes: 0 };
  const update = () => {
    const others = (panel.style ?? '').replace(panel.radius ?? '', '').replace(/[\s;]+$/, '');
    panel.radius = radius;
    const target = [others, radius].filter(Boolean).join('; ') || null;
    if (panel.style !== target) panel.set_style(target);
  };
  panel.set_style = style => {
    if (style === panel.style) return;
    if (++panel.writes > 50) throw new Error('the panel style is written without end');
    panel.style = style;
    update();
  };
  update();
  return panel;
}

test('our part of an inline style comes and goes without touching what other code wrote', () => {
  const part = 'height: 38px; background-color: transparent !important;';
  assert.equal(withPart('', part), part);
  assert.equal(withPart('border-radius: 4px;', part), `border-radius: 4px; ${part}`);
  assert.equal(withPart('color: red', part), `color: red; ${part}`);
  for (const style of [`border-radius: 4px; ${part}`, ` ${part.slice(0, -1)}; border-radius: 4px;`, `border-radius: 4px; ${part.slice(0, -1)}`])
    assert.equal(withoutPart(style, part), 'border-radius: 4px;', style);
  assert.equal(withoutPart(part, part), '');
  assert.equal(withoutPart('color: red;', undefined), 'color: red;');
});

test('the bar and Blur my Shell settle on one panel style when each rewrites it', () => {
  const panel = blurMyShellPanel('border-radius: 0px 0px 0px 0px;');
  let own;
  const apply = part => {
    const base = withoutPart(panel.style, own);
    panel.set_style(base || null);
    own = part;
    panel.set_style(withPart(base, part));
  };
  for (const height of [38, 40, 38]) {
    panel.writes = 0;
    apply(`height: ${height}px; background-color: transparent !important;`);
    assert.match(panel.style, new RegExp(`height: ${height}px`));
    assert.equal(panel.style.split('border-radius').length, 2, panel.style);
  }
  panel.set_style(withoutPart(panel.style, own) || null);
  assert.equal(panel.style, 'border-radius: 0px 0px 0px 0px;');
});
