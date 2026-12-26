/* フロント側の簡易テスト（Nodeで実行: node tests/ui.test.js）
   DOMなしで検証できる範囲: seedの形、相対パス、構文、保存キー等。
   core.js がある場合は、例の山行の期日計算もあわせて確認する（無ければスキップ）。 */
'use strict';
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const root = path.join(__dirname, '..');
let passed = 0, failed = 0, skipped = 0;
function check(name, cond) {
  if (cond) { passed++; console.log('  ok - ' + name); }
  else { failed++; console.log('  NG - ' + name); }
}
function read(rel) { return fs.readFileSync(path.join(root, rel), 'utf8'); }
function exists(rel) { return fs.existsSync(path.join(root, rel)); }

console.log('ファイル構成');
['index.html', 'styles.css', 'app.js', 'seed.js', 'manifest.webmanifest', 'sw.js', 'icon.svg']
  .forEach(f => check(f + ' がある', exists(f)));

console.log('構文チェック');
['app.js', 'seed.js', 'sw.js'].forEach(f => {
  let ok = true;
  try { execFileSync(process.execPath, ['--check', path.join(root, f)]); } catch (e) { ok = false; }
  check(f + ' の構文が正しい', ok);
});

console.log('index.html');
const index = read('index.html');
const order = ['./core.js', './seed.js', './app.js'].map(s => index.indexOf(s));
check('core.js → seed.js → app.js の順に読む', order[0] >= 0 && order[0] < order[1] && order[1] < order[2]);
check('styles.css / manifest / icon は相対パス',
  index.includes('href="./styles.css"') && index.includes('href="./manifest.webmanifest"') && index.includes('href="./icon.svg"'));
check('外部ライブラリ・Webフォントを読んでいない', !/(src|href)="https?:\/\//.test(index));
check('viewport がある（iPhone幅）', index.includes('width=device-width'));

console.log('manifest / Service Worker');
const manifest = JSON.parse(read('manifest.webmanifest'));
check('manifest: start_url / scope が相対', manifest.start_url === '.' && manifest.scope === '.');
check('manifest: アイコンが相対パス', manifest.icons.every(i => i.src.startsWith('./')));
check('manifest: standalone 表示', manifest.display === 'standalone');
const sw = read('sw.js');
check('SW: キャッシュ名にバージョンが入っている', /yama-dandori-v2-\d+/.test(sw));
check('SW: キャッシュ対象が相対パスのみ', !/https?:\/\//.test(sw) && sw.includes("'./index.html'"));
check('SW: network-first（更新が届く）', sw.includes('fetch(req)') && sw.includes('caches.match'));

console.log('app.js');
const app = read('app.js');
check("localStorage キーは 'yama-dandori-v2'", app.includes("'yama-dandori-v2'"));
check('保存のたびに Core.syncReservations を通す', app.includes('Core.syncReservations'));
check('SW登録失敗を握りつぶす', app.includes("serviceWorker.register('./sw.js').catch"));
check('ユーザー入力をエスケープする esc がある', app.includes('function esc(') && app.includes('&quot;'));
check('電話ボタンは電話番号がある小屋だけ', app.includes('hut.phone ?') && app.includes('telHref'));
check('元に戻す（undo）がある', app.includes('undoSnapshot') && app.includes('元に戻す'));
check('次に来る期日は翌日以降のみ', app.includes('t.date > today'));
check('カレンダーに「今日に戻る」がある', app.includes('今日に戻る') && app.includes('cal-today'));

console.log('styles.css');
const css = read('styles.css');
check('box-sizing: border-box', css.includes('box-sizing: border-box'));
check('日付入力欄が右に見切れない制御', /input\[type="date"\][\s\S]{0,200}min-width: 0/.test(css) && css.includes('width: 100%'));
check('カレンダーは列幅固定', css.includes('table-layout: fixed'));
check('浮かぶタブバー（ぼかし）', css.includes('backdrop-filter') && css.includes('.tabbar'));
check('ボタンは44px以上', css.includes('min-height: 44px') || css.includes('min-height: 48px'));
check('横スクロール防止', css.includes('overflow-x: hidden'));

console.log('seed.js');
const seed = require(path.join(root, 'seed.js'));
check('Node require できる', typeof seed.seedState === 'function');
const state = seed.seedState();
check('version: 1', state.version === 1);
const names = state.huts.map(h => h.name);
['燕山荘', '高見石小屋', '涸沢ヒュッテ', '槍ヶ岳山荘', '白馬山荘',
 '赤岳鉱泉', '黒百合ヒュッテ', '西穂山荘', '甲斐駒ヶ岳七丈小屋']
  .forEach(n => check('小屋「' + n + '」がある', names.includes(n)));
check('小屋は9軒', state.huts.length === 9);
check('料金は推測で埋めていない（全て null）', state.huts.every(h => h.price === null));
check('キャンセル規定は未確認のまま', state.huts.every(h => h.cancelPolicy.type === 'unknown'));
const withPhone = state.huts.filter(h => h.phone).map(h => h.name).sort();
check('電話番号は公式確認済みの3軒だけ',
  JSON.stringify(withPhone) === JSON.stringify(['槍ヶ岳山荘', '甲斐駒ヶ岳七丈小屋', '赤岳鉱泉'].sort()));
check('全ての小屋に checkedAt がある', state.huts.every(h => /^\d{4}-\d{2}-\d{2}$/.test(h.checkedAt)));
const takami = state.huts.find(h => h.name === '高見石小屋');
check('高見石小屋: 宿泊月の2か月前1日8:00・土日なら翌月曜',
  takami.rule.type === 'months_before_first' && takami.rule.monthsBefore === 2 &&
  takami.rule.time === '08:00' && takami.rule.weekendShift === 'next_monday');

check('例の山行は1件', state.trips.length === 1);
const trip = state.trips[0];
check('2027-01-16出発・1泊・北八ヶ岳',
  trip.departDate === '2027-01-16' && trip.nights === 1 && trip.mountain === '北八ヶ岳');
check('候補日 2027-01-23', JSON.stringify(trip.altDates) === JSON.stringify(['2027-01-23']));
const resByLabel = {};
trip.reservations.forEach(r => { resByLabel[r.label] = r; });
check('小屋は予約も支払いも済んだ', resByLabel['高見石小屋'].status === 'booked_paid');
check('JR往路は未払い・支払期限2026-12-20T23:59',
  resByLabel['JR往路'].status === 'booked_unpaid' &&
  resByLabel['JR往路'].paymentDeadline === '2026-12-20T23:59');
check('JR復路は申し込んだ（結果待ち）', resByLabel['JR復路'].status === 'applied');
check('seedState は呼ぶたび新しいオブジェクト', seed.seedState() !== state && seed.seedState().huts !== state.huts);

console.log('core.js との連携（あれば）');
if (exists('core.js')) {
  const Core = require(path.join(root, 'core.js'));
  const tasks = Core.generateTasks(seed.seedState(), '2026-12-16T15:00');
  const find = (kind, part) => tasks.find(t => t.kind === kind && (!part || t.title.includes(part)));
  check('高見石小屋の受付開始 2026-11-02T08:00',
    !!find('hut_open') && find('hut_open').datetime === '2026-11-02T08:00');
  const jrPre = tasks.filter(t => t.kind === 'jr_pre').map(t => t.datetime).sort();
  const jrRel = tasks.filter(t => t.kind === 'jr_release').map(t => t.datetime).sort();
  check('JR事前受付 12/9・12/10 14:00',
    JSON.stringify(jrPre) === JSON.stringify(['2026-12-09T14:00', '2026-12-10T14:00']));
  check('JR発売・結果確認 12/16・12/17 10:00',
    JSON.stringify(jrRel) === JSON.stringify(['2026-12-16T10:00', '2026-12-17T10:00']));
  check('前日チェック 2027-01-15T18:00',
    !!find('pre_check') && find('pre_check').datetime === '2027-01-15T18:00');
  check('下山連絡 2027-01-17T20:00',
    !!find('descent_contact') && find('descent_contact').datetime === '2027-01-17T20:00');
  check('小屋の受付開始は支払い済みなので済み', find('hut_open').status === 'done');
  const synced = Core.syncReservations(trip, state.huts);
  check('syncReservations 後も予約が3件残る', synced.reservations.length === 3);
} else {
  skipped++;
  console.log('  skip - core.js がまだ無いため連携チェックを省略');
}

console.log('');
console.log('結果: ' + passed + ' 件成功 / ' + failed + ' 件失敗' + (skipped ? ' / ' + skipped + ' 件スキップ' : ''));
process.exit(failed ? 1 : 0);
