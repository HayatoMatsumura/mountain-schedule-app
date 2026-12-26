'use strict';
/* フロントエンド。日付逆算・キャンセル料などのロジックは core.js（YamaCore）に任せる。 */
var Core = window.YamaCore;
var LS_KEY = 'yama-dandori-v1';
var STATUS = {
  not_booked: 'まだ予約していない', applied: '申し込んだ（結果待ち）',
  booked_unpaid: '予約できた（未払い）', booked_paid: '予約も支払いも済んだ', cancelled: 'キャンセルした'
};
var CERT_FALLBACK = { confirmed: '確定した日', calculated: 'ルールから計算した日',
  provisional_prev_season: '前シーズンのルールによる仮計算', estimate: '目安', unknown: '要確認' };

function nowJst() {
  var d = new Date(Date.now() + 9 * 3600 * 1000);
  function p(n) { return String(n).padStart(2, '0'); }
  return d.getUTCFullYear() + '-' + p(d.getUTCMonth() + 1) + '-' + p(d.getUTCDate()) +
    'T' + p(d.getUTCHours()) + ':' + p(d.getUTCMinutes());
}
function todayJst() { return nowJst().slice(0, 10); }
function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}
function fmtDate(d) { try { return Core.formatDateJa(d); } catch (e) { return d || ''; } }
function fmtDt(dt) { try { return Core.formatDateTimeJa(dt); } catch (e) { return (dt || '').replace('T', ' '); } }
function yen(n) { return n == null || n === '' ? '未入力' : Number(n).toLocaleString('ja-JP') + '円'; }
function certLabel(t) { return t.certaintyLabel || CERT_FALLBACK[t.certainty] || '要確認'; }

var state = load();
var undoStack = [];
var view = { tab: 'home', tripId: null, hutId: null, calMonth: todayJst().slice(0, 7), calSel: todayJst(), altDate: null };

function load() {
  try {
    var raw = localStorage.getItem(LS_KEY);
    if (raw) { var s = JSON.parse(raw); if (s && s.huts && s.trips) return s; }
  } catch (e) { /* 壊れていたら初期データへ */ }
  return window.YamaSeed.seedState();
}
function save() { try { localStorage.setItem(LS_KEY, JSON.stringify(state)); } catch (e) {} }
function syncAll() {
  state.trips = state.trips.map(function (t) { return Core.syncReservations(t, state.huts); });
}
function mutate(msg, fn) {
  undoStack.push(JSON.stringify(state));
  if (undoStack.length > 30) undoStack.shift();
  fn();
  syncAll(); save(); render();
  if (msg) showToast(msg);
}
function undo() {
  var prev = undoStack.pop();
  if (!prev) return;
  state = JSON.parse(prev); save(); render(); showToast('元に戻しました', true);
}
var toastTimer = null;
function showToast(msg, hideUndo) {
  var t = document.getElementById('toast');
  document.getElementById('toastText').textContent = msg;
  document.getElementById('toastUndo').hidden = !!hideUndo || !undoStack.length;
  t.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(function () { t.hidden = true; }, 6000);
}
function hutById(id) { return state.huts.find(function (h) { return h.id === id; }); }
function tripById(id) { return state.trips.find(function (t) { return t.id === id; }); }
function tasks() { return Core.generateTasks(state, nowJst()); }

function taskHtml(t, showTrip) {
  var overdue = t.status === 'todo' && t.datetime < nowJst();
  var trip = tripById(t.tripId);
  return '<div class="task ' + esc(t.status) + '">' +
    '<div class="when">' + esc(fmtDt(t.datetime)) + (overdue ? '<div class="overdue">期限を過ぎています</div>' : '') + '</div>' +
    '<div><div class="title">' + esc(t.title) + '</div>' +
    (showTrip && trip ? '<div class="small muted">' + esc(trip.title) + '</div>' : '') +
    '<span class="chip' + (t.certainty === 'provisional_prev_season' || t.certainty === 'unknown' ? ' warn' : '') + '">' + esc(certLabel(t)) + '</span>' +
    (t.status === 'done' ? '<span class="chip done">済み</span>' : '') +
    (t.status === 'not_needed' ? '<span class="chip done">不要（キャンセル済み）</span>' : '') +
    (t.note ? '<div class="small muted">' + esc(t.note) + '</div>' : '') +
    '</div></div>';
}
function taskList(list, showTrip, emptyMsg) {
  if (!list.length) return '<div class="empty">' + esc(emptyMsg || 'やることはありません') + '</div>';
  return list.map(function (t) { return taskHtml(t, showTrip); }).join('');
}

/* ---------- ホーム ---------- */
function viewHome() {
  var all = tasks(), today = todayJst();
  var overdue = all.filter(function (t) { return t.status === 'todo' && t.datetime.slice(0, 10) < today; });
  var todayTasks = all.filter(function (t) { return t.datetime.slice(0, 10) === today; });
  // 「次に来る期日」は翌日以降だけ（当日分は今日の欄で見る）
  var upcoming = all.filter(function (t) { return t.status === 'todo' && t.datetime.slice(0, 10) > today; }).slice(0, 8);
  var html = '';
  if (overdue.length) html += '<h2>期限を過ぎたやること</h2><section class="card">' + taskList(overdue, true) + '</section>';
  html += '<h2>今日のやること</h2><section class="card">' + taskList(todayTasks, true, '今日の期日はありません') + '</section>';
  html += '<h2>次に来る期日</h2><section class="card">' + taskList(upcoming, true, '今後の期日はありません') + '</section>';
  html += '<h2>山行</h2>' + state.trips.map(tripCard).join('');
  html += '<button class="btn primary block" id="newTrip" type="button">＋ 新しい山行を作る</button>';
  return html;
}
function tripCard(t) {
  var dec = null;
  try { dec = Core.decisionDate(state, t.id); } catch (e) {}
  return '<section class="card tap" data-open-trip="' + esc(t.id) + '" role="button" tabindex="0">' +
    '<div class="row"><div><div class="big">' + esc(t.title) + '</div>' +
    '<div class="muted">' + esc(fmtDate(t.departDate)) + '出発・' + esc(t.nights) + '泊</div></div>' +
    '<div aria-hidden="true">›</div></div>' +
    (dec ? '<div class="small">行くか決める日：<strong>' + esc(fmtDt(dec.datetime)) + '</strong> ' +
      '<span class="chip">' + esc(dec.certaintyLabel || CERT_FALLBACK[dec.certainty] || '') + '</span></div>' : '') +
    '</section>';
}

/* ---------- 山行 ---------- */
function viewTrips() {
  if (view.tripId && tripById(view.tripId)) return viewTripDetail(tripById(view.tripId));
  return '<h2>山行</h2>' + (state.trips.length ? state.trips.map(tripCard).join('') : '<div class="card empty">まだ山行がありません</div>') +
    '<button class="btn primary block" id="newTrip" type="button">＋ 新しい山行を作る</button>';
}
function reservationHtml(trip, r) {
  var hut = r.hutId ? hutById(r.hutId) : null;
  var opts = Object.keys(STATUS).map(function (k) {
    return '<option value="' + k + '"' + (r.status === k ? ' selected' : '') + '>' + STATUS[k] + '</option>';
  }).join('');
  var phoneBtn = '';
  if (hut && hut.bookingMethod !== 'web') {
    phoneBtn = hut.phone
      ? '<a class="btn" href="tel:' + esc(hut.phone.replace(/[^0-9+]/g, '')) + '">電話をかける（' + esc(hut.phone) + '）</a>'
      : '<span class="chip warn">電話番号は未確認のため、発信ボタンは出していません</span>';
  }
  return '<section class="card" data-res="' + esc(r.id) + '">' +
    '<div class="row"><div class="big">' + esc(r.label) + '</div><span class="chip">' + esc(fmtDate(r.date)) + '</span></div>' +
    (r.orphaned ? '<p><span class="chip warn">計画から外れた予約です</span></p><p class="small muted">' +
      esc(r.orphanReason || '取り消し忘れを防ぐため、消さずに残しています。不要ならご自身でキャンセルし、状態を「キャンセルした」にしてください。') + '</p>' : '') +
    '<label>予約の進み具合<select data-res-status="' + esc(r.id) + '">' + opts + '</select></label>' +
    '<div class="grid2"><div><label>料金（円・未入力なら空欄）<input inputmode="numeric" type="number" min="0" data-res-price="' + esc(r.id) + '" value="' + (r.price == null ? '' : esc(r.price)) + '"></label></div>' +
    '<div><label>支払期限<input type="datetime-local" data-res-deadline="' + esc(r.id) + '" value="' + esc(r.paymentDeadline || '') + '"></label></div></div>' +
    '<label>メモ<input data-res-note="' + esc(r.id) + '" value="' + esc(r.note || '') + '"></label>' +
    '<div class="actions"><button class="btn" type="button" data-res-save="' + esc(r.id) + '">料金・期限・メモを保存</button>' + phoneBtn + '</div>' +
    '</section>';
}
function viewTripDetail(trip) {
  var myTasks = tasks().filter(function (t) { return t.tripId === trip.id; });
  var est = null, dec = null;
  try { est = Core.cancellationEstimate(state, trip.id, nowJst()); } catch (e) {}
  try { dec = Core.decisionDate(state, trip.id); } catch (e) {}
  var active = trip.reservations.filter(function (r) { return !r.orphaned; });
  var orphans = trip.reservations.filter(function (r) { return r.orphaned; });
  var html = '<button class="ghost" type="button" id="backTrips">‹ 山行の一覧へ</button>';
  html += '<h2>' + esc(trip.title) + '</h2><section class="card">' +
    '<div class="big">' + esc(fmtDate(trip.departDate)) + '出発・' + esc(trip.nights) + '泊</div>' +
    (trip.mountain ? '<div class="muted">' + esc(trip.mountain) + '</div>' : '') +
    (dec ? '<p>行くか、やめるかを決める日：<strong>' + esc(fmtDt(dec.datetime)) + '</strong> ' +
      '<span class="chip">' + esc(dec.certaintyLabel || CERT_FALLBACK[dec.certainty] || '') + '</span><br>' +
      '<span class="small muted">' + esc(dec.reason || '') + '</span></p>' : '') +
    (trip.memo ? '<p>' + esc(trip.memo) + '</p>' : '') +
    (trip.packing ? '<p class="small"><strong>持ち物：</strong>' + esc(trip.packing) + '</p>' : '') +
    '</section>';

  html += '<h2>いまやめるといくらかかるか</h2><section class="card">';
  if (est) {
    html += '<div class="big">' + (est.hasUnknown ? '要確認（金額が分からない予約があります）' : '合計 ' + yen(est.totalKnown)) + '</div>';
    if (est.hasUnknown) html += '<p class="small">分かっている分だけの合計は ' + yen(est.totalKnown) + ' です。未確認の予約は推測で埋めていません。</p>';
    html += est.items.map(function (i) {
      return '<div class="task"><div class="when">' + (i.unknown ? '要確認' : yen(i.amount)) + '</div><div>' +
        '<div class="title">' + esc(i.label) + '</div><div class="small muted">' + esc(i.reason || '') + '</div></div></div>';
    }).join('');
    var toCancel = trip.reservations.filter(function (r) { return est.toCancel.indexOf(r.id) >= 0; });
    html += '<h3>やめる場合に取り消す予約</h3>' + (toCancel.length
      ? toCancel.map(function (r) { return '<div>・' + esc(r.label) + '（' + esc(STATUS[r.status]) + '）</div>'; }).join('')
      : '<div class="muted">取り消す予約はありません</div>');
  } else html += '<div class="muted">計算できませんでした</div>';
  html += '</section>';

  html += '<h2>予約の進み具合</h2>' + active.map(function (r) { return reservationHtml(trip, r); }).join('');
  if (orphans.length) html += '<h2>計画から外れた予約（消さずに残しています）</h2>' +
    orphans.map(function (r) { return reservationHtml(trip, r); }).join('');

  html += '<h2>この山行の期日</h2><section class="card">' + taskList(myTasks, false) + '</section>';

  if (trip.altDates && trip.altDates.length) {
    html += '<h2>候補日（予約が取れなかったとき）</h2><section class="card">' +
      trip.altDates.map(function (d) {
        return '<button class="btn" type="button" data-alt="' + esc(d) + '">' + esc(fmtDate(d)) + '出発の期日を見る</button> ';
      }).join('') + '<div id="altTasks">';
    if (view.altDate && trip.altDates.indexOf(view.altDate) >= 0) {
      var alt = [];
      try { alt = Core.generateAltTasks(state, trip.id, view.altDate); } catch (e) {}
      html += '<h3>' + esc(fmtDate(view.altDate)) + '出発にした場合</h3>' + taskList(alt, false);
    }
    html += '</div></section>';
  }

  html += '<h2>自分でやることを足す</h2><section class="card">' +
    '<label>やること<input id="ctTitle" placeholder="例：登山届を出す"></label>' +
    '<label>日時<input id="ctWhen" type="datetime-local"></label>' +
    '<div class="actions"><button class="btn primary" type="button" id="ctAdd">追加する</button></div>' +
    (trip.customTasks || []).map(function (c) {
      return '<div class="task' + (c.done ? ' done' : '') + '"><div class="when">' + esc(fmtDt(c.datetime)) + '</div>' +
        '<div><div class="title">' + esc(c.title) + '</div>' +
        '<button class="ghost" type="button" data-ct-toggle="' + esc(c.id) + '">' + (c.done ? '未完了に戻す' : '済みにする') + '</button></div></div>';
    }).join('') + '</section>';

  html += editTripHtml(trip);
  html += '<div class="actions"><button class="btn danger" type="button" id="deleteTrip">この山行を削除する</button></div>';
  return html;
}
function editTripHtml(trip) {
  var hutOpts = function (sel) {
    return state.huts.map(function (h) {
      return '<option value="' + esc(h.id) + '"' + (h.id === sel ? ' selected' : '') + '>' + esc(h.name) + '</option>';
    }).join('');
  };
  var stays = trip.stays.map(function (s, i) {
    return '<div class="grid2"><div><label>' + (i + 1) + '泊目の日<input type="date" data-stay-date="' + i + '" value="' + esc(s.date) + '"></label></div>' +
      '<div><label>山小屋<select data-stay-hut="' + i + '">' + hutOpts(s.hutId) + '</select></label></div></div>' +
      '<button class="ghost" type="button" data-stay-remove="' + i + '">この泊を計画から外す</button>';
  }).join('');
  var trs = trip.transports.map(function (t, i) {
    var kinds = [['jr', 'JR（えきねっと）'], ['bus', '高速バス'], ['car', '車'], ['other', 'その他']].map(function (k) {
      return '<option value="' + k[0] + '"' + (t.kind === k[0] ? ' selected' : '') + '>' + k[1] + '</option>';
    }).join('');
    return '<div class="grid2"><div><label>交通の名前<input data-tr-label="' + i + '" value="' + esc(t.label) + '"></label></div>' +
      '<div><label>種類<select data-tr-kind="' + i + '">' + kinds + '</select></label></div></div>' +
      '<label>乗る日<input type="date" data-tr-date="' + i + '" value="' + esc(t.date) + '"></label>' +
      '<button class="ghost" type="button" data-tr-remove="' + i + '">この交通を計画から外す</button>';
  }).join('');
  return '<h2>計画を直す</h2><section class="card">' +
    '<p class="small muted">出発日や泊まる小屋を変えても、予約の状態・料金・支払期限は消えません。計画から外れた予約は上の欄に残ります。</p>' +
    '<label>山行の名前<input id="eTitle" value="' + esc(trip.title) + '"></label>' +
    '<label>山の名前<input id="eMountain" value="' + esc(trip.mountain || '') + '"></label>' +
    '<div class="grid2"><div><label>出発日<input id="eDepart" type="date" value="' + esc(trip.departDate) + '"></label></div>' +
    '<div><label>泊数<input id="eNights" type="number" min="0" max="14" value="' + esc(trip.nights) + '"></label></div></div>' +
    '<h3>泊まる山小屋</h3>' + stays +
    '<div class="actions"><button class="btn" type="button" id="addStay">＋ 泊を足す</button></div>' +
    '<h3>交通</h3>' + trs +
    '<div class="actions"><button class="btn" type="button" id="addTransport">＋ 交通を足す</button></div>' +
    '<label>候補日（1行に1つ、例 2027-01-23）<textarea id="eAlt">' + esc((trip.altDates || []).join('\n')) + '</textarea></label>' +
    '<label>ルートなどのメモ<textarea id="eMemo">' + esc(trip.memo || '') + '</textarea></label>' +
    '<label>持ち物のメモ<textarea id="ePacking">' + esc(trip.packing || '') + '</textarea></label>' +
    '<div class="actions"><button class="btn primary" type="button" id="saveTrip">計画を保存する</button></div></section>';
}

/* ---------- 山小屋 ---------- */
function ruleText(h) {
  var r = h.rule || {};
  if (r.type === 'season_fixed') return '毎年' + r.month + '月' + r.day + '日 ' + r.time + 'から（シーズン固定日）';
  if (r.type === 'months_before_same_day') return '宿泊日の' + r.monthsBefore + 'か月前の同日 ' + r.time + 'から';
  if (r.type === 'months_before_first') return '宿泊月の' + r.monthsBefore + 'か月前の1日 ' + r.time + 'から' +
    (r.weekendShift === 'next_monday' ? '（土日なら翌月曜）' : '');
  return '未確認';
}
function viewHuts() {
  if (view.hutId && hutById(view.hutId)) return viewHutDetail(hutById(view.hutId));
  var html = '<h2>山小屋</h2>';
  html += state.huts.map(function (h) {
    var stale = false;
    try { stale = Core.isStaleHut(h, todayJst()); } catch (e) {}
    return '<section class="card tap" data-open-hut="' + esc(h.id) + '" role="button" tabindex="0">' +
      '<div class="row"><div><div class="big">' + esc(h.name) + '</div>' +
      '<div class="muted small">' + esc(h.area || '') + '</div>' +
      '<div class="small">受付開始：' + esc(ruleText(h)) + '</div></div><div aria-hidden="true">›</div></div>' +
      (stale ? '<span class="chip warn">情報が古い可能性があります（確認日：' + esc(h.checkedAt || '未確認') + '）</span>' : '') +
      '</section>';
  }).join('');
  html += '<button class="btn primary block" id="newHut" type="button">＋ 山小屋を足す</button>';
  return html;
}
function viewHutDetail(h) {
  var stale = false;
  try { stale = Core.isStaleHut(h, todayJst()); } catch (e) {}
  var method = { web: 'WEB', phone: '電話', both: 'WEB／電話', unknown: '未確認' }[h.bookingMethod] || '未確認';
  var html = '<button class="ghost" type="button" id="backHuts">‹ 山小屋の一覧へ</button><h2>' + esc(h.name) + '</h2>';
  html += '<section class="card">' +
    '<div class="muted">' + esc(h.area || '') + '</div>' +
    '<p><strong>予約受付の始まり：</strong>' + esc(ruleText(h)) + '</p>' +
    '<p><strong>予約方法：</strong>' + esc(method) + '</p>' +
    '<p><strong>営業期間：</strong>' + esc(h.seasonStart || '未確認') + (h.seasonEnd ? ' 〜 ' + esc(h.seasonEnd) : '') + '</p>' +
    '<p><strong>料金：</strong>' + (h.price == null ? '未確認' : yen(h.price)) + '</p>' +
    '<p><strong>支払い方法：</strong>' + esc(h.paymentMethods || '未確認') + '</p>' +
    '<p><strong>キャンセル料の決まり：</strong>' + esc((h.cancelPolicy && h.cancelPolicy.note) || '未確認') + '</p>' +
    '<p><strong>情報を確認した日：</strong>' + esc(h.checkedAt || '未確認') +
    (stale ? ' <span class="chip warn">古い可能性があります。公式で確かめてください</span>' : '') + '</p>' +
    (h.notes ? '<p class="small">' + esc(h.notes) + '</p>' : '') +
    '<div class="actions">' +
    (h.phone && h.bookingMethod !== 'web'
      ? '<a class="btn primary" href="tel:' + esc(h.phone.replace(/[^0-9+]/g, '')) + '">電話をかける（' + esc(h.phone) + '）</a>'
      : (h.bookingMethod === 'phone' || h.bookingMethod === 'both'
        ? '<span class="chip warn">電話番号は未確認のため、発信ボタンは出していません</span>' : '')) +
    (h.officialUrl ? '<a class="btn" href="' + esc(h.officialUrl) + '" target="_blank" rel="noopener">公式ページを開く</a>' : '') +
    '</div></section>';
  html += editHutHtml(h);
  html += '<div class="actions"><button class="btn danger" type="button" id="deleteHut">この山小屋を削除する</button></div>';
  return html;
}
function editHutHtml(h) {
  var r = h.rule || {};
  function sel(id, val, options) {
    return '<select id="' + id + '">' + options.map(function (o) {
      return '<option value="' + o[0] + '"' + (String(val) === String(o[0]) ? ' selected' : '') + '>' + o[1] + '</option>';
    }).join('') + '</select>';
  }
  return '<h2>山小屋の情報を直す</h2><section class="card">' +
    '<p class="small muted">分からない項目は空欄のままにしてください。推測で埋めると、間違った期日や電話番号につながります。</p>' +
    '<label>小屋名<input id="hName" value="' + esc(h.name) + '"></label>' +
    '<label>エリア<input id="hArea" value="' + esc(h.area || '') + '"></label>' +
    '<label>営業期間<input id="hSeason" value="' + esc(h.seasonStart || '') + '"></label>' +
    '<label>定休日<input id="hClosed" value="' + esc(h.closedDays || '') + '"></label>' +
    '<label>予約方法' + sel('hMethod', h.bookingMethod, [['web', 'WEB'], ['phone', '電話'], ['both', 'WEB／電話'], ['unknown', '未確認']]) + '</label>' +
    '<label>電話番号（確認できた場合だけ）<input id="hPhone" inputmode="tel" value="' + esc(h.phone || '') + '"></label>' +
    '<label>料金（円）<input id="hPrice" type="number" min="0" value="' + (h.price == null ? '' : esc(h.price)) + '"></label>' +
    '<label>支払い方法<input id="hPay" value="' + esc(h.paymentMethods || '') + '"></label>' +
    '<label>キャンセル料の決まり（メモ）<textarea id="hCancelNote">' + esc((h.cancelPolicy && h.cancelPolicy.note) || '') + '</textarea></label>' +
    '<label>注意事項<textarea id="hNotes">' + esc(h.notes || '') + '</textarea></label>' +
    '<label>公式ページのアドレス<input id="hUrl" inputmode="url" value="' + esc(h.officialUrl || '') + '"></label>' +
    '<label>情報を確認した日<input id="hChecked" type="date" value="' + esc(h.checkedAt || '') + '"></label>' +
    '<h3>予約受付が始まるルール</h3>' +
    '<label>ルールの種類' + sel('hRuleType', r.type, [
      ['season_fixed', 'シーズン固定日（例：毎年3月18日）'],
      ['months_before_same_day', '宿泊日のNか月前の同日'],
      ['months_before_first', '宿泊月のNか月前の1日'],
      ['unknown', '未確認']]) + '</label>' +
    '<div class="grid2"><div><label>月（固定日のとき）<input id="hRuleMonth" type="number" min="1" max="12" value="' + (r.month == null ? '' : esc(r.month)) + '"></label></div>' +
    '<div><label>日（固定日のとき）<input id="hRuleDay" type="number" min="1" max="31" value="' + (r.day == null ? '' : esc(r.day)) + '"></label></div></div>' +
    '<div class="grid2"><div><label>何か月前か<input id="hRuleMonths" type="number" min="0" max="12" value="' + (r.monthsBefore == null ? '' : esc(r.monthsBefore)) + '"></label></div>' +
    '<div><label>開始時刻<input id="hRuleTime" type="time" value="' + esc(r.time || '09:00') + '"></label></div></div>' +
    '<label>同日がない月の扱い' + sel('hMonthEnd', r.monthEndPolicy || 'month_end', [
      ['month_end', 'その月の月末'], ['next_month_first', '翌月1日'], ['special', '特例日（下に入力）']]) + '</label>' +
    '<label>特例日（日）<input id="hSpecialDay" type="number" min="1" max="31" value="' + (r.specialDay == null ? '' : esc(r.specialDay)) + '"></label>' +
    '<label>1日が土日のとき' + sel('hWeekend', r.weekendShift || 'none', [
      ['none', 'そのまま'], ['next_monday', '翌月曜日にずらす']]) + '</label>' +
    '<div class="grid2"><div><label>ルールを確認したシーズン（年）<input id="hSeasonYear" type="number" value="' + (r.seasonYear == null ? '' : esc(r.seasonYear)) + '"></label></div>' +
    '<div><label>確定しているシーズン（年）<input id="hConfirmedYear" type="number" value="' + (r.confirmedForSeasonYear == null ? '' : esc(r.confirmedForSeasonYear)) + '"></label></div></div>' +
    '<p class="small muted">次シーズンの日付が未発表のときは「確定しているシーズン」を前年のままにしておくと、仮計算として表示されます。</p>' +
    '<div class="actions"><button class="btn primary" type="button" id="saveHut">山小屋を保存する</button></div></section>';
}

/* ---------- カレンダー ---------- */
function viewCalendar() {
  var ym = view.calMonth.split('-'), y = +ym[0], m = +ym[1];
  var first = view.calMonth + '-01';
  var startDow = 0;
  try { startDow = Core.weekday(first); } catch (e) {}
  var daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  var byDate = {};
  tasks().forEach(function (t) {
    var d = t.datetime.slice(0, 10);
    (byDate[d] = byDate[d] || []).push(t);
  });
  var cells = ['日', '月', '火', '水', '木', '金', '土'].map(function (d) { return '<div class="dow">' + d + '</div>'; }).join('');
  for (var i = 0; i < startDow; i++) cells += '<div></div>';
  for (var day = 1; day <= daysInMonth; day++) {
    var ds = view.calMonth + '-' + String(day).padStart(2, '0');
    var list = byDate[ds] || [];
    cells += '<button type="button" class="day' + (ds === todayJst() ? ' today' : '') + (ds === view.calSel ? ' sel' : '') +
      '" data-cal-day="' + ds + '">' + day +
      list.slice(0, 2).map(function (t) { return '<span class="dot">● ' + esc(t.title) + '</span>'; }).join('') +
      (list.length > 2 ? '<span class="dot">ほか' + (list.length - 2) + '件</span>' : '') + '</button>';
  }
  var selTasks = byDate[view.calSel] || [];
  return '<h2>カレンダー</h2><section class="card">' +
    '<div class="cal-head"><button class="ghost" type="button" id="calPrev">‹ 前の月</button>' +
    '<strong>' + y + '年' + m + '月</strong>' +
    '<button class="ghost" type="button" id="calNext">次の月 ›</button></div>' +
    '<div class="actions"><button class="btn" type="button" id="calToday">今日に戻る</button></div>' +
    '<div class="cal">' + cells + '</div></section>' +
    '<h2>' + esc(fmtDate(view.calSel)) + 'の期日</h2><section class="card">' +
    taskList(selTasks, true, 'この日の期日はありません') + '</section>';
}

/* ---------- その他 ---------- */
function viewSettings() {
  return '<h2>その他</h2>' +
    '<section class="card"><h3>スマホのカレンダーに入れる</h3>' +
    '<p class="small muted">今後の期日を .ics ファイルで書き出します。iPhoneのカレンダーに取り込めます。</p>' +
    '<div class="actions"><button class="btn primary" type="button" id="exportIcs">期日を書き出す（.ics）</button></div></section>' +
    '<section class="card"><h3>バックアップ</h3>' +
    '<p class="small muted">データはこの端末の中だけに保存されています。機種変更の前に書き出しておくと安心です。</p>' +
    '<div class="actions"><button class="btn" type="button" id="exportJson">バックアップを書き出す</button></div>' +
    '<label>バックアップを読み込む<input id="importFile" type="file" accept="application/json,.json"></label></section>' +
    '<section class="card"><h3>日付の確からしさについて</h3>' +
    '<p><span class="chip">確定した日</span> 公式に発表された日、または支払期限など記録した日</p>' +
    '<p><span class="chip">ルールから計算した日</span> 小屋やJRの決まりから逆算した日</p>' +
    '<p><span class="chip warn">前シーズンのルールによる仮計算</span> 次シーズンが未発表のため、前年の決まりで仮に計算した日</p>' +
    '<p><span class="chip">目安</span> 前日チェックなど、こちらで提案している日</p>' +
    '<p><span class="chip warn">要確認</span> 情報が足りないため、公式で確かめてほしいもの</p></section>' +
    '<section class="card"><h3>ホーム画面に追加・オフライン</h3>' +
    '<p class="small">Safariの共有ボタンから「ホーム画面に追加」すると、アプリのように開けます。一度開けば、電波のない山中でも開けます。</p></section>' +
    '<section class="card"><h3>最初に戻す</h3>' +
    '<div class="actions"><button class="btn danger" type="button" id="resetSeed">例のデータに戻す</button></div></section>';
}

/* ---------- 描画と操作 ---------- */
function render() {
  document.getElementById('todayLine').textContent = fmtDate(todayJst()) + '（日本時間）';
  document.getElementById('undoBtn').hidden = !undoStack.length;
  document.querySelectorAll('.tab').forEach(function (b) {
    if (b.dataset.tab === view.tab) b.setAttribute('aria-current', 'page'); else b.removeAttribute('aria-current');
  });
  var html = view.tab === 'home' ? viewHome()
    : view.tab === 'trips' ? viewTrips()
    : view.tab === 'huts' ? viewHuts()
    : view.tab === 'calendar' ? viewCalendar() : viewSettings();
  document.getElementById('app').innerHTML = html;
  bind();
}
function val(id) { var e = document.getElementById(id); return e ? e.value : ''; }
function numOrNull(v) { return v === '' || v == null ? null : Number(v); }
function download(name, text, type) {
  var blob = new Blob([text], { type: type || 'text/plain;charset=utf-8' });
  var a = document.createElement('a');
  a.href = URL.createObjectURL(blob); a.download = name;
  document.body.appendChild(a); a.click();
  setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 500);
}
function bind() {
  var app = document.getElementById('app');
  app.querySelectorAll('[data-open-trip]').forEach(function (el) {
    el.addEventListener('click', function () { view.tab = 'trips'; view.tripId = el.dataset.openTrip; view.altDate = null; render(); window.scrollTo(0, 0); });
  });
  app.querySelectorAll('[data-open-hut]').forEach(function (el) {
    el.addEventListener('click', function () { view.tab = 'huts'; view.hutId = el.dataset.openHut; render(); window.scrollTo(0, 0); });
  });
  var nt = document.getElementById('newTrip');
  if (nt) nt.addEventListener('click', function () {
    var depart = Core.addDays(todayJst(), 30);
    mutate('新しい山行を作りました', function () {
      var id = Core.uid('trip');
      state.trips.push({ id: id, title: '新しい山行', mountain: '', departDate: depart, nights: 1,
        stays: [{ id: Core.uid('stay'), date: depart, hutId: state.huts[0] ? state.huts[0].id : '', reservationId: null }],
        transports: [{ id: Core.uid('tr'), kind: 'jr', label: 'JR往路', date: depart, direction: '往路', reservationId: null },
                     { id: Core.uid('tr'), kind: 'jr', label: 'JR復路', date: Core.addDays(depart, 1), direction: '復路', reservationId: null }],
        altDates: [], memo: '', packing: '', customTasks: [], reservations: [] });
      view.tab = 'trips'; view.tripId = id;
    });
  });
  var nh = document.getElementById('newHut');
  if (nh) nh.addEventListener('click', function () {
    mutate('山小屋を足しました', function () {
      var id = Core.uid('hut');
      state.huts.push({ id: id, name: '新しい山小屋', area: '', seasonStart: '', seasonEnd: '', closedDays: '',
        bookingMethod: 'unknown', phone: '', price: null, paymentMethods: '',
        cancelPolicy: { type: 'unknown', tiers: [], note: '' }, notes: '', officialUrl: '', checkedAt: '',
        rule: { type: 'unknown', month: null, day: null, time: '09:00', monthsBefore: null, monthEndPolicy: 'month_end',
                specialDay: null, weekendShift: 'none', seasonYear: null, confirmedForSeasonYear: null } });
      view.hutId = id;
    });
  });
  var bt = document.getElementById('backTrips');
  if (bt) bt.addEventListener('click', function () { view.tripId = null; render(); });
  var bh = document.getElementById('backHuts');
  if (bh) bh.addEventListener('click', function () { view.hutId = null; render(); });

  app.querySelectorAll('[data-res-status]').forEach(function (sel) {
    sel.addEventListener('change', function () {
      mutate('予約の進み具合を更新しました。関連するやることも自動で済みにしました', function () {
        var trip = tripById(view.tripId);
        var r = trip.reservations.find(function (x) { return x.id === sel.dataset.resStatus; });
        if (r) r.status = sel.value;
      });
    });
  });
  app.querySelectorAll('[data-res-save]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      var id = btn.dataset.resSave;
      var price = app.querySelector('[data-res-price="' + id + '"]').value;
      var deadline = app.querySelector('[data-res-deadline="' + id + '"]').value;
      var note = app.querySelector('[data-res-note="' + id + '"]').value;
      mutate('保存しました', function () {
        var r = tripById(view.tripId).reservations.find(function (x) { return x.id === id; });
        if (r) { r.price = numOrNull(price); r.paymentDeadline = deadline || null; r.note = note; }
      });
    });
  });
  app.querySelectorAll('[data-alt]').forEach(function (btn) {
    btn.addEventListener('click', function () { view.altDate = btn.dataset.alt; render(); });
  });
  var ctAdd = document.getElementById('ctAdd');
  if (ctAdd) ctAdd.addEventListener('click', function () {
    var title = val('ctTitle').trim(), when = val('ctWhen');
    if (!title || !when) { showToast('やることと日時を入れてください', true); return; }
    mutate('やることを足しました', function () {
      tripById(view.tripId).customTasks.push({ id: Core.uid('task'), title: title, datetime: when, done: false });
    });
  });
  app.querySelectorAll('[data-ct-toggle]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      mutate('更新しました', function () {
        var c = tripById(view.tripId).customTasks.find(function (x) { return x.id === btn.dataset.ctToggle; });
        if (c) c.done = !c.done;
      });
    });
  });

  function collectTripEdits(trip) {
    trip.title = val('eTitle') || trip.title;
    trip.mountain = val('eMountain');
    trip.departDate = val('eDepart') || trip.departDate;
    trip.nights = Math.max(0, Number(val('eNights')) || 0);
    trip.stays.forEach(function (s, i) {
      var d = app.querySelector('[data-stay-date="' + i + '"]');
      var h = app.querySelector('[data-stay-hut="' + i + '"]');
      if (d && d.value) s.date = d.value;
      if (h) s.hutId = h.value;
    });
    trip.transports.forEach(function (t, i) {
      var l = app.querySelector('[data-tr-label="' + i + '"]');
      var k = app.querySelector('[data-tr-kind="' + i + '"]');
      var d = app.querySelector('[data-tr-date="' + i + '"]');
      if (l) t.label = l.value;
      if (k) t.kind = k.value;
      if (d && d.value) t.date = d.value;
    });
    trip.altDates = val('eAlt').split('\n').map(function (s) { return s.trim(); })
      .filter(function (s) { return Core.isValidDateStr(s); });
    trip.memo = val('eMemo'); trip.packing = val('ePacking');
  }
  var saveTrip = document.getElementById('saveTrip');
  if (saveTrip) saveTrip.addEventListener('click', function () {
    mutate('計画を保存しました。予約の記録はそのまま残しています', function () { collectTripEdits(tripById(view.tripId)); });
  });
  var addStay = document.getElementById('addStay');
  if (addStay) addStay.addEventListener('click', function () {
    mutate('泊を足しました', function () {
      var trip = tripById(view.tripId); collectTripEdits(trip);
      trip.stays.push({ id: Core.uid('stay'), date: Core.addDays(trip.departDate, trip.stays.length),
        hutId: state.huts[0] ? state.huts[0].id : '', reservationId: null });
      trip.nights = trip.stays.length;
    });
  });
  var addTr = document.getElementById('addTransport');
  if (addTr) addTr.addEventListener('click', function () {
    mutate('交通を足しました', function () {
      var trip = tripById(view.tripId); collectTripEdits(trip);
      trip.transports.push({ id: Core.uid('tr'), kind: 'jr', label: 'JR', date: trip.departDate, direction: '', reservationId: null });
    });
  });
  app.querySelectorAll('[data-stay-remove]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      mutate('計画から外しました。予約の記録は消さずに残しています', function () {
        var trip = tripById(view.tripId); collectTripEdits(trip);
        trip.stays.splice(Number(btn.dataset.stayRemove), 1);
        trip.nights = trip.stays.length;
      });
    });
  });
  app.querySelectorAll('[data-tr-remove]').forEach(function (btn) {
    btn.addEventListener('click', function () {
      mutate('計画から外しました。予約の記録は消さずに残しています', function () {
        var trip = tripById(view.tripId); collectTripEdits(trip);
        trip.transports.splice(Number(btn.dataset.trRemove), 1);
      });
    });
  });
  var delTrip = document.getElementById('deleteTrip');
  if (delTrip) delTrip.addEventListener('click', function () {
    if (!confirm('この山行を削除しますか？「元に戻す」で戻せます。')) return;
    mutate('山行を削除しました', function () {
      state.trips = state.trips.filter(function (t) { return t.id !== view.tripId; });
      view.tripId = null;
    });
  });

  var saveHut = document.getElementById('saveHut');
  if (saveHut) saveHut.addEventListener('click', function () {
    mutate('山小屋を保存しました', function () {
      var h = hutById(view.hutId);
      h.name = val('hName') || h.name; h.area = val('hArea'); h.seasonStart = val('hSeason');
      h.closedDays = val('hClosed'); h.bookingMethod = val('hMethod'); h.phone = val('hPhone').trim();
      h.price = numOrNull(val('hPrice')); h.paymentMethods = val('hPay');
      h.cancelPolicy = h.cancelPolicy || { type: 'unknown', tiers: [], note: '' };
      h.cancelPolicy.note = val('hCancelNote');
      h.notes = val('hNotes'); h.officialUrl = val('hUrl').trim(); h.checkedAt = val('hChecked');
      h.rule = { type: val('hRuleType'), month: numOrNull(val('hRuleMonth')), day: numOrNull(val('hRuleDay')),
        monthsBefore: numOrNull(val('hRuleMonths')), time: val('hRuleTime') || '09:00',
        monthEndPolicy: val('hMonthEnd'), specialDay: numOrNull(val('hSpecialDay')),
        weekendShift: val('hWeekend'), seasonYear: numOrNull(val('hSeasonYear')),
        confirmedForSeasonYear: numOrNull(val('hConfirmedYear')) };
    });
  });
  var delHut = document.getElementById('deleteHut');
  if (delHut) delHut.addEventListener('click', function () {
    if (!confirm('この山小屋を削除しますか？「元に戻す」で戻せます。')) return;
    mutate('山小屋を削除しました', function () {
      state.huts = state.huts.filter(function (h) { return h.id !== view.hutId; });
      view.hutId = null;
    });
  });

  var calPrev = document.getElementById('calPrev'), calNext = document.getElementById('calNext'), calToday = document.getElementById('calToday');
  function shiftMonth(n) {
    var ym = view.calMonth.split('-'), y = +ym[0], m = +ym[1] + n;
    while (m < 1) { m += 12; y--; } while (m > 12) { m -= 12; y++; }
    view.calMonth = y + '-' + String(m).padStart(2, '0'); render();
  }
  if (calPrev) calPrev.addEventListener('click', function () { shiftMonth(-1); });
  if (calNext) calNext.addEventListener('click', function () { shiftMonth(1); });
  if (calToday) calToday.addEventListener('click', function () {
    view.calMonth = todayJst().slice(0, 7); view.calSel = todayJst(); render();
  });
  app.querySelectorAll('[data-cal-day]').forEach(function (btn) {
    btn.addEventListener('click', function () { view.calSel = btn.dataset.calDay; render(); });
  });

  var exIcs = document.getElementById('exportIcs');
  if (exIcs) exIcs.addEventListener('click', function () {
    var upcoming = tasks().filter(function (t) { return t.status === 'todo'; });
    download('yama-dandori.ics', Core.buildICS(upcoming, '山の段取り'), 'text/calendar;charset=utf-8');
    showToast('期日を書き出しました', true);
  });
  var exJson = document.getElementById('exportJson');
  if (exJson) exJson.addEventListener('click', function () {
    download('yama-dandori-backup.json', Core.serializeBackup(state, nowJst()), 'application/json');
    showToast('バックアップを書き出しました', true);
  });
  var imp = document.getElementById('importFile');
  if (imp) imp.addEventListener('change', function () {
    var file = imp.files[0]; if (!file) return;
    file.text().then(function (text) {
      var res = Core.parseBackup(text);
      if (!res.ok) { showToast('読み込めませんでした：' + res.error, true); return; }
      mutate('バックアップを読み込みました', function () { state = res.state; view.tripId = null; view.hutId = null; });
    });
  });
  var reset = document.getElementById('resetSeed');
  if (reset) reset.addEventListener('click', function () {
    if (!confirm('例のデータに戻しますか？今のデータは「元に戻す」で戻せます。')) return;
    mutate('例のデータに戻しました', function () {
      state = window.YamaSeed.seedState(); view.tripId = null; view.hutId = null;
    });
  });
}
document.querySelectorAll('.tab').forEach(function (b) {
  b.addEventListener('click', function () { view.tab = b.dataset.tab; render(); window.scrollTo(0, 0); });
});
document.getElementById('undoBtn').addEventListener('click', undo);
document.getElementById('toastUndo').addEventListener('click', function () {
  document.getElementById('toast').hidden = true; undo();
});
syncAll(); save(); render();
if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('sw.js').catch(function () { /* ローカル等で使えなくても本体は動く */ });
  });
}
