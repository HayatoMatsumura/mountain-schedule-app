/*
 * core.js — 登山予約管理アプリ「山の段取り」のバックエンド相当ロジック
 *
 * 作成者: Claude Code / Opus最新（Claude Opus 5.6）・effort max
 * 契約  : CONTRACT.md（共通契約 v2）。関数名・データの形・列挙値は契約のとおり。
 *
 * ■ 前提
 *  - 日付 'YYYY-MM-DD'、日時 'YYYY-MM-DDTHH:MM' は、すべて日本時間の壁時計文字列。
 *    計算はUTC基準の通日（整数）で行い、端末のタイムゾーンや夏時間に左右されない。
 *  - 現在時刻を使う関数は基準日時を引数で渡せる。省略（undefined / null）のときだけ
 *    実時刻の日本時間を使う。読み取れない値を渡されたら、実時刻で代用せず「判断できない」とする。
 *  - UI・DOM・localStorage には触れない。渡された state / trip / hut は書き換えない。
 *  - 壊れた入力でも例外を投げない。分からないものは推測で埋めず、null や 'unknown'
 *    （要確認）で返す。
 *
 * ■ 限界
 *  - 小屋の受付開始は rule に書かれた内容だけで計算する。年末年始・個室・残雪期だけ開始日が
 *    違う、といった例外は rule に表せないため反映されない。祝日も考慮しない（土日のみ）。
 *  - JRは「乗車日の1か月前10:00発売、その7日前14:00から事前受付」と、キャンセル料
 *    「2日前まで340円、前日から30%（最低340円）」の既定だけを使う。きっぷの種類による違いや
 *    10円未満の端数処理は見ていない。
 *  - キャンセル料は見込み額。実際の金額は予約先の案内が正しい。
 *  - 前日チェック・下山連絡・決める日は「済み」を記録する欄がデータの形に無いため、
 *    日時を過ぎると overdue のままになる。
 */
(function (factory) {
  'use strict';
  const api = factory();
  if (typeof window !== 'undefined' && window) window.YamaCore = api;
  if (typeof module === 'object' && module && module.exports) module.exports = api;
  else if (typeof window === 'undefined') globalThis.YamaCore = api;
})(function () {
  'use strict';

  // ───────────────────────── 値の読み取り ─────────────────────────

  const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
  const isBlank = (v) => v === null || v === undefined || v === '';
  /** 配列の中のオブジェクトだけを取り出す（配列でなければ空）。 */
  const list = (v) => (Array.isArray(v) ? v.filter(isObj) : []);
  const text = (v) => (typeof v === 'string' ? v.trim() : '');
  const findById = (items, id) => (isBlank(id) ? null : items.find((x) => x.id === id) || null);
  const hutsOf = (state) => list(isObj(state) ? state.huts : null);
  const tripsOf = (state) => list(isObj(state) ? state.trips : null);

  /** 0以上の数（数字だけの文字列も可）。読み取れなければ null。 */
  function toNumber(v) {
    const n = typeof v === 'string' && /^\d+(\.\d+)?$/.test(v.trim()) ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) && n >= 0 ? n : null;
  }

  function toInt(v) {
    const n = toNumber(v);
    return Number.isInteger(n) ? n : null;
  }

  /** 入力を書き換えないための深いコピー（JSONで表せるデータだけを想定）。 */
  function clone(v) {
    if (Array.isArray(v)) return v.map(clone);
    if (!isObj(v)) return v;
    const copy = {};
    for (const key of Object.keys(v)) {
      if (key !== '__proto__') copy[key] = clone(v[key]);
    }
    return copy;
  }

  // ───────────────────────── 日付・日時 ─────────────────────────

  const DAY_MS = 86400000;
  const JST_OFFSET_MINUTES = 9 * 60;
  const MIN_YEAR = 1900; // 入力途中の '0002-01-16' のような年を日付とみなさない
  const WEEK_JA = ['日', '月', '火', '水', '木', '金', '土'];

  const pad2 = (n) => String(n).padStart(2, '0');

  function daysInMonth(y, m) {
    if (m === 2) return (y % 4 === 0 && y % 100 !== 0) || y % 400 === 0 ? 29 : 28;
    return m === 4 || m === 6 || m === 9 || m === 11 ? 30 : 31;
  }

  /** 実在する日付なら文字列に、無い日付なら null にする。 */
  function makeDate(y, m, d) {
    const ok = y >= MIN_YEAR && y <= 9999 && m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
    return ok ? `${y}-${pad2(m)}-${pad2(d)}` : null;
  }

  function parseDate(s) {
    const hit = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
    if (!hit) return null;
    const date = { y: Number(hit[1]), m: Number(hit[2]), d: Number(hit[3]) };
    return makeDate(date.y, date.m, date.d) ? date : null;
  }

  function parseDateTime(s) {
    const hit = typeof s === 'string' ? /^(\d{4}-\d{2}-\d{2})T([01]\d|2[0-3]):([0-5]\d)$/.exec(s) : null;
    if (!hit || !parseDate(hit[1])) return null;
    return { date: hit[1], time: `${hit[2]}:${hit[3]}`, minutes: Number(hit[2]) * 60 + Number(hit[3]) };
  }

  /** 'HH:MM' にそろえる（'8:00' は '08:00'）。読み取れなければ null。 */
  function normalizeTime(v) {
    const hit = typeof v === 'string' ? /^(\d{1,2}):([0-5]\d)$/.exec(v.trim()) : null;
    return hit && Number(hit[1]) <= 23 ? `${pad2(Number(hit[1]))}:${hit[2]}` : null;
  }

  const dayNumber = (date) => Date.UTC(date.y, date.m - 1, date.d) / DAY_MS;

  const isValidDateStr = (s) => parseDate(s) !== null;

  function addDays(dateStr, n) {
    const date = parseDate(dateStr);
    if (!date || !Number.isInteger(n)) return null;
    const moved = new Date((dayNumber(date) + n) * DAY_MS);
    return makeDate(moved.getUTCFullYear(), moved.getUTCMonth() + 1, moved.getUTCDate());
  }

  /** a - b の日数。 */
  function diffDays(a, b) {
    const da = parseDate(a);
    const db = parseDate(b);
    return da && db ? dayNumber(da) - dayNumber(db) : null;
  }

  /** 0(日)〜6(土)。1970-01-01 は木曜。 */
  function weekday(dateStr) {
    const date = parseDate(dateStr);
    return date ? (((dayNumber(date) + 4) % 7) + 7) % 7 : null;
  }

  function shiftMonth(y, m, n) {
    const total = y * 12 + (m - 1) + n;
    return { y: Math.floor(total / 12), m: (((total % 12) + 12) % 12) + 1 };
  }

  function formatDateJa(dateStr) {
    const dt = parseDateTime(dateStr);
    const day = dt ? dt.date : dateStr;
    const date = parseDate(day);
    return date ? `${date.y}年${date.m}月${date.d}日（${WEEK_JA[weekday(day)]}）` : '';
  }

  function formatDateTimeJa(dtStr) {
    const dt = parseDateTime(dtStr);
    return dt ? `${formatDateJa(dt.date)}${dt.time}` : formatDateJa(dtStr);
  }

  const realNowJst = () => new Date(Date.now() + JST_OFFSET_MINUTES * 60000).toISOString().slice(0, 16);

  /** 基準日時。省略時だけ実時刻のJST。日付だけなら0:00とみなす。読み取れなければ null。 */
  function resolveNow(v) {
    if (v === undefined || v === null) return realNowJst();
    if (parseDateTime(v)) return v;
    return isValidDateStr(v) ? `${v}T00:00` : null;
  }

  // ───────────────────────── 確からしさ ─────────────────────────

  const CERTAINTY_LABELS = {
    confirmed: '確定した日',
    calculated: 'ルールから計算した日',
    provisional_prev_season: '前シーズンのルールによる仮計算',
    estimate: '目安',
    provisional: '仮の日付',
    unknown: '要確認'
  };

  function certaintyLabel(certainty) {
    const known = typeof certainty === 'string' && Object.keys(CERTAINTY_LABELS).includes(certainty);
    return known ? CERTAINTY_LABELS[certainty] : CERTAINTY_LABELS.unknown;
  }

  // ───────────────────────── 小屋の受付開始 ─────────────────────────

  // 受付開始が前の年になる宿泊で、同じシーズンとみなせる長さの目安（約8か月）。
  // これより空くと、別の受付開始日（残雪期分・夏期分など）が設定されている可能性が高い。
  const SEASON_SPAN_DAYS = 240;

  /** 計算できた { date, certainty, note } か、できない理由 { reason } を返す。 */
  function openBySeason(rule, stay, stayDate) {
    const month = toInt(rule.month);
    const day = toInt(rule.day);
    if (!month || !day) return { reason: '受付開始の月日が未入力です。' };

    // その年の受付開始日より前の宿泊（年末年始泊など）は、前の年のシーズンとして扱う。
    const carriedOver = stay.m * 100 + stay.d < month * 100 + day;
    const season = carriedOver ? stay.y - 1 : stay.y;
    const date = makeDate(season, month, day);
    if (!date) return { reason: `${season}年に${month}月${day}日が無いため計算できません。` };

    const confirmedYear = toInt(rule.confirmedForSeasonYear);
    const ruleYear = toInt(rule.seasonYear) === null ? confirmedYear : toInt(rule.seasonYear);
    let certainty;
    let note;
    if (confirmedYear === season) {
      certainty = 'confirmed';
      note = `${season}年シーズンの受付開始日です（公式で確認済み）。`;
    } else if (ruleYear !== null && ruleYear < season) {
      certainty = 'provisional_prev_season';
      note = `${ruleYear}年シーズンの受付開始日（${month}月${day}日）を${season}年に当てはめた仮計算です。公式の発表を確認してください。`;
    } else if (ruleYear === season) {
      certainty = 'calculated';
      note = `${season}年シーズンのルールによる日付です。公式で確認した記録はまだありません。`;
    } else {
      certainty = 'provisional';
      note = ruleYear === null
        ? 'どの年のルールか未入力のため、仮の日付です。公式の発表を確認してください。'
        : `${ruleYear}年シーズンのルールを、それより前の${season}年に当てはめた仮の日付です。公式の発表を確認してください。`;
    }

    // 1月の泊（年末年始）は、春に受付を始めた小屋でも同じシーズンに含まれることが多い。
    const doubtful = carriedOver && stay.m !== 1 && diffDays(stayDate, date) > SEASON_SPAN_DAYS;
    if (doubtful) {
      const caution = `${season}年の受付開始日（${month}月${day}日）から宿泊日まで長く空くため、この宿泊には別の受付開始日がありそうです。公式を確認してください。`;
      return certainty === 'provisional_prev_season'
        ? { date, certainty, note: note + caution }
        : { date, certainty: 'provisional', note: caution };
    }
    if (carriedOver) note += `宿泊日が${stay.y}年の受付開始日より前なので、${season}年シーズンの宿泊として計算しています。`;
    return { date, certainty, note };
  }

  function openBySameDay(rule, stay) {
    const months = toInt(rule.monthsBefore);
    if (!months) return { reason: '「何か月前か」が未入力です。' };
    const target = shiftMonth(stay.y, stay.m, -months);
    const lastDay = daysInMonth(target.y, target.m);
    const base = `宿泊日の${months}か月前の同日です`;
    if (stay.d <= lastDay) {
      return { date: makeDate(target.y, target.m, stay.d), certainty: 'calculated', note: `${base}。` };
    }

    const missing = `${target.m}月に${stay.d}日が無い`;
    if (rule.monthEndPolicy === 'month_end') {
      return {
        date: makeDate(target.y, target.m, lastDay),
        certainty: 'calculated',
        note: `${base}（${missing}ため、その月の末日）。`
      };
    }
    if (rule.monthEndPolicy === 'next_month_first') {
      const next = shiftMonth(target.y, target.m, 1);
      return { date: makeDate(next.y, next.m, 1), certainty: 'calculated', note: `${base}（${missing}ため、翌月1日）。` };
    }
    if (rule.monthEndPolicy === 'special') {
      const day = toInt(rule.specialDay);
      const date = day ? makeDate(target.y, target.m, day) : null;
      return date
        ? { date, certainty: 'calculated', note: `${base}（${missing}ため、特例の${day}日）。` }
        : { reason: `${missing}場合の特例日が未入力か、その月にありません。` };
    }
    return { reason: `${missing}場合の扱いが未確認です。` };
  }

  function openByMonthFirst(rule, stay) {
    const months = toInt(rule.monthsBefore);
    if (!months) return { reason: '「何か月前か」が未入力です。' };
    const target = shiftMonth(stay.y, stay.m, -months);
    const first = makeDate(target.y, target.m, 1);
    const wd = weekday(first);
    const shift = rule.weekendShift === 'next_monday' ? { 6: 2, 0: 1 }[wd] || 0 : 0;
    const why = shift ? `（${target.m}月1日が${WEEK_JA[wd]}曜のため、翌月曜）` : '';
    return { date: addDays(first, shift), certainty: 'calculated', note: `宿泊月の${months}か月前の1日です${why}。` };
  }

  /** 受付開始を計算する。できないときは { open: null, reason } で理由も返す。 */
  function computeHutOpen(hut, stayDate) {
    const fail = (reason) => ({ open: null, reason });
    if (!isObj(hut)) return fail('小屋の登録が見つかりません。');
    const rule = isObj(hut.rule) ? hut.rule : {};
    const calc = {
      season_fixed: openBySeason,
      months_before_same_day: openBySameDay,
      months_before_first: openByMonthFirst
    };
    if (typeof rule.type !== 'string' || !Object.keys(calc).includes(rule.type)) {
      return fail('受付開始のルールが未確認です。');
    }
    const stay = parseDate(stayDate);
    if (!stay) return fail('宿泊日が未入力か、読み取れません。');
    const time = normalizeTime(rule.time);
    if (!time) return fail('受付開始の時刻が未入力です。');

    const { date, certainty, note, reason } = calc[rule.type](rule, stay, stayDate);
    if (!date) return fail(reason || '受付開始日を計算できません。');

    // 契約上、土日の繰り下げは months_before_first だけ。他のルールで指定されていたら黙って無視しない。
    const ignoredShift = rule.type !== 'months_before_first' && rule.weekendShift === 'next_monday'
      && certainty !== 'confirmed' && [0, 6].includes(weekday(date));
    const open = {
      datetime: `${date}T${time}`,
      date,
      time,
      certainty,
      certaintyLabel: certaintyLabel(certainty),
      note: ignoredShift ? `${note}この日は土日です。翌月曜への繰り下げは反映していないので、公式を確認してください。` : note
    };
    return { open, reason: '' };
  }

  const hutBookingOpen = (hut, stayDate) => computeHutOpen(hut, stayDate).open;

  // ───────────────────────── JRの事前受付・発売 ─────────────────────────

  function jrDates(rideDate) {
    const ride = parseDate(rideDate);
    if (!ride) return { preApply: null, release: null };
    const prev = shiftMonth(ride.y, ride.m, -1);
    const release = ride.d <= daysInMonth(prev.y, prev.m)
      ? makeDate(prev.y, prev.m, ride.d)
      : makeDate(ride.y, ride.m, 1);
    const preApply = addDays(release, -7);
    return {
      preApply: preApply ? `${preApply}T14:00` : null,
      release: release ? `${release}T10:00` : null
    };
  }

  // ───────────────────────── 予約の状態 ─────────────────────────

  /** 取り消す必要がある（申し込み中を含む、生きている）予約か。 */
  const isActive = (r) => ['applied', 'booked_unpaid', 'booked_paid'].includes(r.status);
  const isBooked = (r) => ['booked_unpaid', 'booked_paid'].includes(r.status);
  const isOrphaned = (r) => r.orphaned === true;

  function reservationLabel(huts, r) {
    const hut = r.kind === 'hut' ? findById(huts, r.hutId) : null;
    return text(r.label) || (hut && text(hut.name)) || (r.kind === 'hut' ? '山小屋' : r.kind === 'jr' ? 'JR' : '交通');
  }

  // ───────────────────────── キャンセル料 ─────────────────────────

  const JR_CANCEL_POLICY = {
    type: 'tiers',
    tiers: [
      { minDaysBefore: 2, fixedYen: 340 },
      { minDaysBefore: 0, percent: 30, minYen: 340 }
    ]
  };

  const yen = (n) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}円`;
  const daysLabel = (n) => (n === 0 ? '当日' : n === 1 ? '前日' : `${n}日前`);

  /** 使う規定を決める。予約ごとの規定があればそれを優先し、無ければ小屋・JRの既定。 */
  function policyOf(huts, r) {
    if (r.cancelPolicy !== null && r.cancelPolicy !== undefined) return { policy: r.cancelPolicy, source: 'この予約の規定' };
    if (r.kind === 'jr') return { policy: JR_CANCEL_POLICY, source: 'JRの既定' };
    const hut = r.kind === 'hut' ? findById(huts, r.hutId) : null;
    return { policy: hut ? hut.cancelPolicy : null, source: '小屋の規定' };
  }

  /**
   * 規定を計算できる形に読み取る。
   * kind: 'zero'（かからない）/ 'tiers'（段階あり。対象日から遠い順）/ 'unknown'（計算に使えない）
   * 一部でも読めない段階があれば、都合のよい部分だけで計算せず全体を unknown にする。
   */
  function readPolicy(policy) {
    const unknown = (reason) => ({ kind: 'unknown', tiers: [], reason });
    if (!isObj(policy) || policy.type === 'unknown') return unknown('キャンセル規定が未確認です。');
    if (policy.type === 'free') return { kind: 'zero', tiers: [], reason: 'キャンセル料はかかりません。' };
    if (policy.type === 'none') return { kind: 'zero', tiers: [], reason: 'キャンセル料の規定はありません。' };
    if (policy.type !== 'tiers') return unknown('キャンセル規定を読み取れません。');
    if (!Array.isArray(policy.tiers) || policy.tiers.length === 0) return unknown('キャンセル料の段階が未入力です。');

    const tiers = [];
    for (const raw of policy.tiers) {
      const t = isObj(raw) ? raw : {};
      const days = toInt(t.minDaysBefore);
      const broken = ['fixedYen', 'percent', 'minYen'].some((key) => !isBlank(t[key]) && toNumber(t[key]) === null);
      const tier = { days, fixed: toNumber(t.fixedYen), percent: toNumber(t.percent), min: toNumber(t.minYen) || 0 };
      if (days === null || broken || tier.percent > 100 || tiers.some((x) => x.days === days)) {
        return unknown('キャンセル料の段階に、読み取れない所か重複があります。');
      }
      tiers.push(tier);
    }
    return { kind: 'tiers', tiers: tiers.sort((a, b) => b.days - a.days), reason: '' };
  }

  const isFreeTier = (t) => (t.fixed !== null || t.percent !== null) && !t.fixed && !t.percent;

  function rateLabel(t) {
    if (t.percent) return `${t.percent}%${t.min ? `（最低${yen(t.min)}）` : ''}`;
    return t.fixed ? yen(t.fixed) : '無料';
  }

  /** その段階の料金。計算できないときは { amount: null, reason }。 */
  function tierFee(t, price) {
    if (t.fixed === null && t.percent === null) return { amount: null, reason: 'この時期の料金が未入力です。' };
    if (t.fixed && t.percent) return { amount: null, reason: '定額と割合の両方が入力されていて、どちらか判断できません。' };
    if (!t.percent) return { amount: t.fixed || 0, reason: '' };
    if (price === null) return { amount: null, reason: `料金の${rateLabel(t)}ですが、予約の金額が未入力のため計算できません。` };
    // 端数は切り捨て。1e-9 は 0.1 刻みの割合などで出る計算誤差の吸収。
    return { amount: Math.max(Math.floor((price * t.percent) / 100 + 1e-9), t.min), reason: '' };
  }

  /** 割合計算に使える予約金額。未入力（0円を含む）なら null。 */
  const priceOf = (r) => toNumber(r.price) || null;

  function estimateFee(huts, r, today) {
    const unknown = (note) => ({ amount: null, note });
    const { policy, source } = policyOf(huts, r);
    const { kind, tiers, reason } = readPolicy(policy);
    if (kind === 'zero') return { amount: 0, note: reason };
    if (kind === 'unknown') return unknown(`${reason}予約先に確認してください。`);
    if (!today) return unknown('基準の日時を読み取れないため計算できません。');
    const days = diffDays(r.date, today);
    if (days === null) return unknown('予約の日付が未入力か、読み取れないため計算できません。');
    if (days < 0) return unknown('利用日を過ぎているため計算できません。予約先に確認してください。');

    const i = tiers.findIndex((t) => days >= t.days);
    if (i < 0) return unknown(`${source}に${daysLabel(days)}の料金が入力されていません。予約先に確認してください。`);
    const tier = tiers[i];
    const fee = tierFee(tier, priceOf(r));
    if (fee.amount === null) return unknown(`${source}: ${fee.reason}`);

    const from = i > 0 ? tiers[i - 1].days - 1 : null;
    const period = i === 0 ? `${daysLabel(tier.days)}まで` : from === 0 ? '当日は' : `${daysLabel(from)}から`;
    return { amount: fee.amount, note: `${source}: ${period}${rateLabel(tier)}。` };
  }

  function cancellationEstimate(state, tripId, nowDtStr) {
    const result = { items: [], totalKnown: 0, hasUnknown: false, toCancel: [] };
    const trip = findById(tripsOf(state), tripId);
    if (!trip) return result;
    const now = resolveNow(nowDtStr);
    const huts = hutsOf(state);

    for (const r of list(trip.reservations).filter(isActive)) {
      const { amount, note } = estimateFee(huts, r, now && now.slice(0, 10));
      const notes = [note];
      if (r.status === 'applied' && amount > 0) notes.push('申し込み中なので、確定前に取り消せばかからない場合もあります。');
      if (isOrphaned(r)) notes.push('計画から外れた予約です。');
      const id = isBlank(r.id) ? null : r.id;
      result.items.push({
        reservationId: id,
        label: reservationLabel(huts, r),
        amount,
        unknown: amount === null,
        note: notes.join('')
      });
      result.totalKnown += amount || 0;
      result.hasUnknown = result.hasUnknown || amount === null;
      if (id !== null) result.toCancel.push(id);
    }
    return result;
  }

  // ───────────────────────── 行くかやめるか決める日 ─────────────────────────

  /** 次の段階で料金が上がるか。金額が無くて比べられないときは「上がる」とみなす（早めに知らせる側）。 */
  function mayRise(current, next, price) {
    if (!next) return current.days > 0 && current.percent !== 100; // この先の料金が未入力
    const before = tierFee(current, price).amount;
    const after = tierFee(next, price).amount;
    if (before !== null && after !== null) return after > before;
    if (isFreeTier(next)) return false;
    if (current.percent && next.percent && !current.fixed && !next.fixed) {
      return next.percent > current.percent || next.min > current.min;
    }
    return true;
  }

  /** キャンセル料が最初に発生・上昇する日。{ known, day }（上がる日が無ければ day は null）。 */
  function firstRise(huts, r) {
    const { kind, tiers } = readPolicy(policyOf(huts, r).policy);
    if (kind === 'zero') return { known: true, day: null };
    if (kind === 'unknown' || !isValidDateStr(r.date)) return { known: false, day: null };
    const i = tiers.findIndex((t, n) => mayRise(t, tiers[n + 1], priceOf(r)));
    return { known: true, day: i < 0 ? null : addDays(r.date, 1 - tiers[i].days) };
  }

  function decideForTrip(huts, trip) {
    const answer = (date, whenKnown, reason) => {
      const certainty = date ? whenKnown : 'unknown';
      return { datetime: date ? `${date}T18:00` : null, certainty, certaintyLabel: certaintyLabel(certainty), reason };
    };
    if (!trip) return answer(null, 'unknown', '山行が見つかりません。');

    let first = null;
    const unclear = [];
    for (const r of list(trip.reservations)) {
      if (isOrphaned(r) || r.status === 'cancelled') continue;
      const { known, day } = firstRise(huts, r);
      const label = reservationLabel(huts, r);
      if (day && (!first || day < first.day)) first = { day, label };
      // まだ予約していないバスや車は、規定が分からなくても「未確認」に数えない（予約しないことも多い）。
      if (!known && (r.kind !== 'transport' || isActive(r)) && !unclear.includes(label)) unclear.push(label);
    }

    const depart = isValidDateStr(trip.departDate) ? trip.departDate : null;
    const eve = first ? addDays(first.day, -1) : null;
    if (eve && (!depart || eve < depart)) {
      const reason = `${first.label}のキャンセル料が${formatDateJa(first.day)}から上がる見込みのため、その前日の18:00です。`;
      return unclear.length === 0
        ? answer(eve, 'calculated', reason)
        : answer(eve, 'provisional', `${reason}ただし${unclear.join('・')}のキャンセル規定が未確認なので、もっと早くから料金がかかる可能性があります。`);
    }
    if (!depart) return answer(null, 'unknown', '出発日が未入力か、読み取れないため計算できません。');

    const why = unclear.length > 0
      ? `${unclear.join('・')}のキャンセル規定が未確認のため`
      : '出発前にキャンセル料が上がる予約が見つからないため';
    return answer(addDays(depart, -3), 'provisional', `${why}、仮に出発3日前の18:00としています。`);
  }

  const decisionDate = (state, tripId) => decideForTrip(hutsOf(state), findById(tripsOf(state), tripId));

  // ───────────────────────── やること（期日）の生成 ─────────────────────────

  // 予約の状態 → やることの状態。予約がまだ無ければ todo。
  const openStatus = (r) => (!r ? 'todo' : r.status === 'cancelled' ? 'not_needed' : isActive(r) ? 'done' : 'todo');
  const releaseStatus = (r) => (!r ? 'todo' : r.status === 'cancelled' ? 'not_needed' : isBooked(r) ? 'done' : 'todo');
  const paymentStatus = (r) => (r.status === 'cancelled' ? 'not_needed' : r.status === 'booked_paid' ? 'done' : 'todo');

  /**
   * 計画の1件（泊・交通）に対応する予約。計画から外れた予約や、別の小屋の予約は対応させない
   * （小屋を変えた直後に、前の小屋の「支払い済み」を新しい小屋の状態として見せないため）。
   */
  function linkedReservation(trip, item, kind) {
    const candidates = list(trip.reservations).filter((r) => r.kind === kind && !isOrphaned(r)
      && (kind !== 'hut' || isBlank(r.hutId) || r.hutId === item.hutId));
    const inPlan = (id) => [...list(trip.stays), ...list(trip.transports)].some((x) => x.id === id);
    return candidates.find((r) => !isBlank(item.id) && r.refId === item.id)
      || candidates.find((r) => !isBlank(item.reservationId) && r.id === item.reservationId && !inPlan(r.refId))
      || null;
  }

  function rideLabel(ride) {
    const name = ride.kind === 'jr' ? 'JR' : ride.kind === 'bus' ? 'バス' : ride.kind === 'car' ? '車' : '交通';
    return text(ride.label) || `${name}${text(ride.direction)}`;
  }

  /** 1つの山行のやること。altDate を渡すと候補日用（予約に紐づけず、idも別にする）。 */
  function buildTripTasks(huts, trip, tripKey, now, altDate) {
    const tasks = [];
    const tripTitle = text(trip.title) || text(trip.mountain) || '（名称未設定の山行）';

    function add(kind, key, t) {
      const datetime = t.datetime || null;
      const certainty = datetime ? t.certainty : 'unknown';
      const status = t.status || 'todo';
      tasks.push({
        id: [altDate ? `alt-${altDate}` : '', tripKey, kind, key].filter(Boolean).join(':'),
        tripId: isBlank(trip.id) ? null : trip.id,
        tripTitle,
        kind,
        title: t.title,
        detail: t.detail || '',
        datetime,
        date: datetime ? datetime.slice(0, 10) : null,
        certainty,
        certaintyLabel: certaintyLabel(certainty),
        status,
        reservationId: !altDate && t.reservation && !isBlank(t.reservation.id) ? t.reservation.id : null,
        hutId: isBlank(t.hutId) ? null : t.hutId,
        overdue: status === 'todo' && datetime !== null && now !== null && datetime < now
      });
    }

    list(trip.stays).forEach((stay, i) => {
      if (isBlank(stay.hutId)) return; // 小屋が未選択の泊には、受付開始を調べる相手がまだいない
      const hut = findById(huts, stay.hutId);
      const r = linkedReservation(trip, stay, 'hut');
      const name = (hut && text(hut.name)) || (r && text(r.label)) || '登録の無い小屋';
      const { open, reason } = computeHutOpen(hut, stay.date);
      const night = isValidDateStr(stay.date) ? `${formatDateJa(stay.date)}泊。` : '';
      add('hut_open', stay.id || `stay${i + 1}`, {
        title: open ? `${name} 予約受付開始` : `${name} 予約受付開始日の確認`,
        detail: open ? `${night}${open.note}` : `${night}${reason}公式の案内を確認してください。`,
        datetime: open && open.datetime,
        certainty: open && open.certainty,
        status: openStatus(r),
        reservation: r,
        hutId: stay.hutId
      });
    });

    list(trip.transports).forEach((ride, i) => {
      if (ride.kind !== 'jr') return;
      const r = linkedReservation(trip, ride, 'jr');
      const name = rideLabel(ride);
      const key = ride.id || `transport${i + 1}`;
      const { preApply, release } = jrDates(ride.date);
      const day = release ? `${formatDateJa(ride.date)}乗車分。` : '乗車日が未入力か、読み取れないため計算できません。';
      const sameMonth = release && release.slice(0, 7) === ride.date.slice(0, 7);
      const onSale = sameMonth ? '前の月に同じ日が無いため、乗車月の1日に発売。' : '乗車日の1か月前に発売。';
      add('jr_pre', key, {
        title: `${name} 事前受付開始`,
        detail: release ? `${day}発売日（${formatDateTimeJa(release)}）の7日前から事前に申し込めます。` : day,
        datetime: preApply,
        certainty: 'calculated',
        status: openStatus(r),
        reservation: r
      });
      add('jr_release', key, {
        title: `${name} 発売・結果確認`,
        detail: release ? `${day}${onSale}${r && r.status === 'applied' ? '事前申し込みの結果を確認してください。' : ''}` : day,
        datetime: release,
        certainty: 'calculated',
        status: releaseStatus(r),
        reservation: r
      });
    });

    list(trip.reservations).forEach((r, i) => {
      if (isBlank(r.paymentDeadline)) return;
      const name = reservationLabel(huts, r);
      const valid = parseDateTime(r.paymentDeadline) !== null;
      const lost = isOrphaned(r);
      const detail = [isValidDateStr(r.date) ? `${formatDateJa(r.date)}分。` : ''];
      if (toNumber(r.price)) detail.push(`予約金額 ${yen(toNumber(r.price))}。`);
      if (!valid) detail.push('支払期限を読み取れません。入力し直してください。');
      if (lost) {
        const why = text(r.orphanReason).replace(/[^。]$/, '$&。');
        detail.push(`計画から外れた予約です。${why}不要なら取り消しを忘れずに。`);
      }
      add('payment_deadline', r.id || `reservation${i + 1}`, {
        title: lost ? `【計画外の予約】${name} 支払期限` : `${name} 支払期限`,
        detail: detail.join(''),
        datetime: valid ? r.paymentDeadline : null,
        certainty: 'confirmed',
        status: paymentStatus(r),
        reservation: r,
        hutId: r.kind === 'hut' ? r.hutId : null
      });
    });

    const depart = isValidDateStr(trip.departDate) ? trip.departDate : null;
    const nights = toInt(trip.nights);
    const eve = depart ? addDays(depart, -1) : null;
    const lastDay = depart && nights !== null ? addDays(depart, nights) : null;
    add('pre_check', '', {
      title: '前日チェック',
      detail: eve ? '天気・装備・予約内容・交通の最終確認をしましょう。' : '出発日が未入力か、読み取れないため計算できません。',
      datetime: eve && `${eve}T18:00`,
      certainty: 'estimate'
    });
    add('descent_contact', '', {
      title: '下山連絡',
      detail: lastDay ? '無事に下山したことを、家族や計画を伝えた人に連絡しましょう。' : '出発日か泊数が未入力のため計算できません。',
      datetime: lastDay && `${lastDay}T20:00`,
      certainty: 'estimate'
    });

    list(trip.customTasks).forEach((c, i) => {
      const valid = parseDateTime(c.datetime) !== null;
      const detail = [text(c.note)];
      if (!valid) detail.push('日時が未入力か、読み取れません。');
      if (valid && altDate) detail.push('候補日に合わせて日数をずらした目安です。');
      add('custom', c.id || `custom${i + 1}`, {
        title: text(c.title) || '（名称未設定のやること）',
        detail: detail.filter(Boolean).join(' '),
        datetime: valid ? c.datetime : null,
        certainty: altDate ? 'estimate' : 'confirmed',
        status: c.done === true ? 'done' : 'todo'
      });
    });

    const decision = decideForTrip(huts, trip);
    const planned = list(trip.reservations).filter((r) => !isOrphaned(r));
    const calledOff = planned.length > 0 && planned.every((r) => r.status === 'cancelled');
    add('decision', '', {
      title: '行くかやめるか決める日',
      detail: calledOff ? '予約はすべて取り消し済みです。' : decision.reason,
      datetime: decision.datetime,
      certainty: decision.certainty,
      status: calledOff ? 'not_needed' : 'todo'
    });
    return tasks;
  }

  /** 日時の早い順（日時の無い要確認は最後）に並べ、idの重複を無くす。 */
  function arrangeTasks(tasks) {
    const seen = new Set();
    for (const t of tasks) {
      const base = t.id;
      for (let n = 2; seen.has(t.id); n++) t.id = `${base}#${n}`;
      seen.add(t.id);
    }
    const key = (t) => t.datetime || '9999-99-99';
    return tasks.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0));
  }

  function generateTasks(state, nowDtStr) {
    const huts = hutsOf(state);
    const now = resolveNow(nowDtStr);
    return arrangeTasks(tripsOf(state).flatMap((trip, i) => buildTripTasks(huts, trip, trip.id || `trip${i + 1}`, now, null)));
  }

  /** 候補日で出発した場合の期日。山行全体を同じ日数だけずらし、予約は未予約として計算する。 */
  function generateAltTasks(state, tripId, altDate, nowDtStr) {
    const huts = hutsOf(state);
    const original = findById(tripsOf(state), tripId);
    const diff = original ? diffDays(altDate, original.departDate) : null;
    if (diff === null) return [];

    const move = (date) => (isValidDateStr(date) ? addDays(date, diff) : null);
    const trip = clone(original);
    trip.departDate = altDate;
    trip.stays = list(trip.stays).map((s) => ({ ...s, date: move(s.date) }));
    trip.transports = list(trip.transports).map((t) => ({ ...t, date: move(t.date) }));
    trip.customTasks = list(trip.customTasks).map((c) => {
      const dt = parseDateTime(c.datetime);
      return { ...c, datetime: dt && move(dt.date) ? `${move(dt.date)}T${dt.time}` : null };
    });
    // 規定と金額は決める日の計算に使うので残し、予約の進み具合だけを白紙に戻す。
    trip.reservations = list(trip.reservations)
      .map((r) => ({ ...r, date: move(r.date), status: 'not_booked', paidAmount: null, paymentDeadline: null }));
    const planned = syncReservations(trip, huts);
    return arrangeTasks(buildTripTasks(huts, planned, original.id, resolveNow(nowDtStr), altDate));
  }

  // ───────────────────────── 計画と予約の突き合わせ ─────────────────────────

  let uidCount = 0;

  /** 時刻＋通し番号＋乱数による一意なid。 */
  function uid(prefix) {
    uidCount = (uidCount + 1) % 46656; // 36の3乗
    const random = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    return `${text(prefix) || 'id'}-${Date.now().toString(36)}${uidCount.toString(36).padStart(3, '0')}${random}`;
  }

  /**
   * 計画（stays / transports）と予約を突き合わせた新しい trip を返す。入力は変更しない。
   *  - 予約は決して消さない。計画から外れたものは orphaned にして残す。
   *  - 予約が計画のどれに対応するかは refId（stay.id / transport.id）と、小屋・交通の種類で決める。
   *    小屋や種類が違えば別の予約とみなし、状態や金額を引き継がない。
   *  - 計画に戻ってきた予約は、状態を保ったまま orphaned を解除する。ただし、その間に
   *    取り消した予約は戻さず、新しく「未予約」から始める。
   */
  function syncReservations(trip, huts) {
    if (!isObj(trip)) return null;
    const next = clone(trip);
    next.stays = list(next.stays);
    next.transports = list(next.transports);
    next.reservations = list(next.reservations);
    for (const s of next.stays) if (isBlank(s.id)) s.id = uid('stay');
    for (const t of next.transports) if (isBlank(t.id)) t.id = uid('transport');
    for (const r of next.reservations) if (isBlank(r.id)) r.id = uid('res');

    const hutName = (id) => text((findById(list(huts), id) || {}).name);
    const slots = [];
    for (const item of next.stays) {
      if (isBlank(item.hutId)) {
        item.reservationId = null; // 小屋が未選択なら、予約する相手がまだいない
        continue;
      }
      const label = hutName(item.hutId);
      slots.push({
        item,
        kind: 'hut',
        hutId: item.hutId,
        label,
        fallback: '登録の無い小屋',
        // 小屋idの無い予約は、名前が同じときだけ同じ小屋とみなす
        fits: (r) => r.hutId === item.hutId || (isBlank(r.hutId) && label !== '' && text(r.label) === label),
        cameBack: () => true
      });
    }
    for (const item of next.transports) {
      slots.push({
        item,
        kind: item.kind === 'jr' ? 'jr' : 'transport',
        hutId: null,
        label: text(item.label),
        fallback: rideLabel(item),
        fits: () => true,
        cameBack: (r) => text(r.label) === rideLabel(item)
      });
    }

    const planIds = new Set([...next.stays, ...next.transports].map((item) => item.id));
    const matched = new Map(); // slot → 予約
    const taken = new Set();
    // 計画外で取り消し済みの予約は戻さない。戻すと「取り直し」が必要なことに気づけなくなる
    const usable = (r) => !taken.has(r) && !(isOrphaned(r) && r.status === 'cancelled');
    const matchBy = (test) => {
      for (const slot of slots) {
        if (matched.has(slot)) continue;
        const hit = next.reservations.find((r) => usable(r) && r.kind === slot.kind && slot.fits(r) && test(r, slot));
        if (hit) {
          matched.set(slot, hit);
          taken.add(hit);
        }
      }
    };
    // 確かな対応から順に決める。先の計画が、後の計画の予約を横取りしないよう1段ずつ全件に当てる。
    matchBy((r, { item }) => r.refId === item.id && r.id === item.reservationId && !isOrphaned(r));
    matchBy((r, { item }) => r.refId === item.id && !isOrphaned(r));
    matchBy((r, { item }) => r.id === item.reservationId && !planIds.has(r.refId));
    matchBy((r, { item }) => r.refId === item.id);
    // 計画から消した後に、同じ日・同じ小屋（交通は同じ名前）で入れ直した場合。idは新しくなっている
    matchBy((r, slot) => !planIds.has(r.refId) && isValidDateStr(r.date) && r.date === slot.item.date && slot.cameBack(r));

    for (const slot of slots) {
      const { item, kind, hutId, label, fallback } = slot;
      let r = matched.get(slot);
      if (!r) {
        r = {
          id: uid('res'), kind, refId: item.id, label: '', date: '', hutId,
          status: 'not_booked', price: null, paidAmount: null, paymentDeadline: null,
          cancelPolicy: null, note: '', orphaned: false, orphanReason: ''
        };
        next.reservations.push(r);
        taken.add(r);
      }
      r.refId = item.id;
      r.hutId = hutId;
      if (isValidDateStr(item.date)) r.date = item.date;
      r.label = label || text(r.label) || fallback;
      r.orphaned = false;
      r.orphanReason = '';
      item.reservationId = r.id;
    }

    for (const r of next.reservations) {
      if (taken.has(r)) continue;
      if (!isOrphaned(r) || !text(r.orphanReason)) r.orphanReason = whyOrphaned(r);
      r.orphaned = true;
    }
    return next;

    function whyOrphaned(r) {
      const stay = next.stays.find((s) => s.id === r.refId);
      const ride = next.transports.find((t) => t.id === r.refId);
      if (r.kind === 'hut' && stay) {
        if (isBlank(stay.hutId)) return '宿泊先の小屋が未選択になりました。';
        if (stay.hutId === r.hutId) return '同じ宿泊に別の予約があります。';
        return `宿泊先が「${hutName(stay.hutId) || '別の小屋'}」に変わりました。`;
      }
      if (r.kind === 'hut') return '宿泊の予定が計画から無くなりました。';
      if (ride) return (ride.kind === 'jr') === (r.kind === 'jr') ? '同じ交通に別の予約があります。' : '交通手段が変わりました。';
      return '交通の予定が計画から無くなりました。';
    }
  }

  // ───────────────────────── カレンダー書き出し（.ics） ─────────────────────────

  const ICS_EVENT_MINUTES = 30;

  /** 日本時間の日時に minutes を足し、UTC表記（YYYYMMDDTHHMM00Z）にする。 */
  function icsUtc(dtStr, minutes) {
    const { date, minutes: ofDay } = parseDateTime(dtStr);
    const total = dayNumber(parseDate(date)) * 1440 + ofDay - JST_OFFSET_MINUTES + minutes;
    return `${new Date(total * 60000).toISOString().slice(0, 16).replace(/[-:]/g, '')}00Z`;
  }

  /** RFC 5545 のテキストエスケープ。改行以外の制御文字は空白にする。 */
  function icsText(v) {
    return (typeof v === 'string' ? v : '')
      .replace(/\r\n?/g, '\n')
      .replace(/[\u0000-\u0009\u000B-\u001F\u007F]/g, ' ')
      .replace(/[\\;,]/g, '\\$&')
      .replace(/\n/g, '\\n');
  }

  /** 1行75オクテット以内に折り返す。UTF-8の文字の途中では切らない。 */
  function icsFold(line) {
    const rows = [];
    let row = '';
    let size = 0;
    for (const ch of line) {
      const code = ch.codePointAt(0);
      const bytes = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      if (size + bytes > 75) {
        rows.push(row);
        row = ' ';
        size = 1;
      }
      row += ch;
      size += bytes;
    }
    return [...rows, row].join('\r\n');
  }

  /** 日時の決まっているやることだけを予定にする（要確認で日時が無いものは載せられない）。 */
  function buildICS(tasks, calendarName, nowDtStr) {
    // DTSTAMP は「ファイルを作った時刻」で必須。基準日時が読めないときだけ実時刻を使う。
    const stamp = icsUtc(resolveNow(nowDtStr) || realNowJst(), 0);
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//yama-dandori//core//JA',
      'CALSCALE:GREGORIAN',
      'METHOD:PUBLISH',
      `X-WR-CALNAME:${icsText(text(calendarName) || '山の段取り')}`,
      'X-WR-TIMEZONE:Asia/Tokyo'
    ];
    const seen = new Set();
    list(tasks).forEach((t, i) => {
      if (!parseDateTime(t.datetime)) return;
      // 同じやることは毎回同じUIDにする。読み込み直したときに予定が二重にならない。
      const base = (text(t.id) || `task${i + 1}`).replace(/[^A-Za-z0-9._-]/g, (c) => (c === ':' ? '.' : `_${c.charCodeAt(0).toString(16)}`));
      let id = base;
      for (let n = 2; seen.has(id); n++) id = `${base}.${n}`;
      seen.add(id);

      // カレンダーでは確からしさの表示が見えないので、仮の日付は件名でも分かるようにする。
      const tentative = t.certainty === 'provisional' || t.certainty === 'provisional_prev_season';
      const description = [
        text(t.detail),
        text(t.tripTitle) && `山行: ${text(t.tripTitle)}`,
        `日時の確からしさ: ${certaintyLabel(t.certainty)}`
      ].filter(Boolean).join('\n');
      lines.push(
        'BEGIN:VEVENT',
        `UID:${id}@yama-dandori`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${icsUtc(t.datetime, 0)}`,
        `DTEND:${icsUtc(t.datetime, ICS_EVENT_MINUTES)}`,
        `SUMMARY:${icsText(`${text(t.title) || 'やること'}${tentative ? '（仮）' : ''}`)}`,
        `DESCRIPTION:${icsText(description)}`,
        'END:VEVENT'
      );
    });
    lines.push('END:VCALENDAR');
    return `${lines.map(icsFold).join('\r\n')}\r\n`;
  }

  // ───────────────────────── バックアップ ─────────────────────────

  const BACKUP_APP = 'yama-dandori';
  const BACKUP_VERSION = 1;
  const STATE_VERSION = 1;

  /** 書き出し用のJSON文字列。JSONにできないデータなら空文字（例外は投げない）。 */
  function serializeBackup(state, exportedAt) {
    try {
      return JSON.stringify({
        app: BACKUP_APP,
        backupVersion: BACKUP_VERSION,
        exportedAt: resolveNow(exportedAt),
        state: state === undefined ? null : state
      }, null, 2);
    } catch (e) {
      return '';
    }
  }

  /** 読み込みを断る理由。parseBackup の外には出さない。 */
  class BackupError extends Error {}
  const refuse = (message) => { throw new BackupError(message); };

  /** 暦にある日付（withTime なら日時）か。計算と違い、年の範囲は問わない。 */
  function isOnCalendar(v, withTime) {
    const hit = typeof v === 'string' ? /^(\d{4,6})-(\d{2})-(\d{2})(T([01]\d|2[0-3]):[0-5]\d)?$/.exec(v) : null;
    if (!hit || (hit[4] !== undefined) !== withTime) return false;
    const [y, m, d] = [Number(hit[1]), Number(hit[2]), Number(hit[3])];
    return m >= 1 && m <= 12 && d >= 1 && d <= daysInMonth(y, m);
  }

  // 項目の読み取り。未入力は契約の「空」の値にそろえ、壊れた値は INVALID にする。
  // 型や暦が合っている打ち間違い（割合150%、年を「26」など、画面で入力できてしまう値）は通す。
  // 計算では「要確認」になるので害は無い。1か所の打ち間違いで、書き出したバックアップ全体が
  // 復元できなくなるほうが困る。
  const INVALID = Symbol('invalid');
  const unlessBlank = (blank, read) => (v) => (isBlank(v) ? blank : read(v));
  const orInvalid = (ok, v) => (ok ? v : INVALID);
  const asId = (v) => orInvalid(typeof v === 'string' && v.trim() !== '', v);
  const asText = unlessBlank('', (v) => orInvalid(typeof v === 'string', v));
  const asRef = unlessBlank(null, (v) => orInvalid(typeof v === 'string', v));
  const asBool = unlessBlank(false, (v) => orInvalid(typeof v === 'boolean', v));
  const asDate = unlessBlank('', (v) => orInvalid(isOnCalendar(v, false), v));
  const asDateTime = unlessBlank(null, (v) => orInvalid(isOnCalendar(v, true), v));
  const asTime = unlessBlank('', (v) => normalizeTime(v) || INVALID);
  const asYen = unlessBlank(null, (v) => orInvalid(toNumber(v) !== null, toNumber(v)));
  const asAnyNumber = unlessBlank(null, (v) => orInvalid(Number.isFinite(v), v));
  const asInt = (min, max) => unlessBlank(null, (v) => orInvalid(toInt(v) !== null && toInt(v) >= min && toInt(v) <= max, toInt(v)));
  const asOneOf = (values, blank = INVALID) => unlessBlank(blank, (v) => orInvalid(values.includes(v), v));
  // 人からもらったファイルに javascript: などのリンクが仕込まれていても、画面へ渡さない
  const asUrl = unlessBlank('', (v) => orInvalid(
    typeof v === 'string' && !/^(javascript|data|vbscript):/i.test(v.replace(/[\u0000-\u0020]/g, '')), v
  ));

  const FIELDS = {
    hut: {
      id: [asId, 'id'], name: [asText, '名前'], area: [asText, 'エリア'],
      seasonStart: [asText, '営業開始'], seasonEnd: [asText, '営業終了'], closedDays: [asText, '休業日'],
      bookingMethod: [asOneOf(['web', 'phone', 'both', 'unknown'], 'unknown'), '予約方法'],
      phone: [asText, '電話番号'], price: [asYen, '料金'], paymentMethods: [asText, '支払い方法'],
      notes: [asText, 'メモ'], officialUrl: [asUrl, '公式サイト'], checkedAt: [asDate, '確認日']
    },
    rule: {
      type: [asOneOf(['season_fixed', 'months_before_same_day', 'months_before_first', 'unknown'], 'unknown'), '種類'],
      month: [asInt(1, 12), '月'], day: [asInt(1, 31), '日'], monthsBefore: [asInt(0, 120), '何か月前'],
      time: [asTime, '時刻'],
      monthEndPolicy: [asOneOf(['month_end', 'next_month_first', 'special'], null), '同日が無い月の扱い'],
      specialDay: [asInt(1, 31), '特例の日'],
      weekendShift: [asOneOf(['none', 'next_monday'], 'none'), '土日の扱い'],
      seasonYear: [asAnyNumber, '対象シーズンの年'], confirmedForSeasonYear: [asAnyNumber, '確認済みシーズンの年']
    },
    policy: { type: [asOneOf(['unknown', 'tiers', 'free', 'none'], 'unknown'), '種類'], note: [asText, 'メモ'] },
    tier: {
      minDaysBefore: [asAnyNumber, '何日前まで'], fixedYen: [asAnyNumber, '定額'],
      percent: [asAnyNumber, '割合'], minYen: [asAnyNumber, '最低額']
    },
    trip: {
      id: [asId, 'id'], title: [asText, '題名'], mountain: [asText, '山'], departDate: [asDate, '出発日'],
      nights: [asInt(0, 3660), '泊数'], memo: [asText, 'メモ'], packing: [asText, '持ち物']
    },
    stay: { id: [asId, 'id'], date: [asDate, '日付'], hutId: [asRef, '小屋'], reservationId: [asRef, '予約'] },
    transport: {
      id: [asId, 'id'], kind: [asOneOf(['jr', 'bus', 'car', 'other']), '種類'], label: [asText, '名前'],
      date: [asDate, '日付'], direction: [asText, '方向'], reservationId: [asRef, '予約']
    },
    customTask: {
      id: [asId, 'id'], title: [asText, '題名'], datetime: [asDateTime, '日時'], done: [asBool, '済み'], note: [asText, 'メモ']
    },
    reservation: {
      id: [asId, 'id'], kind: [asOneOf(['hut', 'jr', 'transport']), '種類'], refId: [asRef, '対応する計画'],
      label: [asText, '名前'], date: [asDate, '日付'], hutId: [asRef, '小屋'],
      status: [asOneOf(['not_booked', 'applied', 'booked_unpaid', 'booked_paid', 'cancelled']), '状態'],
      price: [asYen, '金額'], paidAmount: [asYen, '支払額'], paymentDeadline: [asDateTime, '支払期限'],
      note: [asText, 'メモ'], orphaned: [asBool, '計画外の印'], orphanReason: [asText, '計画外の理由']
    }
  };

  /** 1件を検査して写す。契約に無い項目は、画面側が足したものとみなしてそのまま残す。 */
  function readFields(raw, fields, where) {
    if (!isObj(raw)) refuse(`${where}の形式が正しくありません。`);
    const out = clone(raw);
    for (const [key, [read, name]] of Object.entries(fields)) {
      out[key] = read(raw[key]);
      if (out[key] === INVALID) refuse(`${where}の「${name}」が正しくありません。`);
    }
    return out;
  }

  function readItems(raw, where, read) {
    if (raw === null || raw === undefined) return [];
    if (!Array.isArray(raw)) refuse(`${where}の形式が正しくありません。`);
    const items = raw.map((item, i) => read(item, `${where}の${i + 1}件目`));
    const ids = items.map((x) => x.id).filter((id) => id !== undefined);
    if (new Set(ids).size !== ids.length) refuse(`${where}に、同じidのデータが重複しています。`);
    return items;
  }

  function readPolicyData(raw, where) {
    const policy = readFields(raw, FIELDS.policy, where);
    policy.tiers = readItems(policy.tiers, `${where}の段階`, (tier, at) => {
      // 定額・割合・最低額は、使う項目だけがあればよい（無い項目は足さない）
      const used = Object.entries(FIELDS.tier).filter(([key]) => key === 'minDaysBefore' || (isObj(tier) && key in tier));
      return readFields(tier, Object.fromEntries(used), at);
    });
    return policy;
  }

  function readHut(raw, at) {
    const where = isObj(raw) && text(raw.name) ? `山小屋「${text(raw.name)}」` : at;
    const hut = readFields(raw, FIELDS.hut, where);
    hut.cancelPolicy = readPolicyData(isBlank(raw.cancelPolicy) ? {} : raw.cancelPolicy, `${where}のキャンセル規定`);
    hut.rule = readFields(isBlank(raw.rule) ? {} : raw.rule, FIELDS.rule, `${where}の受付ルール`);
    return hut;
  }

  function readTrip(raw, at) {
    const where = isObj(raw) && text(raw.title) ? `山行「${text(raw.title)}」` : at;
    const trip = readFields(raw, FIELDS.trip, where);
    const rows = (fields) => (item, itemAt) => readFields(item, fields, itemAt);
    trip.stays = readItems(raw.stays, `${where}の宿泊`, rows(FIELDS.stay));
    trip.transports = readItems(raw.transports, `${where}の交通`, rows(FIELDS.transport));
    trip.customTasks = readItems(raw.customTasks, `${where}の自分で足したやること`, rows(FIELDS.customTask));
    trip.altDates = readItems(raw.altDates, `${where}の候補日`, (date, itemAt) => {
      const value = asDate(date);
      return value === INVALID ? refuse(`${itemAt}が正しい日付ではありません。`) : value;
    });
    trip.reservations = readItems(raw.reservations, `${where}の予約`, (item, itemAt) => {
      const r = readFields(item, FIELDS.reservation, itemAt);
      r.cancelPolicy = isBlank(item.cancelPolicy) ? null : readPolicyData(item.cancelPolicy, `${itemAt}のキャンセル規定`);
      return r;
    });
    return trip;
  }

  function readBackup(data) {
    if (!isObj(data)) refuse('「山の段取り」のバックアップではありません。');
    // 包みの無い state だけのJSONも、中身が正しければ受け付ける
    const wrapped = data.app !== undefined || data.state !== undefined;
    if (wrapped && data.app !== BACKUP_APP) refuse('「山の段取り」のバックアップではありません。');
    if (wrapped && data.backupVersion !== BACKUP_VERSION) refuse('対応していない版のバックアップです。アプリを最新にしてからお試しください。');
    const raw = wrapped ? data.state : data;
    if (!isObj(raw)) refuse('バックアップの中身がありません。');
    if (raw.version !== STATE_VERSION) refuse('データの版が違うか、「山の段取り」のデータではないため読み込めません。');
    if (!Array.isArray(raw.huts)) refuse('山小屋の一覧が無いか、壊れています。');
    if (!Array.isArray(raw.trips)) refuse('山行の一覧が無いか、壊れています。');
    return { ...clone(raw), huts: readItems(raw.huts, '山小屋', readHut), trips: readItems(raw.trips, '山行', readTrip) };
  }

  function parseBackup(source) {
    if (typeof source !== 'string' || source.trim() === '') return { ok: false, error: 'ファイルの中身が空です。' };
    let data;
    try {
      data = JSON.parse(source.replace(/^\uFEFF/, ''));
    } catch (e) {
      return { ok: false, error: 'ファイルを読み取れません。途中で切れているか、バックアップ以外のファイルの可能性があります。' };
    }
    try {
      return { ok: true, state: readBackup(data) };
    } catch (e) {
      return { ok: false, error: e instanceof BackupError ? e.message : 'バックアップの内容を読み取れませんでした。' };
    }
  }

  // ───────────────────────── 小屋情報の古さ ─────────────────────────

  /** 確認日から thresholdDays 日を過ぎたか。確認日や基準日が分からないときも「古い（要確認）」とする。 */
  function isStaleHut(hut, nowDateStr, thresholdDays) {
    const now = resolveNow(nowDateStr);
    const age = now && isObj(hut) ? diffDays(now.slice(0, 10), hut.checkedAt) : null;
    const limit = toNumber(thresholdDays);
    return age === null || age > (limit === null ? 180 : limit);
  }

  return {
    uid,
    isValidDateStr,
    addDays,
    diffDays,
    weekday,
    formatDateJa,
    formatDateTimeJa,
    certaintyLabel,
    hutBookingOpen,
    jrDates,
    generateTasks,
    generateAltTasks,
    cancellationEstimate,
    decisionDate,
    syncReservations,
    buildICS,
    serializeBackup,
    parseBackup,
    isStaleHut
  };
});
