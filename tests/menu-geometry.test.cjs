const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const dist = path.join(__dirname, '../liquid-glass@thinkingcoding1231.gmail.com/dist');

const { loadModule } = require('./helpers/load-module.cjs');

function fixture() {
  const monitor = { x: 1920, y: 0, width: 1920, height: 1200 };
  const geometry = [];
  const bindings = {
    St: { Side: { LEFT: 0, RIGHT: 1, TOP: 2, BOTTOM: 3 } },
    Main: { layoutManager: { primaryMonitor: monitor }, panel: { height: 28 } },
    ...loadModule(path.join(dist, 'actors.js')),
  };
  const code = fs.readFileSync(path.join(dist, 'uiManager.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
  const Manager = new Function(...Object.keys(bindings), `${code}; return UIManager;`)(...Object.values(bindings));
  const manager = Object.create(Manager.prototype);
  const body = {
    width: 360, height: 420, needsAllocation: false, scale: 1,
    // Restyling invalidates layout: Clutter then returns preferred size,
    // including margins, even though the on-screen allocation has not changed.
    get_size() { return [this.width + (this.needsAllocation ? 24 : 0), this.height + (this.needsAllocation ? 16 : 0)]; },
    get_allocation_box() { return { get_width: () => this.width, get_height: () => this.height }; },
    get_scale() { return [this.scale, this.scale]; },
    get_theme_node: () => ({ get_margin: side => [12, 12, 8, 8][side] }),
    get_transformed_position: () => [2040, 64],
  };
  const outer = {
    mapped: true, opacity: 255, needsAllocation: false, scale: 1,
    get_size() { return [body.width + (this.needsAllocation ? 48 : 24), body.height + 32]; },
    get_scale() { return [this.scale, this.scale]; },
  };
  const glass = {
    visible: true, show() { this.visible = true; }, hide() { this.visible = false; },
    remove_transition() {}, set_position() {}, set_size() {}, set_clip() {},
    setShadowMaxRadius() {}, setResolution() {}, setCornerRadius() {},
    setAnimationScale() {}, setGlassGeometry(...rect) { geometry.push(rect); }, syncSources() {},
  };
  Object.assign(manager, {
    animActor: body, targetActor: outer, glass,
    // A menu floating below the bar, not grown out of it.
    _barGrowth: { holdAtRest: () => false },
    _enableAnimation: true, _glassExpand: 0, _cornerRadius: 30,
    _menuXoffset: 0, _menuYoffset: 0,
    _getMenuMonitorGeometry: () => monitor,
  });
  return { manager, body, outer, geometry, monitor };
}

test('hover restyling does not expand the right edge while allocation is pending', () => {
  const { manager, body, outer, geometry } = fixture();
  manager._syncGeometry();
  const expected = [...geometry.at(-1)];
  for (let round = 0; round < 20; round++) {
    for (const [innerPending, outerPending] of [[true, false], [true, true], [false, true], [false, false]]) {
      body.needsAllocation = innerPending;
      outer.needsAllocation = outerPending;
      manager._syncGeometry();
      assert.deepEqual(geometry.at(-1), expected, `inner pending=${innerPending}, outer pending=${outerPending}`);
    }
  }
  assert.equal(geometry.length, 1, 'unchanged allocation does not repeatedly update the shader');
});

test('a real submenu expansion still changes the glass dimensions', () => {
  const { manager, body, geometry } = fixture();
  manager._syncGeometry();
  const before = geometry.at(-1);
  body.width += 60;
  body.height += 100;
  manager._syncGeometry();
  const after = geometry.at(-1);
  assert.equal(after[2], before[2] + 60);
  assert.equal(after[3], before[3] + 100);
});

test('menu opening animation and configured scale still scale the allocated body', () => {
  const { manager, body, outer, geometry } = fixture();
  outer.scale = 0.8;
  for (const scale of [0.2, 0.6, 1]) {
    body.scale = scale;
    body.needsAllocation = outer.needsAllocation = true;
    manager._syncGeometry();
    const [x, y, width, height] = geometry.at(-1);
    assert.equal(x, 100);
    assert.equal(y, 44);
    assert.ok(Math.abs(width - (body.width * scale * 0.8 + 40)) < 1e-9);
    assert.ok(Math.abs(height - (body.height * scale * 0.8 + 40)) < 1e-9);
  }
});

function capsuleFixture() {
  class Widget {}
  const St = { Widget, Side: { LEFT: 0, RIGHT: 1, TOP: 2, BOTTOM: 3 } };
  const actors = loadModule(path.join(dist, 'actors.js'), { St, Main: {} });
  const actor = (Kind, rect, borders = [0, 0, 0, 0]) => Object.assign(new Kind(), {
    mapped: true, width: rect[2], height: rect[3],
    get_transformed_position: () => rect.slice(0, 2),
    get_transformed_size: () => rect.slice(2),
    get_theme_node: () => ({ get_border_width: side => borders[side] }),
  });
  return { St, actors, actor };
}

test('a button capsule leaves out the theme border of a widget', () => {
  const { St, actors, actor } = capsuleFixture();
  assert.deepEqual(actors.buttonCapsuleRect(actor(St.Widget, [100, 0, 80, 32], [4, 4, 2, 2])), [104, 2, 72, 28]);
});

test('a menu anchored to a plain Clutter actor takes its rect without asking for a theme node', () => {
  const { actors } = capsuleFixture();
  const plain = { width: 40, height: 20, get_transformed_position: () => [10, 20], get_transformed_size: () => [40, 20] };
  assert.deepEqual(actors.buttonCapsuleRect(plain), [10, 20, 40, 20]);
});

test('a menu opened at the pointer from a 1x1 actor grows out of a drop there', () => {
  const { St, actors } = capsuleFixture();
  const bindings = {
    St: { ...St, ThemeContext: { get_for_stage: () => ({ scale_factor: 1 }) } },
    global: { stage: {} }, Main: {}, ...actors, isActorValid: () => true,
  };
  const code = fs.readFileSync(path.join(dist, 'uiManager.js'), 'utf8')
    .replace(/^import[\s\S]*?;\n/gm, '').replace(/^export /gm, '');
  const Manager = new Function(...Object.keys(bindings), `${code}; return UIManager;`)(...Object.values(bindings));
  const manager = Object.create(Manager.prototype);
  // Clipboard Indicator's actor at the pointer: a Clutter.Actor, which has no get_theme_node().
  const cursor = { mapped: true, width: 1, height: 1, get_transformed_position: () => [500, 300], get_transformed_size: () => [1, 1] };
  Object.assign(manager, { _openedFrom: null, menu: { sourceActor: cursor } });
  const [x, y, w, h] = manager._buttonRect();
  assert.equal(w, h);
  assert.ok(w > 1);
  assert.deepEqual([x + w / 2, y + h / 2], [500, 300]);
});
