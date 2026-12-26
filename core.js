/**
 * core.js — 登山予約管理アプリの純粋ロジック（UI・保存処理は含まない）
 * ブラウザ: window.YamaCore ／ Node: require('./core.js')（ES2020 以降）
 * 作成: Claude Opus 5.6（思考エフォート最大）— 2026-12-27、claude.ai経由で依頼して回収
 *
 * 前提と限界
 * - 日付・日時は日本時間の壁時計文字列。計算は UTC 基準の整数で行い、端末のタイムゾーンに依存しない。
 * - 現在時刻を使う関数は、引数で基準日時を差し替えられる。
 * - 分からないものは null か 'unknown' で返し、推測した値で埋めない。
 * - 祝日と小屋の臨時休業はデータを持たないため判定しない。振替の対象は土日だけ。
 * - JR の既定キャンセル料は指定席を想定した簡易モデル。券種が違うときは
 *   reservation.cancelPolicy で上書きする。
 */
(function (factory) {
  'use strict';
  const api = factory();
  if (typeof module === 'object' && module !== null && module.exports) module.exports = api; // Node
  if (typeof window !== 'undefined') window.YamaCore = api; // ブラウザ
})(function () {
  'use strict';

  // ===== 定数 =====

  const MS_PER_MINUTE = 60 * 1000;
  const MINUTES_PER_DAY = 24 * 60;
  const MS_PER_DAY = MINUTES_PER_DAY * MS_PER_MINUTE;
  const JST_OFFSET_MINUTES = 9 * 60; // 日本には夏時間が無いので固定値でよい
  const DEFAULT_STALE_DAYS = 180;
  const WEEKDAYS_JA = '日月火水木金土';
  const TRANSPORT_NAMES = { jr: 'JR', bus: 'バス', car: '車', other: 'その他の交通' };
  const UNNAMED_HUT = '名称未設定の小屋';

  const CERTAINTY_LABELS = new Map([
    ['confirmed', '確定した日'],
    ['calculated', 'ルールから計算した日'],
    ['provisional_prev_season', '前シーズンのルールによる仮計算'],
    ['estimate', '目安'],
    ['unknown', '要確認'],
  ]);

  /** 予約がこの状態ならタスクは完了とみなす（cancelled は別に not_needed とする） */
  const DONE_STATUSES = {
    hut_open: ['applied', 'booked_unpaid', 'booked_paid'],
    jr_pre: ['applied', 'booked_unpaid', 'booked_paid'],
    jr_release: ['booked_unpaid', 'booked_paid'], // 申込中は結果の確認がまだ残っている
    payment_deadline: ['booked_paid'],
  };

  const JR_DEFAULT_POLICY = {
    type: 'tiers',
    tiers: [
      { minDaysBefore: 2, fixedYen: 340 },
      { minDaysBefore: 0, percent: 30, minYen: 340 },
    ],
  };

  // ===== 汎用ヘルパー =====

  const isNil = (v) => v === null || v === undefined;
  const isObject = (v) => typeof v === 'object' && v !== null && !Array.isArray(v);
  const objectsIn = (v) => (Array.isArray(v) ? v.filter(isObject) : []);
  const pad = (n, width) => String(n).padStart(width, '0');
  const compare = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  /** 両方とも未設定のものを「同じ ID」と誤判定しない比較 */
  const sameId = (a, b) => !isNil(a) && a === b;

  const findById = (list, id) => objectsIn(list).find((x) => sameId(x.id, id)) || null;
  const formatYen = (n) => `${String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ',')}円`;

  /** 数値と数値文字列だけを数値にする。空文字は 0 ではなく null（未入力と 0円 を区別する） */
  function toNumber(v) {
    const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
    return typeof n === 'number' && Number.isFinite(n) ? n : null;
  }

  function toInteger(v) {
    const n = toNumber(v);
    return Number.isInteger(n) ? n : null;
  }

  function cloneJson(v) {
    if (Array.isArray(v)) return v.map(cloneJson);
    if (!isObject(v)) return v;
    return Object.fromEntries(Object.entries(v).map(([key, value]) => [key, cloneJson(value)]));
  }

  // ===== 1. ID =====

  let uidCounter = 0;

  /** 同じミリ秒に続けて呼ばれても重ならないよう、時刻・連番・乱数を組み合わせる */
  function uid(prefix) {
    uidCounter = (uidCounter + 1) % 36 ** 3;
    const random = Math.random().toString(36).slice(2, 8).padEnd(6, '0');
    return `${prefix || 'id'}_${Date.now().toString(36)}${pad(uidCounter.toString(36), 3)}${random}`;
  }

  // ===== 2. 日付・日時 =====

  // Date は UTC 系のメソッドだけを使い、日付を「1970-01-01 からの通日（整数）」にして計算する。

  const daysInMonth = (y, m) => new Date(Date.UTC(y, m, 0)).getUTCDate();
  const toDateStr = (y, m, d) => `${pad(y, 4)}-${pad(m, 2)}-${pad(d, 2)}`;
  const toDayNumber = ({ y, m, d }) => Date.UTC(y, m - 1, d) / MS_PER_DAY;
  const atTime = (dateStr, time) => (dateStr === null ? null : `${dateStr}T${time}`);

  function fromDayNumber(dayNumber) {
    const t = new Date(dayNumber * MS_PER_DAY);
    return toDateStr(t.getUTCFullYear(), t.getUTCMonth() + 1, t.getUTCDate());
  }

  /** 実在する日付だけを {y, m, d} にする。不正なら null */
  function parseDate(s) {
    const hit = typeof s === 'string' ? /^(\d{4})-(\d{2})-(\d{2})$/.exec(s) : null;
    if (!hit) return null;
    const [y, m, d] = hit.slice(1).map(Number);
    // Date.UTC は 0〜99 年を 1900 年代と解釈するので、その範囲は受け付けない
    if (y < 100 || m < 1 || m > 12 || d < 1 || d > daysInMonth(y, m)) return null;
    return { y, m, d };
  }

  function isValidDateStr(s) {
    return parseDate(s) !== null;
  }

  function isValidTimeStr(s) {
    return typeof s === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(s);
  }

  function isValidDateTimeStr(s) {
    if (typeof s !== 'string' || s[10] !== 'T') return false;
    return isValidDateStr(s.slice(0, 10)) && isValidTimeStr(s.slice(11));
  }

  /** n 日後（負数なら前）。不正な入力や、4桁年に収まらない結果は null */
  function addDays(dateStr, n) {
    const date = parseDate(dateStr);
    if (!date || !Number.isInteger(n)) return null;
    const result = fromDayNumber(toDayNumber(date) + n);
    return isValidDateStr(result) ? result : null;
  }

  /** a - b の日数。どちらかが不正なら null */
  function diffDays(a, b) {
    const dateA = parseDate(a);
    const dateB = parseDate(b);
    return dateA && dateB ? toDayNumber(dateA) - toDayNumber(dateB) : null;
  }

  /** 0=日曜 … 6=土曜。不正なら null */
  function weekday(dateStr) {
    const date = parseDate(dateStr);
    return date ? new Date(toDayNumber(date) * MS_PER_DAY).getUTCDay() : null;
  }

  function formatDateJa(dateStr) {
    const date = parseDate(dateStr);
    return date ? `${date.y}年${date.m}月${date.d}日(${WEEKDAYS_JA[weekday(dateStr)]})` : '';
  }

  function formatDateTimeJa(dtStr) {
    return isValidDateTimeStr(dtStr) ? `${formatDateJa(dtStr.slice(0, 10))} ${dtStr.slice(11)}` : '';
  }

  function formatMonthDay(dateStr) {
    const date = parseDate(dateStr);
    return date ? `${date.m}月${date.d}日` : '';
  }

  /** 年月を delta か月ずらす */
  function shiftMonth(y, m, delta) {
    const index = y * 12 + (m - 1) + delta;
    const year = Math.floor(index / 12);
    return { y: year, m: index - year * 12 + 1 };
  }

  function toMinutes(dtStr) {
    const [hour, minute] = dtStr.slice(11).split(':').map(Number);
    return toDayNumber(parseDate(dtStr.slice(0, 10))) * MINUTES_PER_DAY + hour * 60 + minute;
  }

  function fromMinutes(total) {
    const day = Math.floor(total / MINUTES_PER_DAY);
    const rest = total - day * MINUTES_PER_DAY;
    return `${fromDayNumber(day)}T${pad(Math.floor(rest / 60), 2)}:${pad(rest % 60, 2)}`;
  }

  function currentJst() {
    return fromMinutes(Math.floor(Date.now() / MS_PER_MINUTE) + JST_OFFSET_MINUTES);
  }

  /**
   * 現在時刻で補うのは省略されたときだけ。形式の違う値（UTC の ISO 文字列など）を黙って
   * 現在時刻に置き換えると期限や金額が静かに狂うため、呼び出し側の誤りとして例外にする。
   */
  function resolveNow(now) {
    if (isNil(now)) return currentJst();
    if (isValidDateTimeStr(now)) return now;
    if (isValidDateStr(now)) return atTime(now, '00:00');
    throw new RangeError(`now は日本時間の 'YYYY-MM-DDTHH:MM' で指定してください: ${String(now)}`);
  }

  // ===== 11. 確度ラベル =====

  /**
   * 'estimate' は用途で意味が違う。通常は「目安」だが、判断期限（kind='decision'）では
   * 根拠が揃うまで置いておく日付なので「仮の日付」とする。
   */
  function certaintyLabel(certainty, kind) {
    if (certainty === 'estimate' && kind === 'decision') return '仮の日付';
    return CERTAINTY_LABELS.get(certainty) || CERTAINTY_LABELS.get('unknown');
  }

  // ===== 3. 小屋の予約受付開始 =====

  function hutBookingOpen(hut, stayDate) {
    const rule = isObject(hut) && isObject(hut.rule) ? hut.rule : null;
    const stay = parseDate(stayDate);
    if (!rule || !stay || !isValidTimeStr(rule.time)) return null;
    switch (rule.type) {
      case 'season_fixed':
        return openOnSeasonDate(rule, stay);
      case 'months_before_same_day':
        return openOnSameDay(rule, stay);
      case 'months_before_first':
        return openOnFirstDay(rule, stay);
      default:
        return null; // 'unknown' を含む。推測しない
    }
  }

  function openResult(date, time, certainty, note) {
    if (!isValidDateStr(date)) return null;
    return { datetime: atTime(date, time), certainty, certaintyLabel: certaintyLabel(certainty), note };
  }

  /**
   * 毎年決まった日に、そのシーズン分の受付が始まる小屋。
   * シーズン年 =「受付開始日が属する年」と定義し、宿泊日以前で直近の受付開始日を採用する。
   *   宿泊月 > 開始月、または同じ月で宿泊日 >= 開始日 → 宿泊日と同じ年
   *   それ以外 → 前年（例: 10月受付開始の小屋に1月に泊まるなら、前年10月の受付分）
   * 月だけで比べると、同じ月の中で受付開始が宿泊日より後になる矛盾が起きるため、日まで比べる。
   */
  function openOnSeasonDate(rule, stay) {
    const month = toInteger(rule.month);
    const day = toInteger(rule.day);
    if (month === null || day === null) return null;
    const isSameYear = stay.m > month || (stay.m === month && stay.d >= day);
    const seasonYear = isSameYear ? stay.y : stay.y - 1;
    const { certainty, note } = judgeSeasonRule(rule, seasonYear);
    return openResult(toDateStr(seasonYear, month, day), rule.time, certainty, note);
  }

  /** 登録されたルールが、対象のシーズン年にどこまで使えるかを判定する */
  function judgeSeasonRule(rule, seasonYear) {
    const season = `${seasonYear}年シーズン`;
    const confirmedYear = toInteger(rule.confirmedForSeasonYear);
    const ruleYear = toInteger(rule.seasonYear) ?? confirmedYear;
    if (confirmedYear === seasonYear) {
      return { certainty: 'confirmed', note: `${season}の受付開始日として確認済みです。` };
    }
    if (ruleYear === seasonYear) {
      return {
        certainty: 'calculated',
        note: `${season}のルールとして登録されていますが、公式発表で確認した記録がありません。`,
      };
    }
    // 2年以上前のルールもここに含める。何年のルールかは note で分かるようにする
    if (ruleYear !== null && ruleYear < seasonYear) {
      return {
        certainty: 'provisional_prev_season',
        note:
          `${season}の受付開始日は未確認です。${ruleYear}年シーズンのルールを当てはめた` +
          '仮計算なので、公式発表を確認してください。',
      };
    }
    return {
      certainty: 'unknown',
      note: `登録されたルールが${season}に使えるか判断できません。公式発表を確認してください。`,
    };
  }

  /** 宿泊日の n か月前の同日に受付が始まる小屋 */
  function openOnSameDay(rule, stay) {
    const monthsBefore = toInteger(rule.monthsBefore);
    if (monthsBefore === null || monthsBefore < 0) return null;
    const target = shiftMonth(stay.y, stay.m, -monthsBefore);
    const basis = `宿泊日の${monthsBefore}か月前の同日`;
    if (stay.d <= daysInMonth(target.y, target.m)) {
      const sameDay = toDateStr(target.y, target.m, stay.d);
      return openResult(sameDay, rule.time, 'calculated', `${basis}です。`);
    }
    const substitute = substituteForMissingDay(rule, target);
    const note = `${basis}が無い月なので、小屋のルールに従って${formatDateJa(substitute)}としています。`;
    return openResult(substitute, rule.time, 'calculated', note);
  }

  /** 同日が無い月の代わりの日。小屋ごとに扱いが違うので、方針が未登録なら null（推測しない） */
  function substituteForMissingDay(rule, target) {
    const lastDay = daysInMonth(target.y, target.m);
    switch (rule.monthEndPolicy) {
      case 'month_end':
        return toDateStr(target.y, target.m, lastDay);
      case 'next_month_first': {
        const next = shiftMonth(target.y, target.m, 1);
        return toDateStr(next.y, next.m, 1);
      }
      case 'special': {
        const day = toInteger(rule.specialDay);
        return day === null ? null : toDateStr(target.y, target.m, Math.min(day, lastDay));
      }
      default:
        return null;
    }
  }

  /** 宿泊月の n か月前の1日に受付が始まる小屋 */
  function openOnFirstDay(rule, stay) {
    const monthsBefore = toInteger(rule.monthsBefore);
    if (monthsBefore === null || monthsBefore < 0) return null;
    const target = shiftMonth(stay.y, stay.m, -monthsBefore);
    const first = toDateStr(target.y, target.m, 1);
    const dayOfWeek = weekday(first);
    const notes = [`宿泊月の${monthsBefore}か月前の1日です。`];
    let date = first;
    if (dayOfWeek === 0 || dayOfWeek === 6) {
      if (rule.weekendShift === 'next_monday' || rule.weekendShift === 'next_weekday') {
        // 祝日データを持たないため、next_weekday も next_monday と同じ「翌月曜」になる
        date = addDays(first, dayOfWeek === 6 ? 2 : 1);
        notes.push(`${formatDateJa(first)}が週末なので、翌月曜に振り替えています。`);
      } else if (rule.weekendShift !== 'none') {
        notes.push('土日の振替の有無が未登録なので、振替なしで計算しています。');
      }
    }
    notes.push('祝日は考慮していません。');
    return openResult(date, rule.time, 'calculated', notes.join(''));
  }

  // ===== 4. JR の受付・発売日 =====

  /** 発売は乗車日の1か月前の同日10:00。前月に同日が無ければ乗車月の1日。不正な日付なら null */
  function jrDates(rideDate) {
    const ride = parseDate(rideDate);
    if (!ride) return null;
    const previous = shiftMonth(ride.y, ride.m, -1);
    const hasSameDay = ride.d <= daysInMonth(previous.y, previous.m);
    const releaseDate = hasSameDay
      ? toDateStr(previous.y, previous.m, ride.d)
      : toDateStr(ride.y, ride.m, 1);
    return {
      preApply: atTime(addDays(releaseDate, -7), '14:00'),
      release: atTime(releaseDate, '10:00'),
    };
  }

  // ===== 計画（宿泊・交通）と予約の対応付け（5・8 で使用） =====

  /** 宿泊と交通を、予約と突き合わせやすい同じ形にそろえる */
  function planItems(trip, huts) {
    const stays = objectsIn(trip.stays).map((stay) => {
      const hut = findById(huts, stay.hutId);
      return {
        source: stay,
        kind: 'hut',
        refId: stay.id,
        reservationId: stay.reservationId,
        hutId: stay.hutId || null,
        date: stay.date,
        label: (hut && hut.name) || null,
      };
    });
    const transports = objectsIn(trip.transports).map((transport) => ({
      source: transport,
      kind: transport.kind === 'jr' ? 'jr' : 'transport',
      refId: transport.id,
      reservationId: transport.reservationId,
      hutId: null,
      date: transport.date,
      label: transport.label || TRANSPORT_NAMES[transport.kind] || TRANSPORT_NAMES.other,
    }));
    return [...stays, ...transports];
  }

  /** ID で紐付いているか。宿泊と交通の ID が偶然同じでも混同しない */
  function isLinked(reservation, plan) {
    const isSameGroup = (reservation.kind === 'hut') === (plan.kind === 'hut');
    const hasLink = sameId(plan.refId, reservation.refId) || sameId(plan.reservationId, reservation.id);
    return isSameGroup && hasLink;
  }

  /**
   * 予約の対象が今の計画と同じか。同じ宿泊枠でも、小屋を変えたら別の予約として扱う。
   * そうしないと「A小屋の支払済み予約」が「B小屋の支払済み予約」に化けてしまう。
   */
  function isSameTarget(reservation, plan) {
    if (reservation.kind !== plan.kind) return false;
    return plan.kind !== 'hut' || !reservation.hutId || reservation.hutId === plan.hutId;
  }

  /**
   * 計画に対応する予約を1件選ぶ。取り消して取り直した場合など候補が複数あるときは、
   * 取消済みでない ＞ 計画内 ＞ 計画側から明示的に紐付いている、の順に優先する。
   */
  function findLinkedReservation(plan, reservations) {
    const score = (r) =>
      (r.status !== 'cancelled' ? 4 : 0) + (!r.orphaned ? 2 : 0) + (sameId(plan.reservationId, r.id) ? 1 : 0);
    const matches = reservations.filter((r) => isLinked(r, plan) && isSameTarget(r, plan));
    return matches.sort((a, b) => score(b) - score(a))[0] || null;
  }

  // ===== 5. タスク生成 =====

  function generateTasks(state, nowDtStr) {
    const now = resolveNow(nowDtStr);
    return sortTasks(objectsIn(state && state.trips).flatMap((trip) => tasksForTrip(state, trip, now)));
  }

  /**
   * 候補日に出発した場合のタスク。元の trip は変更しない。
   * 元の日程の予約は候補日には使えず取り直しになるため、すべて未予約として逆算する。
   */
  function generateAltTasks(state, tripId, altDate, nowDtStr) {
    const now = resolveNow(nowDtStr);
    const trip = findById(state && state.trips, tripId);
    const days = trip ? diffDays(altDate, trip.departDate) : null;
    if (days === null) return [];
    const premise = `候補日（${formatDateJa(altDate)}出発）の場合。`;
    const tasks = tasksForTrip(state, shiftTrip(trip, days), now).map((task) => ({
      ...task,
      id: `${task.id}:alt:${altDate}`, // 本来の日程のタスクとカレンダー上で衝突させない
      reservationId: null, // 元の予約を誤って操作させない
      note: premise + (task.kind === 'custom' ? '日時は元の計画のままです。' : '') + task.note,
    }));
    return sortTasks(tasks);
  }

  /**
   * 日程全体を days 日ずらした複製を作る。
   * customTasks は利用者が決めた日時で、出発日との関係が分からないため動かさない。
   */
  function shiftTrip(trip, days) {
    const shiftAll = (items) => objectsIn(items).map((item) => ({ ...item, date: addDays(item.date, days) }));
    const reservations = objectsIn(trip.reservations).filter((r) => !r.orphaned);
    return {
      ...trip,
      departDate: addDays(trip.departDate, days),
      stays: shiftAll(trip.stays),
      transports: shiftAll(trip.transports),
      reservations: shiftAll(reservations).map((r) => ({
        ...r,
        status: 'not_booked',
        paidAmount: null,
        paymentDeadline: null,
      })),
    };
  }

  function sortTasks(tasks) {
    return tasks.sort((a, b) => compare(a.datetime, b.datetime) || compare(a.id, b.id));
  }

  /** 日時が無い・不正なものは時系列に置けないので除く（日時を推測しない）。元データは trip に残る */
  function tasksForTrip(state, trip, now) {
    const drafts = [
      ...planItems(trip, state.huts).flatMap((plan) => bookingDrafts(state, trip, plan, now)),
      ...paymentDrafts(trip),
      ...scheduleDrafts(state, trip),
      ...customDrafts(trip),
    ];
    return drafts
      .filter((draft) => isValidDateTimeStr(draft.datetime))
      .map((draft) => toTask(trip, draft, now));
  }

  function toTask(trip, draft, now) {
    const { kind, refId, title, datetime, certainty, status = 'todo', note = '', reservation } = draft;
    // 予定日時を過ぎても status は変えない（対応したかどうかは利用者にしか分からない）
    const isOverdue = status === 'todo' && datetime < now;
    return {
      id: [trip.id, kind, refId].filter((part) => !isNil(part)).join(':'), // 再生成しても変わらない
      tripId: trip.id,
      reservationId: reservation ? reservation.id : null,
      kind,
      title,
      datetime,
      certainty,
      certaintyLabel: certaintyLabel(certainty, kind),
      status,
      note: isOverdue ? `${note}予定日時を過ぎています。` : note,
    };
  }

  function statusFromReservation(kind, reservation) {
    if (!reservation) return 'todo';
    if (reservation.status === 'cancelled') return 'not_needed';
    return DONE_STATUSES[kind].includes(reservation.status) ? 'done' : 'todo';
  }

  /** 宿泊・交通1件ぶんの受付開始タスク。バスや車には共通の受付開始ルールが無いので作らない */
  function bookingDrafts(state, trip, plan, now) {
    const candidates = objectsIn(trip.reservations).filter((r) => !r.orphaned);
    const reservation = findLinkedReservation(plan, candidates);
    const draft = (kind, title, datetime, certainty, note) => ({
      kind,
      refId: plan.refId,
      title,
      datetime,
      certainty,
      status: statusFromReservation(kind, reservation),
      note,
      reservation,
    });

    if (plan.kind === 'hut') {
      const hut = findById(state.huts, plan.hutId);
      const open = hutBookingOpen(hut, plan.date);
      if (!open) return [];
      const title = `${plan.label || UNNAMED_HUT} 予約受付開始（${formatMonthDay(plan.date)}泊）`;
      const needsRecheck = statusFromReservation('hut_open', reservation) === 'todo' && isStaleHut(hut, now);
      const staleNote = needsRecheck
        ? '小屋情報の確認日が古いか未記録なので、公式情報を再確認してください。'
        : '';
      return [draft('hut_open', title, open.datetime, open.certainty, open.note + staleNote)];
    }

    const dates = plan.kind === 'jr' ? jrDates(plan.date) : null;
    if (!dates) return [];
    const ride = `（${formatMonthDay(plan.date)}乗車）`;
    return [
      draft(
        'jr_pre',
        `${plan.label} 事前受付開始${ride}`,
        dates.preApply,
        'calculated',
        '発売開始日の7日前14:00から申し込めます。'
      ),
      draft(
        'jr_release',
        `${plan.label} 発売・結果確認${ride}`,
        dates.release,
        'calculated',
        '事前受付に申し込んだ場合は結果を確認し、申し込んでいない場合は購入してください。'
      ),
    ];
  }

  /** 計画から外れた予約も、取り消すまでは支払いや取消の対応が必要なので期限を残す */
  function paymentDrafts(trip) {
    return objectsIn(trip.reservations).map((reservation) => ({
      kind: 'payment_deadline',
      refId: reservation.id,
      title: `${reservation.label || '予約'} 支払期限`,
      datetime: reservation.paymentDeadline,
      certainty: 'confirmed',
      status: statusFromReservation('payment_deadline', reservation),
      note: reservation.orphaned ? '計画から外れた予約です。取り消すかどうか確認してください。' : '',
      reservation,
    }));
  }

  /** 行程から決まるタスク（判断期限・前日確認・下山連絡） */
  function scheduleDrafts(state, trip) {
    const tripName = trip.title || trip.mountain || '登山計画';
    const nights = toInteger(trip.nights);
    const returnDate = nights !== null && nights >= 0 ? addDays(trip.departDate, nights) : null;
    const drafts = [
      {
        kind: 'pre_check',
        title: `${tripName} 出発前日の最終確認`,
        datetime: atTime(addDays(trip.departDate, -1), '18:00'),
        certainty: 'estimate',
        note: '天気・交通・装備・予約内容を確認してください。',
      },
      {
        kind: 'descent_contact',
        title: `${tripName} 下山連絡`,
        datetime: atTime(returnDate, '20:00'),
        certainty: 'estimate',
        note: '下山したことを家族や関係者に連絡してください。',
      },
    ];
    const decision = decisionForTrip(state, trip);
    if (decision) {
      drafts.push({
        kind: 'decision',
        title: `${tripName} 行く・やめるの判断期限`,
        datetime: decision.datetime,
        certainty: decision.certainty,
        note: decision.reason,
      });
    }
    return drafts;
  }

  function customDrafts(trip) {
    return objectsIn(trip.customTasks).map((task) => ({
      kind: 'custom',
      refId: task.id,
      title: task.title || '（無題）',
      datetime: task.datetime,
      certainty: 'confirmed', // 利用者自身が決めた日時
      status: task.done ? 'done' : 'todo',
    }));
  }

  // ===== キャンセル規定の共通処理（6・7 で使用） =====

  /** 取り消しの対象になり得る予約（計画外と取消済みを除く） */
  const activeReservations = (trip) =>
    objectsIn(trip && trip.reservations).filter((r) => !r.orphaned && r.status !== 'cancelled');

  /**
   * 計算に使える段階表を、早い時期（minDaysBefore が大きい）順で返す。
   * 段階に欠落があると金額も期限も信用できないため、規定全体を不明（null）として扱う。
   * 注意: 先頭の段階は、それより早い時期にもずっと適用される。
   *       無料期間があるなら percent:0 の段階として登録すること。
   */
  function usableTiers(policy) {
    if (!isObject(policy) || policy.type !== 'tiers' || !Array.isArray(policy.tiers)) return null;
    const tiers = policy.tiers.map((raw) => {
      const tier = isObject(raw) ? raw : {};
      return {
        minDaysBefore: toInteger(tier.minDaysBefore),
        fixedYen: toNumber(tier.fixedYen),
        percent: toNumber(tier.percent),
        minYen: toNumber(tier.minYen),
      };
    });
    const isBroken = (t) => t.minDaysBefore === null || (t.fixedYen === null && t.percent === null);
    if (tiers.length === 0 || tiers.some(isBroken)) return null;
    return tiers.sort((a, b) => b.minDaysBefore - a.minDaysBefore);
  }

  /** 優先順: 予約ごとの規定 → 小屋の規定 / JR の既定。バスなど既定の無いものは不明のまま返す */
  function cancelTermsFor(state, reservation) {
    if (isObject(reservation.cancelPolicy)) {
      return { tiers: usableTiers(reservation.cancelPolicy), source: 'この予約の規定' };
    }
    if (reservation.kind === 'hut') {
      const hut = findById(state.huts, reservation.hutId);
      return { tiers: usableTiers(hut && hut.cancelPolicy), source: '小屋の規定' };
    }
    if (reservation.kind === 'jr') {
      return { tiers: usableTiers(JR_DEFAULT_POLICY), source: 'JRの既定の払戻手数料' };
    }
    return { tiers: null, source: '' };
  }

  /** 1つの段階のキャンセル料。率の計算に必要な料金が無ければ null */
  function tierFee(tier, price) {
    if (tier.fixedYen !== null) return tier.fixedYen; // 0円 も有効な値
    const minYen = tier.minYen ?? 0;
    if (tier.percent === 0) return minYen; // 0% なら料金が未入力でも確定できる
    if (price === null) return null;
    return Math.max(Math.round((price * tier.percent) / 100), minYen);
  }

  function describeTier(tier) {
    if (tier.fixedYen !== null) return tier.fixedYen === 0 ? '無料' : formatYen(tier.fixedYen);
    if (tier.percent === 0 && !tier.minYen) return '無料';
    return `料金の${tier.percent}%${tier.minYen ? `・最低${formatYen(tier.minYen)}` : ''}`;
  }

  // ===== 6. キャンセル料の見積もり =====

  /**
   * 計画から外れた（orphaned）予約は集計に入らない。取り消し忘れを防ぐため、UI では別枠で示すこと。
   * 該当する trip が無ければ空の集計を返す。
   */
  function cancellationEstimate(state, tripId, nowDtStr) {
    const today = resolveNow(nowDtStr).slice(0, 10);
    const reservations = activeReservations(findById(state && state.trips, tripId));
    const items = reservations.map((r) => estimateItem(state, r, today));
    return {
      totalKnown: items.reduce((sum, item) => sum + (item.amount ?? 0), 0),
      hasUnknown: items.some((item) => item.unknown),
      items,
      toCancel: reservations.filter((r) => r.status !== 'not_booked').map((r) => r.id),
    };
  }

  function estimateItem(state, reservation, today) {
    const result = (amount, reason) => ({
      reservationId: reservation.id,
      label: reservation.label || '予約',
      amount,
      unknown: amount === null, // 不明を 0円 として扱わない
      reason,
    });
    if (reservation.status === 'not_booked') return result(0, '未予約なのでキャンセル料はかかりません。');

    const { tiers, source } = cancelTermsFor(state, reservation);
    if (!tiers) return result(null, 'キャンセル規定が不明です。予約先に確認してください。');
    const daysBefore = diffDays(reservation.date, today);
    if (daysBefore === null) return result(null, '予約日が未設定なので計算できません。');
    if (daysBefore < 0) return result(null, '予約日を過ぎています。予約先に確認してください。');

    const timing = daysBefore === 0 ? '当日' : `${daysBefore}日前`;
    const tier = tiers.find((t) => t.minDaysBefore <= daysBefore);
    if (!tier) return result(null, `${source}に${timing}の料金が登録されていません。`);

    const price = toNumber(reservation.price);
    const amount = tierFee(tier, price);
    const basis = `${source}では${timing}は${describeTier(tier)}`;
    const premise =
      reservation.status === 'applied' ? '申込中で未確定なので、予約が成立した場合の条件です。' : '';
    if (amount === null) return result(null, `${basis}ですが、料金が未入力なので計算できません。${premise}`);
    return result(amount, `${basis}です。${premise}`);
  }

  // ===== 7. 行く・やめるの判断期限 =====

  function decisionDate(state, tripId) {
    const trip = findById(state && state.trips, tripId);
    return trip ? decisionForTrip(state, trip) : null;
  }

  function decisionForTrip(state, trip) {
    const reservations = activeReservations(trip);
    const known = reservations
      .map((reservation) => ({ reservation, tiers: cancelTermsFor(state, reservation).tiers }))
      .filter(({ reservation, tiers }) => tiers !== null && isValidDateStr(reservation.date));
    const unknownCount = reservations.length - known.length;

    const firstRise = known
      .map(({ reservation, tiers }) => findFirstRise(reservation, tiers))
      .filter((rise) => rise !== null)
      .sort((a, b) => compare(a.date, b.date))[0];

    if (firstRise) {
      const { label, date, before, after } = firstRise;
      const reason =
        `「${label}」のキャンセル料が${formatDateJa(date)}から上がります` +
        `（${describeTier(before)} → ${describeTier(after)}）。その前日を期限にしています。` +
        (unknownCount > 0 ? `規定が不明な予約${unknownCount}件の期限は含んでいません。` : '');
      return decisionResult(addDays(date, -1), 'calculated', reason);
    }
    // すべての規定が分かっていて料金が上がる日が無いなら、料金から決まる期限は存在しない
    if (known.length > 0 && unknownCount === 0) return null;
    return decisionResult(
      addDays(trip.departDate, -3),
      'estimate',
      'キャンセル料が上がる日を計算できないので、仮に出発3日前としています。' +
        '規定が分かったら見直してください。'
    );
  }

  function decisionResult(date, certainty, reason) {
    if (date === null) return null;
    return {
      datetime: atTime(date, '18:00'),
      certainty,
      certaintyLabel: certaintyLabel(certainty, 'decision'),
      reason,
    };
  }

  /**
   * 料金が最初に上がる日を探す。daysBefore が前の段階の minDaysBefore を下回る日
   * （予約日 - (minDaysBefore - 1) 日）に次の段階へ移る。
   * 最初の段階は予約した時点からの料金なので、遷移に数えない。
   */
  function findFirstRise(reservation, tiers) {
    const price = toNumber(reservation.price);
    for (let i = 1; i < tiers.length; i++) {
      const before = tiers[i - 1];
      const after = tiers[i];
      if (canFeeRise(before, after, price)) {
        const date = addDays(reservation.date, -(before.minDaysBefore - 1));
        return { label: reservation.label || '予約', date, before, after };
      }
    }
    return null;
  }

  /**
   * 料金が未入力だと「340円 → 30%」のような比較ができない。その場合は、料金しだいで
   * 上がり得るなら上がるとみなし、期限を見逃さない側に倒す。
   * キャンセル料は「定額」か「率と最低額」で決まるので、料金が 0円 のときと
   * 十分大きいときの両端で比べれば、上がり得るかどうかを判定できる。
   */
  function canFeeRise(before, after, price) {
    const prices = price === null ? [0, 1e12] : [price];
    return prices.some((p) => tierFee(after, p) > tierFee(before, p));
  }

  // ===== 8. 計画と予約の同期 =====

  /**
   * 計画に合わせて予約一覧を整えた、新しい trip を返す（入力は変更しない）。
   * 注意: 予約済みの date も計画に追従する。予約先への日程変更の連絡は別に必要。
   */
  function syncReservations(trip, huts) {
    if (!isObject(trip)) return null;
    const next = cloneJson(trip);
    const reservations = objectsIn(next.reservations);
    const plans = planItems(next, huts);
    const claimed = new Set();

    // 確実な対応から順に、全計画へ割り当てる（弱い条件で他の宿泊の予約を奪わない）
    for (const find of [findLinkedReservation, findReturnedReservation, findReusableReservation]) {
      for (const plan of plans) {
        if (plan.reservation) continue;
        plan.reservation = find(plan, reservations.filter((r) => !claimed.has(r)));
        if (plan.reservation) claimed.add(plan.reservation);
      }
    }

    for (const plan of plans) {
      if (!plan.reservation) {
        plan.reservation = createReservation(plan);
        reservations.push(plan.reservation);
        claimed.add(plan.reservation);
      }
      alignWithPlan(plan.reservation, plan);
      plan.source.reservationId = plan.reservation.id;
    }

    // 残りは計画から外れた予約。実際の予約が生きている可能性があるので、消さずに印を付ける
    for (const reservation of reservations) {
      if (claimed.has(reservation)) continue;
      if (!reservation.orphaned || !reservation.orphanReason) {
        reservation.orphanReason = describeOrphan(reservation, plans);
      }
      reservation.orphaned = true;
    }

    next.reservations = reservations;
    return next;
  }

  /**
   * 宿泊や交通を消して登録し直した（ID が変わった）場合も、内容と日付が同じなら計画に戻ったとみなす。
   * 交通は名前が入力されているときだけ照合する（名前が無いと、同じ日の往路と復路を取り違える）。
   */
  function findReturnedReservation(plan, reservations) {
    const isSameContent = (r) =>
      plan.kind === 'hut' ? sameId(plan.hutId, r.hutId) : sameId(plan.source.label || null, r.label);
    const isReturned = (r) =>
      r.kind === plan.kind && r.status !== 'cancelled' && r.date === plan.date && isSameContent(r);
    return reservations.find(isReturned) || null;
  }

  /** 小屋などを変えたとき、何も入力されていない未予約の枠だけは使い回す（空の計画外予約を増やさない） */
  function findReusableReservation(plan, reservations) {
    const isBlank = (r) =>
      r.status === 'not_booked' &&
      isNil(r.price) &&
      !r.paidAmount &&
      !r.paymentDeadline &&
      !r.cancelPolicy &&
      !r.note;
    return reservations.find((r) => !r.orphaned && isLinked(r, plan) && isBlank(r)) || null;
  }

  function createReservation(plan) {
    return {
      id: uid('res'),
      kind: plan.kind,
      refId: plan.refId,
      label: plan.label || UNNAMED_HUT,
      date: plan.date || null,
      hutId: plan.hutId,
      status: 'not_booked',
      price: null, // 小屋の price は参考値なので写さない（推測で埋めない）
      paidAmount: null,
      paymentDeadline: null,
      cancelPolicy: null,
      note: '',
      orphaned: false,
      orphanReason: null,
    };
  }

  /** 計画から決まる項目だけを更新する。status・price・paymentDeadline などの入力値には触れない */
  function alignWithPlan(reservation, plan) {
    // 小屋の名前が引けないだけなら今の表示名を残し、別の小屋に変わったときだけ書き換える
    const hasOtherHut = !isNil(reservation.hutId) && reservation.hutId !== plan.hutId;
    if (plan.label || hasOtherHut) reservation.label = plan.label || UNNAMED_HUT;
    if (isValidDateStr(plan.date)) reservation.date = plan.date;
    reservation.kind = plan.kind;
    reservation.refId = plan.refId;
    reservation.hutId = plan.hutId;
    reservation.orphaned = false;
    reservation.orphanReason = null;
  }

  function describeOrphan(reservation, plans) {
    const isHut = reservation.kind === 'hut';
    const plan = plans.find((p) => isLinked(reservation, p));
    if (!plan) return isHut ? '対応する宿泊が計画から外れました。' : '対応する交通が計画から外れました。';
    if (isSameTarget(reservation, plan)) return '同じ宿泊・交通に別の予約が登録されています。';
    return isHut ? '宿泊先が別の小屋に変わりました。' : '交通手段が変わりました。';
  }

  // ===== 9. iCalendar 出力 =====

  /**
   * nowDtStr は DTSTAMP（作成日時）に使う。
   * タスクは「時点」なので DTEND は付けない（RFC 5545 では開始と同時に終わる予定になる）。
   * 終了時刻を足すと、支払期限が延びたように見えてしまう。
   */
  function buildICS(tasks, calendarName, nowDtStr) {
    const stamp = toIcsUtc(resolveNow(nowDtStr));
    const events = objectsIn(tasks)
      .filter((task) => isValidDateTimeStr(task.datetime))
      .flatMap((task) => [
        'BEGIN:VEVENT',
        `UID:${icsUid(task)}`,
        `DTSTAMP:${stamp}`,
        `DTSTART:${toIcsUtc(task.datetime)}`,
        `SUMMARY:${escapeIcsText(task.title)}`,
        `DESCRIPTION:${escapeIcsText([task.certaintyLabel, task.note].filter(Boolean).join('\n'))}`,
        'TRANSP:TRANSPARENT', // 予定の空き時間をふさがない
        'END:VEVENT',
      ]);
    const lines = [
      'BEGIN:VCALENDAR',
      'VERSION:2.0',
      'PRODID:-//YamaCore//Trip Planner//JA',
      'CALSCALE:GREGORIAN',
      `X-WR-CALNAME:${escapeIcsText(calendarName || '登山予約')}`,
      ...events,
      'END:VCALENDAR',
    ];
    return lines.map((line) => `${foldIcsLine(line)}\r\n`).join('');
  }

  /** 日時や状態が変わっても同じ UID にし、再取り込みで重複ではなく更新になるようにする */
  function icsUid(task) {
    const key = task.id || [task.tripId, task.kind, task.title].join(':');
    return `${escapeIcsText(key)}@yamacore`;
  }

  function toIcsUtc(dtStr) {
    return `${fromMinutes(toMinutes(dtStr) - JST_OFFSET_MINUTES).replace(/[-:]/g, '')}00Z`;
  }

  function escapeIcsText(value) {
    return String(value ?? '')
      .replace(/\\/g, '\\\\') // 後で足す \ を二重にしないよう、最初に処理する
      .replace(/;/g, '\\;')
      .replace(/,/g, '\\,')
      .replace(/\r\n|\r|\n/g, '\\n')
      .replace(/[\u0000-\u0008\u000A-\u001F\u007F]/g, ''); // 仕様で使えない制御文字
  }

  /** 1行は75オクテットまで（RFC 5545）。UTF-8 の文字の途中では折り返さない */
  function foldIcsLine(line) {
    let folded = '';
    let octets = 0;
    for (const char of line) {
      const code = char.codePointAt(0);
      const size = code < 0x80 ? 1 : code < 0x800 ? 2 : code < 0x10000 ? 3 : 4;
      if (octets + size > 75) {
        folded += '\r\n ';
        octets = 1; // 継続行の先頭に置く空白の分
      }
      folded += char;
      octets += size;
    }
    return folded;
  }

  // ===== 10. バックアップ =====

  function serializeBackup(state, exportedAt) {
    const backup = { format: 'yamacore-backup', exportedAt: exportedAt ?? currentJst(), state };
    return JSON.stringify(backup, null, 2);
  }

  /** 値は補正せずそのまま返す。serializeBackup の形式と、State だけの JSON の両方を受け付ける */
  function parseBackup(text) {
    if (typeof text !== 'string') return { ok: false, error: 'バックアップが文字列ではありません。' };
    try {
      const data = JSON.parse(text.trim()); // trim は先頭の BOM も取り除く
      const state = isObject(data) && 'state' in data ? data.state : data;
      const error = findStateError(state);
      return error ? { ok: false, error } : { ok: true, state };
    } catch (e) {
      return { ok: false, error: `バックアップを読み込めません（JSON が壊れています）: ${e.message}` };
    }
  }

  // 入力途中の計画も復元できるよう、空欄と一覧の欠落は許す。値があるのに形式が違うものだけを拒否する。
  const optional = (check) => (v) => isNil(v) || v === '' || check(v);
  const oneOf = (values) => (v) => values.includes(v);
  const isId = (v) => typeof v === 'string' && v !== '';
  const isText = (v) => typeof v === 'string';
  const isNumeric = (v) => toNumber(v) !== null;
  const isCount = (v) => toInteger(v) !== null && toInteger(v) >= 0;
  const isDateList = (v) => Array.isArray(v) && v.every(isValidDateStr);
  const isPolicy = (v) => isObject(v) && (isNil(v.tiers) || Array.isArray(v.tiers));

  const HUT_SHAPE = {
    id: isId,
    name: optional(isText),
    rule: optional(isObject),
    cancelPolicy: optional(isPolicy),
  };
  const TRIP_SHAPE = {
    id: isId,
    title: optional(isText),
    departDate: optional(isValidDateStr),
    nights: optional(isCount),
    altDates: optional(isDateList),
  };
  const TRIP_LIST_SHAPES = {
    stays: { id: isId, date: optional(isValidDateStr) },
    transports: { id: isId, kind: oneOf(Object.keys(TRANSPORT_NAMES)), date: optional(isValidDateStr) },
    customTasks: { id: isId, datetime: optional(isValidDateTimeStr) },
    reservations: {
      id: isId,
      kind: oneOf(['hut', 'jr', 'transport']),
      status: oneOf(['not_booked', 'applied', 'booked_unpaid', 'booked_paid', 'cancelled']),
      date: optional(isValidDateStr),
      price: optional(isNumeric),
      paidAmount: optional(isNumeric),
      paymentDeadline: optional(isValidDateTimeStr),
      cancelPolicy: optional(isPolicy),
    },
  };

  /** 最初に見つかった問題の説明を返す。問題が無ければ null */
  function findStateError(state) {
    if (!isObject(state)) return 'バックアップにデータ本体がありません。';
    if (state.version !== 1) return `対応していないデータ形式です（version: ${String(state.version)}）。`;
    const error =
      findListError(state.huts, HUT_SHAPE, 'huts') || findListError(state.trips, TRIP_SHAPE, 'trips');
    if (error) return error;
    for (const [i, trip] of state.trips.entries()) {
      for (const [key, shape] of Object.entries(TRIP_LIST_SHAPES)) {
        const listError = isNil(trip[key]) ? null : findListError(trip[key], shape, `trips[${i}].${key}`);
        if (listError) return listError;
      }
    }
    return null;
  }

  function findListError(list, shape, path) {
    if (!Array.isArray(list)) return `${path} が配列ではありません。`;
    for (const [i, item] of list.entries()) {
      if (!isObject(item)) return `${path}[${i}] がオブジェクトではありません。`;
      const badKey = Object.keys(shape).find((key) => !shape[key](item[key]));
      if (badKey) return `${path}[${i}].${badKey} の値が不正です。`;
    }
    return null;
  }

  // ===== 12. 小屋情報の鮮度 =====

  /** 確認日が無い・読めない場合も「古い」とみなす。ちょうど thresholdDays 日前はまだ有効 */
  function isStaleHut(hut, nowDateStr, thresholdDays) {
    const today = resolveNow(nowDateStr).slice(0, 10);
    const checkedAt = isObject(hut) && typeof hut.checkedAt === 'string' ? hut.checkedAt.slice(0, 10) : null;
    const age = diffDays(today, checkedAt);
    return age === null || age > (toNumber(thresholdDays) ?? DEFAULT_STALE_DAYS);
  }

  return {
    uid,
    isValidDateStr,
    addDays,
    diffDays,
    weekday,
    formatDateJa,
    formatDateTimeJa,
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
    certaintyLabel,
    isStaleHut,
  };
});
