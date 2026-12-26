/* 山の段取り フロントエンド（素のJS、フレームワークなし）
   期日計算・キャンセル料・同期などのロジックは core.js（window.YamaCore）に任せ、
   ここは表示と入力、localStorage への保存だけを受け持つ。 */
(function () {
  'use strict';

  var Core = window.YamaCore;
  var STORAGE_KEY = 'yama-dandori-v2';
  var appEl = document.getElementById('app');

  if (!Core || !window.YamaSeed) {
    appEl.innerHTML = '<main style="padding:24px"><h1>読み込みに失敗しました</h1>' +
      '<p>ページを再読み込みしてください。直らない場合は、通信環境を確認してください。</p></main>';
    return;
  }

  /* ---------- 小道具 ---------- */
  function esc(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
  }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function pad(n) { return (n < 10 ? '0' : '') + n; }
  // 端末のタイムゾーンによらず日本時間の「いま」を作る
  function nowJst() {
    var d = new Date(Date.now() + 9 * 60 * 60 * 1000);
    return d.getUTCFullYear() + '-' + pad(d.getUTCMonth() + 1) + '-' + pad(d.getUTCDate()) +
      'T' + pad(d.getUTCHours()) + ':' + pad(d.getUTCMinutes());
  }
  function todayJst() { return nowJst().slice(0, 10); }
  function yen(n) {
    if (n == null || isNaN(n)) return '未入力';
    return Number(n).toLocaleString('ja-JP') + '円';
  }
  function numOrNull(v) {
    if (v == null || String(v).trim() === '') return null;
    var n = Number(v);
    return isNaN(n) ? null : n;
  }
  function intOrNull(v) {
    var n = numOrNull(v);
    return n == null ? null : Math.round(n);
  }
  function safeUrl(u) {
    u = String(u || '').trim();
    return /^https?:\/\//i.test(u) ? u : '';
  }
  function telHref(phone) {
    var p = String(phone || '').replace(/[^0-9+]/g, '');
    return p ? 'tel:' + p : '';
  }

  var STATUS_LABEL = {
    not_booked: 'まだ予約していない',
    applied: '申し込んだ（結果待ち）',
    booked_unpaid: '予約できた（未払い）',
    booked_paid: '予約も支払いも済んだ',
    cancelled: 'キャンセルした'
  };
  var TASK_STATUS_LABEL = { todo: 'まだ', done: '済み', not_needed: '不要' };
  var METHOD_LABEL = { web: 'WEB', phone: '電話', both: 'WEB・電話', unknown: '未確認' };
  var TRANSPORT_LABEL = { jr: 'JR', bus: '高速バス', car: '車', other: 'その他' };

  function certaintyBadge(certainty, label) {
    if (!certainty) return '';
    var text = label || Core.certaintyLabel(certainty);
    return '<span class="badge ' + esc(certainty) + '">' + esc(text) + '</span>';
  }
  function statusBadge(status) {
    return '<span class="badge ' + esc(status) + '">' + esc(TASK_STATUS_LABEL[status] || status) + '</span>';
  }
  function shortWhen(task) {
    if (!task.datetime) return '<span class="time">要確認</span>日付未定';
    var date = task.datetime.slice(0, 10), time = task.datetime.slice(11, 16);
    var today = todayJst();
    var label;
    if (date === today) label = '今日';
    else if (date === Core.addDays(today, 1)) label = '明日';
    else {
      var w = Core.weekday(date);
      label = Number(date.slice(5, 7)) + '/' + Number(date.slice(8, 10)) +
        (w == null ? '' : '（' + '日月火水木金土'[w] + '）');
    }
    return '<span class="time">' + esc(time) + '</span>' + esc(label);
  }
  function taskHtml(task, showTrip) {
    var cls = 'task ' + task.status + (task.overdue ? ' overdue' : '');
    var badges = certaintyBadge(task.certainty, task.certaintyLabel) + statusBadge(task.status) +
      (task.overdue ? '<span class="badge unknown">期限切れ</span>' : '');
    return '<div class="' + cls + '">' +
      '<div class="when">' + shortWhen(task) + '</div>' +
      '<div class="body"><div class="title">' + esc(task.title) + '</div>' +
      (showTrip && task.tripTitle ? '<div class="detail">' + esc(task.tripTitle) + '</div>' : '') +
      (task.detail ? '<div class="detail">' + esc(task.detail) + '</div>' : '') +
      '<div class="badges" style="margin-top:4px">' + badges + '</div>' +
      '</div></div>';
  }
  function taskListHtml(tasks, showTrip) {
    if (!tasks.length) return '<div class="empty">ありません</div>';
    return '<div class="card">' + tasks.map(function (t) { return taskHtml(t, showTrip); }).join('') + '</div>';
  }

  /* ---------- 状態 ---------- */
  function syncAll(st) {
    st.trips = (st.trips || []).map(function (trip) {
      try { return Core.syncReservations(trip, st.huts || []); }
      catch (e) { return trip; }
    });
    return st;
  }
  function loadState() {
    try {
      /* 前の版（v1）のデータが残っていれば引き継ぐ */
      var raw = localStorage.getItem(STORAGE_KEY) || localStorage.getItem('yama-dandori-v1');
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && Array.isArray(parsed.huts) && Array.isArray(parsed.trips)) {
          parsed.version = 1;
          return syncAll(parsed);
        }
      }
    } catch (e) { /* 壊れていたら初期データへ */ }
    return syncAll(window.YamaSeed.seedState());
  }
  var state = loadState();
  var undoSnapshot = null;
  var toast = null; // {msg, canUndo}
  var ui = {
    view: 'home', tripId: null, hutId: null, hutEditing: false,
    calMonth: todayJst().slice(0, 7), calDate: todayJst(),
    exampleStayDate: Core.addDays(todayJst(), 60) || todayJst()
  };
  var lastViewKey = '';

  function persist() {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(state)); } catch (e) { /* 容量不足等は無視 */ }
  }
  // 変更は必ずここを通す: 元に戻す用に控えを取り、計画と予約を突き合わせてから保存
  function commit(mutator, message) {
    undoSnapshot = clone(state);
    mutator(state);
    syncAll(state);
    persist();
    toast = { msg: message || '保存しました', canUndo: true };
    render();
  }
  function replaceState(newState, message) {
    undoSnapshot = clone(state);
    state = syncAll(newState);
    persist();
    toast = { msg: message, canUndo: true };
    ui.view = 'home'; ui.tripId = null; ui.hutId = null; ui.hutEditing = false;
    render();
  }
  function getTrip(id) {
    return state.trips.filter(function (t) { return t.id === id; })[0] || null;
  }
  function getHut(id) {
    return state.huts.filter(function (h) { return h.id === id; })[0] || null;
  }
  function allTasks() {
    try { return Core.generateTasks(state, nowJst()) || []; }
    catch (e) { return []; }
  }
  /* 終わった山行の期日（前日チェック等）は「期限切れ」に残さない。
     支払期限と自分で足したやることは、終わった後でも意味があるので残す。 */
  function isEndedTripTask(task, today) {
    if (['hut_open', 'jr_pre', 'jr_release', 'pre_check', 'descent_contact', 'decision'].indexOf(task.kind) < 0) return false;
    var trip = getTrip(task.tripId);
    if (!trip) return false;
    var end = Core.addDays(trip.departDate, Number(trip.nights) || 0);
    return !!end && end < today;
  }

  /* ---------- ホーム ---------- */
  function tripCardHtml(trip, tasks) {
    var mine = tasks.filter(function (t) {
      return t.tripId === trip.id && t.status === 'todo' && t.datetime && !isEndedTripTask(t, todayJst());
    });
    var next = mine[0];
    var decision = null;
    try { decision = Core.decisionDate(state, trip.id); } catch (e) { /* 無視 */ }
    return '<button type="button" class="card list-card" data-action="open-trip" data-id="' + esc(trip.id) + '">' +
      '<div class="row between"><div class="grow"><h3>' + esc(trip.title || '（名前なし）') + '</h3>' +
      '<div class="muted">' + esc(Core.formatDateJa(trip.departDate)) + '出発・' + esc(trip.nights) + '泊' +
      (trip.mountain ? '・' + esc(trip.mountain) : '') + '</div>' +
      (next ? '<div class="small" style="margin-top:6px">次は ' + esc(Core.formatDateTimeJa(next.datetime)) + ' ' + esc(next.title) + '</div>'
            : '<div class="small" style="margin-top:6px">残っているやることはありません</div>') +
      (decision && decision.datetime ? '<div class="small muted">行くか決める日: ' + esc(Core.formatDateTimeJa(decision.datetime)) + 'ごろ</div>' : '') +
      '</div><span class="chev">›</span></div></button>';
  }

  function homeHtml() {
    var tasks = allTasks();
    var today = todayJst();
    var todo = tasks.filter(function (t) { return t.status === 'todo' && !isEndedTripTask(t, today); });
    var overdue = todo.filter(function (t) { return t.overdue; });
    var todays = todo.filter(function (t) { return t.date === today && !t.overdue; });
    var upcoming = todo.filter(function (t) { return t.date && t.date > today; }).slice(0, 10);
    var unknown = todo.filter(function (t) { return !t.datetime; });
    var trips = state.trips.slice().sort(function (a, b) {
      return String(a.departDate) < String(b.departDate) ? -1 : 1;
    });
    var html = '';
    if (overdue.length) {
      html += '<section><h2 class="section-title">期限切れ<span class="count">' + overdue.length + '</span></h2>' +
        taskListHtml(overdue, true) + '</section>';
    }
    html += '<section><h2 class="section-title">今日のやること</h2>' +
      (todays.length ? taskListHtml(todays, true) : '<div class="empty">今日のやることはありません</div>') + '</section>';
    html += '<section><h2 class="section-title">次に来る期日</h2>' +
      (upcoming.length ? taskListHtml(upcoming, true) : '<div class="empty">先の期日はありません</div>') + '</section>';
    if (unknown.length) {
      html += '<section><h2 class="section-title">日付が分からないもの（要確認）</h2>' +
        taskListHtml(unknown, true) + '</section>';
    }
    html += '<section><h2 class="section-title">山行</h2>' +
      (trips.length ? trips.map(function (t) { return tripCardHtml(t, tasks); }).join('')
                    : '<div class="empty">山行はまだありません</div>') +
      '<button type="button" class="btn primary block" data-action="new-trip">＋ 山行を追加</button></section>';
    return html;
  }

  /* ---------- 山行詳細 ---------- */
  function reservationHtml(trip, res) {
    var hut = res.hutId ? getHut(res.hutId) : null;
    var statusOptions = Object.keys(STATUS_LABEL).map(function (k) {
      return '<option value="' + k + '"' + (res.status === k ? ' selected' : '') + '>' + esc(STATUS_LABEL[k]) + '</option>';
    }).join('');
    var phoneBtn = hut && hut.phone
      ? '<a class="btn small-btn" href="' + esc(telHref(hut.phone)) + '">電話をかける（' + esc(hut.phone) + '）</a>' : '';
    var official = hut && safeUrl(hut.officialUrl)
      ? '<a class="btn small-btn" href="' + esc(safeUrl(hut.officialUrl)) + '" target="_blank" rel="noopener">公式ページ</a>' : '';
    return '<div class="card' + (res.orphaned ? ' attention' : '') + '">' +
      '<div class="row between"><h3>' + esc(res.label || '予約') + '</h3>' +
      '<span class="muted">' + esc(Core.formatDateJa(res.date)) + '</span></div>' +
      (res.orphaned ? '<p class="small" style="margin-top:6px"><strong>計画から外れた予約です。</strong>' +
        esc(res.orphanReason || '') + ' 取り消し忘れを防ぐため、消さずに残しています。不要なら状態を「キャンセルした」にするか、下のボタンで消してください。</p>' : '') +
      '<div class="field" style="margin-top:10px"><label>予約の進み具合</label>' +
      '<select data-change="res-status" data-trip="' + esc(trip.id) + '" data-res="' + esc(res.id) + '">' + statusOptions + '</select></div>' +
      '<form data-form="res-detail" data-trip="' + esc(trip.id) + '" data-res="' + esc(res.id) + '">' +
      '<div class="grid2">' +
      '<div class="field"><label>料金（円）</label><input type="number" name="price" inputmode="numeric" min="0" value="' +
        (res.price == null ? '' : esc(res.price)) + '" placeholder="未入力"></div>' +
      '<div class="field"><label>支払い済みの金額（円）</label><input type="number" name="paidAmount" inputmode="numeric" min="0" value="' +
        (res.paidAmount == null ? '' : esc(res.paidAmount)) + '" placeholder="未入力"></div></div>' +
      '<div class="field"><label>支払期限</label><input type="datetime-local" name="paymentDeadline" value="' +
        esc(res.paymentDeadline || '') + '"><div class="hint">空欄なら期限なしとして扱います。</div></div>' +
      '<div class="field"><label>メモ</label><input type="text" name="note" value="' + esc(res.note || '') + '"></div>' +
      '<div class="btn-row"><button type="submit" class="btn small-btn">金額・期限を保存</button>' + phoneBtn + official + '</div>' +
      '</form>' +
      (res.orphaned ? '<div class="btn-row"><button type="button" class="btn danger small-btn" data-action="delete-reservation" data-trip="' +
        esc(trip.id) + '" data-res="' + esc(res.id) + '">この予約の記録を消す</button></div>' : '') +
      '</div>';
  }

  function tripHtml(trip) {
    var tasks = allTasks().filter(function (t) { return t.tripId === trip.id; });
    var mainTasks = tasks.filter(function (t) { return t.kind !== 'custom' && t.kind !== 'decision'; });
    var decision = null, estimate = null;
    try { decision = Core.decisionDate(state, trip.id); } catch (e) { /* 無視 */ }
    try { estimate = Core.cancellationEstimate(state, trip.id, nowJst()); } catch (e) { /* 無視 */ }
    var activeRes = (trip.reservations || []).filter(function (r) { return !r.orphaned; });
    /* 未予約のまま計画から外れたものは、取り消すものが無いので警告に出さない */
    var orphanedRes = (trip.reservations || []).filter(function (r) {
      return r.orphaned && r.status !== 'not_booked';
    });

    var html = '<button type="button" class="btn small-btn back-btn" data-action="nav" data-view="home">‹ ホーム</button>';
    html += '<section><div class="card"><h3 style="font-size:22px">' + esc(trip.title || '（名前なし）') + '</h3>' +
      '<p class="muted">' + esc(Core.formatDateJa(trip.departDate)) + '出発・' + esc(trip.nights) + '泊' +
      (trip.mountain ? '・' + esc(trip.mountain) : '') + '</p>' +
      ((trip.altDates || []).length ? '<p class="small muted">候補日: ' +
        trip.altDates.map(function (d) { return esc(Core.formatDateJa(d)); }).join('、') + '</p>' : '') +
      '</div></section>';

    // 決める日
    if (decision) {
      html += '<section><h2 class="section-title">行くか、やめるかを決める日</h2><div class="card decision">' +
        '<div class="big-date">' + esc(Core.formatDateTimeJa(decision.datetime)) + 'ごろ</div>' +
        '<div class="badges" style="margin:6px 0">' + certaintyBadge(decision.certainty, decision.certaintyLabel) + '</div>' +
        (decision.reason ? '<p class="small">' + esc(decision.reason) + '</p>' : '') +
        '</div></section>';
    }

    // いまやめるといくらか
    if (estimate) {
      var items = (estimate.items || []).map(function (it) {
        return '<div class="row between" style="padding:7px 0;border-bottom:1px solid rgba(20,36,43,.08)">' +
          '<div class="grow"><strong>' + esc(it.label) + '</strong>' +
          (it.note ? '<div class="small muted">' + esc(it.note) + '</div>' : '') + '</div>' +
          '<div>' + (it.unknown || it.amount == null
            ? '<span class="unconfirmed">要確認</span>' : esc(yen(it.amount))) + '</div></div>';
      }).join('');
      var toCancelLabels = (estimate.toCancel || []).map(function (rid) {
        var r = (trip.reservations || []).filter(function (x) { return x.id === rid; })[0];
        return r ? r.label : rid;
      });
      html += '<section><h2 class="section-title">いまやめるといくらかかるか</h2><div class="card">' +
        '<div class="big-money">' + esc(yen(estimate.totalKnown)) +
        (estimate.hasUnknown ? '<span style="font-size:17px"> ＋ 要確認の分</span>' : '') + '</div>' +
        (estimate.hasUnknown ? '<p class="small"><span class="unconfirmed">金額が分からない予約があります。</span>' +
          'キャンセル料の決まりや料金が未入力の分は、合計に入れていません。</p>' : '') +
        (items || '<p class="muted">取り消す必要のある予約はありません。</p>') +
        (toCancelLabels.length ? '<p class="small" style="margin-top:10px"><strong>やめる場合に取り消す予約:</strong> ' +
          esc(toCancelLabels.join('、')) + '</p>' : '') +
        '</div></section>';
    }

    html += '<section><h2 class="section-title">やること・期日</h2>' + taskListHtml(mainTasks, false) + '</section>';

    html += '<section><h2 class="section-title">予約</h2>' +
      (activeRes.length ? activeRes.map(function (r) { return reservationHtml(trip, r); }).join('')
                        : '<div class="empty">予約はまだありません</div>') + '</section>';

    if (orphanedRes.length) {
      html += '<section><h2 class="section-title">計画から外れた予約<span class="count">' + orphanedRes.length + '</span></h2>' +
        orphanedRes.map(function (r) { return reservationHtml(trip, r); }).join('') + '</section>';
    }

    // 自分で足すやること
    var custom = (trip.customTasks || []).slice().sort(function (a, b) {
      return String(a.datetime) < String(b.datetime) ? -1 : 1;
    });
    html += '<section><h2 class="section-title">自分で足したやること</h2><div class="card">' +
      (custom.length ? custom.map(function (ct) {
        return '<div class="row" style="padding:6px 0;border-bottom:1px solid rgba(20,36,43,.08)">' +
          '<label class="check-row grow"><input type="checkbox" data-change="custom-done" data-trip="' + esc(trip.id) +
          '" data-id="' + esc(ct.id) + '"' + (ct.done ? ' checked' : '') + '>' +
          '<span' + (ct.done ? ' style="text-decoration:line-through;color:#6b7c84"' : '') + '>' + esc(ct.title) +
          '<span class="small muted"> ' + esc(Core.formatDateTimeJa(ct.datetime)) + '</span>' +
          (ct.note ? '<span class="small muted"> ' + esc(ct.note) + '</span>' : '') + '</span></label>' +
          '<button type="button" class="btn danger small-btn" data-action="delete-custom" data-trip="' + esc(trip.id) +
          '" data-id="' + esc(ct.id) + '">消す</button></div>';
      }).join('') : '<p class="muted">まだありません。前日チェックや下山連絡は上の「やること」に自動で入ります。</p>') +
      '<form data-form="custom-add" data-trip="' + esc(trip.id) + '" style="margin-top:12px">' +
      '<div class="field"><label>やること</label><input type="text" name="title" required placeholder="例：登山届を出す"></div>' +
      '<div class="field"><label>日時</label><input type="datetime-local" name="datetime" required></div>' +
      '<div class="field"><label>メモ（任意）</label><input type="text" name="note"></div>' +
      '<button type="submit" class="btn block">やることを足す</button></form></div></section>';

    // 候補日の期日
    if ((trip.altDates || []).length) {
      html += '<section><h2 class="section-title">候補日にした場合の期日</h2>';
      trip.altDates.forEach(function (alt) {
        var altTasks = [];
        try { altTasks = Core.generateAltTasks(state, trip.id, alt, nowJst()) || []; } catch (e) { /* 無視 */ }
        altTasks = altTasks.filter(function (t) { return t.kind !== 'custom'; });
        html += '<div class="card"><div class="row between"><h3>' + esc(Core.formatDateJa(alt)) + '出発なら</h3>' +
          '<button type="button" class="btn small-btn" data-action="switch-alt" data-trip="' + esc(trip.id) +
          '" data-date="' + esc(alt) + '">この日に切り替える</button></div>' +
          (altTasks.length ? altTasks.map(function (t) { return taskHtml(t, false); }).join('')
                           : '<p class="muted">期日はありません</p>') + '</div>';
      });
      html += '</section>';
    }

    html += planEditHtml(trip);
    html += '<section><button type="button" class="btn danger block" data-action="delete-trip" data-id="' +
      esc(trip.id) + '">この山行を消す</button></section>';
    return html;
  }

  function planEditHtml(trip) {
    var hutOptions = function (selected) {
      return '<option value="">（小屋を選んでください）</option>' + state.huts.map(function (h) {
        return '<option value="' + esc(h.id) + '"' + (h.id === selected ? ' selected' : '') + '>' + esc(h.name) + '</option>';
      }).join('');
    };
    var stays = (trip.stays || []).map(function (stay, i) {
      return '<div class="field"><label>' + (i + 1) + '泊目（' + esc(Core.formatDateJa(stay.date)) + '）の小屋</label>' +
        '<select data-change="stay-hut" data-trip="' + esc(trip.id) + '" data-stay="' + esc(stay.id) + '">' +
        hutOptions(stay.hutId) + '</select>' +
        '<div class="hint">小屋を変えても、前の小屋の予約は消えずに「計画から外れた予約」に残ります。</div></div>';
    }).join('');

    var transports = (trip.transports || []).map(function (tr) {
      var kindOptions = Object.keys(TRANSPORT_LABEL).map(function (k) {
        return '<option value="' + k + '"' + (tr.kind === k ? ' selected' : '') + '>' + esc(TRANSPORT_LABEL[k]) + '</option>';
      }).join('');
      return '<fieldset><legend>' + esc(tr.label || '交通') + '</legend>' +
        '<form data-form="transport-edit" data-trip="' + esc(trip.id) + '" data-id="' + esc(tr.id) + '">' +
        '<div class="grid2"><div class="field"><label>種類</label><select name="kind">' + kindOptions + '</select></div>' +
        '<div class="field"><label>名前</label><input type="text" name="label" value="' + esc(tr.label || '') + '"></div></div>' +
        '<div class="grid2"><div class="field"><label>乗る日</label><input type="date" name="date" value="' + esc(tr.date || '') + '"></div>' +
        '<div class="field"><label>向き</label><input type="text" name="direction" value="' + esc(tr.direction || '') + '" placeholder="往路／復路など"></div></div>' +
        '<div class="btn-row"><button type="submit" class="btn small-btn">交通を保存</button>' +
        '<button type="button" class="btn danger small-btn" data-action="delete-transport" data-trip="' + esc(trip.id) +
        '" data-id="' + esc(tr.id) + '">この交通を外す</button></div></form></fieldset>';
    }).join('');

    var alts = (trip.altDates || []).map(function (d) {
      return '<div class="row between" style="padding:6px 0"><span>' + esc(Core.formatDateJa(d)) + '</span>' +
        '<button type="button" class="btn danger small-btn" data-action="delete-alt" data-trip="' + esc(trip.id) +
        '" data-date="' + esc(d) + '">外す</button></div>';
    }).join('');

    return '<section><h2 class="section-title">計画を直す</h2><div class="card">' +
      '<form data-form="plan-edit" data-trip="' + esc(trip.id) + '">' +
      '<div class="field"><label>山行の名前</label><input type="text" name="title" value="' + esc(trip.title || '') + '" required></div>' +
      '<div class="field"><label>山の名前</label><input type="text" name="mountain" value="' + esc(trip.mountain || '') + '"></div>' +
      '<div class="grid2"><div class="field"><label>出発日</label><input type="date" name="departDate" value="' + esc(trip.departDate || '') + '" required></div>' +
      '<div class="field"><label>泊数</label><input type="number" name="nights" min="0" max="30" inputmode="numeric" value="' + esc(trip.nights) + '"></div></div>' +
      '<div class="hint" style="margin-bottom:12px">出発日を変えると、泊まる日と交通の日も同じだけずれます。予約の進み具合・料金・支払期限は消えません。</div>' +
      '<div class="field"><label>メモ（ルート・集合場所など）</label><textarea name="memo">' + esc(trip.memo || '') + '</textarea></div>' +
      '<div class="field"><label>持ち物</label><textarea name="packing">' + esc(trip.packing || '') + '</textarea></div>' +
      '<button type="submit" class="btn primary block">計画を保存</button></form>' +
      '<h3 style="margin:20px 0 8px">泊まる小屋</h3>' + (stays || '<p class="muted">泊数が0のため、小屋はありません。</p>') +
      '<h3 style="margin:20px 0 8px">交通</h3>' + transports +
      '<button type="button" class="btn block" data-action="add-transport" data-trip="' + esc(trip.id) + '">＋ 交通を足す</button>' +
      '<h3 style="margin:20px 0 8px">候補日（予約が取れなかったときの別の出発日）</h3>' + alts +
      '<form data-form="alt-add" data-trip="' + esc(trip.id) + '"><div class="field"><label>候補日を足す</label>' +
      '<input type="date" name="date" required></div><button type="submit" class="btn block">候補日を足す</button></form>' +
      '</div></section>';
  }

  /* ---------- 山小屋 ---------- */
  function ruleSummary(hut) {
    var r = hut.rule || {};
    var mp = { month_end: '同日がない月はその月の末日', next_month_first: '同日がない月は翌月1日',
               special: '同日がない月は' + (r.specialDay || '?') + '日' };
    if (r.type === 'season_fixed') {
      return '毎年' + r.month + '月' + r.day + '日 ' + (r.time || '') + 'から受付開始' +
        (r.seasonYear ? '（' + r.seasonYear + '年シーズンの案内）' : '');
    }
    if (r.type === 'months_before_same_day') {
      return '宿泊日の' + r.monthsBefore + 'か月前の同日 ' + (r.time || '') + 'から受付開始（' +
        (mp[r.monthEndPolicy] || '') + '）';
    }
    if (r.type === 'months_before_first') {
      return '宿泊月の' + r.monthsBefore + 'か月前の1日 ' + (r.time || '') + 'から受付開始' +
        (r.weekendShift === 'next_monday' ? '（土日なら翌月曜）' : '');
    }
    return '受付開始のルールは未確認';
  }
  function cancelSummary(hut) {
    var cp = hut.cancelPolicy || { type: 'unknown', tiers: [], note: '' };
    var lines = [];
    if (cp.type === 'unknown') lines.push('未確認');
    else if (cp.type === 'free') lines.push('キャンセル料なし');
    else if (cp.type === 'none') lines.push('キャンセル料の決まりなし（0円として計算）');
    else if (cp.type === 'tiers') {
      (cp.tiers || []).slice().sort(function (a, b) { return b.minDaysBefore - a.minDaysBefore; })
        .forEach(function (t) {
          var amount = t.fixedYen != null ? yen(t.fixedYen)
            : (t.percent != null ? t.percent + '%' + (t.minYen != null ? '（最低' + yen(t.minYen) + '）' : '') : '要確認');
          lines.push(t.minDaysBefore + '日前まで: ' + amount);
        });
      if (!lines.length) lines.push('未確認');
    }
    if (cp.note) lines.push(cp.note);
    return lines.join('\n');
  }
  function staleBadge(hut) {
    var stale = false;
    try { stale = Core.isStaleHut(hut, todayJst()); } catch (e) { /* 無視 */ }
    return stale ? '<span class="badge stale">情報が古いかもしれません</span>' : '';
  }
  function kvRow(label, value) {
    var v = value == null || String(value).trim() === ''
      ? '<span class="unconfirmed">未確認</span>' : esc(value);
    return '<dt>' + esc(label) + '</dt><dd>' + v + '</dd>';
  }

  function hutsHtml() {
    var cards = state.huts.map(function (hut) {
      return '<button type="button" class="card list-card" data-action="open-hut" data-id="' + esc(hut.id) + '">' +
        '<div class="row between"><div class="grow"><h3>' + esc(hut.name) + '</h3>' +
        '<div class="muted">' + esc(hut.area || 'エリア未確認') + '・予約は' + esc(METHOD_LABEL[hut.bookingMethod] || '未確認') + '</div>' +
        '<div class="small" style="margin-top:5px">' + esc(ruleSummary(hut)) + '</div>' +
        '<div class="badges" style="margin-top:6px">' + staleBadge(hut) +
        (hut.phone ? '<span class="badge confirmed">電話番号あり</span>' : '<span class="badge unknown">電話番号は未確認</span>') +
        '</div></div><span class="chev">›</span></div></button>';
    }).join('');
    return '<section><h2 class="section-title">山小屋</h2>' +
      (cards || '<div class="empty">山小屋はまだありません</div>') +
      '<button type="button" class="btn primary block" data-action="new-hut">＋ 山小屋を追加</button></section>';
  }

  function hutHtml(hut) {
    if (ui.hutEditing) return hutEditHtml(hut);
    var example = '';
    if (ui.exampleStayDate && Core.isValidDateStr(ui.exampleStayDate)) {
      var open = null;
      try { open = Core.hutBookingOpen(hut, ui.exampleStayDate); } catch (e) { /* 無視 */ }
      example = open
        ? '<p style="margin-top:8px"><strong>' + esc(Core.formatDateJa(ui.exampleStayDate)) + 'に泊まるなら、受付開始は ' +
          esc(Core.formatDateTimeJa(open.datetime)) + '</strong></p>' +
          '<div class="badges" style="margin-top:5px">' + certaintyBadge(open.certainty, open.certaintyLabel) + '</div>' +
          (open.note ? '<p class="small muted" style="margin-top:5px">' + esc(open.note) + '</p>' : '')
        : '<p style="margin-top:8px" class="unconfirmed">受付開始のルールが分からないため、計算できません。公式ページで確認してください。</p>';
    }
    var html = '<button type="button" class="btn small-btn back-btn" data-action="nav" data-view="huts">‹ 山小屋の一覧</button>';
    html += '<section><div class="card"><h3 style="font-size:23px">' + esc(hut.name) + '</h3>' +
      '<p class="muted">' + esc(hut.area || 'エリア未確認') + '</p>' +
      '<div class="badges" style="margin-top:7px">' + staleBadge(hut) + '</div>' +
      '<dl class="kv" style="margin-top:14px">' +
      kvRow('営業期間', hut.seasonStart && hut.seasonEnd ? hut.seasonStart + '〜' + hut.seasonEnd : (hut.seasonStart || hut.seasonEnd)) +
      kvRow('定休日', hut.closedDays) +
      kvRow('予約の方法', METHOD_LABEL[hut.bookingMethod] || '未確認') +
      kvRow('電話番号', hut.phone) +
      kvRow('料金', hut.price == null ? '' : yen(hut.price)) +
      kvRow('支払い方法', hut.paymentMethods) +
      kvRow('キャンセル料', cancelSummary(hut)) +
      kvRow('受付開始', ruleSummary(hut)) +
      kvRow('注意事項', hut.notes) +
      kvRow('情報を確認した日', hut.checkedAt ? Core.formatDateJa(hut.checkedAt) : '') +
      '</dl>' +
      '<div class="btn-row">' +
      (hut.phone ? '<a class="btn primary" href="' + esc(telHref(hut.phone)) + '">電話をかける</a>' : '') +
      (safeUrl(hut.officialUrl) ? '<a class="btn" href="' + esc(safeUrl(hut.officialUrl)) + '" target="_blank" rel="noopener">公式ページを開く</a>' : '') +
      '</div>' +
      (hut.phone ? '' : '<p class="small muted" style="margin-top:10px">電話番号が未確認のため、誤発信を防いで発信ボタンは出していません。</p>') +
      '</div></section>';
    html += '<section><h2 class="section-title">受付開始を試しに計算</h2><div class="card">' +
      '<div class="field"><label>泊まる日</label><input type="date" data-change="example-date" value="' +
      esc(ui.exampleStayDate) + '"></div>' + example + '</div></section>';
    html += '<section><div class="btn-row">' +
      '<button type="button" class="btn primary" data-action="edit-hut" data-id="' + esc(hut.id) + '">この小屋の情報を直す</button>' +
      '<button type="button" class="btn danger" data-action="delete-hut" data-id="' + esc(hut.id) + '">この小屋を消す</button>' +
      '</div></section>';
    return html;
  }

  function tiersToText(cp) {
    return ((cp && cp.tiers) || []).map(function (t) {
      return [t.minDaysBefore, t.fixedYen == null ? '' : t.fixedYen,
              t.percent == null ? '' : t.percent, t.minYen == null ? '' : t.minYen].join(',');
    }).join('\n');
  }
  function parseTiers(text) {
    return String(text || '').split('\n').map(function (line) {
      var parts = line.split(',').map(function (s) { return s.trim(); });
      if (!parts[0]) return null;
      var tier = { minDaysBefore: Number(parts[0]) };
      if (isNaN(tier.minDaysBefore)) return null;
      if (parts[1]) tier.fixedYen = Number(parts[1]);
      if (parts[2]) tier.percent = Number(parts[2]);
      if (parts[3]) tier.minYen = Number(parts[3]);
      return tier;
    }).filter(Boolean);
  }

  function hutEditHtml(hut) {
    var r = hut.rule || {};
    var cp = hut.cancelPolicy || { type: 'unknown', tiers: [], note: '' };
    function sel(name, value, options) {
      return '<select name="' + name + '">' + options.map(function (o) {
        return '<option value="' + esc(o[0]) + '"' + (String(value) === String(o[0]) ? ' selected' : '') + '>' + esc(o[1]) + '</option>';
      }).join('') + '</select>';
    }
    function field(label, inner, hint) {
      return '<div class="field"><label>' + esc(label) + '</label>' + inner +
        (hint ? '<div class="hint">' + esc(hint) + '</div>' : '') + '</div>';
    }
    function text(name, value, type) {
      return '<input type="' + (type || 'text') + '" name="' + name + '" value="' + esc(value == null ? '' : value) + '">';
    }
    return '<button type="button" class="btn small-btn back-btn" data-action="cancel-edit-hut">‹ 戻る</button>' +
      '<section><h2 class="section-title">山小屋の情報を直す</h2><div class="card">' +
      '<p class="small muted" style="margin-bottom:14px">分からない項目は空欄のままにしてください。「未確認」と表示され、推測では埋めません。</p>' +
      '<form data-form="hut-edit" data-id="' + esc(hut.id) + '">' +
      field('小屋の名前', text('name', hut.name)) +
      field('エリア', text('area', hut.area)) +
      '<div class="grid2">' + field('営業期間（はじめ）', text('seasonStart', hut.seasonStart)) +
      field('営業期間（おわり）', text('seasonEnd', hut.seasonEnd)) + '</div>' +
      field('定休日', text('closedDays', hut.closedDays)) +
      '<div class="grid2">' +
      field('予約の方法', sel('bookingMethod', hut.bookingMethod,
        [['web', 'WEB'], ['phone', '電話'], ['both', 'WEB・電話'], ['unknown', '未確認']])) +
      field('電話番号', text('phone', hut.phone, 'tel'), '入れた小屋だけ、電話をかけるボタンが出ます。') + '</div>' +
      '<div class="grid2">' +
      field('料金（円）', '<input type="number" name="price" inputmode="numeric" min="0" value="' +
        (hut.price == null ? '' : esc(hut.price)) + '">') +
      field('情報を確認した日', '<input type="date" name="checkedAt" value="' + esc(hut.checkedAt || '') + '">',
        '半年以上前だと「情報が古いかもしれません」と出ます。') + '</div>' +
      field('支払い方法', text('paymentMethods', hut.paymentMethods)) +
      field('公式ページのアドレス', text('officialUrl', hut.officialUrl, 'url')) +
      field('注意事項', '<textarea name="notes">' + esc(hut.notes || '') + '</textarea>') +
      '<fieldset><legend>予約受付が始まる日</legend>' +
      field('決まりの種類', sel('ruleType', r.type, [
        ['season_fixed', '毎年決まった日（例：3月18日10:00から）'],
        ['months_before_same_day', '泊まる日の○か月前の同日（例：1か月前の同日8:00から）'],
        ['months_before_first', '泊まる月の○か月前の1日'],
        ['unknown', '分からない（未確認）']])) +
      '<div class="grid2">' +
      field('月（毎年決まった日の場合）', '<input type="number" name="ruleMonth" min="1" max="12" inputmode="numeric" value="' +
        (r.month == null ? '' : esc(r.month)) + '">') +
      field('日（毎年決まった日の場合）', '<input type="number" name="ruleDay" min="1" max="31" inputmode="numeric" value="' +
        (r.day == null ? '' : esc(r.day)) + '">') + '</div>' +
      '<div class="grid2">' +
      field('何か月前か', '<input type="number" name="monthsBefore" min="0" max="24" inputmode="numeric" value="' +
        (r.monthsBefore == null ? '' : esc(r.monthsBefore)) + '">') +
      field('受付が始まる時刻', '<input type="time" name="ruleTime" value="' + esc(r.time || '09:00') + '">') + '</div>' +
      field('同日がない月（例：7月31日泊の1か月前）はどうなるか', sel('monthEndPolicy', r.monthEndPolicy, [
        ['month_end', 'その月の末日（6月30日）'],
        ['next_month_first', '翌月1日（7月1日）'],
        ['special', '決まった特例日']])) +
      '<div class="grid2">' +
      field('特例日（日）', '<input type="number" name="specialDay" min="1" max="31" inputmode="numeric" value="' +
        (r.specialDay == null ? '' : esc(r.specialDay)) + '">') +
      field('土日に当たったら', sel('weekendShift', r.weekendShift, [
        ['none', 'そのまま'], ['next_monday', '翌月曜にずれる']])) + '</div>' +
      '<div class="grid2">' +
      field('この決まりが対象のシーズン（年）', '<input type="number" name="seasonYear" inputmode="numeric" value="' +
        (r.seasonYear == null ? '' : esc(r.seasonYear)) + '">', '例：2026年シーズンの案内なら 2026') +
      field('公式で確認できたシーズン（年）', '<input type="number" name="confirmedForSeasonYear" inputmode="numeric" value="' +
        (r.confirmedForSeasonYear == null ? '' : esc(r.confirmedForSeasonYear)) + '">',
        '次シーズンが未発表のときは、前シーズンの決まりで仮計算と表示されます。') + '</div>' +
      '</fieldset>' +
      '<fieldset><legend>キャンセル料の決まり</legend>' +
      field('種類', sel('cancelType', cp.type, [
        ['unknown', '分からない（未確認）'], ['tiers', '日数で変わる'],
        ['free', 'キャンセル料なし'], ['none', '決まりなし（0円として計算）']])) +
      field('日数ごとの料金（1行に1つ）',
        '<textarea name="cancelTiers" placeholder="例：&#10;7,0&#10;3,,30,1000">' + esc(tiersToText(cp)) + '</textarea>',
        '書き方: 何日前まで, 固定の金額（円）, 料金に対する割合（%）, 最低金額（円）。例「3,,30,1000」は3日前まで30%（最低1,000円）。') +
      field('キャンセル料のメモ', text('cancelNote', cp.note)) +
      '</fieldset>' +
      '<button type="submit" class="btn primary block">保存する</button>' +
      '</form></div></section>';
  }

  /* ---------- カレンダー ---------- */
  function calendarHtml() {
    var tasks = allTasks().filter(function (t) { return t.datetime; });
    var byDate = {};
    tasks.forEach(function (t) { (byDate[t.date] = byDate[t.date] || []).push(t); });
    var ym = ui.calMonth.split('-');
    var year = Number(ym[0]), month = Number(ym[1]);
    var first = ui.calMonth + '-01';
    var startOffset = Core.weekday(first) || 0;
    var gridStart = Core.addDays(first, -startOffset);
    var today = todayJst();
    var cells = '';
    for (var i = 0; i < 42; i++) {
      var date = Core.addDays(gridStart, i);
      var dayTasks = byDate[date] || [];
      var dots = dayTasks.slice(0, 4).map(function (t) {
        return '<span class="dot' + (t.overdue ? ' over' : t.status !== 'todo' ? ' done-dot' : '') + '"></span>';
      }).join('');
      var w = Core.weekday(date);
      var cls = 'cal-day' + (date.slice(0, 7) !== ui.calMonth ? ' other' : '') +
        (date === today ? ' today' : '') + (date === ui.calDate ? ' selected' : '') +
        (w === 0 ? ' sun' : w === 6 ? ' sat' : '');
      cells += '<td><button type="button" class="' + cls + '" data-action="cal-day" data-date="' + esc(date) +
        '" aria-label="' + esc(Core.formatDateJa(date)) + '">' + Number(date.slice(8, 10)) +
        '<span class="dots">' + dots + '</span></button></td>';
      if (i % 7 === 6 && i < 41) cells += '</tr><tr>';
    }
    var selected = (byDate[ui.calDate] || []).slice();
    var unknownCount = allTasks().filter(function (t) { return !t.datetime && t.status === 'todo'; }).length;
    return '<section><div class="card">' +
      '<div class="cal-head"><button type="button" class="btn small-btn" data-action="cal-prev" aria-label="前の月">‹</button>' +
      '<div class="month">' + year + '年' + month + '月</div>' +
      '<button type="button" class="btn small-btn" data-action="cal-next" aria-label="次の月">›</button></div>' +
      '<table class="cal"><thead><tr><th class="sun">日</th><th>月</th><th>火</th><th>水</th><th>木</th><th>金</th><th class="sat">土</th></tr></thead>' +
      '<tbody><tr>' + cells + '</tr></tbody></table>' +
      '<div class="btn-row"><button type="button" class="btn block" data-action="cal-today">今日に戻る</button></div>' +
      '</div></section>' +
      '<section><h2 class="section-title">' + esc(Core.formatDateJa(ui.calDate)) + 'の期日</h2>' +
      (selected.length ? taskListHtml(selected, true) : '<div class="empty">この日の期日はありません</div>') +
      (unknownCount ? '<p class="small muted" style="margin-top:10px">日付が分からない要確認の期日が' + unknownCount +
        '件あります。ホームで確認できます。</p>' : '') +
      '</section>';
  }

  /* ---------- その他 ---------- */
  function moreHtml() {
    var certs = ['confirmed', 'calculated', 'provisional_prev_season', 'estimate', 'provisional', 'unknown'];
    var certText = {
      confirmed: '公式に発表された日付です。',
      calculated: '小屋やJRの決まりから計算した日付です。決まりが変わるとずれることがあります。',
      provisional_prev_season: '次シーズンの日付が未発表のため、前シーズンの決まりで仮に計算しています。公式の発表を必ず確認してください。',
      estimate: '前日チェックや下山連絡など、目安として置いた時刻です。',
      provisional: 'キャンセル料の決まりが分からないため、仮に置いた日付です。',
      unknown: 'ルールや情報が分からず、日付を出せていません。公式ページなどで確認してください。'
    };
    return '<section><h2 class="section-title">期日の書き出し</h2><div class="card">' +
      '<p class="small" style="margin-bottom:12px">残っているやること・期日を、スマホのカレンダーに取り込めるファイル（.ics）に書き出します。</p>' +
      '<button type="button" class="btn primary block" data-action="export-ics">カレンダーファイルを書き出す</button>' +
      '</div></section>' +
      '<section><h2 class="section-title">バックアップ</h2><div class="card">' +
      '<p class="small" style="margin-bottom:12px">データはこの端末の中だけに保存されています。機種変更や万一に備えて、ときどき書き出しておくと安心です。</p>' +
      '<div class="btn-row"><button type="button" class="btn" data-action="export-backup">バックアップを書き出す</button>' +
      '<label class="btn" for="import-file">バックアップを読み込む</label></div>' +
      '<input class="file-input" type="file" id="import-file" accept=".json,application/json">' +
      '<p class="small muted" style="margin-top:10px">読み込むと、いまのデータは置き換わります（直後なら「元に戻す」で戻せます）。</p>' +
      '</div></section>' +
      '<section><h2 class="section-title">日付の確からしさについて</h2><div class="card">' +
      certs.map(function (c) {
        return '<div style="padding:8px 0;border-bottom:1px solid rgba(20,36,43,.08)">' +
          certaintyBadge(c) + '<p class="small" style="margin-top:5px">' + esc(certText[c]) + '</p></div>';
      }).join('') +
      '<p class="small muted" style="margin-top:10px">分からない情報は推測で埋めず「未確認」と表示します。山小屋の情報は、確認した日から半年以上たつと「情報が古いかもしれません」と表示されます。予約の前には公式ページで最新情報を確認してください。</p>' +
      '</div></section>' +
      '<section><h2 class="section-title">使い方のヒント</h2><div class="card">' +
      '<p class="small">iPhoneのSafariで開き、共有ボタンから「ホーム画面に追加」すると、アプリのように使えます。一度開けば、電波のない山中でも開けます（データは端末の中にあります）。</p>' +
      '<p class="small" style="margin-top:8px">消したり変えたりした直後は、画面下の「元に戻す」で取り消せます。</p>' +
      '</div></section>' +
      '<section><button type="button" class="btn danger block" data-action="reset-seed">初期データに戻す</button></section>';
  }

  /* ---------- 描画 ---------- */
  var VIEW_TITLES = {
    home: ['山の段取り', '予約の期日を、取り逃さないために'],
    trip: ['山行', ''],
    huts: ['山小屋', '受付開始の決まりと連絡先'],
    hut: ['山小屋', ''],
    calendar: ['カレンダー', '期日を月で見る'],
    more: ['その他', '書き出し・バックアップ・説明']
  };
  function render() {
    var trip = ui.view === 'trip' ? getTrip(ui.tripId) : null;
    var hut = ui.view === 'hut' ? getHut(ui.hutId) : null;
    if (ui.view === 'trip' && !trip) ui.view = 'home';
    if (ui.view === 'hut' && !hut) ui.view = 'huts';
    var title = VIEW_TITLES[ui.view][0], sub = VIEW_TITLES[ui.view][1];
    if (trip) { title = trip.title || '山行'; sub = Core.formatDateJa(trip.departDate) + '出発'; }
    if (hut) { title = hut.name; sub = hut.area || ''; }
    var body = ui.view === 'home' ? homeHtml()
      : ui.view === 'trip' ? tripHtml(trip)
      : ui.view === 'huts' ? hutsHtml()
      : ui.view === 'hut' ? hutHtml(hut)
      : ui.view === 'calendar' ? calendarHtml()
      : moreHtml();
    var tabs = [['home', '⌂', 'ホーム'], ['huts', '▲', '山小屋'], ['calendar', '▦', 'カレンダー'], ['more', '…', 'その他']];
    var activeTab = ui.view === 'trip' ? 'home' : ui.view === 'hut' ? 'huts' : ui.view;
    appEl.innerHTML =
      '<header class="app-header"><div class="eyebrow">登山の予約と段取り</div><h1>' + esc(title) + '</h1>' +
      (sub ? '<div class="sub">' + esc(sub) + '</div>' : '') + '</header>' +
      '<main>' + body + '</main>' +
      (toast ? '<div class="toast" role="status"><div class="grow">' + esc(toast.msg) + '</div>' +
        (toast.canUndo && undoSnapshot ? '<button type="button" data-action="undo">元に戻す</button>' : '') +
        '<button type="button" class="close" data-action="toast-close" aria-label="閉じる">✕</button></div>' : '') +
      '<nav class="tabbar" aria-label="主な画面">' + tabs.map(function (t) {
        return '<button type="button" data-action="nav" data-view="' + t[0] + '"' +
          (activeTab === t[0] ? ' class="active" aria-current="page"' : '') +
          '><span class="icon" aria-hidden="true">' + t[1] + '</span>' + t[2] + '</button>';
      }).join('') + '</nav>';
    var key = ui.view + ':' + (ui.tripId || '') + ':' + (ui.hutId || '') + ':' + ui.hutEditing;
    if (key !== lastViewKey) { lastViewKey = key; window.scrollTo(0, 0); }
  }

  function download(filename, text, type) {
    var blob = new Blob([text], { type: type });
    var url = URL.createObjectURL(blob);
    var a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 1000);
  }
  function shiftMonth(ym, delta) {
    var y = Number(ym.slice(0, 4)), m = Number(ym.slice(5, 7)) + delta;
    y += Math.floor((m - 1) / 12); m = ((m - 1) % 12 + 12) % 12 + 1;
    return y + '-' + pad(m);
  }
  function blankHut() {
    return {
      id: Core.uid('hut'), name: '新しい山小屋', area: '', seasonStart: '', seasonEnd: '', closedDays: '',
      bookingMethod: 'unknown', phone: '', price: null, paymentMethods: '', notes: '', officialUrl: '',
      checkedAt: '', cancelPolicy: { type: 'unknown', tiers: [], note: '' },
      rule: { type: 'unknown', month: null, day: null, monthsBefore: null, time: '09:00',
              monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none',
              seasonYear: null, confirmedForSeasonYear: null }
    };
  }

  /* ---------- 操作 ---------- */
  appEl.addEventListener('click', function (ev) {
    var el = ev.target.closest('[data-action]');
    if (!el) return;
    var action = el.getAttribute('data-action');
    var id = el.getAttribute('data-id');
    var tripId = el.getAttribute('data-trip');

    if (action === 'nav') {
      ui.view = el.getAttribute('data-view'); ui.hutEditing = false; render();
    } else if (action === 'open-trip') {
      ui.view = 'trip'; ui.tripId = id; render();
    } else if (action === 'open-hut') {
      ui.view = 'hut'; ui.hutId = id; ui.hutEditing = false; render();
    } else if (action === 'edit-hut') {
      ui.hutEditing = true; render();
    } else if (action === 'cancel-edit-hut') {
      ui.hutEditing = false; render();
    } else if (action === 'toast-close') {
      toast = null; render();
    } else if (action === 'undo') {
      if (undoSnapshot) {
        state = syncAll(undoSnapshot); undoSnapshot = null; persist();
        toast = { msg: '元に戻しました', canUndo: false };
        render();
      }
    } else if (action === 'new-trip') {
      var depart = Core.addDays(todayJst(), 30) || todayJst();
      var trip = {
        id: Core.uid('trip'), title: '新しい山行', mountain: '', departDate: depart, nights: 1,
        stays: [{ id: Core.uid('stay'), date: depart, hutId: state.huts[0] ? state.huts[0].id : '', reservationId: null }],
        transports: [
          { id: Core.uid('tr'), kind: 'jr', label: 'JR往路', date: depart, direction: '往路', reservationId: null },
          { id: Core.uid('tr'), kind: 'jr', label: 'JR復路', date: Core.addDays(depart, 1), direction: '復路', reservationId: null }
        ],
        altDates: [], memo: '', packing: '', customTasks: [], reservations: []
      };
      ui.view = 'trip'; ui.tripId = trip.id;
      commit(function (st) { st.trips.push(trip); }, '山行を追加しました。下の「計画を直す」で内容を入れてください');
    } else if (action === 'delete-trip') {
      var t = getTrip(id);
      if (t && window.confirm('「' + (t.title || '山行') + '」を消しますか？（直後なら元に戻せます）')) {
        ui.view = 'home'; ui.tripId = null;
        commit(function (st) { st.trips = st.trips.filter(function (x) { return x.id !== id; }); }, '山行を消しました');
      }
    } else if (action === 'new-hut') {
      var hut = blankHut();
      ui.view = 'hut'; ui.hutId = hut.id; ui.hutEditing = true;
      commit(function (st) { st.huts.push(hut); }, '山小屋を追加しました。情報を入れてください');
    } else if (action === 'delete-hut') {
      var h = getHut(id);
      if (h && window.confirm('「' + h.name + '」を消しますか？この小屋を泊まる計画に入れている山行では、小屋が未選択になり、予約の記録は残ります。（直後なら元に戻せます）')) {
        ui.view = 'huts'; ui.hutId = null; ui.hutEditing = false;
        commit(function (st) {
          st.huts = st.huts.filter(function (x) { return x.id !== id; });
          st.trips.forEach(function (tr) {
            (tr.stays || []).forEach(function (s) { if (s.hutId === id) s.hutId = ''; });
          });
        }, '山小屋を消しました');
      }
    } else if (action === 'delete-reservation') {
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr) tr.reservations = tr.reservations.filter(function (r) { return r.id !== el.getAttribute('data-res'); });
      }, '予約の記録を消しました');
    } else if (action === 'delete-custom') {
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr) tr.customTasks = tr.customTasks.filter(function (c) { return c.id !== id; });
      }, 'やることを消しました');
    } else if (action === 'add-transport') {
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr) tr.transports.push({ id: Core.uid('tr'), kind: 'other', label: '交通', date: tr.departDate, direction: '', reservationId: null });
      }, '交通を足しました');
    } else if (action === 'delete-transport') {
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr) tr.transports = tr.transports.filter(function (x) { return x.id !== id; });
      }, '交通を外しました。予約の記録は「計画から外れた予約」に残ります');
    } else if (action === 'delete-alt') {
      var date = el.getAttribute('data-date');
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr) tr.altDates = tr.altDates.filter(function (d) { return d !== date; });
      }, '候補日を外しました');
    } else if (action === 'switch-alt') {
      var alt = el.getAttribute('data-date');
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (!tr) return;
        var diff = Core.diffDays(alt, tr.departDate);
        if (diff == null) return;
        var oldDepart = tr.departDate;
        tr.departDate = alt;
        (tr.stays || []).forEach(function (s) { s.date = Core.addDays(s.date, diff); });
        (tr.transports || []).forEach(function (x) { x.date = Core.addDays(x.date, diff); });
        (tr.customTasks || []).forEach(function (c) {
          if (c.datetime) c.datetime = Core.addDays(c.datetime.slice(0, 10), diff) + c.datetime.slice(10);
        });
        tr.altDates = (tr.altDates || []).map(function (d) { return d === alt ? oldDepart : d; });
      }, '候補日に切り替えました。予約の進み具合はそのままです');
    } else if (action === 'cal-prev') {
      ui.calMonth = shiftMonth(ui.calMonth, -1); render();
    } else if (action === 'cal-next') {
      ui.calMonth = shiftMonth(ui.calMonth, 1); render();
    } else if (action === 'cal-today') {
      ui.calDate = todayJst(); ui.calMonth = ui.calDate.slice(0, 7); render();
    } else if (action === 'cal-day') {
      ui.calDate = el.getAttribute('data-date');
      ui.calMonth = ui.calDate.slice(0, 7);
      render();
    } else if (action === 'export-ics') {
      var tasks = allTasks().filter(function (t) {
        return t.status === 'todo' && t.datetime && t.date >= todayJst() && !isEndedTripTask(t, todayJst());
      });
      if (!tasks.length) { window.alert('書き出せる期日がありません。'); return; }
      download('yama-dandori.ics', Core.buildICS(tasks, '山の段取り', nowJst()), 'text/calendar;charset=utf-8');
      toast = { msg: 'カレンダーファイルを書き出しました', canUndo: false }; render();
    } else if (action === 'export-backup') {
      download('yama-dandori-backup.json', Core.serializeBackup(state, nowJst()), 'application/json');
      toast = { msg: 'バックアップを書き出しました', canUndo: false }; render();
    } else if (action === 'reset-seed') {
      if (window.confirm('初期データに戻しますか？いまのデータは置き換わります。（直後なら元に戻せます）')) {
        replaceState(window.YamaSeed.seedState(), '初期データに戻しました');
      }
    }
  });

  appEl.addEventListener('change', function (ev) {
    var el = ev.target;
    if (el.id === 'import-file' && el.files && el.files[0]) {
      var file = el.files[0];
      file.text().then(function (text) {
        var result;
        try { result = Core.parseBackup(text); } catch (e) { result = { ok: false, error: '読み込めませんでした。' }; }
        if (!result.ok) { window.alert('読み込めませんでした: ' + (result.error || '形式が違います')); return; }
        if (window.confirm('バックアップを読み込むと、いまのデータは置き換わります。よろしいですか？')) {
          replaceState(result.state, 'バックアップを読み込みました');
        }
      }).catch(function () { window.alert('ファイルを読み込めませんでした。'); });
      el.value = '';
      return;
    }
    var kind = el.getAttribute && el.getAttribute('data-change');
    if (!kind) return;
    var tripId = el.getAttribute('data-trip');
    if (kind === 'res-status') {
      var resId = el.getAttribute('data-res'), value = el.value;
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        var res = tr && tr.reservations.filter(function (r) { return r.id === resId; })[0];
        if (res) res.status = value;
      }, '予約の進み具合を「' + (STATUS_LABEL[value] || value) + '」にしました');
    } else if (kind === 'stay-hut') {
      var stayId = el.getAttribute('data-stay'), hutId = el.value;
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        var stay = tr && tr.stays.filter(function (s) { return s.id === stayId; })[0];
        if (stay) stay.hutId = hutId;
      }, '泊まる小屋を変えました');
    } else if (kind === 'custom-done') {
      var cid = el.getAttribute('data-id'), done = el.checked;
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        var ct = tr && tr.customTasks.filter(function (c) { return c.id === cid; })[0];
        if (ct) ct.done = done;
      }, done ? 'やることを済みにしました' : 'やることを戻しました');
    } else if (kind === 'example-date') {
      ui.exampleStayDate = el.value; render();
    }
  });

  appEl.addEventListener('submit', function (ev) {
    var form = ev.target.closest('form[data-form]');
    if (!form) return;
    ev.preventDefault();
    var kind = form.getAttribute('data-form');
    var tripId = form.getAttribute('data-trip');
    var fd = new FormData(form);
    function get(name) { var v = fd.get(name); return v == null ? '' : String(v).trim(); }

    if (kind === 'res-detail') {
      var resId = form.getAttribute('data-res');
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        var res = tr && tr.reservations.filter(function (r) { return r.id === resId; })[0];
        if (!res) return;
        res.price = numOrNull(get('price'));
        res.paidAmount = numOrNull(get('paidAmount'));
        res.paymentDeadline = get('paymentDeadline') || null;
        res.note = get('note');
      }, '金額・支払期限を保存しました');
    } else if (kind === 'custom-add') {
      if (!get('title') || !get('datetime')) return;
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr) tr.customTasks.push({ id: Core.uid('task'), title: get('title'), datetime: get('datetime'), done: false, note: get('note') });
      }, 'やることを足しました');
    } else if (kind === 'alt-add') {
      var date = get('date');
      if (!Core.isValidDateStr(date)) return;
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (tr && tr.altDates.indexOf(date) < 0) tr.altDates.push(date);
        if (tr) tr.altDates.sort();
      }, '候補日を足しました');
    } else if (kind === 'plan-edit') {
      var depart = get('departDate');
      if (!Core.isValidDateStr(depart)) { window.alert('出発日を入れてください。'); return; }
      var nights = Math.max(0, Math.min(30, intOrNull(get('nights')) || 0));
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        if (!tr) return;
        var diff = Core.diffDays(depart, tr.departDate) || 0;
        tr.title = get('title') || tr.title;
        tr.mountain = get('mountain');
        tr.departDate = depart;
        tr.nights = nights;
        tr.memo = get('memo');
        tr.packing = get('packing');
        var oldStays = tr.stays || [];
        tr.stays = [];
        for (var i = 0; i < nights; i++) {
          var old = oldStays[i];
          tr.stays.push({
            id: old ? old.id : Core.uid('stay'),
            date: Core.addDays(depart, i),
            hutId: old ? old.hutId : (st.huts[0] ? st.huts[0].id : ''),
            reservationId: old ? old.reservationId : null
          });
        }
        if (diff !== 0) {
          (tr.transports || []).forEach(function (x) { x.date = Core.addDays(x.date, diff); });
          (tr.customTasks || []).forEach(function (c) {
            if (c.datetime) c.datetime = Core.addDays(c.datetime.slice(0, 10), diff) + c.datetime.slice(10);
          });
        }
      }, '計画を保存しました');
    } else if (kind === 'transport-edit') {
      var tid = form.getAttribute('data-id');
      commit(function (st) {
        var tr = st.trips.filter(function (x) { return x.id === tripId; })[0];
        var item = tr && tr.transports.filter(function (x) { return x.id === tid; })[0];
        if (!item) return;
        item.kind = get('kind');
        item.label = get('label') || '交通';
        if (Core.isValidDateStr(get('date'))) item.date = get('date');
        item.direction = get('direction');
      }, '交通を保存しました');
    } else if (kind === 'hut-edit') {
      var hutId = form.getAttribute('data-id');
      if (!get('name')) { window.alert('小屋の名前を入れてください。'); return; }
      ui.hutEditing = false;
      commit(function (st) {
        var hut = st.huts.filter(function (h) { return h.id === hutId; })[0];
        if (!hut) return;
        hut.name = get('name'); hut.area = get('area');
        hut.seasonStart = get('seasonStart'); hut.seasonEnd = get('seasonEnd');
        hut.closedDays = get('closedDays');
        hut.bookingMethod = get('bookingMethod');
        hut.phone = get('phone');
        hut.price = numOrNull(get('price'));
        hut.checkedAt = Core.isValidDateStr(get('checkedAt')) ? get('checkedAt') : '';
        hut.paymentMethods = get('paymentMethods');
        hut.officialUrl = get('officialUrl');
        hut.notes = get('notes');
        hut.rule = {
          type: get('ruleType'),
          month: intOrNull(get('ruleMonth')), day: intOrNull(get('ruleDay')),
          monthsBefore: intOrNull(get('monthsBefore')),
          time: get('ruleTime') || '09:00',
          monthEndPolicy: get('monthEndPolicy'),
          specialDay: intOrNull(get('specialDay')),
          weekendShift: get('weekendShift'),
          seasonYear: intOrNull(get('seasonYear')),
          confirmedForSeasonYear: intOrNull(get('confirmedForSeasonYear'))
        };
        hut.cancelPolicy = {
          type: get('cancelType'),
          tiers: parseTiers(get('cancelTiers')),
          note: get('cancelNote')
        };
      }, '山小屋の情報を保存しました');
    }
  });

  persist();
  render();

  // オフライン対応。使えない環境（file:// 等）でも本体はそのまま動く
  if ('serviceWorker' in navigator) {
    try {
      navigator.serviceWorker.register('./sw.js').catch(function () { /* 無視 */ });
    } catch (e) { /* 無視 */ }
  }
})();
