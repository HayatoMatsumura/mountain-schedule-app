/*
 * core.test.js — core.js の自動テスト
 *
 * 作成者: Claude Code / Opus最新（Claude Opus 5.6）・effort max
 * 実行  : node tests/core.test.js  （外部ライブラリ不要。1件でも失敗すると終了コード 1）
 *
 *  - seed.js には依存しない。使うデータはすべてこのファイルの中で作る。
 *  - 期待する日付・金額は CONTRACT.md の例と、暦を手で数えた値を直接書く。
 *  - 渡すデータは凍結（deepFreeze）してある。core.js が入力を書き換えると、その場で失敗する。
 *  - 最後に、端末のタイムゾーンを変えた別プロセスで全テストをもう一度実行する。
 */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const { execFile } = require('node:child_process');

const CORE_PATH = path.join(__dirname, '..', 'core.js');
const core = require(CORE_PATH);

const tests = [];
const test = (name, fn) => tests.push({ name, fn });

// ───────────────────────── フィクスチャ ─────────────────────────

const NOW = '2026-12-16T15:00';

function deepFreeze(v) {
  if (v !== null && typeof v === 'object') {
    Object.values(v).forEach(deepFreeze);
    Object.freeze(v);
  }
  return v;
}

const copy = (v) => JSON.parse(JSON.stringify(v));

const makeRule = (o) => ({
  type: 'unknown', month: null, day: null, monthsBefore: null, time: '09:00',
  monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none',
  seasonYear: null, confirmedForSeasonYear: null, ...o
});

const makeHut = (o) => ({
  id: 'hut-a', name: '小屋A', area: '', seasonStart: '', seasonEnd: '', closedDays: '',
  bookingMethod: 'unknown', phone: '', price: null, paymentMethods: '', notes: '', officialUrl: '',
  checkedAt: '2026-12-01', cancelPolicy: { type: 'unknown', tiers: [], note: '' }, rule: makeRule(), ...o
});

const makeReservation = (o) => ({
  id: 'res-x', kind: 'hut', refId: null, label: '', date: '2027-01-16', hutId: null, status: 'not_booked',
  price: null, paidAmount: null, paymentDeadline: null, cancelPolicy: null, note: '',
  orphaned: false, orphanReason: '', ...o
});

const TAKAMIISHI = deepFreeze(makeHut({
  id: 'hut-takamiishi', name: '高見石小屋', area: '北八ヶ岳',
  rule: makeRule({ type: 'months_before_first', monthsBefore: 2, time: '08:00', weekendShift: 'next_monday' })
}));

// 8日前まで無料、2日前まで20%、前日50%、当日100%
const TIERED_POLICY = deepFreeze({
  type: 'tiers', note: '',
  tiers: [
    { minDaysBefore: 8, percent: 0 },
    { minDaysBefore: 2, percent: 20 },
    { minDaysBefore: 1, percent: 50 },
    { minDaysBefore: 0, percent: 100 }
  ]
});

const OTHER_HUT = deepFreeze(makeHut({
  id: 'hut-other', name: '別の小屋', cancelPolicy: TIERED_POLICY,
  rule: makeRule({ type: 'months_before_same_day', monthsBefore: 1, time: '08:00' })
}));

/** CONTRACT.md の「例」と同じ山行。edit で変えたいところだけ書き換え、凍結して返す。 */
function exampleState(edit) {
  const state = {
    version: 1,
    huts: [copy(TAKAMIISHI), copy(OTHER_HUT)],
    trips: [{
      id: 'trip-1', title: '高見石小屋泊', mountain: '北八ヶ岳', departDate: '2027-01-16', nights: 1,
      stays: [{ id: 'stay-1', date: '2027-01-16', hutId: 'hut-takamiishi', reservationId: 'res-hut' }],
      transports: [
        { id: 'tr-out', kind: 'jr', label: 'JR往路', date: '2027-01-16', direction: '往路', reservationId: 'res-out' },
        { id: 'tr-back', kind: 'jr', label: 'JR復路', date: '2027-01-17', direction: '復路', reservationId: 'res-back' }
      ],
      altDates: ['2027-01-23'], memo: 'メモ', packing: '持ち物', customTasks: [],
      reservations: [
        makeReservation({ id: 'res-hut', kind: 'hut', refId: 'stay-1', label: '高見石小屋', hutId: 'hut-takamiishi', status: 'booked_paid' }),
        makeReservation({ id: 'res-out', kind: 'jr', refId: 'tr-out', label: 'JR往路', status: 'booked_unpaid', paymentDeadline: '2026-12-20T23:59' }),
        makeReservation({ id: 'res-back', kind: 'jr', refId: 'tr-back', label: 'JR復路', date: '2027-01-17', status: 'applied' })
      ]
    }]
  };
  if (edit) edit(state.trips[0], state);
  return deepFreeze(state);
}

const byId = (items, id) => items.find((x) => x.id === id);

/** 条件に合うやることをちょうど1件だけ取り出す。 */
function pick(tasks, where) {
  const hits = tasks.filter((t) => Object.entries(where).every(([key, value]) => t[key] === value));
  assert.equal(hits.length, 1, `${JSON.stringify(where)} に合うやることは1件のはずが ${hits.length}件`);
  return hits[0];
}

const openAt = (rule, stayDate) => core.hutBookingOpen(deepFreeze(makeHut({ rule: makeRule(rule) })), stayDate);

// ───────────────────────── 公開API ─────────────────────────

test('契約のAPIがすべて関数としてそろっている', () => {
  const names = [
    'uid', 'isValidDateStr', 'addDays', 'diffDays', 'weekday', 'formatDateJa', 'formatDateTimeJa', 'certaintyLabel',
    'hutBookingOpen', 'jrDates', 'generateTasks', 'generateAltTasks', 'cancellationEstimate', 'decisionDate',
    'syncReservations', 'buildICS', 'serializeBackup', 'parseBackup', 'isStaleHut'
  ];
  for (const name of names) assert.equal(typeof core[name], 'function', name);
});

test('ブラウザでは window.YamaCore になる（DOM・localStorageには触れない）', () => {
  const window = {};
  const sandbox = { window };
  for (const name of ['document', 'localStorage']) {
    Object.defineProperty(sandbox, name, { get() { throw new Error(`${name} に触れた`); } });
  }
  vm.runInNewContext(fs.readFileSync(CORE_PATH, 'utf8'), sandbox);
  assert.deepEqual(Object.keys(window.YamaCore).sort(), Object.keys(core).sort());
  assert.equal(window.YamaCore.jrDates('2027-01-16').release, '2026-12-16T10:00');
});

test('確からしさのラベルは契約どおりで、知らない値は「要確認」', () => {
  assert.equal(core.certaintyLabel('confirmed'), '確定した日');
  assert.equal(core.certaintyLabel('calculated'), 'ルールから計算した日');
  assert.equal(core.certaintyLabel('provisional_prev_season'), '前シーズンのルールによる仮計算');
  assert.equal(core.certaintyLabel('estimate'), '目安');
  assert.equal(core.certaintyLabel('provisional'), '仮の日付');
  assert.equal(core.certaintyLabel('unknown'), '要確認');
  for (const odd of ['toString', '', null, undefined, 1, {}]) assert.equal(core.certaintyLabel(odd), '要確認');
});

test('uid は接頭辞つきで重複しない', () => {
  const ids = Array.from({ length: 5000 }, () => core.uid('trip'));
  assert.equal(new Set(ids).size, ids.length);
  assert.ok(ids.every((id) => id.startsWith('trip-')));
  assert.equal(typeof core.uid(), 'string');
});

// ───────────────────────── 例の期日 ─────────────────────────

test('例: 高見石小屋 1/16泊の受付開始は 2026-11-02T08:00（11/1が日曜 → 翌月曜）', () => {
  const open = core.hutBookingOpen(TAKAMIISHI, '2027-01-16');
  assert.equal(open.datetime, '2026-11-02T08:00');
  assert.equal(open.date, '2026-11-02');
  assert.equal(open.time, '08:00');
  assert.equal(open.certainty, 'calculated');
  assert.equal(open.certaintyLabel, 'ルールから計算した日');
  assert.match(open.note, /翌月曜/);
});

test('例: JR往復の事前受付と発売', () => {
  assert.deepEqual(core.jrDates('2027-01-16'), { preApply: '2026-12-09T14:00', release: '2026-12-16T10:00' });
  assert.deepEqual(core.jrDates('2027-01-17'), { preApply: '2026-12-10T14:00', release: '2026-12-17T10:00' });
});

test('例: 基準日 2026-12-16T15:00 のやること一覧（日時・状態・確からしさ・並び順）', () => {
  const tasks = core.generateTasks(exampleState(), NOW);
  assert.deepEqual(tasks.map((t) => [t.datetime, t.kind, t.reservationId, t.status, t.certainty]), [
    ['2026-11-02T08:00', 'hut_open', 'res-hut', 'done', 'calculated'],
    ['2026-12-09T14:00', 'jr_pre', 'res-out', 'done', 'calculated'],
    ['2026-12-10T14:00', 'jr_pre', 'res-back', 'done', 'calculated'],
    ['2026-12-16T10:00', 'jr_release', 'res-out', 'done', 'calculated'],
    ['2026-12-17T10:00', 'jr_release', 'res-back', 'todo', 'calculated'],
    ['2026-12-20T23:59', 'payment_deadline', 'res-out', 'todo', 'confirmed'],
    ['2027-01-14T18:00', 'decision', null, 'todo', 'provisional'],
    ['2027-01-15T18:00', 'pre_check', null, 'todo', 'estimate'],
    ['2027-01-17T20:00', 'descent_contact', null, 'todo', 'estimate']
  ]);
  assert.ok(tasks.every((t) => t.overdue === false));
});

test('やることの形は契約どおりの項目だけで、idは重複せず毎回同じ', () => {
  const keys = ['id', 'tripId', 'tripTitle', 'kind', 'title', 'detail', 'datetime', 'date', 'certainty',
    'certaintyLabel', 'status', 'reservationId', 'hutId', 'overdue'].sort();
  const tasks = core.generateTasks(exampleState(), NOW);
  for (const t of tasks) {
    assert.deepEqual(Object.keys(t).sort(), keys);
    assert.equal(t.tripId, 'trip-1');
    assert.equal(t.tripTitle, '高見石小屋泊');
    assert.equal(t.date, t.datetime.slice(0, 10));
    assert.equal(t.certaintyLabel, core.certaintyLabel(t.certainty));
    assert.ok(t.title && t.detail, `${t.kind} に題名と説明がある`);
  }
  assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length);
  assert.deepEqual(core.generateTasks(exampleState(), NOW), tasks);
  assert.equal(pick(tasks, { kind: 'hut_open' }).hutId, 'hut-takamiishi');
});

test('全山行分を日時の早い順に並べ、日時の無い要確認は最後に置く', () => {
  const state = exampleState((trip, s) => {
    const early = copy(trip);
    Object.assign(early, { id: 'trip-0', title: '先の山行', departDate: '2026-12-25', transports: [], reservations: [] });
    early.stays = [{ id: 'stay-9', date: '2026-12-25', hutId: 'hut-unknown', reservationId: null }];
    s.huts.push(makeHut({ id: 'hut-unknown', name: 'ルール不明の小屋' }));
    s.trips.push(early);
  });
  const tasks = core.generateTasks(state, NOW);
  assert.deepEqual([...new Set(tasks.map((t) => t.tripId))].sort(), ['trip-0', 'trip-1']);
  const times = tasks.map((t) => t.datetime).filter(Boolean);
  assert.deepEqual(times, [...times].sort());
  assert.equal(tasks[tasks.length - 1].datetime, null);
  assert.equal(new Set(tasks.map((t) => t.id)).size, tasks.length);
});

test('下山連絡は最終日の20:00（日帰り・2泊・月またぎ）', () => {
  const descent = (departDate, nights) => pick(
    core.generateTasks(exampleState((trip) => Object.assign(trip, { departDate, nights })), NOW), { kind: 'descent_contact' }
  ).datetime;
  assert.equal(descent('2027-01-16', 0), '2027-01-16T20:00');
  assert.equal(descent('2027-01-16', 2), '2027-01-18T20:00');
  assert.equal(descent('2027-02-27', 2), '2027-03-01T20:00');
});

// ───────────────────────── 月末日 ─────────────────────────

test('月末: 7/31泊・1か月前同日は month_end→6/30、next_month_first→7/1、special(28)→6/28', () => {
  const at = (o) => openAt({ type: 'months_before_same_day', monthsBefore: 1, time: '08:00', ...o }, '2027-07-31');
  assert.equal(at({ monthEndPolicy: 'month_end' }).datetime, '2027-06-30T08:00');
  assert.equal(at({ monthEndPolicy: 'next_month_first' }).datetime, '2027-07-01T08:00');
  assert.equal(at({ monthEndPolicy: 'special', specialDay: 28 }).datetime, '2027-06-28T08:00');
  assert.equal(at({ monthEndPolicy: 'month_end' }).certainty, 'calculated');
});

test('月末: 同じ日がある月では、月末の扱いに関係なく同日になる', () => {
  for (const o of [{ monthEndPolicy: 'month_end' }, { monthEndPolicy: 'next_month_first' }, { monthEndPolicy: 'special', specialDay: 28 }, { monthEndPolicy: null }]) {
    const rule = { type: 'months_before_same_day', monthsBefore: 1, time: '08:00', ...o };
    assert.equal(openAt(rule, '2027-07-30').datetime, '2027-06-30T08:00');
    assert.equal(openAt(rule, '2027-08-31').datetime, '2027-07-31T08:00');
  }
});

test('月末: 2月・うるう年・年またぎ', () => {
  const at = (monthsBefore, monthEndPolicy, stay) => openAt({ type: 'months_before_same_day', monthsBefore, monthEndPolicy }, stay).date;
  assert.equal(at(1, 'month_end', '2027-03-31'), '2027-02-28');
  assert.equal(at(1, 'month_end', '2028-03-31'), '2028-02-29');
  assert.equal(at(1, 'next_month_first', '2027-03-29'), '2027-03-01');
  assert.equal(at(1, 'next_month_first', '2028-03-29'), '2028-02-29');
  assert.equal(at(2, 'month_end', '2027-01-31'), '2026-11-30');
  assert.equal(at(2, 'next_month_first', '2027-01-31'), '2026-12-01');
  assert.equal(at(1, 'month_end', '2027-01-15'), '2026-12-15');
  assert.equal(at(13, 'month_end', '2027-01-15'), '2025-12-15');
});

test('月末: 特例日や扱いが分からなければ推測せず null', () => {
  const at = (o, stay) => openAt({ type: 'months_before_same_day', monthsBefore: 1, ...o }, stay);
  assert.equal(at({ monthEndPolicy: 'special', specialDay: null }, '2027-07-31'), null);
  assert.equal(at({ monthEndPolicy: 'special', specialDay: 30 }, '2027-03-31'), null);
  assert.equal(at({ monthEndPolicy: null }, '2027-07-31'), null);
});

test('月末: JRは前の月に同じ日が無ければ、乗車月の1日10:00に発売', () => {
  assert.deepEqual(core.jrDates('2027-03-31'), { preApply: '2027-02-22T14:00', release: '2027-03-01T10:00' });
  assert.equal(core.jrDates('2027-03-29').release, '2027-03-01T10:00');
  assert.equal(core.jrDates('2027-03-28').release, '2027-02-28T10:00');
  assert.equal(core.jrDates('2028-03-29').release, '2028-02-29T10:00');
  assert.equal(core.jrDates('2028-03-30').release, '2028-03-01T10:00');
  assert.equal(core.jrDates('2027-05-31').release, '2027-05-01T10:00');
  assert.equal(core.jrDates('2027-08-31').release, '2027-07-31T10:00');
  assert.deepEqual(core.jrDates('2027-01-01'), { preApply: '2026-11-24T14:00', release: '2026-12-01T10:00' });
  assert.deepEqual(core.jrDates('2027-02-30'), { preApply: null, release: null });
  assert.deepEqual(core.jrDates(undefined), { preApply: null, release: null });
});

// ───────────────────────── 宿泊月の◯か月前の1日 ─────────────────────────

test('1日が土日なら翌月曜、平日ならそのまま。繰り下げ無しの設定では動かさない', () => {
  const rule = { type: 'months_before_first', monthsBefore: 2, time: '08:00', weekendShift: 'next_monday' };
  assert.equal(openAt(rule, '2026-10-10').date, '2026-08-03'); // 8/1は土曜
  assert.equal(openAt(rule, '2027-01-31').date, '2026-11-02'); // 11/1は日曜
  assert.equal(openAt(rule, '2027-02-06').date, '2026-12-01'); // 12/1は火曜
  assert.equal(openAt({ ...rule, weekendShift: 'none' }, '2027-01-16').date, '2026-11-01');
});

test('土日の繰り下げを他のルールで指定されたら、日付は動かさず注意書きで知らせる', () => {
  const rule = { type: 'months_before_same_day', monthsBefore: 1, weekendShift: 'next_monday' };
  const sunday = openAt(rule, '2026-12-01'); // 11/1は日曜
  assert.equal(sunday.date, '2026-11-01');
  assert.match(sunday.note, /土日/);
  assert.doesNotMatch(openAt(rule, '2026-12-03').note, /土日/); // 11/3は火曜
});

// ───────────────────────── 前シーズンの仮計算と確定 ─────────────────────────

const SPRING_RULE = deepFreeze({ type: 'season_fixed', month: 3, day: 18, time: '10:00', seasonYear: 2026, confirmedForSeasonYear: 2026 });
const WINTER_RULE = deepFreeze({ type: 'season_fixed', month: 11, day: 9, time: '12:00', seasonYear: 2026, confirmedForSeasonYear: 2026 });

test('シーズン固定: 確認済みの年は confirmed、翌年への流用は provisional_prev_season', () => {
  const thisYear = openAt(SPRING_RULE, '2026-08-10');
  assert.equal(thisYear.datetime, '2026-03-18T10:00');
  assert.equal(thisYear.certainty, 'confirmed');
  assert.equal(thisYear.certaintyLabel, '確定した日');

  const nextYear = openAt(SPRING_RULE, '2027-08-10');
  assert.equal(nextYear.datetime, '2027-03-18T10:00');
  assert.equal(nextYear.certainty, 'provisional_prev_season');
  assert.equal(nextYear.certaintyLabel, '前シーズンのルールによる仮計算');
  assert.match(nextYear.note, /2026年シーズン/);
});

test('シーズン固定: 翌年分が公式確認されたら confirmed、対象年だが未確認なら calculated', () => {
  assert.equal(openAt({ ...SPRING_RULE, confirmedForSeasonYear: 2027 }, '2027-08-10').certainty, 'confirmed');
  assert.equal(openAt({ ...SPRING_RULE, seasonYear: 2027, confirmedForSeasonYear: null }, '2027-08-10').certainty, 'calculated');
  assert.equal(openAt({ ...SPRING_RULE, seasonYear: null }, '2027-08-10').certainty, 'provisional_prev_season');
});

test('シーズン固定: 年末年始や冬の泊は、前の年に始まったシーズンとして扱う', () => {
  const newYear = openAt(SPRING_RULE, '2027-01-02');
  assert.equal(newYear.datetime, '2026-03-18T10:00');
  assert.equal(newYear.certainty, 'confirmed');
  const winter = openAt(WINTER_RULE, '2027-01-16');
  assert.equal(winter.datetime, '2026-11-09T12:00');
  assert.equal(winter.certainty, 'confirmed');
  assert.equal(openAt(WINTER_RULE, '2027-04-30').certainty, 'confirmed');
  const nextWinter = openAt(WINTER_RULE, '2027-12-30');
  assert.equal(nextWinter.datetime, '2027-11-09T12:00');
  assert.equal(nextWinter.certainty, 'provisional_prev_season');
  assert.equal(openAt(SPRING_RULE, '2027-03-18').date, '2027-03-18'); // 開始日当日はその年
});

test('シーズン固定: 別の受付開始日がありそうな泊や、年の分からないルールを「確定」と言わない', () => {
  // 5/20開始（夏季分）の小屋に4/28の残雪期泊。前年5/20は約11か月も前で、同じ受付とは考えにくい
  const summer = { type: 'season_fixed', month: 5, day: 20, time: '07:00', seasonYear: 2026, confirmedForSeasonYear: 2026 };
  const snow = openAt(summer, '2027-04-28');
  assert.equal(snow.date, '2026-05-20');
  assert.equal(snow.certainty, 'provisional');
  assert.match(snow.note, /公式を確認してください/);
  assert.doesNotMatch(snow.note, /確認済み/);
  // 古い年のルールなら「前シーズンの仮計算」のまま、同じ注意も添える
  const older = openAt({ ...summer, seasonYear: 2025, confirmedForSeasonYear: 2025 }, '2027-04-28');
  assert.equal(older.certainty, 'provisional_prev_season');
  assert.match(older.note, /2025年シーズン.*別の受付開始日/);
  assert.equal(openAt({ ...summer, seasonYear: null, confirmedForSeasonYear: null }, '2027-08-10').certainty, 'provisional');
  assert.equal(openAt({ ...summer, seasonYear: 2028, confirmedForSeasonYear: 2028 }, '2027-08-10').certainty, 'provisional');
});

test('受付開始: ルール不明・入力不足・壊れた値は推測せず null', () => {
  const rules = [
    { type: 'unknown' }, { type: 'なぞ' }, { type: 'toString' },
    { type: 'season_fixed', month: null, day: 18 }, { type: 'season_fixed', month: 13, day: 1 },
    { type: 'season_fixed', month: 2, day: 30, seasonYear: 2026 }, { type: 'season_fixed', month: 2, day: 29 },
    { type: 'months_before_same_day', monthsBefore: null }, { type: 'months_before_same_day', monthsBefore: 0 },
    { type: 'months_before_first', monthsBefore: 1.5 }, { type: 'months_before_first', monthsBefore: -2 },
    { type: 'months_before_first', monthsBefore: 2, time: '' }, { type: 'months_before_first', monthsBefore: 2, time: '25:00' }
  ];
  for (const rule of rules) assert.equal(openAt(rule, '2027-07-10'), null, JSON.stringify(rule));
  for (const date of ['2027-02-30', '', null, undefined, 20270116]) assert.equal(core.hutBookingOpen(TAKAMIISHI, date), null);
  for (const hut of [null, undefined, {}, { rule: null }, 'hut', []]) assert.equal(core.hutBookingOpen(hut, '2027-01-16'), null);
  assert.equal(openAt({ type: 'months_before_first', monthsBefore: 2, time: '8:00' }, '2027-02-10').time, '08:00');
});

// ───────────────────────── 状態を進めると済みになる ─────────────────────────

test('予約の状態を進めると、やることが済み・不要になる', () => {
  const table = {
    // 状態:          [hut_open,     jr_pre,       jr_release,   payment_deadline]
    not_booked: ['todo', 'todo', 'todo', 'todo'],
    applied: ['done', 'done', 'todo', 'todo'],
    booked_unpaid: ['done', 'done', 'done', 'todo'],
    booked_paid: ['done', 'done', 'done', 'done'],
    cancelled: ['not_needed', 'not_needed', 'not_needed', 'not_needed']
  };
  for (const [status, [hutOpen, jrPre, jrRelease, payment]] of Object.entries(table)) {
    const state = exampleState((trip) => {
      for (const r of trip.reservations) Object.assign(r, { status, paymentDeadline: '2026-12-20T23:59' });
    });
    const tasks = core.generateTasks(state, NOW);
    for (const id of ['res-hut', 'res-out', 'res-back']) {
      assert.equal(pick(tasks, { kind: 'payment_deadline', reservationId: id }).status, payment, `${status} の支払期限`);
    }
    assert.equal(pick(tasks, { kind: 'hut_open' }).status, hutOpen, `${status} の受付開始`);
    assert.equal(pick(tasks, { kind: 'jr_pre', reservationId: 'res-out' }).status, jrPre, `${status} の事前受付`);
    assert.equal(pick(tasks, { kind: 'jr_release', reservationId: 'res-out' }).status, jrRelease, `${status} の発売`);
  }
});

test('予約がまだ無い計画や、読めない状態は todo（済みにしない）', () => {
  const none = core.generateTasks(exampleState((trip) => { trip.reservations = []; }), NOW);
  const odd = core.generateTasks(exampleState((trip) => { for (const r of trip.reservations) r.status = '予約した'; }), NOW);
  for (const tasks of [none, odd]) {
    for (const t of tasks.filter((x) => ['hut_open', 'jr_pre', 'jr_release'].includes(x.kind))) assert.equal(t.status, 'todo');
  }
});

test('期限切れは「日時が基準より前」かつ「まだ済んでいない」ものだけ', () => {
  const late = (now) => core.generateTasks(exampleState(), now).filter((t) => t.overdue).map((t) => t.kind);
  assert.deepEqual(late('2026-12-17T10:00'), []); // ちょうどの時刻はまだ期限切れではない
  assert.deepEqual(late('2026-12-17T10:01'), ['jr_release']);
  assert.deepEqual(late('2026-12-20T23:59'), ['jr_release']);
  assert.deepEqual(late('2026-12-21T00:00'), ['jr_release', 'payment_deadline']);
  assert.deepEqual(late('いつか'), []); // 基準日時が読めなければ、期限切れとは言わない
});

test('支払期限: 期限が無ければ出さず、読めない期限は要確認で残す', () => {
  const payments = (paymentDeadline) => core.generateTasks(exampleState((trip) => {
    byId(trip.reservations, 'res-out').paymentDeadline = paymentDeadline;
  }), NOW).filter((t) => t.kind === 'payment_deadline');
  assert.equal(payments(null).length, 0);
  const [broken] = payments('2026-12-20');
  assert.equal(broken.datetime, null);
  assert.equal(broken.certainty, 'unknown');
  assert.equal(broken.status, 'todo');
});

test('ルール不明の小屋は、日時なし・要確認のやることになる', () => {
  const state = exampleState((trip, s) => { s.huts[0].rule.type = 'unknown'; trip.reservations[0].status = 'not_booked'; });
  const t = pick(core.generateTasks(state, NOW), { kind: 'hut_open' });
  assert.deepEqual([t.datetime, t.date, t.certainty, t.certaintyLabel, t.status, t.overdue], [null, null, 'unknown', '要確認', 'todo', false]);
  const missing = exampleState((trip, s) => { s.huts = []; });
  assert.equal(pick(core.generateTasks(missing, NOW), { kind: 'hut_open' }).certainty, 'unknown');
});

test('自分で足したやることは done を反映し、日時が無ければ要確認', () => {
  const state = exampleState((trip) => {
    trip.customTasks = [
      { id: 'c1', title: 'アイゼンを借りる', datetime: '2027-01-10T12:00', done: false, note: '駅前の店' },
      { id: 'c2', title: '登山届', datetime: '2026-12-01T09:00', done: true, note: '' },
      { id: 'c3', title: '保険', datetime: '', done: false, note: '' }
    ];
  });
  const [c2, c1, c3] = core.generateTasks(state, NOW).filter((t) => t.kind === 'custom');
  assert.deepEqual([c1.title, c1.detail, c1.datetime, c1.status], ['アイゼンを借りる', '駅前の店', '2027-01-10T12:00', 'todo']);
  assert.deepEqual([c2.status, c2.overdue], ['done', false]);
  assert.deepEqual([c3.datetime, c3.certainty], [null, 'unknown']);
});

test('小屋を変えた直後（突き合わせ前）でも、前の小屋の支払い済みを新しい小屋に見せない', () => {
  const state = exampleState((trip) => { trip.stays[0].hutId = 'hut-other'; });
  const t = pick(core.generateTasks(state, NOW), { kind: 'hut_open' });
  assert.deepEqual([t.hutId, t.status, t.reservationId], ['hut-other', 'todo', null]);

  // 泊の行を複製した直後も、複製した側は未予約
  const copied = exampleState((trip) => { trip.stays.push({ ...trip.stays[0], id: 'stay-copy', date: '2027-01-17' }); });
  assert.deepEqual(core.generateTasks(copied, NOW).filter((x) => x.kind === 'hut_open').map((x) => x.status), ['done', 'todo']);
});

// ───────────────────────── 決める日 ─────────────────────────

const setHutPolicy = (policy, more) => exampleState((trip, s) => {
  s.huts[0].cancelPolicy = policy;
  if (more) more(trip, s);
});
const withoutJr = (trip) => { trip.transports = []; trip.reservations = trip.reservations.filter((r) => r.kind === 'hut'); };

test('決める日: キャンセル料が最初にかかる日の前日18:00', () => {
  // 8日前(1/8)まで無料 → 7日前(1/9)から20% → 決めるのは 1/8 18:00。JRの上昇(1/15)より早い
  const d = core.decisionDate(setHutPolicy(TIERED_POLICY), 'trip-1');
  assert.equal(d.datetime, '2027-01-08T18:00');
  assert.equal(d.certainty, 'calculated');
  assert.equal(d.certaintyLabel, 'ルールから計算した日');
  assert.match(d.reason, /高見石小屋/);
  assert.match(d.reason, /2027年1月9日/);
});

test('決める日: JRだけなら、30%に上がる前日(1/15)のさらに前日18:00', () => {
  const d = core.decisionDate(setHutPolicy({ type: 'free', tiers: [], note: '' }), 'trip-1');
  assert.deepEqual([d.datetime, d.certainty], ['2027-01-14T18:00', 'calculated']);
  // 復路だけなら基準は復路の乗車日(1/17)
  const back = setHutPolicy({ type: 'none', tiers: [], note: '' }, (trip) => { trip.reservations.splice(1, 1); });
  assert.equal(core.decisionDate(back, 'trip-1').datetime, '2027-01-15T18:00');
});

test('決める日: 分からなければ出発3日前18:00を「仮の日付」で返す', () => {
  const d = core.decisionDate(exampleState(withoutJr), 'trip-1');
  assert.equal(d.datetime, '2027-01-13T18:00');
  assert.equal(d.certainty, 'provisional');
  assert.equal(d.certaintyLabel, '仮の日付');
  assert.match(d.reason, /高見石小屋/);
  const empty = core.decisionDate(exampleState((trip) => { trip.reservations = []; }), 'trip-1');
  assert.deepEqual([empty.datetime, empty.certainty], ['2027-01-13T18:00', 'provisional']);
});

test('決める日: 一部だけ規定が分からないときは、分かる範囲の日付でも「仮」とし、理由に書く', () => {
  const d = core.decisionDate(exampleState(), 'trip-1');
  assert.equal(d.datetime, '2027-01-14T18:00');
  assert.equal(d.certainty, 'provisional');
  assert.match(d.reason, /JR往路/);
  assert.match(d.reason, /高見石小屋のキャンセル規定が未確認/);
});

test('決める日: 段階の並び順によらず、実際に金額が上がる最初の日を選ぶ', () => {
  const decide = (tiers, more) => core.decisionDate(setHutPolicy({ type: 'tiers', tiers, note: '' }, (trip) => {
    withoutJr(trip);
    if (more) more(trip);
  }), 'trip-1');
  assert.equal(decide([...TIERED_POLICY.tiers].reverse()).datetime, '2027-01-08T18:00');
  // 10日前まで無料・5日前まで無料・以後50% → 上がるのは4日前(1/12)
  assert.equal(decide([{ minDaysBefore: 10, fixedYen: 0 }, { minDaysBefore: 5, percent: 0 }, { minDaysBefore: 0, percent: 50 }]).datetime, '2027-01-11T18:00');
  // 4日前まで無料、その後は未入力 → 無料でなくなる3日前(1/13)の前日
  const freeUntil = decide([{ minDaysBefore: 4, percent: 0 }]);
  assert.deepEqual([freeUntil.datetime, freeUntil.certainty], ['2027-01-12T18:00', 'calculated']);
  // 上がる日が無い規定 → 仮の日付（ずっと同額／もう全額／金額未入力だが割合が同じ・無料に下がる）
  for (const flat of [
    [{ minDaysBefore: 0, fixedYen: 1000 }],
    [{ minDaysBefore: 1, percent: 100 }],
    [{ minDaysBefore: 5, percent: 50 }, { minDaysBefore: 0, percent: 50 }],
    [{ minDaysBefore: 5, percent: 20 }, { minDaysBefore: 0, percent: 0 }]
  ]) assert.equal(decide(flat).certainty, 'provisional', JSON.stringify(flat));
  // 1,000円の30%は300円で、最低340円のまま。上がらない → 仮の日付
  const jrLike = [{ minDaysBefore: 2, fixedYen: 340 }, { minDaysBefore: 0, percent: 30, minYen: 340 }];
  assert.equal(decide(jrLike, (trip) => { trip.reservations[0].price = 1000; }).certainty, 'provisional');
  assert.equal(decide(jrLike, (trip) => { trip.reservations[0].price = 6000; }).datetime, '2027-01-14T18:00');
});

test('決める日: 予約ごとの規定を優先し、取り消し済み・計画外の予約は数えない', () => {
  const own = exampleState((trip) => { trip.reservations[0].cancelPolicy = copy(TIERED_POLICY); });
  assert.deepEqual([core.decisionDate(own, 'trip-1').datetime, core.decisionDate(own, 'trip-1').certainty], ['2027-01-08T18:00', 'calculated']);
  for (const change of [{ status: 'cancelled' }, { orphaned: true, orphanReason: '小屋を変更' }]) {
    const d = core.decisionDate(setHutPolicy(TIERED_POLICY, (trip) => Object.assign(trip.reservations[0], change)), 'trip-1');
    assert.deepEqual([d.datetime, d.certainty], ['2027-01-14T18:00', 'calculated']);
  }
});

test('決める日: 料金が上がるのが出発後なら使わず、仮の日付にする', () => {
  // 3泊目(1/18)の小屋だけ、前日(1/17)から上がる。その前日は出発日(1/16)なので「行くかやめるか」には遅い
  const state = setHutPolicy({ type: 'tiers', tiers: [{ minDaysBefore: 2, percent: 0 }, { minDaysBefore: 0, percent: 50 }], note: '' }, (trip) => {
    withoutJr(trip);
    trip.reservations[0].date = '2027-01-18';
  });
  const d = core.decisionDate(state, 'trip-1');
  assert.deepEqual([d.datetime, d.certainty], ['2027-01-13T18:00', 'provisional']);
});

test('決める日: 予約していないバスや車は「規定が未確認」に数えず、予約したら数える', () => {
  const withBus = (status) => core.decisionDate(setHutPolicy(TIERED_POLICY, (trip) => {
    trip.reservations.push(makeReservation({ id: 'res-bus', kind: 'transport', label: 'バス', status }));
  }), 'trip-1');
  assert.equal(withBus('not_booked').certainty, 'calculated');
  assert.equal(withBus('booked_paid').certainty, 'provisional');
  assert.match(withBus('booked_paid').reason, /バスのキャンセル規定が未確認/);
});

test('決める日: 出発日や山行が分からなければ、日時なし・要確認', () => {
  const noDate = exampleState((trip) => { trip.departDate = ''; trip.reservations = []; });
  for (const d of [core.decisionDate(noDate, 'trip-1'), core.decisionDate(exampleState(), 'なし'), core.decisionDate(null, 'trip-1')]) {
    assert.deepEqual([d.datetime, d.certainty, d.certaintyLabel], [null, 'unknown', '要確認']);
    assert.ok(d.reason);
  }
});

test('決める日はやること一覧にも同じ内容で入り、全部取り消したら不要になる', () => {
  const state = setHutPolicy(TIERED_POLICY);
  const d = core.decisionDate(state, 'trip-1');
  const t = pick(core.generateTasks(state, NOW), { kind: 'decision' });
  assert.deepEqual([t.datetime, t.certainty, t.detail, t.status], [d.datetime, d.certainty, d.reason, 'todo']);
  const off = exampleState((trip) => { for (const r of trip.reservations) r.status = 'cancelled'; });
  assert.equal(pick(core.generateTasks(off, NOW), { kind: 'decision' }).status, 'not_needed');
});

// ───────────────────────── いまやめるといくらか ─────────────────────────

const estimate = (state, now) => core.cancellationEstimate(state, 'trip-1', now);
const jrOnly = (price) => exampleState((trip) => {
  trip.reservations = [{ ...trip.reservations[1], price }];
});

test('キャンセル料: JRの既定は2日前まで340円、前日から30%（最低340円）', () => {
  const amount = (price, now) => estimate(jrOnly(price), now).items[0].amount;
  assert.equal(amount(6000, NOW), 340);
  assert.equal(amount(6000, '2027-01-14T23:59'), 340); // 2日前の終わりまで
  assert.equal(amount(6000, '2027-01-15T00:00'), 1800); // 前日になった瞬間から
  assert.equal(amount(6000, '2027-01-16T06:00'), 1800); // 当日
  assert.equal(amount(1000, '2027-01-15T09:00'), 340); // 30%は300円だが最低340円
  assert.equal(amount(5555, '2027-01-15T09:00'), 1666); // 1666.5円は切り捨て
});

test('キャンセル料: JRの金額が未入力でも、340円の時期は分かる。30%の時期は要確認', () => {
  assert.equal(estimate(jrOnly(null), NOW).items[0].amount, 340);
  for (const price of [null, undefined, '', 0, '高い']) {
    const e = estimate(jrOnly(price), '2027-01-15T09:00');
    assert.deepEqual([e.items[0].amount, e.items[0].unknown, e.totalKnown, e.hasUnknown], [null, true, 0, true]);
    assert.match(e.items[0].note, /金額が未入力/);
  }
});

test('キャンセル料: 例の山行では、分かる分(680円)だけを合計し、小屋は要確認と示す', () => {
  const e = estimate(exampleState(), NOW);
  assert.deepEqual(e.items.map((x) => [x.reservationId, x.label, x.amount, x.unknown]), [
    ['res-hut', '高見石小屋', null, true],
    ['res-out', 'JR往路', 340, false],
    ['res-back', 'JR復路', 340, false]
  ]);
  assert.equal(e.totalKnown, 680);
  assert.equal(e.hasUnknown, true);
  assert.deepEqual(e.toCancel, ['res-hut', 'res-out', 'res-back']);
  assert.deepEqual(Object.keys(e).sort(), ['hasUnknown', 'items', 'toCancel', 'totalKnown']);
  assert.deepEqual(Object.keys(e.items[0]).sort(), ['amount', 'label', 'note', 'reservationId', 'unknown']);
  assert.ok(e.items.every((x) => x.note));
});

test('キャンセル料: 小屋の段階どおりに変わる（段階の並び順によらない）', () => {
  for (const tiers of [TIERED_POLICY.tiers, [...TIERED_POLICY.tiers].reverse()]) {
    const state = setHutPolicy({ type: 'tiers', tiers, note: '' }, (trip) => { withoutJr(trip); trip.reservations[0].price = 12000; });
    const amount = (now) => estimate(state, now).items[0].amount;
    assert.equal(amount('2027-01-08T23:59'), 0); // 8日前
    assert.equal(amount('2027-01-09T00:00'), 2400); // 7日前から20%
    assert.equal(amount('2027-01-14T12:00'), 2400); // 2日前
    assert.equal(amount('2027-01-15T12:00'), 6000); // 前日50%
    assert.equal(amount('2027-01-16T12:00'), 12000); // 当日100%
  }
});

test('キャンセル料: free / none は0円、予約ごとの規定は小屋・JRの既定より優先', () => {
  for (const type of ['free', 'none']) {
    const e = estimate(setHutPolicy({ type, tiers: [], note: '' }, withoutJr), NOW);
    assert.deepEqual([e.items[0].amount, e.items[0].unknown, e.totalKnown, e.hasUnknown], [0, false, 0, false]);
    assert.deepEqual(e.toCancel, ['res-hut']); // 0円でも取り消しの連絡は必要
  }
  const own = exampleState((trip) => {
    trip.reservations[0].cancelPolicy = { type: 'tiers', tiers: [{ minDaysBefore: 0, fixedYen: 1000 }], note: '' };
    trip.reservations[1].cancelPolicy = { type: 'free', tiers: [], note: '' };
    trip.reservations[2].cancelPolicy = { type: 'unknown', tiers: [], note: '' };
  });
  assert.deepEqual(estimate(own, NOW).items.map((x) => x.amount), [1000, 0, null]);
});

test('キャンセル料: 規定に穴や矛盾があれば、都合よく計算せず要確認にする', () => {
  const amount = (tiers, now = '2027-01-15T09:00') => {
    const e = estimate(setHutPolicy({ type: 'tiers', tiers, note: '' }, (trip) => { withoutJr(trip); trip.reservations[0].price = 10000; }), now);
    assert.equal(e.items[0].unknown, e.items[0].amount === null);
    return e.items[0].amount;
  };
  assert.equal(amount([{ minDaysBefore: 0, percent: 50 }]), 5000); // 比較用の正常な規定
  assert.equal(amount([]), null);
  assert.equal(amount([{ minDaysBefore: 3, percent: 0 }]), null); // 2日前以降が未入力
  assert.equal(amount([{ minDaysBefore: 0 }]), null);
  assert.equal(amount([{ minDaysBefore: null, percent: 50 }]), null);
  assert.equal(amount([{ minDaysBefore: 0, percent: '半額' }]), null);
  assert.equal(amount([{ minDaysBefore: 0, percent: 150 }]), null);
  assert.equal(amount([{ minDaysBefore: 0, fixedYen: -1 }]), null);
  assert.equal(amount([{ minDaysBefore: 0, fixedYen: '千円', percent: 50 }]), null); // 読める方だけで計算しない
  assert.equal(amount([{ minDaysBefore: 0, percent: 50, minYen: '千円' }]), null);
  assert.equal(amount([{ minDaysBefore: 0, fixedYen: 1000, percent: 50 }]), null); // どちらか不明
  assert.equal(amount([{ minDaysBefore: 0, percent: 50 }, { minDaysBefore: 0, percent: 80 }]), null); // 同じ日が2つ
  assert.equal(amount([{ minDaysBefore: 0, percent: 50 }], '読めない日時'), null);
  const [past] = estimate(jrOnly(6000), '2027-01-17T09:00').items;
  assert.equal(past.amount, null);
  assert.match(past.note, /利用日を過ぎている/);
});

test('取り消す予約: 申し込み中・予約済み・計画外を含み、未予約と取り消し済みは含めない', () => {
  const statuses = ['not_booked', 'applied', 'booked_unpaid', 'booked_paid', 'cancelled'];
  const state = exampleState((trip) => {
    trip.reservations = [false, true].flatMap((orphaned) => statuses.map((status) => makeReservation({
      id: `${orphaned ? 'out' : 'in'}-${status}`, kind: 'jr', label: 'JR', status, orphaned
    })));
  });
  const e = estimate(state, NOW);
  const expected = ['in-applied', 'in-booked_unpaid', 'in-booked_paid', 'out-applied', 'out-booked_unpaid', 'out-booked_paid'];
  assert.deepEqual(e.toCancel, expected);
  assert.deepEqual(e.items.map((x) => x.reservationId), expected);
  assert.equal(e.totalKnown, 340 * 6);
  assert.match(e.items[3].note, /計画から外れた/);
});

test('キャンセル料: 山行が無い・データが壊れているときは空の結果', () => {
  for (const [state, id] of [[exampleState(), 'なし'], [null, 'trip-1'], [{ trips: 'x' }, 'trip-1'], [exampleState(), undefined]]) {
    assert.deepEqual(core.cancellationEstimate(state, id, NOW), { items: [], totalKnown: 0, hasUnknown: false, toCancel: [] });
  }
});

// ───────────────────────── 計画と予約の突き合わせ ─────────────────────────

/** trip を edit で編集して突き合わせる。入力の不変と「予約が消えない」ことを毎回確かめる。 */
function editAndSync(trip, edit, huts = exampleState().huts) {
  const edited = copy(trip);
  if (edit) edit(edited);
  const before = JSON.stringify(edited);
  const synced = core.syncReservations(deepFreeze(edited), huts);
  assert.equal(JSON.stringify(edited), before, '入力を書き換えていない');
  assert.notEqual(synced, edited);
  for (const r of edited.reservations || []) assert.ok(byId(synced.reservations, r.id), `予約 ${r.id} が消えていない`);
  return synced;
}
const exampleTrip = (edit) => exampleState(edit).trips[0];

test('突き合わせ: 計画に予約が無ければ「未予約」を作り、相互に結びつける', () => {
  const synced = editAndSync(exampleTrip((trip) => {
    trip.reservations = [];
    trip.stays[0].reservationId = null;
    trip.transports.push({ id: 'tr-bus', kind: 'bus', label: '白駒池行きバス', date: '2027-01-16', direction: '往路', reservationId: null });
  }));
  assert.deepEqual(synced.reservations.map((r) => [r.kind, r.refId, r.label, r.date, r.hutId, r.status, r.orphaned]), [
    ['hut', 'stay-1', '高見石小屋', '2027-01-16', 'hut-takamiishi', 'not_booked', false],
    ['jr', 'tr-out', 'JR往路', '2027-01-16', null, 'not_booked', false],
    ['jr', 'tr-back', 'JR復路', '2027-01-17', null, 'not_booked', false],
    ['transport', 'tr-bus', '白駒池行きバス', '2027-01-16', null, 'not_booked', false]
  ]);
  assert.deepEqual(Object.keys(synced.reservations[0]).sort(), Object.keys(makeReservation()).sort());
  assert.deepEqual([...synced.stays, ...synced.transports].map((x) => x.reservationId), synced.reservations.map((r) => r.id));
  assert.ok(synced.reservations.every((r) => r.price === null && r.paymentDeadline === null));
});

test('突き合わせ: 名前の無い交通は種類と方向で呼び、予約に付いている名前は消さない', () => {
  const synced = editAndSync(exampleTrip(), (trip) => {
    for (const t of trip.transports) t.label = '';
    byId(trip.reservations, 'res-back').label = 'あずさ';
    trip.reservations = trip.reservations.filter((r) => r.id !== 'res-out');
    trip.transports.push({ id: 'tr-bus', kind: 'bus', label: '', date: '2027-01-17', direction: '復路', reservationId: null });
  });
  assert.deepEqual(synced.transports.map((t) => byId(synced.reservations, t.reservationId).label), ['JR往路', 'あずさ', 'バス復路']);
  const renamed = editAndSync(synced, (trip) => { trip.transports[0].label = '特急1号'; });
  assert.equal(byId(renamed.reservations, renamed.transports[0].reservationId).label, '特急1号');
});

test('突き合わせ: 変更が無ければ何も変わらず、2回かけても同じ', () => {
  const trip = exampleTrip();
  assert.deepEqual(editAndSync(trip), trip);
  const once = editAndSync(trip, (t) => { t.stays[0].hutId = 'hut-other'; });
  assert.deepEqual(editAndSync(once), once);
});

test('突き合わせ: 日付を変えても予約は消えず、状態・金額・期限を保って日付だけ追随する', () => {
  const start = exampleTrip((trip) => {
    Object.assign(trip.reservations[0], { price: 12000, paidAmount: 12000, note: '窓側' });
    Object.assign(trip.reservations[1], { price: 6000 });
  });
  const synced = editAndSync(start, (trip) => {
    trip.departDate = '2027-01-23';
    trip.stays[0].date = '2027-01-23';
    trip.transports[0].date = '2027-01-23';
    trip.transports[1].date = '2027-01-24';
  });
  const expected = copy(start.reservations);
  expected[0].date = '2027-01-23';
  expected[1].date = '2027-01-23';
  expected[2].date = '2027-01-24';
  assert.deepEqual(synced.reservations, expected);
});

test('突き合わせ: 小屋を変えると元の予約は計画外として残り、新しい小屋は未予約から始まる', () => {
  const start = exampleTrip((trip) => { trip.reservations[0].paymentDeadline = '2027-01-05T17:00'; });
  const synced = editAndSync(start, (trip) => { trip.stays[0].hutId = 'hut-other'; });
  const old = byId(synced.reservations, 'res-hut');
  assert.deepEqual([old.status, old.label, old.hutId, old.date, old.orphaned], ['booked_paid', '高見石小屋', 'hut-takamiishi', '2027-01-16', true]);
  assert.match(old.orphanReason, /別の小屋/);
  const fresh = byId(synced.reservations, synced.stays[0].reservationId);
  assert.deepEqual([fresh.status, fresh.label, fresh.hutId, fresh.price, fresh.orphaned], ['not_booked', '別の小屋', 'hut-other', null, false]);
  assert.equal(synced.reservations.length, 4);

  // 取り消し忘れを防ぐ: 計画外の予約も「取り消す予約」に残る
  const state = deepFreeze({ version: 1, huts: exampleState().huts, trips: [synced] });
  assert.deepEqual(core.cancellationEstimate(state, 'trip-1', NOW).toCancel, ['res-hut', 'res-out', 'res-back']);
  assert.equal(pick(core.generateTasks(state, NOW), { kind: 'hut_open' }).status, 'todo');
});

test('計画外になった予約の支払期限は、それと分かる題名でやることに残る', () => {
  const start = exampleTrip((trip) => Object.assign(trip.reservations[0], { status: 'booked_unpaid', paymentDeadline: '2027-01-05T17:00' }));
  const synced = editAndSync(start, (trip) => { trip.stays[0].hutId = 'hut-other'; });
  const state = deepFreeze({ version: 1, huts: exampleState().huts, trips: [synced] });
  const t = pick(core.generateTasks(state, NOW), { kind: 'payment_deadline', reservationId: 'res-hut' });
  assert.deepEqual([t.datetime, t.status, t.hutId], ['2027-01-05T17:00', 'todo', 'hut-takamiishi']);
  assert.match(t.title, /計画外/);
  assert.match(t.title, /高見石小屋/);
  assert.match(t.detail, /計画から外れた予約です。宿泊先が「別の小屋」に変わりました。不要なら取り消し/);
  // 画面は orphanReason の後ろに文章を続けて表示するので、理由は「。」で終わる文にする
  const gone = editAndSync(start, (trip) => { trip.stays = []; trip.transports[0].kind = 'bus'; trip.transports.pop(); });
  for (const r of gone.reservations.filter((x) => x.orphaned)) assert.match(r.orphanReason, /。$/);
});

test('突き合わせ: 元の小屋に戻すと、支払い済みのまま計画に戻る', () => {
  const changed = editAndSync(exampleTrip(), (trip) => { trip.stays[0].hutId = 'hut-other'; });
  const back = editAndSync(changed, (trip) => { trip.stays[0].hutId = 'hut-takamiishi'; });
  const r = byId(back.reservations, 'res-hut');
  assert.deepEqual([r.status, r.orphaned, r.orphanReason, r.refId], ['booked_paid', false, '', 'stay-1']);
  assert.equal(back.stays[0].reservationId, 'res-hut');
  assert.equal(back.reservations.filter((x) => x.kind === 'hut' && !x.orphaned).length, 1);
});

test('突き合わせ: 取り消した後で元の小屋に戻したら、取り直しが必要なので未予約から始める', () => {
  const changed = editAndSync(exampleTrip(), (trip) => { trip.stays[0].hutId = 'hut-other'; });
  const back = editAndSync(changed, (trip) => {
    byId(trip.reservations, 'res-hut').status = 'cancelled';
    trip.stays[0].hutId = 'hut-takamiishi';
  });
  assert.deepEqual([byId(back.reservations, 'res-hut').status, byId(back.reservations, 'res-hut').orphaned], ['cancelled', true]);
  const state = deepFreeze({ version: 1, huts: exampleState().huts, trips: [back] });
  assert.equal(pick(core.generateTasks(state, NOW), { kind: 'hut_open' }).status, 'todo');
  // 計画に残したまま取り消しただけなら、勝手に未予約へ戻さない
  const kept = editAndSync(exampleTrip((trip) => { trip.reservations[0].status = 'cancelled'; }));
  assert.deepEqual([kept.reservations.length, kept.reservations[0].status, kept.reservations[0].orphaned], [3, 'cancelled', false]);
});

test('突き合わせ: 計画外になった理由は、後で計画がさらに変わっても最初のものを保つ', () => {
  const changed = editAndSync(exampleTrip(), (trip) => { trip.stays[0].hutId = 'hut-other'; });
  const removed = editAndSync(changed, (trip) => { trip.stays = []; });
  assert.match(byId(removed.reservations, 'res-hut').orphanReason, /別の小屋/);
});

test('突き合わせ: 計画から消した宿泊・交通の予約は残り、同じ日で入れ直すと（idが新しくても）戻る', () => {
  const removed = editAndSync(exampleTrip(), (trip) => { trip.stays = []; trip.transports.splice(0, 1); });
  assert.deepEqual(removed.reservations.map((r) => [r.id, r.status, r.orphaned]), [
    ['res-hut', 'booked_paid', true], ['res-out', 'booked_unpaid', true], ['res-back', 'applied', false]
  ]);
  assert.ok(removed.reservations.filter((r) => r.orphaned).every((r) => r.orphanReason));

  const back = editAndSync(removed, (trip) => {
    trip.stays.push({ id: 'stay-new', date: '2027-01-16', hutId: 'hut-takamiishi', reservationId: null });
    trip.transports.push({ id: 'tr-new', kind: 'jr', label: 'JR往路', date: '2027-01-16', direction: '往路', reservationId: null });
  });
  assert.equal(back.reservations.length, 3);
  assert.ok(back.reservations.every((r) => !r.orphaned));
  assert.deepEqual([back.stays[0].reservationId, byId(back.reservations, 'res-hut').refId], ['res-hut', 'stay-new']);
  assert.equal(byId(back.reservations, 'res-out').refId, 'tr-new');

  // 日が違えば別の予約かもしれないので、勝手に「予約済み」へ戻さない
  const otherDay = editAndSync(removed, (trip) => {
    trip.stays.push({ id: 'stay-new', date: '2027-01-17', hutId: 'hut-takamiishi', reservationId: null });
  });
  assert.equal(byId(otherDay.reservations, 'res-hut').orphaned, true);
  assert.equal(byId(otherDay.reservations, otherDay.stays[0].reservationId).status, 'not_booked');

  // 同じ日のJRでも、名前が違えば別のきっぷ
  const otherTrain = editAndSync(removed, (trip) => {
    trip.transports.push({ id: 'tr-new', kind: 'jr', label: '別の特急', date: '2027-01-16', direction: '往路', reservationId: null });
  });
  assert.equal(byId(otherTrain.reservations, 'res-out').orphaned, true);
  assert.equal(byId(otherTrain.reservations, byId(otherTrain.transports, 'tr-new').reservationId).status, 'not_booked');
});

test('突き合わせ: JRをバスに変えると別の予約になり、JRに戻すと復活する', () => {
  const bus = editAndSync(exampleTrip(), (trip) => { trip.transports[0].kind = 'bus'; });
  assert.deepEqual([byId(bus.reservations, 'res-out').orphaned, byId(bus.reservations, 'res-out').status], [true, 'booked_unpaid']);
  const fresh = byId(bus.reservations, bus.transports[0].reservationId);
  assert.deepEqual([fresh.kind, fresh.status], ['transport', 'not_booked']);
  const jr = editAndSync(bus, (trip) => { trip.transports[0].kind = 'jr'; });
  assert.equal(jr.transports[0].reservationId, 'res-out');
  assert.equal(byId(jr.reservations, 'res-out').orphaned, false);
});

test('突き合わせ: 複数の泊や行の複製があっても、予約を取り違えない', () => {
  const twoNights = exampleTrip((trip) => {
    trip.nights = 2;
    trip.stays.push({ id: 'stay-2', date: '2027-01-17', hutId: 'hut-takamiishi', reservationId: 'res-hut2' });
    trip.reservations.push(makeReservation({ id: 'res-hut2', refId: 'stay-2', label: '高見石小屋', date: '2027-01-17', hutId: 'hut-takamiishi', status: 'applied' }));
  });
  const swapped = editAndSync(twoNights, (trip) => trip.stays.reverse());
  assert.deepEqual(swapped.stays.map((s) => [s.id, s.reservationId]), [['stay-2', 'res-hut2'], ['stay-1', 'res-hut']]);

  // 予約への参照ごと複製された行が前に入っても、支払い済みは元の泊のもの
  const copied = editAndSync(exampleTrip(), (trip) => {
    trip.stays.unshift({ ...trip.stays[0], id: 'stay-copy', date: '2027-01-15' });
  });
  assert.equal(byId(copied.stays, 'stay-1').reservationId, 'res-hut');
  assert.equal(byId(copied.reservations, 'res-hut').date, '2027-01-16');
  assert.equal(byId(copied.reservations, byId(copied.stays, 'stay-copy').reservationId).status, 'not_booked');

  // 複製したうえで元の泊の小屋を変えても、支払い済みは複製した泊（別の日）へ移らない
  const moved = editAndSync(exampleTrip(), (trip) => {
    trip.stays.push({ ...trip.stays[0], id: 'stay-copy', date: '2027-01-17' });
    trip.stays[0].hutId = 'hut-other';
  });
  assert.equal(byId(moved.reservations, 'res-hut').orphaned, true);
  assert.equal(byId(moved.reservations, byId(moved.stays, 'stay-copy').reservationId).status, 'not_booked');
});

test('突き合わせ: 小屋が未選択の泊には予約を作らず、外れた予約は残す', () => {
  const synced = editAndSync(exampleTrip(), (trip) => { trip.stays[0].hutId = null; });
  assert.equal(synced.stays[0].reservationId, null);
  assert.equal(synced.reservations.length, 3);
  assert.equal(byId(synced.reservations, 'res-hut').orphaned, true);
  const state = deepFreeze({ version: 1, huts: exampleState().huts, trips: [synced] });
  assert.equal(core.generateTasks(state, NOW).filter((t) => t.kind === 'hut_open').length, 0);
  const back = editAndSync(synced, (trip) => { trip.stays[0].hutId = 'hut-takamiishi'; });
  assert.equal(byId(back.reservations, 'res-hut').orphaned, false);
});

// ───────────────────────── 候補日の期日 ─────────────────────────

test('候補日: 山行全体を同じ日数ずらし、未予約として計算する', () => {
  const state = exampleState((trip) => {
    trip.customTasks = [{ id: 'c1', title: 'アイゼンを借りる', datetime: '2027-01-10T12:00', done: false, note: '' }];
  });
  const before = JSON.stringify(state);
  const tasks = core.generateAltTasks(state, 'trip-1', '2027-02-06', NOW); // 21日後ろ
  assert.equal(JSON.stringify(state), before, '元の state は変わらない');
  assert.deepEqual(tasks.map((t) => [t.datetime, t.kind, t.status, t.certainty]), [
    ['2026-12-01T08:00', 'hut_open', 'todo', 'calculated'],
    ['2026-12-30T14:00', 'jr_pre', 'todo', 'calculated'],
    ['2026-12-31T14:00', 'jr_pre', 'todo', 'calculated'],
    ['2027-01-06T10:00', 'jr_release', 'todo', 'calculated'],
    ['2027-01-07T10:00', 'jr_release', 'todo', 'calculated'],
    ['2027-01-31T12:00', 'custom', 'todo', 'estimate'],
    ['2027-02-04T18:00', 'decision', 'todo', 'provisional'],
    ['2027-02-05T18:00', 'pre_check', 'todo', 'estimate'],
    ['2027-02-07T20:00', 'descent_contact', 'todo', 'estimate']
  ]);
  assert.equal(tasks[0].overdue, true); // 12/16時点で受付開始(12/1)を過ぎていて未予約
  assert.ok(tasks.every((t) => t.reservationId === null && t.tripId === 'trip-1'));
});

test('候補日: 元の計画のやることとidが重ならず、計画外の予約は持ち込まない', () => {
  const state = exampleState((trip) => Object.assign(trip.reservations[0], { orphaned: true, orphanReason: '変更', paymentDeadline: '2027-01-05T17:00' }));
  const alt = core.generateAltTasks(state, 'trip-1', '2027-01-23', NOW);
  const ids = [...core.generateTasks(state, NOW), ...alt].map((t) => t.id);
  assert.equal(new Set(ids).size, ids.length);
  assert.equal(alt.filter((t) => t.kind === 'payment_deadline').length, 0);
  assert.deepEqual(core.generateAltTasks(state, 'trip-1', '2027-01-23', NOW), alt);
});

test('候補日: 前倒しと月末でも、ルールをその日付に当てはめ直す', () => {
  const state = exampleState((trip, s) => {
    s.huts[1].rule.monthEndPolicy = 'next_month_first';
    trip.stays[0].hutId = 'hut-other';
  });
  const at = (altDate, kind) => core.generateAltTasks(state, 'trip-1', altDate, NOW).filter((t) => t.kind === kind)[0].datetime;
  assert.equal(at('2027-03-31', 'hut_open'), '2027-03-01T08:00');
  assert.equal(at('2027-03-31', 'jr_release'), '2027-03-01T10:00');
  assert.equal(at('2026-12-31', 'hut_open'), '2026-12-01T08:00');
});

test('候補日: 日付や山行が正しくなければ空', () => {
  for (const [id, date] of [['trip-1', '2027-02-30'], ['trip-1', ''], ['trip-1', null], ['なし', '2027-01-23']]) {
    assert.deepEqual(core.generateAltTasks(exampleState(), id, date, NOW), []);
  }
});

// ───────────────────────── バックアップ ─────────────────────────

/** 使える項目をひととおり埋めた state。 */
const fullState = () => exampleState((trip, state) => {
  state.huts[0].cancelPolicy = copy(TIERED_POLICY);
  Object.assign(state.huts[1], { price: 13000, phone: '000-0000-0000', officialUrl: 'https://example.com/', checkedAt: '' });
  trip.customTasks = [{ id: 'c1', title: '保険, 登山届; 確認', datetime: '2027-01-10T12:00', done: true, note: '1行目\n2行目' }];
  Object.assign(trip.reservations[1], { price: 6000, paidAmount: 0, cancelPolicy: { type: 'tiers', tiers: [{ minDaysBefore: 0, percent: 30, minYen: 340 }], note: '' } });
  trip.reservations.push(makeReservation({ id: 'res-old', label: '前の小屋', hutId: 'hut-gone', status: 'booked_paid', orphaned: true, orphanReason: '変更したため' }));
});

test('バックアップ: 書き出し → 読み込みで元のデータに戻る', () => {
  const state = fullState();
  const json = core.serializeBackup(state, '2026-12-16T15:00');
  assert.equal(JSON.parse(json).exportedAt, '2026-12-16T15:00');
  const result = core.parseBackup(json);
  assert.equal(result.error, undefined);
  assert.equal(result.ok, true);
  assert.deepEqual(result.state, state);
  assert.deepEqual(core.generateTasks(result.state, NOW), core.generateTasks(state, NOW));
  assert.deepEqual(core.parseBackup(`\uFEFF${json}`).state, state); // BOM付きでも読める
  assert.deepEqual(core.parseBackup(JSON.stringify(state)).state, state); // state だけのJSONも可
  assert.deepEqual(core.parseBackup(core.serializeBackup({ version: 1, huts: [], trips: [] })), { ok: true, state: { version: 1, huts: [], trips: [] } });
});

test('バックアップ: 壊れたファイルは、日本語の理由をつけて断る', () => {
  const good = core.serializeBackup(fullState(), NOW);
  const texts = {
    空: '', 空白だけ: '  \n', 途中で切れている: good.slice(0, good.length / 2), JSONでない: 'こんにちは',
    null: 'null', 配列: '[]', 数値: '1', 空のオブジェクト: '{}',
    別のアプリ: JSON.stringify({ ...JSON.parse(good), app: 'other' }),
    未来の版: JSON.stringify({ ...JSON.parse(good), backupVersion: 99 }),
    中身なし: core.serializeBackup(null), 未定義: core.serializeBackup(undefined)
  };
  for (const [name, source] of Object.entries(texts)) {
    const result = core.parseBackup(source);
    assert.equal(result.ok, false, name);
    assert.match(result.error, /[ぁ-ん]/, `${name}: 理由が日本語`);
    assert.equal(result.state, undefined, name);
  }
  for (const odd of [undefined, null, 1, {}, []]) assert.equal(core.parseBackup(odd).ok, false);
});

test('バックアップ: 中身の1か所でも壊れていれば断り、場所を示す', () => {
  const broken = {
    版が違う: (t, s) => { s.version = 2; },
    版が無い: (t, s) => { delete s.version; },
    小屋一覧が無い: (t, s) => { delete s.huts; },
    山行一覧が配列でない: (t, s) => { s.trips = {}; },
    小屋が文字列: (t, s) => { s.huts[0] = '小屋'; },
    小屋のidが無い: (t, s) => { delete s.huts[0].id; },
    小屋のidが重複: (t, s) => { s.huts[1].id = s.huts[0].id; },
    料金が文字: (t, s) => { s.huts[0].price = '高い'; },
    料金がマイナス: (t, s) => { s.huts[0].price = -1; },
    電話番号が数値: (t, s) => { s.huts[0].phone = 9012345678; },
    確認日が不正: (t, s) => { s.huts[0].checkedAt = '2026-13-01'; },
    危険なリンク: (t, s) => { s.huts[0].officialUrl = ' java\nscript:alert(1)'; },
    ルールの種類が不正: (t, s) => { s.huts[0].rule.type = 'いつでも'; },
    ルールの月が範囲外: (t, s) => { s.huts[0].rule.month = 13; },
    ルールの時刻が不正: (t, s) => { s.huts[0].rule.time = '99:99'; },
    ルールが配列: (t, s) => { s.huts[0].rule = []; },
    規定の段階が配列でない: (t, s) => { s.huts[0].cancelPolicy.tiers = 'なし'; },
    規定の割合が文字: (t, s) => { s.huts[0].cancelPolicy.tiers[1].percent = '半額'; },
    ルールの年が文字: (t, s) => { s.huts[0].rule.seasonYear = '来年'; },
    出発日が実在しない: (t) => { t.departDate = '2027-02-30'; },
    泊数が小数: (t) => { t.nights = 1.5; },
    候補日が不正: (t) => { t.altDates = ['2027-01-23', '来週']; },
    宿泊が配列でない: (t) => { t.stays = 'なし'; },
    交通の種類が不正: (t) => { t.transports[0].kind = 'ufo'; },
    予約がnull: (t) => { t.reservations[0] = null; },
    予約の状態が不正: (t) => { t.reservations[0].status = 'paid'; },
    予約のidが重複: (t) => { t.reservations[1].id = t.reservations[0].id; },
    支払期限が不正: (t) => { t.reservations[1].paymentDeadline = '2026-12-20'; },
    計画外の印が文字: (t) => { t.reservations[1].orphaned = 'true'; },
    やることの日時が不正: (t) => { t.customTasks[0].datetime = '2027-01-10T24:00'; }
  };
  for (const [name, edit] of Object.entries(broken)) {
    const state = copy(fullState());
    edit(state.trips[0], state);
    const result = core.parseBackup(core.serializeBackup(state, NOW));
    assert.equal(result.ok, false, name);
    assert.match(result.error, /[ぁ-ん]/, name);
  }
  const state = copy(fullState());
  state.trips[0].departDate = '2027-02-30';
  assert.match(core.parseBackup(core.serializeBackup(state)).error, /高見石小屋泊.*出発日/);
});

test('バックアップ: 画面で入力できてしまう打ち間違いがあっても、全体は必ず読み戻せる（計算は要確認）', () => {
  const state = copy(fullState());
  const [trip] = state.trips;
  // 規定の自由入力欄: 「-1日前まで150%」「2.5日前まで（数字でない金額 = NaN）」
  state.huts[0].cancelPolicy.tiers = [{ minDaysBefore: -1, percent: 150 }, { minDaysBefore: 2.5, fixedYen: NaN }];
  Object.assign(state.huts[1].rule, { type: 'season_fixed', month: 3, day: 18, seasonYear: 26, confirmedForSeasonYear: -1 });
  trip.customTasks[0].datetime = '0027-01-10T12:00'; // 年を2桁で入力
  trip.reservations[1].paymentDeadline = '20277-01-10T12:00'; // 年の桁が多い
  const result = core.parseBackup(core.serializeBackup(state, NOW));
  assert.equal(result.error, undefined);
  assert.deepEqual(result.state, copy(state));

  const tasks = core.generateTasks(result.state, NOW);
  assert.equal(pick(tasks, { kind: 'custom' }).certainty, 'unknown');
  assert.equal(pick(tasks, { kind: 'payment_deadline' }).certainty, 'unknown');
  assert.equal(estimate(result.state, NOW).items[0].amount, null);
  assert.notEqual(core.hutBookingOpen(result.state.huts[1], '2027-08-10').certainty, 'confirmed');
});

test('バックアップ: 足りない項目は「空」で補い、契約に無い項目は残す。値は作らない', () => {
  const { ok, state } = core.parseBackup(JSON.stringify({
    version: 1, setting: { big: true }, huts: [{ id: 'h', name: '新しい小屋', memo2: '独自' }], trips: [{ id: 't', title: '計画中' }]
  }));
  assert.equal(ok, true);
  assert.deepEqual(state.setting, { big: true });
  assert.equal(state.huts[0].memo2, '独自');
  assert.deepEqual([state.huts[0].phone, state.huts[0].price, state.huts[0].rule.type, state.huts[0].cancelPolicy.type], ['', null, 'unknown', 'unknown']);
  assert.deepEqual([state.trips[0].stays, state.trips[0].reservations, state.trips[0].altDates, state.trips[0].departDate], [[], [], [], '']);
  assert.ok(core.generateTasks(state, NOW).every((t) => t.certainty === 'unknown'));
});

test('バックアップ: 仕込まれた __proto__ で他のデータを汚さない', () => {
  const trap = '"__proto__":{"polluted":1}';
  const { ok, state } = core.parseBackup(`{"version":1,"huts":[{"id":"h",${trap}}],"trips":[{"id":"t",${trap}}],${trap}}`);
  assert.equal(ok, true);
  for (const target of [state, state.huts[0], state.trips[0], {}]) assert.equal(target.polluted, undefined);
});

// ───────────────────────── カレンダー書き出し ─────────────────────────

/** 折り返しを戻し、予定ごとに { 項目名: 値 } にする。 */
function readIcs(ics) {
  const lines = ics.replace(/\r\n /g, '').split('\r\n');
  const events = [];
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') events.push({});
    else if (events.length && /^[A-Z]+:/.test(line)) events[events.length - 1][line.slice(0, line.indexOf(':'))] = line.slice(line.indexOf(':') + 1);
  }
  return events;
}
const icsTask = (o) => ({
  id: 'trip-1:custom:c1', title: '題名', detail: '説明', tripTitle: '山行', datetime: '2026-11-02T08:00', certainty: 'confirmed', status: 'todo', ...o
});

test('ICS: 改行はすべてCRLFで、日本時間をUTCに直し、終了は30分後', () => {
  const ics = core.buildICS(core.generateTasks(exampleState(), NOW), '山の段取り', NOW);
  assert.equal(ics.replace(/\r\n/g, '').search(/[\r\n]/), -1, 'CRLF以外の改行が無い');
  assert.ok(ics.startsWith('BEGIN:VCALENDAR\r\nVERSION:2.0\r\n'));
  assert.ok(ics.endsWith('END:VCALENDAR\r\n'));
  const events = readIcs(ics);
  assert.equal(events.length, 9);
  assert.equal(events[0].SUMMARY, '高見石小屋 予約受付開始');
  assert.equal(events[0].DTSTART, '20261101T230000Z'); // 11/2 8:00 JST = 11/1 23:00 UTC
  assert.equal(events[0].DTEND, '20261101T233000Z');
  assert.equal(events[0].DTSTAMP, '20261216T060000Z');
  assert.match(events[0].DESCRIPTION, /ルールから計算した日/);
  assert.equal((ics.match(/BEGIN:VEVENT/g) || []).length, (ics.match(/END:VEVENT/g) || []).length);
});

test('ICS: 年またぎ・うるう日のUTC変換', () => {
  const at = (datetime) => readIcs(core.buildICS([icsTask({ datetime })], '', NOW))[0];
  assert.deepEqual([at('2027-01-01T00:30').DTSTART, at('2027-01-01T00:30').DTEND], ['20261231T153000Z', '20261231T160000Z']);
  assert.equal(at('2028-03-01T08:59').DTSTART, '20280229T235900Z');
  assert.equal(at('2027-03-01T09:00').DTSTART, '20270301T000000Z');
});

test('ICS: 記号と改行をエスケープし、75オクテット以内で文字を壊さず折り返す', () => {
  const title = 'カンマ,セミコロン;円記号\\と、とても長い題名'.repeat(4) + '🏔️';
  const ics = core.buildICS([icsTask({ title, detail: '1行目\n2行目\r\n3行目\u0007' })], '予定, 山', NOW);
  for (const line of ics.split('\r\n')) assert.ok(Buffer.byteLength(line, 'utf8') <= 75, line);
  assert.ok(!ics.includes('\uFFFD') && Buffer.from(ics, 'utf8').toString('utf8') === ics);
  const [event] = readIcs(ics);
  assert.equal(event.SUMMARY, title.replace(/\\/g, '\\\\').replace(/;/g, '\\;').replace(/,/g, '\\,'));
  assert.ok(event.DESCRIPTION.startsWith('1行目\\n2行目\\n3行目'));
  assert.doesNotMatch(ics.replace(/\r\n/g, ''), /[\u0000-\u001f\u007f]/, '制御文字が残っていない');
  assert.ok(ics.includes('X-WR-CALNAME:予定\\, 山\r\n'));
});

test('ICS: 日時の無いものは載せず、UIDは毎回同じで重複しない。仮の日付は件名で分かる', () => {
  const tasks = [icsTask(), icsTask(), icsTask({ id: 'なし', datetime: null }), icsTask({ id: '候補:日', certainty: 'provisional_prev_season' })];
  const events = readIcs(core.buildICS(tasks, undefined, NOW));
  assert.equal(events.length, 3);
  assert.equal(new Set(events.map((e) => e.UID)).size, 3);
  assert.deepEqual(readIcs(core.buildICS(tasks, undefined, '2027-01-01T00:00')).map((e) => e.UID), events.map((e) => e.UID));
  assert.ok(events.every((e) => /^[\x21-\x7e]+$/.test(e.UID)));
  assert.deepEqual(events.map((e) => e.SUMMARY), ['題名', '題名', '題名（仮）']);
  for (const odd of [null, undefined, 'x', [null, 1, {}]]) assert.equal(readIcs(core.buildICS(odd, null, NOW)).length, 0);
});

// ───────────────────────── 小屋情報の古さ ─────────────────────────

test('小屋情報の古さ: ちょうど180日前はまだ新しく、181日前から古い', () => {
  const stale = (checkedAt, now, days) => core.isStaleHut(deepFreeze(makeHut({ checkedAt })), now, days);
  assert.equal(stale('2026-06-19', '2026-12-16'), false); // 180日前
  assert.equal(stale('2026-06-18', '2026-12-16'), true); // 181日前
  assert.equal(stale('2026-06-18', '2026-12-16T15:00'), true); // 日時で渡してもよい
  assert.equal(stale('2026-12-01', '2026-12-16', 15), false);
  assert.equal(stale('2026-12-01', '2026-12-16', 14), true);
  assert.equal(stale('2026-12-26', '2026-12-16'), false); // 基準日より後に確認した情報は古くない
  for (const odd of [null, undefined, NaN, -1]) assert.equal(stale('2026-06-19', '2026-12-16', odd), false, '不正な日数は180日扱い');
  for (const odd of ['', null, undefined, '2026年6月', '2026-02-30']) assert.equal(stale(odd, '2026-12-16'), true);
  assert.equal(core.isStaleHut(null, '2026-12-16'), true);
  assert.equal(stale('2026-12-01', '読めない日付'), true);
});

// ───────────────────────── 日付の計算と表示 ─────────────────────────

test('日付の判定: 実在する日付だけを受け付ける', () => {
  for (const ok of ['2027-01-16', '2028-02-29', '2000-02-29', '2026-12-31']) assert.equal(core.isValidDateStr(ok), true, ok);
  const bad = ['2027-02-30', '2027-02-29', '2100-02-29', '2027-13-01', '2027-00-10', '2027-04-31', '2027-1-6', '2027/01/16',
    '2027-01-16T10:00', '2027-01-16\n', ' 2027-01-16', '０２０２７-01-16', '0002-01-16', '', null, undefined, 20270116, {}, []];
  for (const s of bad) assert.equal(core.isValidDateStr(s), false, String(s));
});

test('日付の加算・差・曜日と、不正な入力', () => {
  assert.equal(core.addDays('2026-12-31', 1), '2027-01-01');
  assert.equal(core.addDays('2027-03-01', -1), '2027-02-28');
  assert.equal(core.addDays('2028-02-28', 1), '2028-02-29');
  assert.equal(core.addDays('2027-01-16', 0), '2027-01-16');
  assert.equal(core.diffDays('2027-01-16', '2026-12-16'), 31);
  assert.equal(core.diffDays('2026-12-16', '2027-01-16'), -31);
  assert.equal(core.weekday('2027-01-16'), 6);
  assert.equal(core.weekday('2026-11-01'), 0);
  assert.equal(core.weekday('1969-12-31'), 3);
  for (const [s, n] of [['2027-02-30', 1], ['', 1], [null, 1], ['2027-01-16', 1.5], ['2027-01-16', NaN], ['2027-01-16', '1'], ['2027-01-16', 1e12]]) {
    assert.equal(core.addDays(s, n), null);
  }
  assert.equal(core.diffDays('2027-01-16', 'x'), null);
  assert.equal(core.diffDays(undefined, '2027-01-16'), null);
  assert.equal(core.weekday('2027-02-30'), null);
});

test('日付の計算を、暦を1日ずつ進めた結果と突き合わせる（1995〜2105年の全日）', () => {
  // core.js とは別のやり方（月の長さだけを使って1日ずつ進める）で正解を作る
  const leap = (y) => (y % 400 === 0 ? true : y % 100 === 0 ? false : y % 4 === 0);
  let [y, m, d, wd, prev] = [1995, 1, 1, 0, null]; // 1995-01-01 は日曜
  for (let n = 0; y <= 2105; n++) {
    const s = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
    assert.equal(core.weekday(s), wd, s);
    assert.equal(core.addDays('1995-01-01', n), s);
    assert.equal(core.diffDays(s, '1995-01-01'), n);
    if (prev) assert.equal(core.addDays(s, -1), prev);
    prev = s;
    wd = (wd + 1) % 7;
    const length = [31, leap(y) ? 29 : 28, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31][m - 1];
    if (++d > length) { d = 1; if (++m > 12) { m = 1; y++; } }
  }
});

test('日本語の表示', () => {
  assert.equal(core.formatDateJa('2027-01-16'), '2027年1月16日（土）');
  assert.equal(core.formatDateTimeJa('2027-01-16T10:00'), '2027年1月16日（土）10:00');
  assert.equal(core.formatDateTimeJa('2026-11-02T08:00'), '2026年11月2日（月）08:00');
  for (const odd of ['2027-02-30', '2027-01-16T24:00', '', null, undefined, 5]) {
    assert.equal(core.formatDateJa(odd), '');
    assert.equal(core.formatDateTimeJa(odd), '');
  }
});

test('基準日時を省略したときだけ、実時刻の日本時間を使う', () => {
  const realNow = Date.now;
  Date.now = () => Date.UTC(2026, 11, 16, 15, 1); // 日本時間では 2026-12-17T00:01
  try {
    const hut = makeHut({ checkedAt: '2026-06-19' }); // 12/16なら180日前、12/17なら181日前
    assert.equal(core.isStaleHut(hut), true);
    assert.equal(core.isStaleHut(hut, '2026-12-16'), false);
    const custom = (datetime) => exampleState((trip) => { trip.customTasks = [{ id: 'c', title: 'x', datetime, done: false, note: '' }]; });
    const overdue = (datetime) => pick(core.generateTasks(custom(datetime)), { kind: 'custom' }).overdue;
    assert.equal(overdue('2026-12-17T00:00'), true);
    assert.equal(overdue('2026-12-17T00:01'), false);
    assert.equal(JSON.parse(core.serializeBackup(exampleState())).exportedAt, '2026-12-17T00:01');
    Date.now = () => Date.UTC(2027, 0, 14, 15, 0); // 日本時間では 1/15 0:00 → JRは30%の時期
    assert.equal(estimate(jrOnly(6000)).items[0].amount, 1800);
  } finally {
    Date.now = realNow;
  }
});

// ───────────────────────── 壊れた入力 ─────────────────────────

const GARBAGE = [undefined, null, '', 'x', '2027-02-30', 0, -1, 1.5, NaN, Infinity, true, [], [null], {}, { id: 1 }];

test('壊れた入力: どの関数に何を渡しても例外を投げない', () => {
  for (const [name, fn] of Object.entries(core)) {
    for (const a of GARBAGE) {
      for (const b of GARBAGE) {
        assert.doesNotThrow(() => fn(a, b, a, b), `${name}(${String(JSON.stringify(a))}, ${String(JSON.stringify(b))})`);
      }
    }
  }
});

test('壊れた入力: データのどこが壊れても例外を投げず、結果の形を保つ', () => {
  const paths = [];
  const walk = (v, at) => {
    if (at.length) paths.push(at);
    if (v !== null && typeof v === 'object') for (const key of Object.keys(v)) walk(v[key], [...at, key]);
  };
  const base = fullState();
  walk(base, []);
  assert.ok(paths.length > 150);

  // 壊す箇所までの経路だけを作り直す（残りは凍結済みの base を共有するので、全体の複製は要らない）
  const replaceAt = (v, [key, ...rest], junk) => {
    const next = Array.isArray(v) ? [...v] : { ...v };
    next[key] = rest.length > 0 ? replaceAt(v[key], rest, junk) : junk;
    return Object.freeze(next);
  };
  // buildICS はやることを1件ずつ独立に書き出す。同じ内容を通し直しても検査は増えないので、初出のものだけ渡す
  const exported = new Set();
  const firstSeen = (t) => {
    const key = JSON.stringify(t);
    return !exported.has(key) && Boolean(exported.add(key));
  };
  const statuses = new Set(['todo', 'done', 'not_needed']);
  for (const at of paths) {
    for (const junk of GARBAGE.map(deepFreeze)) {
      const state = replaceAt(base, at, junk);
      const label = `${at.join('.')} = ${String(JSON.stringify(junk))}`;
      assert.doesNotThrow(() => {
        const tasks = [...core.generateTasks(state, NOW), ...core.generateAltTasks(state, 'trip-1', '2027-01-23', NOW)];
        for (const t of tasks) {
          assert.ok(statuses.has(t.status));
          assert.ok(t.datetime === null ? t.certainty === 'unknown' && t.date === null : core.formatDateTimeJa(t.datetime) !== '');
        }
        core.buildICS(tasks.filter(firstSeen), 'x', NOW);
        const e =core.cancellationEstimate(state, 'trip-1', NOW);
        assert.equal(e.hasUnknown, e.items.some((x) => x.amount === null));
        assert.ok(Number.isFinite(e.totalKnown));
        core.decisionDate(state, 'trip-1');
        for (const trip of Array.isArray(state.trips) ? state.trips : []) core.syncReservations(trip, state.huts);
        const parsed = core.parseBackup(core.serializeBackup(state, NOW));
        assert.equal(typeof (parsed.ok ? parsed.state : parsed.error), parsed.ok ? 'object' : 'string');
        // 受け付けたデータは、もう一度書き出しても同じものとして読める
        if (parsed.ok) assert.deepEqual(core.parseBackup(core.serializeBackup(parsed.state, NOW)).state, parsed.state);
      }, label);
    }
  }
});

// ───────────────────────── 端末のタイムゾーン ─────────────────────────

const IS_CHILD = process.env.YAMA_CORE_TEST_CHILD === '1';

/** 指定したタイムゾーンの別プロセスで、このファイルをもう一度実行する。 */
const runInZone = (zone) => new Promise((resolve) => {
  const env = { ...process.env, TZ: zone, YAMA_CORE_TEST_CHILD: '1' };
  execFile(process.execPath, [__filename], { env }, (error, stdout, stderr) => resolve({ error, output: `${stdout}\n${stderr}` }));
});

if (!IS_CHILD) {
  test('端末のタイムゾーンを変えても、全テストが同じ結果になる', async () => {
    // 値は 2026-07-01 の UTC との差（分）。本当に切り替わったことの確認に使う
    const zones = Object.entries({
      UTC: 0, 'Asia/Tokyo': -540, 'America/Los_Angeles': 420, 'America/St_Johns': 150,
      'Europe/London': -60, 'Pacific/Kiritimati': -840, 'Pacific/Pago_Pago': 660
    });
    const worker = async () => {
      for (let next = zones.shift(); next; next = zones.shift()) {
        const [zone, offset] = next;
        const { error, output } = await runInZone(zone);
        assert.ok(output.includes(`offset=${offset};`), `${zone} に切り替わっていない:\n${output}`);
        assert.equal(error, null, `${zone} で失敗:\n${output}`);
      }
    };
    // 端末を占有しないよう、同時に動かすのはコア数より1つ少なくする
    await Promise.all(Array.from({ length: Math.max(1, os.cpus().length - 1) }, worker));
  });
}

// ───────────────────────── 実行 ─────────────────────────

async function main() {
  const started = Date.now();
  const failures = [];
  for (const { name, fn } of tests) {
    const from = Date.now();
    try {
      await fn();
      const ms = Date.now() - from;
      if (!IS_CHILD) console.log(`  ok  ${name}${ms >= 500 ? `  (${(ms / 1000).toFixed(1)}秒)` : ''}`);
    } catch (error) {
      failures.push(name);
      console.log(`  NG  ${name}\n${String((error && error.stack) || error).replace(/^/gm, '        ')}`);
    }
  }
  if (IS_CHILD) console.log(`offset=${new Date(Date.UTC(2026, 6, 1)).getTimezoneOffset()};`);
  const seconds = ((Date.now() - started) / 1000).toFixed(1);
  console.log(`\n成功 ${tests.length - failures.length}件 / 失敗 ${failures.length}件（全 ${tests.length}件、${seconds}秒）`);
  if (failures.length > 0) process.exitCode = 1;
}

main();
