// 初期データ。2026-12-26に公式ページ／予約サイトの掲載で確認できた範囲だけを入れる。
// 電話番号・料金・キャンセル規定は、公式で直接確認できたもの以外は空欄・未確認にする。
(function (root) {
  'use strict';
  function hut(o) {
    return Object.assign({
      id: '', name: '', area: '', seasonStart: '', seasonEnd: '', closedDays: '',
      bookingMethod: 'unknown', phone: '', price: null, paymentMethods: '',
      cancelPolicy: { type: 'unknown', tiers: [], note: '' },
      notes: '', officialUrl: '', checkedAt: '2026-12-26',
      rule: { type: 'unknown', month: null, day: null, time: '09:00', monthsBefore: null,
              monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none',
              seasonYear: null, confirmedForSeasonYear: null }
    }, o);
  }
  function seedState() {
    var huts = [
      hut({ id: 'hut-takamiishi', name: '高見石小屋', area: '北八ヶ岳',
        seasonStart: '通年（冬山営業の期間は年ごとに発表）', bookingMethod: 'phone', phone: '',
        paymentMethods: '', officialUrl: 'https://takamiishi.com/',
        notes: '予約は現地の電話のみと案内されているが、電話番号は今回公式で直接確認できなかったため未確認（発信ボタンは出ません）。冬山営業分は別に受付開始日が発表される年があるため、冬は公式のお知らせも確認してください。',
        rule: { type: 'months_before_first', monthsBefore: 2, time: '08:00', weekendShift: 'next_monday',
                month: null, day: null, monthEndPolicy: 'month_end', specialDay: null, seasonYear: null, confirmedForSeasonYear: null } }),
      hut({ id: 'hut-enzanso', name: '燕山荘', area: '北アルプス・燕岳',
        seasonStart: '2026年は4月25日〜11月22日泊、年末年始は12月24日〜2027年1月3日泊（2026年度の案内）',
        bookingMethod: 'both', phone: '', officialUrl: 'https://www.enzanso.co.jp/topics/138532',
        notes: '2026年度の一般室は3月18日10:00から受付開始（公式案内）。個室と年末年始は開始日が別です。次シーズンの日付は未発表のため、前シーズンのルールで仮計算します。',
        rule: { type: 'season_fixed', month: 3, day: 18, time: '10:00', monthsBefore: null,
                monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none', seasonYear: 2026, confirmedForSeasonYear: 2026 } }),
      hut({ id: 'hut-karasawa', name: '涸沢ヒュッテ', area: '北アルプス・涸沢',
        seasonStart: '2026年は4月27日〜11月3日（休業期間あり）', bookingMethod: 'both', phone: '',
        officialUrl: 'https://karasawa-hyutte.com/',
        notes: '宿泊日の1か月前の同日8:00から受付。同日がない月は月末（例：7月31日泊は6月30日8:00）。シーズン初めの宿泊分は開始日が別になる年があります。',
        rule: { type: 'months_before_same_day', monthsBefore: 1, time: '08:00', monthEndPolicy: 'month_end',
                month: null, day: null, specialDay: null, weekendShift: 'none', seasonYear: null, confirmedForSeasonYear: null } }),
      hut({ id: 'hut-yarigatake', name: '槍ヶ岳山荘', area: '北アルプス・槍ヶ岳',
        seasonStart: '2026年の案内では4月27日〜11月3日', bookingMethod: 'both', phone: '090-2641-1911',
        officialUrl: 'https://www.yarigatake.co.jp/information/',
        notes: '宿泊日の1か月前の朝9時からWEB／現地電話。7月31日泊は7月1日、10月31日泊は10月1日から（同日がない月は翌月1日）。電話番号は2026年の公式案内で確認。',
        rule: { type: 'months_before_same_day', monthsBefore: 1, time: '09:00', monthEndPolicy: 'next_month_first',
                month: null, day: null, specialDay: null, weekendShift: 'none', seasonYear: null, confirmedForSeasonYear: null } }),
      hut({ id: 'hut-hakuba', name: '白馬山荘', area: '北アルプス・白馬岳',
        seasonStart: '2026年は4月25日〜10月12日（夏季は6月20日以降）', bookingMethod: 'web', phone: '',
        officialUrl: 'https://hakubakan.com/hut/news260420/',
        notes: '2026年夏季分（6月20日以降の宿泊）は5月20日7:00からWEB予約のみ（公式案内）。残雪期分は開始日が別です。次シーズンは未発表のため仮計算します。',
        rule: { type: 'season_fixed', month: 5, day: 20, time: '07:00', monthsBefore: null,
                monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none', seasonYear: 2026, confirmedForSeasonYear: 2026 } }),
      hut({ id: 'hut-akadake', name: '赤岳鉱泉', area: '八ヶ岳・赤岳（冬も営業）',
        seasonStart: '通年営業。2026年冬季の予約対象は2026年11月〜2027年4月30日泊',
        bookingMethod: 'both', phone: '090-4824-9986', officialUrl: 'https://www.akadakekousen.jp/akadakekousen',
        notes: '2026年冬季分は2026年11月9日12:00から受付開始（公式案内）。電話は衛星電話で通話料が高くなる場合があります。翌冬の日付は年ごとに発表されるため仮計算です。',
        rule: { type: 'season_fixed', month: 11, day: 9, time: '12:00', monthsBefore: null,
                monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none', seasonYear: 2026, confirmedForSeasonYear: 2026 } }),
      hut({ id: 'hut-kuroyuri', name: '黒百合ヒュッテ', area: '北八ヶ岳（冬も営業）',
        seasonStart: '通年営業', bookingMethod: 'both', phone: '',
        officialUrl: 'https://www.yamatan.net/hut/kuroyurihutte',
        notes: '宿泊日の2か月前の同日朝6時から（やまたん）。同日がない月はその月の最終日。電話受付は同日9時以降で、小屋直通電話での予約は受け付けていません。',
        rule: { type: 'months_before_same_day', monthsBefore: 2, time: '06:00', monthEndPolicy: 'month_end',
                month: null, day: null, specialDay: null, weekendShift: 'none', seasonYear: null, confirmedForSeasonYear: null } }),
      hut({ id: 'hut-nishiho', name: '西穂山荘', area: '北アルプス・西穂高岳（冬も営業）',
        seasonStart: '通年営業（年末年始も営業）', bookingMethod: 'both', phone: '',
        officialUrl: 'https://www.nishiho.com/syukuhaku.htm',
        notes: '宿泊日の2か月前の同日9:30から受付と案内されています。年末年始イベント分など、特別な日は開始日が別に発表される場合があります。同日がない月の扱いは未確認のため月末で計算します（要確認）。',
        rule: { type: 'months_before_same_day', monthsBefore: 2, time: '09:30', monthEndPolicy: 'month_end',
                month: null, day: null, specialDay: null, weekendShift: 'none', seasonYear: null, confirmedForSeasonYear: null } }),
      hut({ id: 'hut-shichijo', name: '甲斐駒ヶ岳七丈小屋', area: '南アルプス・甲斐駒ヶ岳（冬も営業）',
        seasonStart: '2026-27年冬期は2026年11月24日〜2027年5月21日泊（1月4日以降は週末中心）',
        bookingMethod: 'both', phone: '090-3226-2967', officialUrl: 'https://www.kaikoma.info/',
        notes: '2026-27年冬期分の予約は2026年10月5日13:00から開始（公式告知）。電話受付は13〜20時。翌シーズンの日付は未発表のため仮計算します。',
        rule: { type: 'season_fixed', month: 10, day: 5, time: '13:00', monthsBefore: null,
                monthEndPolicy: 'month_end', specialDay: null, weekendShift: 'none', seasonYear: 2026, confirmedForSeasonYear: 2026 } })
    ];

    var trip = {
      id: 'trip-example', title: '北八ヶ岳・高見石小屋泊', mountain: '北八ヶ岳',
      departDate: '2027-01-16', nights: 1,
      stays: [{ id: 'stay-1', date: '2027-01-16', hutId: 'hut-takamiishi', reservationId: 'res-hut-1' }],
      transports: [
        { id: 'tr-out', kind: 'jr', label: 'JR往路', date: '2027-01-16', direction: '往路', reservationId: 'res-jr-out' },
        { id: 'tr-back', kind: 'jr', label: 'JR復路', date: '2027-01-17', direction: '復路', reservationId: 'res-jr-back' }
      ],
      altDates: ['2027-01-23'], memo: '（例）茅野駅からバスで白駒池入口へ。ルートや集合場所はここに書けます。',
      packing: '（例）チェーンスパイク、防寒着、ヘッドランプ',
      customTasks: [],
      reservations: [
        { id: 'res-hut-1', kind: 'hut', refId: 'stay-1', label: '高見石小屋', date: '2027-01-16', hutId: 'hut-takamiishi',
          status: 'booked_paid', price: null, paidAmount: null, paymentDeadline: null, cancelPolicy: null,
          note: '例：予約も支払いも済んだ状態（金額は未入力）', orphaned: false, orphanReason: '' },
        { id: 'res-jr-out', kind: 'jr', refId: 'tr-out', label: 'JR往路', date: '2027-01-16', hutId: null,
          status: 'booked_unpaid', price: null, paidAmount: null, paymentDeadline: '2026-12-20T23:59', cancelPolicy: null,
          note: '例：予約できた（未払い）。支払期限は例として入れた日付です。実際の期限に直してください。', orphaned: false, orphanReason: '' },
        { id: 'res-jr-back', kind: 'jr', refId: 'tr-back', label: 'JR復路', date: '2027-01-17', hutId: null,
          status: 'applied', price: null, paidAmount: null, paymentDeadline: null, cancelPolicy: null,
          note: '例：事前申込済み（結果待ち）', orphaned: false, orphanReason: '' }
      ]
    };
    return { version: 1, huts: huts, trips: [trip] };
  }
  root.YamaSeed = { seedState: seedState };
  if (typeof module !== 'undefined' && module.exports) module.exports = root.YamaSeed;
})(typeof window !== 'undefined' ? window : globalThis);
