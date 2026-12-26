'use strict';
// 最小限のDOM代役で app.js を実際に読み込み、全画面の描画と保存を確認する。
// 実行: node tests/render.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');

function makeEl(id) {
  return {
    id: id || '', innerHTML: '', textContent: '', hidden: false, value: '',
    dataset: {}, style: {}, files: [], _attrs: {}, _handlers: {},
    addEventListener(ev, fn) { this._handlers[ev] = fn; },
    setAttribute(k, v) { this._attrs[k] = v; },
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : null; },
    querySelectorAll() { return []; },
    querySelector() { return null; },
    closest() { return this; }
  };
}
const elements = {};
const store = {};
global.window = global;
global.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
global.document = {
  getElementById: id => (elements[id] = elements[id] || makeEl(id)),
  querySelectorAll: () => [],
  createElement: () => makeEl(),
  body: makeEl('body')
};
Object.defineProperty(global, 'navigator', { value: {}, configurable: true });
global.confirm = () => true;
global.alert = () => {};
global.addEventListener = () => {};
global.scrollTo = () => {};

require('../core.js');
require('../seed.js');
eval(fs.readFileSync(path.join(root, 'app.js'), 'utf8'));

const app = elements.app;
function click(attrs) {
  const el = makeEl();
  Object.entries(attrs).forEach(([k, v]) => el.setAttribute(k, v));
  app._handlers.click({ target: el, preventDefault() {} });
  return app.innerHTML;
}

let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); }
  catch (e) { console.error('FAIL - ' + name + '\n  ' + e.stack); process.exitCode = 1; }
}

check('ホームが描画され、今日／次に来る期日の欄と例の山行がある', () => {
  const html = app.innerHTML;
  assert.ok(html.includes('今日のやること'));
  assert.ok(html.includes('次に来る期日'));
  assert.ok(html.includes('北八ヶ岳・高見石小屋泊'));
});
check('データがlocalStorageに保存されている（再読み込みで残る）', () => {
  const saved = JSON.parse(store['yama-dandori-v2']);
  assert.strictEqual(saved.trips[0].departDate, '2027-01-16');
  assert.strictEqual(saved.huts.length, 9);
  assert.strictEqual(saved.trips[0].reservations.length, 3);
});
check('山行詳細が描画され、決める日とキャンセル料の欄がある', () => {
  const html = click({ 'data-action': 'open-trip', 'data-id': 'trip-example' });
  assert.ok(html.includes('行くか、やめるかを決める日') || html.includes('決める日'));
  assert.ok(html.includes('いまやめるといくらかかるか') || html.includes('やめる'));
  assert.ok(!html.includes('計画から外れた予約<span'), '未予約の外れた予約で警告セクションを出さない');
});
check('山小屋一覧・詳細が描画され、電話ボタンは番号確認済みのみ', () => {
  let html = click({ 'data-action': 'nav', 'data-view': 'huts' });
  assert.ok(html.includes('高見石小屋') && html.includes('燕山荘'));
  html = click({ 'data-action': 'open-hut', 'data-id': 'hut-takamiishi' });
  assert.ok(!html.includes('tel:'), '電話番号未確認の小屋に発信ボタンを出さない');
  html = click({ 'data-action': 'open-hut', 'data-id': 'hut-yarigatake' });
  assert.ok(html.includes('tel:'), '電話番号確認済みの小屋には発信ボタンを出す');
});
check('カレンダーが描画され、今日に戻る操作がある', () => {
  const html = click({ 'data-action': 'nav', 'data-view': 'calendar' });
  assert.ok(html.includes('今日に戻る'));
});
check('その他画面に書き出し・読み込み・初期化がある', () => {
  const html = click({ 'data-action': 'nav', 'data-view': 'more' });
  assert.ok(html.includes('カレンダーファイルを書き出す'));
  assert.ok(html.includes('バックアップを書き出す'));
  assert.ok(html.includes('初期データに戻す'));
});
check('ホームに戻れる', () => {
  const html = click({ 'data-action': 'nav', 'data-view': 'home' });
  assert.ok(html.includes('今日のやること'));
});

console.log('\n' + passed + '件成功' + (process.exitCode ? '（失敗あり）' : ''));
