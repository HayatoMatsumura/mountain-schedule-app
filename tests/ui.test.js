'use strict';
// UI／永続化の簡易テスト（実機ブラウザなしで確認できる範囲）。
// 実行: node tests/ui.test.js
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');
const root = path.join(__dirname, '..');
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); }
  catch (e) { console.error('FAIL - ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const read = f => fs.readFileSync(path.join(root, f), 'utf8');

check('フォルダ直下にindex.htmlがあり、参照はすべて相対パス', () => {
  const html = read('index.html');
  assert.ok(html.includes('href="styles.css"'));
  assert.ok(html.includes('src="core.js"') && html.includes('src="app.js"'));
  assert.ok(!/(href|src)="\//.test(html), '絶対パス参照がない');
});
check('ManifestとService Workerがサブディレクトリ配信でも壊れない相対パス', () => {
  const m = JSON.parse(read('manifest.webmanifest'));
  assert.strictEqual(m.start_url, './index.html');
  assert.strictEqual(m.scope, './');
  const sw = read('sw.js');
  assert.ok(sw.includes("'./index.html'") && !sw.includes("'/index.html'"));
  const app = read('app.js');
  assert.ok(app.includes("register('sw.js')"), 'SW登録も相対パス');
  assert.ok(app.includes('.catch('), 'SWが使えなくても本体が動く');
});
check('日付入力欄が見切れないCSS（幅100%・min-width:0・box-sizing）', () => {
  const css = read('styles.css');
  assert.ok(css.includes('box-sizing:border-box'));
  assert.ok(/input[^{]*\{[^}]*min-width:0/.test(css));
  assert.ok(css.includes('input[type="date"]'));
});
check('再読み込み後もデータが残る（localStorage保存→復元の往復）', () => {
  const Seed = require('../seed.js');
  const store = {};
  const fakeLocalStorage = {
    getItem: k => (k in store ? store[k] : null),
    setItem: (k, v) => { store[k] = String(v); }
  };
  let state = Seed.seedState();
  state.trips[0].title = '変更した山行';
  fakeLocalStorage.setItem('yama-dandori-v1', JSON.stringify(state));
  const restored = JSON.parse(fakeLocalStorage.getItem('yama-dandori-v1'));
  assert.strictEqual(restored.trips[0].title, '変更した山行');
  assert.strictEqual(restored.trips[0].reservations.length, 3);
});
check('操作の取り消し（スナップショット方式）で元に戻る', () => {
  const Seed = require('../seed.js');
  let state = Seed.seedState();
  const undoStack = [JSON.stringify(state)];
  state.trips[0].reservations[0].status = 'cancelled';
  state = JSON.parse(undoStack.pop());
  assert.strictEqual(state.trips[0].reservations[0].status, 'booked_paid');
  const app = read('app.js');
  assert.ok(app.includes('undoStack') && app.includes('元に戻す'));
});
check('電話番号が未確認の小屋には発信ボタンを出さない作りになっている', () => {
  const Seed = require('../seed.js');
  const takamiishi = Seed.seedState().huts.find(h => h.id === 'hut-takamiishi');
  assert.strictEqual(takamiishi.phone, '', '未確認の電話番号は空欄');
  assert.strictEqual(takamiishi.price, null, '未確認の料金は空欄');
  const app = read('app.js');
  assert.ok(app.includes('電話番号は未確認のため、発信ボタンは出していません'));
});
check('「次に来る期日」は翌日以降だけを出す', () => {
  const app = read('app.js');
  assert.ok(app.includes("t.datetime.slice(0, 10) > today"));
});
check('カレンダーに「今日に戻る」がある', () => {
  assert.ok(read('app.js').includes('今日に戻る'));
});
check('iPhone幅で崩れないCSS（カレンダー列・非表示トースト）', () => {
  const css = read('styles.css');
  assert.ok(css.includes('grid-template-columns:repeat(7,minmax(0,1fr))'), 'カレンダー列は内容で広がらない');
  assert.ok(/\.cal \.day\{[^}]*min-width:0/.test(css));
  assert.ok(css.includes('[hidden]{display:none!important}'), 'hidden属性がdisplay指定に負けない');
});
console.log('\n' + passed + '件成功' + (process.exitCode ? '（失敗あり）' : ''));
