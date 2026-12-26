'use strict';
// 最小限のDOM代役で app.js を実際に読み込み、描画が落ちないか確認する。
// 実行: node tests/render.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

function makeEl(id) {
  return {
    id: id || '', innerHTML: '', textContent: '', hidden: false, value: '',
    dataset: {}, style: {}, files: [],
    addEventListener(ev, fn) { (this._handlers = this._handlers || {})[ev] = fn; },
    setAttribute() {}, removeAttribute() {},
    querySelectorAll() { return []; },
    querySelector() { return null; },
    click() { if (this._handlers && this._handlers.click) this._handlers.click(); }
  };
}
const elements = {};
const tabs = ['home', 'trips', 'huts', 'calendar', 'settings'].map(t => {
  const el = makeEl(); el.dataset.tab = t; return el;
});
const store = {};
global.window = global;
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); }
};
global.document = {
  getElementById: id => (elements[id] = elements[id] || makeEl(id)),
  querySelectorAll: sel => (sel === '.tab' ? tabs : []),
  createElement: () => makeEl(),
  body: makeEl('body')
};
Object.defineProperty(global, 'navigator', { value: {}, configurable: true });
global.confirm = () => true;
global.addEventListener = () => {};
global.scrollTo = () => {};

require('../core.js');
require('../seed.js');
eval(fs.readFileSync(path.join(root, 'app.js'), 'utf8'));

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); }
  catch (e) { console.error('FAIL - ' + name + '\n  ' + e.stack); process.exitCode = 1; }
}
check('ホームが描画され、今日／次に来る期日の欄がある', () => {
  const html = elements.app.innerHTML;
  assert.ok(html.includes('今日のやること'));
  assert.ok(html.includes('次に来る期日'));
  assert.ok(html.includes('北八ヶ岳・高見石小屋泊'));
});
check('データがlocalStorageに保存されている（再読み込みで残る）', () => {
  const saved = JSON.parse(store['yama-dandori-v1']);
  assert.strictEqual(saved.trips[0].departDate, '2027-01-16');
  assert.strictEqual(saved.huts.length, 9);
});
check('タブを切り替えても描画が落ちない', () => {
  tabs.forEach(t => { t.click(); assert.ok(elements.app.innerHTML.length > 50, t.dataset.tab); });
});
console.log('\n' + passed + '件成功' + (process.exitCode ? '（失敗あり）' : ''));
