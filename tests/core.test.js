'use strict';
// 実行: node tests/core.test.js
const assert = require('node:assert');
const Core = require('../core.js');
const Seed = require('../seed.js');
let passed = 0;
function check(name, fn) {
  try { fn(); passed++; console.log('ok - ' + name); }
  catch (e) { console.error('FAIL - ' + name + '\n  ' + e.message); process.exitCode = 1; }
}
const state = Seed.seedState();
const NOW = '2026-12-16T15:00'; // 例の基準日（午後）

// --- 例の期日逆算 ---
check('高見石小屋の受付開始 2026-11-02 08:00（11/1が日曜→翌月曜）', () => {
  const hut = state.huts.find(h => h.id === 'hut-takamiishi');
  const open = Core.hutBookingOpen(hut, '2027-01-16');
  assert.strictEqual(open.datetime, '2026-11-02T08:00');
});
check('JR往路 1/16乗車：事前受付12/9 14:00・発売12/16 10:00', () => {
  assert.deepStrictEqual(Core.jrDates('2027-01-16'),
    { preApply: '2026-12-09T14:00', release: '2026-12-16T10:00' });
});
check('JR復路 1/17乗車：事前受付12/10 14:00・発売12/17 10:00', () => {
  assert.deepStrictEqual(Core.jrDates('2027-01-17'),
    { preApply: '2026-12-10T14:00', release: '2026-12-17T10:00' });
});
check('前日チェック1/15 18:00・下山連絡1/17 20:00がやることに出る', () => {
  const tasks = Core.generateTasks(state, NOW);
  const pre = tasks.find(t => t.kind === 'pre_check');
  const desc = tasks.find(t => t.kind === 'descent_contact');
  assert.strictEqual(pre.datetime, '2027-01-15T18:00');
  assert.strictEqual(desc.datetime, '2027-01-17T20:00');
});

// --- 月末日の扱い ---
check('JR 3/31乗車：2月に31日がないので発売は3/1 10:00', () => {
  assert.strictEqual(Core.jrDates('2027-03-31').release, '2027-03-01T10:00');
});
check('7/31泊・1か月前同日：月末方式なら6/30、翌月1日方式なら7/1', () => {
  const base = { id: 'x', name: 'x', rule: { type: 'months_before_same_day', monthsBefore: 1, time: '08:00', monthEndPolicy: 'month_end' } };
  assert.strictEqual(Core.hutBookingOpen(base, '2026-07-31').datetime, '2026-06-30T08:00');
  base.rule.monthEndPolicy = 'next_month_first';
  assert.strictEqual(Core.hutBookingOpen(base, '2026-07-31').datetime, '2026-07-01T08:00');
  base.rule.monthEndPolicy = 'special'; base.rule.specialDay = 28;
  assert.strictEqual(Core.hutBookingOpen(base, '2026-07-31').datetime, '2026-06-28T08:00');
});
check('槍ヶ岳山荘型：7/31泊は7/1 9:00から', () => {
  const hut = state.huts.find(h => h.id === 'hut-yarigatake');
  assert.strictEqual(Core.hutBookingOpen(hut, '2026-07-31').datetime, '2026-07-01T09:00');
});

// --- 前シーズン仮計算 ---
check('燕山荘2027年夏泊は前シーズンルールによる仮計算になる', () => {
  const hut = state.huts.find(h => h.id === 'hut-enzanso');
  const open = Core.hutBookingOpen(hut, '2027-08-10');
  assert.strictEqual(open.datetime, '2027-03-18T10:00');
  assert.strictEqual(open.certainty, 'provisional_prev_season');
  assert.match(open.certaintyLabel || Core.certaintyLabel(open.certainty), /仮計算/);
});
check('燕山荘2026年夏泊は確定した日になる', () => {
  const hut = state.huts.find(h => h.id === 'hut-enzanso');
  const open = Core.hutBookingOpen(hut, '2026-08-10');
  assert.strictEqual(open.datetime, '2026-03-18T10:00');
  assert.strictEqual(open.certainty, 'confirmed');
});
check('ルール未確認の小屋は推測せずnull', () => {
  assert.strictEqual(Core.hutBookingOpen({ rule: { type: 'unknown' } }, '2027-08-10'), null);
});

// --- 状態を進めるとやることが済みになる ---
check('例の状態：小屋受付・JR往路の発売は済み、復路の発売は未了', () => {
  const tasks = Core.generateTasks(state, NOW);
  const by = k => tasks.filter(t => t.kind === k);
  assert.strictEqual(by('hut_open')[0].status, 'done');        // 予約も支払いも済んだ
  const rel = by('jr_release');
  assert.strictEqual(rel.find(t => t.datetime === '2026-12-16T10:00').status, 'done'); // 往路・予約できた
  assert.strictEqual(rel.find(t => t.datetime === '2026-12-17T10:00').status, 'todo'); // 復路・結果待ち
  assert.strictEqual(by('payment_deadline')[0].status, 'todo'); // 往路・未払い
});
check('支払い済みにすると支払期限が済み、キャンセルすると不要になる', () => {
  const s = JSON.parse(JSON.stringify(state));
  const r = s.trips[0].reservations.find(x => x.id === 'res-jr-out');
  r.status = 'booked_paid';
  let t = Core.generateTasks(s, NOW).find(x => x.kind === 'payment_deadline');
  assert.strictEqual(t.status, 'done');
  r.status = 'cancelled';
  t = Core.generateTasks(s, NOW).find(x => x.kind === 'payment_deadline');
  assert.strictEqual(t.status, 'not_needed');
});

// --- 決める日・キャンセル料 ---
check('決める日はキャンセル料が上がる日の前日18:00ごろ', () => {
  const dec = Core.decisionDate(state, 'trip-example');
  // JRは乗車前日から30%に上がる。最も早い上昇は往路1/15、その前日1/14 18:00。
  assert.strictEqual(dec.datetime, '2027-01-14T18:00');
});
check('いまやめるといくらか：未確認の小屋があるので要確認になる', () => {
  const est = Core.cancellationEstimate(state, 'trip-example', NOW);
  assert.strictEqual(est.hasUnknown, true);
  const hutItem = est.items.find(i => i.reservationId === 'res-hut-1');
  assert.strictEqual(hutItem.amount, null);
  assert.strictEqual(hutItem.unknown, true);
  assert.ok(est.toCancel.includes('res-hut-1'));
  assert.ok(est.toCancel.includes('res-jr-out'));
});
check('JRキャンセル料：2日前まで340円、前日から30%（最低340円）', () => {
  const s = JSON.parse(JSON.stringify(state));
  s.trips[0].reservations = s.trips[0].reservations.filter(r => r.id === 'res-jr-out');
  s.trips[0].reservations[0].price = 10000;
  s.trips[0].stays = []; s.trips[0].transports = s.trips[0].transports.slice(0, 1);
  let est = Core.cancellationEstimate(s, 'trip-example', '2027-01-14T12:00'); // 2日前
  assert.strictEqual(est.items[0].amount, 340);
  est = Core.cancellationEstimate(s, 'trip-example', '2027-01-15T12:00'); // 前日
  assert.strictEqual(est.items[0].amount, 3000);
});

// --- 計画変更で予約が消えない ---
check('出発日・小屋を変えても予約の状態・料金・期限が残り、外れた予約は残る', () => {
  const trip = JSON.parse(JSON.stringify(state.trips[0]));
  trip.reservations.find(r => r.id === 'res-jr-out').price = 12340;
  trip.departDate = '2027-01-23';
  trip.stays[0].date = '2027-01-23';
  trip.stays[0].hutId = 'hut-kuroyuri';
  trip.transports = trip.transports.slice(0, 1); // 復路を計画から外す
  const synced = Core.syncReservations(trip, state.huts);
  const out = synced.reservations.find(r => r.id === 'res-jr-out');
  assert.strictEqual(out.status, 'booked_unpaid');
  assert.strictEqual(out.price, 12340);
  assert.strictEqual(out.paymentDeadline, '2026-12-20T23:59');
  const back = synced.reservations.find(r => r.id === 'res-jr-back');
  assert.ok(back, '外れた予約が消えていない');
  assert.strictEqual(back.orphaned, true);
  assert.strictEqual(trip.reservations.find(r => r.id === 'res-jr-back').orphaned, false, '入力を変更しない');
});
check('候補日の期日も逆算でき、元の山行は変わらない', () => {
  const alt = Core.generateAltTasks(state, 'trip-example', '2027-01-23');
  assert.ok(alt.some(t => t.kind === 'jr_release' && t.datetime === '2026-12-23T10:00'));
  assert.strictEqual(state.trips[0].departDate, '2027-01-16');
});

// --- バックアップ・ICS・古さ ---
check('バックアップの書き出し→読み込みで同じデータに戻る', () => {
  const text = Core.serializeBackup(state, NOW);
  const res = Core.parseBackup(text);
  assert.strictEqual(res.ok, true);
  assert.deepStrictEqual(res.state.trips[0].departDate, '2027-01-16');
  assert.strictEqual(Core.parseBackup('{壊れた').ok, false);
  assert.strictEqual(Core.parseBackup('{"foo":1}').ok, false);
});
check('ICSはJSTをUTCに変換しCRLFで出す', () => {
  const ics = Core.buildICS(Core.generateTasks(state, NOW), '山の段取り');
  assert.ok(ics.includes('BEGIN:VCALENDAR'));
  assert.ok(ics.includes('\r\n'));
  // 2027-01-15T18:00 JST = 2027-01-15T09:00Z
  assert.ok(ics.includes('20270115T090000Z'));
});
check('確認日が古い小屋は古いと分かる', () => {
  assert.strictEqual(Core.isStaleHut({ checkedAt: '2026-01-01' }, '2026-12-26'), true);
  assert.strictEqual(Core.isStaleHut({ checkedAt: '2026-12-26' }, '2026-12-26'), false);
  assert.strictEqual(Core.isStaleHut({ checkedAt: '' }, '2026-12-26'), true);
});
check('日付計算はタイムゾーンに左右されない（曜日・加算）', () => {
  assert.strictEqual(Core.weekday('2026-11-01'), 0); // 日曜
  assert.strictEqual(Core.addDays('2027-01-16', -1), '2027-01-15');
  assert.strictEqual(Core.isValidDateStr('2027-02-30'), false);
});

console.log('\n' + passed + '件成功' + (process.exitCode ? '（失敗あり）' : ''));
