/**
 * 보고바이오 — 스마트스토어(네이버 커머스API)·자사몰(카페24 API) 자동 수집
 * Code.gs와 같은 프로젝트에 "Apis.gs" 파일로 추가해서 사용합니다.
 *
 * 최초 1회:
 *  1) setApiKeys('네이버앱ID','네이버시크릿','카페24ClientID','카페24Secret','bogobiomall') 실행 (실행 후 그 줄 삭제)
 *  2) 배포 → 배포 관리 → ✏️ → 버전: 새 버전 → 배포 (웹앱 주소는 그대로)
 *  3) cafe24Connect 실행 → 로그에 나온 주소를 브라우저로 열어 "동의" → "카페24 연결 완료" 화면 확인
 *  4) testApis 실행 → 어제 실적이 로그에 나오면 성공
 * 이후: 매일 07:30 collectYesterday 자동 실행 (installApiTrigger 1회 실행)
 */

const NAVER_BASE = 'https://api.commerce.naver.com/external';
const CAFE24_API_VERSION = ''; // 비워두면 앱 기본 버전 사용
const CAFE24_SHOPS = [1, 2]; // 멀티쇼핑몰 원화 상점 (1: 기본 보고바이오, 2: 보고바이오 공식몰) → 채널 '자사몰'
const CAFE24_FX_SHOPS = [4]; // 4: 영문몰(USD) → 채널 '영문몰'(자사몰 그룹), 원화 환산해 기록 (11/5 추가)
const CAFE24_SCOPES = ['mall.read_order']; // 카페24 앱에 등록한 권한과 같아야 함

/* ============ 키 저장 ============ */
function setApiKeys(naverId, naverSecret, cafe24ClientId, cafe24Secret, cafe24MallId) {
  const p = PropertiesService.getScriptProperties();
  if (naverId) p.setProperty('NAVER_ID', naverId);
  if (naverSecret) p.setProperty('NAVER_SECRET', naverSecret);
  if (cafe24ClientId) p.setProperty('CAFE24_ID', cafe24ClientId);
  if (cafe24Secret) p.setProperty('CAFE24_SECRET', cafe24Secret);
  if (cafe24MallId) p.setProperty('CAFE24_MALL', cafe24MallId);
  console.log('저장됨: ' + ['NAVER_ID', 'NAVER_SECRET', 'CAFE24_ID', 'CAFE24_SECRET', 'CAFE24_MALL'].filter(k => p.getProperty(k)).join(', '));
}
function prop_(k) { return PropertiesService.getScriptProperties().getProperty(k); }

/* ============ 매일 자동 수집 ============ */
function installApiTrigger() {
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'collectYesterday').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('collectYesterday').timeBased().everyDays(1).atHour(7).nearMinute(30).create();
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'monthly15_').forEach(t => ScriptApp.deleteTrigger(t));
  ScriptApp.newTrigger('monthly15_').timeBased().onMonthDay(15).atHour(5).create();
  console.log('매일 07:30 자동 수집 + 매월 15일 05시 전전월~어제 재수집 예약 완료');
}
function collectYesterday() { try { syncManual_(); } catch (e) { console.log("수기 합산 생략: " + e.message); } return collectDate(ymd_(addDays_(new Date(), -1))); }

/** 특정 날짜 수집. 예: collectDate('2026-10-26') */
function collectDate(date) {
  const rows = [], errors = [];
  if (prop_('NAVER_ID')) { try { rows.push(naverDaily_(date)); } catch (e) { errors.push('스마트스토어: ' + e.message); } }
  if (rows.length) mergeLedger_(rows.map(r => buildRow_(r, 'API')));
  if (prop_('CAFE24_REFRESH')) { try { cafe24KeepAlive_(); cafe24Month_(date, date); rows.push({ ch: '자사몰', ok: true }); } catch (e) { errors.push('자사몰: ' + e.message); } }
  console.log(date + ' 수집: ' + JSON.stringify(rows));
  if (errors.length) { console.log('오류: ' + errors.join(' / ')); opsTg_('⚠️ <b>자동 수집 오류</b> (' + date + ')\n' + errors.join('\n')); }
  return { rows, errors };
}

/** API 값은 비어 있지 않은 칸만 덮어씀 (담당자가 폼으로 넣은 방문자 등은 유지) */
function mergeLedger_(rows) { return withLedgerLock_(() => mergeLedgerBody_(rows)); }
function mergeLedgerBody_(rows) {
  if (typeof LEDGER_CACHE_ !== 'undefined') { LEDGER_CACHE_ = null; MONTH_MAP_ = null; }
  const sh = getSS_().getSheetByName('원장'); const last = sh.getLastRow();
  const vals = last > 1 ? sh.getRange(2, 1, last - 1, LEDGER_HEAD.length).getValues() : [];
  const keys = vals.map(r => normDate_(r[0]) + '|' + r[1]);
  const add = [], idx = {}; keys.forEach((k, i) => idx[k] = i); let changed = 0;
  rows.forEach(r => {
    const i = idx[r[0] + '|' + r[1]];
    if (i == null) { add.push(r); return; }
    const merged = vals[i].map((old, j) => (r[j] === '' || r[j] == null) ? old : r[j]);
    const n0 = String(vals[i][14] || ''), n1 = String(r[14] || ''); // 같은 비고가 매일 덧붙지 않게
    merged[0] = r[0]; merged[14] = (!n1 || n0.split(' / ').includes(n1)) ? n0 : [n0, n1].filter(Boolean).join(' / ').slice(0, 200);
    vals[i] = merged; changed++;
  });
  if (changed) sh.getRange(2, 1, vals.length, LEDGER_HEAD.length).setValues(vals); // 한 번에 쓰기(행마다 쓰면 느려서 시간 초과 위험)
  if (add.length) sh.getRange(sh.getLastRow() + 1, 1, add.length, LEDGER_HEAD.length).setValues(add);
}

/** 설치 확인용: 어제 데이터를 원장에 쓰지 않고 로그로만 보여줌 */
function testApis() {
  const d = ymd_(addDays_(new Date(), -1));
  if (prop_('NAVER_ID')) { try { console.log('스마트스토어 ' + d + ': ' + JSON.stringify(naverDaily_(d))); } catch (e) { console.log('스마트스토어 오류: ' + e.message); } }
  else console.log('스마트스토어: 키 미설정');
  if (prop_('CAFE24_REFRESH')) { try { console.log('자사몰 ' + d + ': ' + JSON.stringify(cafe24Daily_(d))); } catch (e) { console.log('자사몰 오류: ' + e.message); } }
  else console.log('자사몰: 아직 연결 안 됨 (cafe24Connect 먼저)');
}

/* ============ 네이버 커머스API ============ */
function naverToken_() {
  const c = CacheService.getScriptCache(); const cached = c.get('NAVER_TOKEN'); if (cached) return cached;
  const id = prop_('NAVER_ID'), secret = prop_('NAVER_SECRET'); const ts = String(Date.now());
  const sign = Utilities.base64Encode(globalThis.dcodeIO.bcrypt.hashSync(id + '_' + ts, secret));
  const res = UrlFetchApp.fetch(NAVER_BASE + '/v1/oauth2/token', { method: 'post', muteHttpExceptions: true,
    payload: { client_id: id, timestamp: ts, client_secret_sign: sign, grant_type: 'client_credentials', type: 'SELF' } });
  const j = JSON.parse(res.getContentText() || '{}');
  if (!j.access_token) throw new Error('토큰 발급 실패 ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  c.put('NAVER_TOKEN', j.access_token, Math.min(10000, (j.expires_in || 3600) - 300));
  return j.access_token;
}
function naverGet_(path) {
  const res = UrlFetchApp.fetch(NAVER_BASE + path, { headers: { Authorization: 'Bearer ' + naverToken_() }, muteHttpExceptions: true });
  if (res.getResponseCode() >= 300) throw new Error(path.split('?')[0] + ' ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}
function naverPost_(path, body) {
  const res = UrlFetchApp.fetch(NAVER_BASE + path, { method: 'post', contentType: 'application/json', payload: JSON.stringify(body), headers: { Authorization: 'Bearer ' + naverToken_() }, muteHttpExceptions: true });
  if (res.getResponseCode() >= 300) throw new Error(path + ' ' + res.getResponseCode() + ' ' + res.getContentText().slice(0, 200));
  return JSON.parse(res.getContentText());
}
const kst_ = (date, hh) => `${date}T${hh}:00:00.000+09:00`;

/** 하루 동안 상태가 바뀐 상품주문 → 상세 조회 → 결제/취소/반품 집계 */
function naverDaily_(date) {
  const ids = new Set(); let from = kst_(date, '00'); const to = kst_(ymd_(addDays_(new Date(date + 'T00:00:00+09:00'), 1)), '00');
  for (let guard = 0; guard < 50; guard++) {
    const j = naverGet_(`/v1/pay-order/seller/product-orders/last-changed-statuses?lastChangedFrom=${encodeURIComponent(from)}&lastChangedTo=${encodeURIComponent(to)}`);
    const list = (j.data && j.data.lastChangeStatuses) || [];
    list.forEach(s => ids.add(s.productOrderId));
    const more = j.data && j.data.more;
    if (!more || !more.moreFrom) break;
    from = more.moreFrom;
  }
  let pay = 0, qty = 0, cancel = 0, cancelCnt = 0, refund = 0, refundCnt = 0; const orders = new Set();
  const all = [...ids];
  for (let i = 0; i < all.length; i += 300) {
    const j = naverPost_('/v1/pay-order/seller/product-orders/query', { productOrderIds: all.slice(i, i + 300) });
    (j.data || []).forEach(x => {
      const o = x.order || {}, po = x.productOrder || {};
      const amt = Number(po.totalPaymentAmount || 0);
      if (o.paymentDate && ymd_(new Date(o.paymentDate)) === date) { pay += amt; qty += Number(po.quantity || 0); orders.add(o.orderId); }
      if (x.cancel && x.cancel.cancelCompletedDate && ymd_(new Date(x.cancel.cancelCompletedDate)) === date) { cancel += amt; cancelCnt++; }
      if (x.return && x.return.returnCompletedDate && ymd_(new Date(x.return.returnCompletedDate)) === date) { refund += amt; refundCnt++; }
    });
  }
  let inq = '', unans = '';
  const tries = [ // 상품 문의 → 고객 문의 순서로 시도 (실패해도 매출 수집은 계속)
    `/v1/contents/qnas?fromDate=${encodeURIComponent(kst_(date, '00'))}&toDate=${encodeURIComponent(date + 'T23:59:59.999+09:00')}&page=1&size=100`,
    `/v1/pay-user/inquiries?startSearchDate=${date}&endSearchDate=${date}&page=1&size=200`];
  for (const path of tries) {
    try {
      const q = naverGet_(path); const items = q.contents || q.content || q.data || [];
      inq = (inq || 0) + items.length; unans = (unans || 0) + items.filter(it => !(it.answered || it.answer)).length;
    } catch (e) { console.log('스마트스토어 문의 조회 실패(무시): ' + e.message); }
  }
  return { date, ch: '스마트스토어', pay, orders: orders.size, qty, cancel, cancelCnt, refund, refundCnt, inq, unans, note: '네이버API' };
}

/* ============ 카페24 ============ */
function cafe24Base_() { return `https://${prop_('CAFE24_MALL') || 'bogobiomall'}.cafe24api.com/api/v2`; }
function webAppUrl_() { return prop_('WEBAPP_URL') || 'https://script.google.com/macros/s/AKfycbzGB6M89TvVtns8gHwIi9_tfFeANDRI2DFVAQyh9MjXvDaGTd1ujzIXlqgvY75YYuZN_w/exec'; } // 카페24에 등록한 Redirect URI와 반드시 같아야 함

/** 1회 실행: 로그에 나온 주소를 브라우저에서 열어 동의 */
function cafe24Connect() {
  const state = 'cafe24_' + Utilities.getUuid().slice(0, 8);
  PropertiesService.getScriptProperties().setProperty('CAFE24_STATE', state);
  const url = `${cafe24Base_()}/oauth/authorize?response_type=code&client_id=${encodeURIComponent(prop_('CAFE24_ID'))}&state=${state}&redirect_uri=${encodeURIComponent(webAppUrl_())}&scope=${encodeURIComponent(CAFE24_SCOPES.join(','))}`;
  console.log('아래 주소를 브라우저에서 여세요(10분 안에):\n' + url);
  return url;
}
/** doGet에서 호출: 카페24가 돌려준 code를 토큰으로 교환 */
function cafe24Callback_(p) {
  if (p.error || !p.code) {
    console.log('카페24 연결 오류: ' + JSON.stringify(p));
    return '카페24 연결 실패<br><b>' + (p.error || '코드 없음') + '</b><br>' + (p.error_description || JSON.stringify(p)) +
      '<br><br>이 화면을 캡처해서 Claude에게 보내주세요.';
  }
  if (p.state && p.state !== prop_('CAFE24_STATE')) return 'state 불일치 — cafe24Connect를 다시 실행하세요.';
  const j = cafe24TokenReq_({ grant_type: 'authorization_code', code: p.code, redirect_uri: webAppUrl_() });
  return j.access_token ? '카페24 연결 완료. 이 창을 닫아도 됩니다.' : '카페24 연결 실패: ' + JSON.stringify(j).slice(0, 300);
}
function cafe24TokenReq_(payload) {
  const auth = Utilities.base64Encode(prop_('CAFE24_ID') + ':' + prop_('CAFE24_SECRET'));
  const res = UrlFetchApp.fetch(cafe24Base_() + '/oauth/token', { method: 'post', headers: { Authorization: 'Basic ' + auth }, payload, muteHttpExceptions: true });
  const j = JSON.parse(res.getContentText() || '{}');
  if (j.access_token) {
    const p = PropertiesService.getScriptProperties();
    p.setProperty('CAFE24_REFRESH', j.refresh_token); p.setProperty('CAFE24_REFRESH_EXP', j.refresh_token_expires_at || '');
    CacheService.getScriptCache().put('CAFE24_TOKEN', j.access_token, 6600);
  }
  return j;
}
function cafe24Token_() {
  const c = CacheService.getScriptCache().get('CAFE24_TOKEN'); if (c) return c;
  const j = cafe24TokenReq_({ grant_type: 'refresh_token', refresh_token: prop_('CAFE24_REFRESH') });
  if (!j.access_token) throw new Error('토큰 갱신 실패(재연결 필요: cafe24Connect) ' + JSON.stringify(j).slice(0, 200));
  return j.access_token;
}
/** 갱신 토큰(2주)이 만료되지 않도록 매일 한 번 갱신 */
function cafe24KeepAlive_() { if (prop_('CAFE24_REFRESH')) { CacheService.getScriptCache().remove('CAFE24_TOKEN'); cafe24Token_(); } }
function cafe24Get_(path) {
  let last;
  for (let i = 0; i < 4; i++) {
    try {
      const res = UrlFetchApp.fetch(cafe24Base_() + path, { headers: { Authorization: 'Bearer ' + cafe24Token_() }, muteHttpExceptions: true });
      const code = res.getResponseCode();
      if (code === 429 || code >= 500) { last = new Error(path.split('?')[0] + ' ' + code); Utilities.sleep(1500 * (i + 1)); continue; }
      if (code >= 300) throw new Error(path.split('?')[0] + ' ' + code + ' ' + res.getContentText().slice(0, 200));
      return JSON.parse(res.getContentText());
    } catch (e) {
      if (/ 4\d\d /.test(e.message)) throw e; // 권한·요청 오류는 재시도 안 함
      last = e; Utilities.sleep(1500 * (i + 1));
    }
  }
  throw last;
}

/** 카페24 주문의 '최초 결제금액'(결제 기준). 취소돼도 결제 당시 금액 유지, 원화(KRW) 주문만 */
function cafe24Amt_(o) {
  if (o.currency && o.currency !== 'KRW') return 0;
  const a = o.initial_order_amount || o.actual_order_amount || {};
  const n = k => Number(a[k] || 0) || 0;
  const v = n('order_price_amount') + n('shipping_fee') - n('coupon_discount_price') - n('coupon_shipping_fee_amount') - n('membership_discount_amount')
    - n('shipping_fee_discount_amount') - n('set_product_discount_amount') - n('app_discount_amount') - n('market_other_discount_amount')
    - n('points_spent_amount') - n('credits_spent_amount');
  return v > 0 ? v : Number(o.payment_amount || 0) || 0;
}
/** 영문몰(달러) 주문 금액 → 원화. 환율: 주문에 적힌 환율(exchange_rate, 100 이상일 때) → 없으면 시트 '설정' 탭 USD_KRW */
function cafe24FxAmt_(o) { return cafe24Amt_(Object.assign({}, o, { currency: 'KRW' })) * cafe24Rate_(o); }
function cafe24Rate_(o) {
  if (!o || !o.currency || o.currency === 'KRW') return 1;
  const r = Number(o.exchange_rate); if (r > 100) return r;
  const s = Number(getSetting_('USD_KRW')); if (s > 100) return s;
  throw new Error('영문몰 환율 없음: 시트 설정 탭 USD_KRW 값을 넣어 주세요');
}
function cafe24Orders_(date, dateType) {
  const out = [];
  CAFE24_SHOPS.forEach(shop => {
    for (let offset = 0; offset < 5000; offset += 500) {
      const j = cafe24Get_(`/admin/orders?shop_no=${shop}&start_date=${date}&end_date=${date}&date_type=${dateType}&limit=500&offset=${offset}&embed=items`);
      const list = j.orders || []; out.push(...list); if (list.length < 500) break;
    }
  });
  return out;
}
function cafe24Daily_(date) {
  cafe24KeepAlive_();
  const paid = cafe24Orders_(date, 'pay_date');
  const num = v => Number(String(v || 0).replace(/[^0-9.\-]/g, '')) || 0;
  let pay = 0, qty = 0;
  const krw = paid.filter(o => !o.currency || o.currency === 'KRW');
  krw.forEach(o => { pay += cafe24Amt_(o); (o.items || []).forEach(it => qty += num(it.quantity)); });
  let cancel = '', cancelCnt = '', refund = '', refundCnt = '';
  try { const c = cafe24Orders_(date, 'cancel_date').filter(o => (!o.currency || o.currency === 'KRW') && o.paid === 'T'); /* 결제된 주문의 취소만 */ cancelCnt = c.length; cancel = c.reduce((a, o) => a + cafe24Amt_(o), 0); } catch (e) { console.log('자사몰 취소 조회 실패(무시): ' + e.message); }
  if (false) try { const r = [].concat(...CAFE24_SHOPS.map(s => cafe24Get_(`/admin/refunds?shop_no=${s}&start_date=${date}&end_date=${date}&date_type=refund_date&limit=500`).refunds || []));
    refundCnt = r.length; refund = r.reduce((a, x) => a + num(x.actual_refund_amount || x.refund_amount), 0); } catch (e) { console.log('자사몰 환불 조회 실패(무시): ' + e.message); }
  return { date, ch: '자사몰', pay: Math.round(pay), orders: krw.length, qty, cancel, cancelCnt, refund, refundCnt, note: '카페24API' };
}


/* ============ 카페24 소급 수집 (여러 번 나눠 자동으로 이어서 실행) ============ */
/** 실행: cafe24Backfill — 2025-01-01부터 어제까지 월 단위로 수집. 6분 제한에 걸리면 1분 뒤 자동으로 이어서 실행 */
function cafe24Backfill() {
  const p = PropertiesService.getScriptProperties(); const t0 = Date.now();
  let next = p.getProperty('CAFE24_BF_NEXT') || '2025-01-01';
  const yday = p.getProperty('CAFE24_BF_END') || ymd_(addDays_(new Date(), -1));
  ScriptApp.getProjectTriggers().filter(t => t.getHandlerFunction() === 'cafe24Backfill').forEach(t => ScriptApp.deleteTrigger(t));
  while (next <= yday) {
    if (Date.now() - t0 > 4.5 * 60 * 1000) { // 시간 초과 전에 다음 실행 예약
      p.setProperty('CAFE24_BF_NEXT', next);
      ScriptApp.newTrigger('cafe24Backfill').timeBased().after(60 * 1000).create();
      console.log('일부 완료. 1분 뒤 ' + next + '부터 자동으로 이어서 실행합니다.');
      return;
    }
    const y = +next.slice(0, 4), m = +next.slice(5, 7);
    const end = ymd_(new Date(y, m, 0)) < yday ? ymd_(new Date(y, m, 0)) : yday;
    const n = cafe24Month_(next, end);
    console.log(`${next} ~ ${end}: ${n}일 기록`);
    next = ymd_(addDays_(new Date(end + 'T12:00:00+09:00'), 1));
    p.setProperty('CAFE24_BF_NEXT', next); // 월마다 진행 위치 저장
  }
  p.deleteProperty('CAFE24_BF_NEXT'); p.deleteProperty('CAFE24_BF_END');
  console.log('카페24 소급 수집 완료 (2025-01-01 ~ ' + yday + ')');
  try { opsTg_('✅ 자사몰(카페24) 소급 수집 완료: 2025-01-01 ~ ' + yday); } catch (e) {}
}
/** 처음부터 다시 하고 싶을 때 */
function cafe24BackfillReset() { PropertiesService.getScriptProperties().deleteProperty('CAFE24_BF_NEXT'); PropertiesService.getScriptProperties().deleteProperty('CAFE24_BF_END'); console.log('초기화됨'); }

function cafe24Month_(start, end) {
  const n = cafe24MonthCore_(start, end, CAFE24_SHOPS, '자사몰', false);
  try { cafe24MonthCore_(start, end, CAFE24_FX_SHOPS, '영문몰', true); } catch (e) { console.log('영문몰 수집 오류: ' + e.message); try { opsTg_('⚠️ <b>영문몰 수집 오류</b> (' + start + '~' + end + ')\n' + e.message); } catch (x) {} }
  return n;
}
/** 카페24 상점(shops) 묶음을 채널 ch로 기록. fx=true면 달러 주문을 원화로 환산 */
function cafe24MonthCore_(start, end, shops, ch, fx) {
  cafe24Token_();
  const num = v => Number(String(v == null ? 0 : v).replace(/[^0-9.\-]/g, '')) || 0;
  const days = {}; for (let d = start; d <= end; d = ymd_(addDays_(new Date(d + 'T12:00:00+09:00'), 1)))
    days[d] = { date: d, ch, pay: 0, orders: 0, qty: 0, cancel: 0, cancelCnt: 0, refund: '', refundCnt: '', note: fx ? '카페24API(영문몰·원화환산)' : '카페24API' };
  const day = s => s ? ymd_(new Date(String(s).replace(' ', 'T'))) : null;
  const krw = fx ? (o => true) : (o => !o.currency || o.currency === 'KRW'); const AMT = fx ? cafe24FxAmt_ : cafe24Amt_;
  const list = (dateType, extra) => { const out = [];
    shops.forEach(shop => {
      for (let off = 0; off <= 15000; off += 1000) {
        const j = cafe24Get_(`/admin/orders?shop_no=${shop}&start_date=${start}&end_date=${end}&date_type=${dateType}&limit=1000&offset=${off}${extra || ''}`);
        const l = j.orders || []; out.push(...l); if (l.length < 1000) break; }
    });
    return out; };
  // 제품별: 주문 결제금액(cafe24Amt_)을 상품별 금액 비율로 나눠 담음 → 제품 합계 = 채널 합계
  const P = {};
  const prod = (d, it) => { const code = (fx ? 'CE' : 'C') + (it.product_no || it.product_code || it.product_name); const k = d + '|' + code;
    return P[k] || (P[k] = { date: d, code, name: it.product_name_default || it.product_name || code, qty: 0, amt: 0, cancelQty: 0, cancelAmt: 0, retQty: 0, retAmt: 0, exQty: 0 }); };
  const shares = o => { const items = o.items || []; const amt = AMT(o);
    const g = items.map(it => { const q = num(it.quantity); const pa = num(it.payment_amount);
      return pa > 0 ? pa : Math.max(0, (num(it.product_price) + num(it.option_price)) * q - num(it.additional_discount_price) - num(it.coupon_discount_price) - num(it.app_item_discount_amount)); });
    const tg = g.reduce((a, b) => a + b, 0), tq = items.reduce((a, it) => a + num(it.quantity), 0) || 1;
    return items.map((it, i) => ({ it, q: num(it.quantity), a: tg > 0 ? amt * g[i] / tg : amt * num(it.quantity) / tq })); };
  const st = it => String(it.order_status || '').charAt(0); // N 정상, C 취소, R 반품, E 교환
  const claimQty = (it, q) => num(it.claim_quantity) || q;

  list('pay_date', '&embed=items').forEach(o => { const d = day(o.payment_date || o.order_date); if (!days[d] || !krw(o)) return;
    days[d].pay += AMT(o); days[d].orders++;
    shares(o).forEach(({ it, q, a }) => { days[d].qty += q; const p = prod(d, it); p.qty += q; p.amt += a; }); });
  // 취소·반품: 카페24는 둘 다 cancel_date 조회에 나옴 → 상품 상태로 구분 (C 취소, R 반품). 결제된 주문만
  try { const seenC = {}, seenR = {};
    list('cancel_date', '&embed=items').forEach(o => { if (!krw(o) || o.paid !== 'T') return; const od = day(o.cancel_date);
      shares(o).forEach(({ it, q, a }) => { const s = st(it); if (s !== 'C' && s !== 'R') return; const cq = claimQty(it, q), ca = q ? a * cq / q : a;
        if (s === 'C') { const d = day(it.cancel_date) || od; if (!days[d]) return; const p = prod(d, it); p.cancelQty += cq; p.cancelAmt += ca;
          days[d].cancel += ca; if (!seenC[d + o.order_id]) { seenC[d + o.order_id] = 1; days[d].cancelCnt++; } }
        else { let d = day(it.return_confirmed_date || it.refund_date); if (!days[d]) d = day(it.cancel_date) || od; if (!days[d]) return; const p = prod(d, it); p.retQty += cq; p.retAmt += ca;
          days[d].refund = (days[d].refund || 0) + ca; if (!seenR[d + o.order_id]) { seenR[d + o.order_id] = 1; days[d].refundCnt = (days[d].refundCnt || 0) + 1; } } }); });
    Object.values(days).forEach(r => { if (r.refund === '') { r.refund = 0; r.refundCnt = 0; } }); }
  catch (e) { console.log('취소·반품 조회 생략: ' + e.message); }
  try { list('exchange_complete_date', '&embed=items').forEach(o => { if (!krw(o)) return;
      (o.items || []).forEach(it => { if (st(it) !== 'E') return; const d = day(it.exchange_date || o.exchange_date); if (!days[d]) return; prod(d, it).exQty += claimQty(it, num(it.quantity)); }); }); }
  catch (e) { console.log('교환 조회 생략: ' + e.message); }
  const rows = Object.values(days).map(r => { r.pay = Math.round(r.pay); r.cancel = Math.round(r.cancel); if (r.refund !== '') r.refund = Math.round(r.refund); return buildRow_(r, 'API'); });
  mergeLedger_(rows);
  replaceProducts_(ch, start, end, Object.values(P), fx ? '카페24API(영문몰)' : '카페24API');
  return rows.length;
}

/* ============ 매월 15일: 전전월 1일 ~ 어제 다시 수집 (늦게 바뀐 취소·반품·교환 반영) ============ */
function monthly15_() {
  const n = new Date(); const s = ymd_(new Date(n.getFullYear(), n.getMonth() - 2, 1));
  const p = PropertiesService.getScriptProperties(); p.setProperty('CAFE24_BF_NEXT', s); p.setProperty('CAFE24_BF_END', ymd_(addDays_(n, -1)));
  console.log('15일 재수집 시작: ' + s + ' ~ 어제'); cafe24Backfill();
}

/** 실제 응답 필드 확인용(문제 생길 때만): 해당 날짜 주문 1건의 상품 항목 키를 로그로 */
function _probe(date) { date = date || ymd_(addDays_(new Date(), -1));
  ['pay_date', 'cancel_date', 'exchange_complete_date'].forEach(dt => { try { const j = cafe24Get_(`/admin/orders?shop_no=2&start_date=${date.slice(0, 8)}01&end_date=${date}&date_type=${dt}&limit=1&embed=items`); const o = (j.orders || [])[0];
    console.log(dt + ': ' + (o ? JSON.stringify(Object.assign({}, o.items && o.items[0], { _order_keys: Object.keys(o).join(',') })).slice(0, 3000) : '없음')); } catch (e) { console.log(dt + ' 오류 ' + e.message); } }); }


/* ============ 쿠팡 OPEN API (키는 프로젝트 설정 > 스크립트 속성: CP_VENDOR, CP_ACCESS, CP_SECRET) ============ */
const CP_BASE = 'https://api-gateway.coupang.com';
function cpSign_(method, path, query) {
  const dt = Utilities.formatDate(new Date(), 'UTC', "yyMMdd'T'HHmmss'Z'");
  const sig = Utilities.computeHmacSha256Signature(dt + method + path + (query || ''), prop_('CP_SECRET')).map(b => ('0' + (b & 255).toString(16)).slice(-2)).join('');
  return `CEA algorithm=HmacSHA256, access-key=${prop_('CP_ACCESS')}, signed-date=${dt}, signature=${sig}`;
}
function cpGet_(path, params) {
  const q = Object.keys(params || {}).filter(k => params[k] !== '' && params[k] != null).map(k => k + '=' + encodeURIComponent(params[k])).join('&');
  let last;
  for (let i = 0; i < 5; i++) {
    const res = UrlFetchApp.fetch(CP_BASE + path + (q ? '?' + q : ''), { headers: { Authorization: cpSign_('GET', path, q), 'X-Requested-By': prop_('CP_VENDOR') }, muteHttpExceptions: true });
    const c = res.getResponseCode();
    if (c === 429 || c >= 500) { last = new Error(path.split('/').slice(-2).join('/') + ' ' + c); Utilities.sleep(1500 * (i + 1)); continue; }
    if (c >= 300) throw new Error(path.split('/').slice(-2).join('/') + ' ' + c + ' ' + res.getContentText().slice(0, 300));
    return JSON.parse(res.getContentText());
  }
  throw last;
}
const CP_V = () => '/v2/providers/openapi/apis/api/v4/vendors/' + prop_('CP_VENDOR');
const CP_STATUSES = ['ACCEPT', 'INSTRUCT', 'DEPARTURE', 'DELIVERING', 'FINAL_DELIVERY', 'NONE_TRACKING'];
/** 발주서(주문) 목록: 날짜 범위(최대 31일) × 상태별, 다음 페이지 토큰으로 끝까지 */
function cpOrderSheets_(from, to) {
  const out = {};
  CP_STATUSES.forEach(st => { let token = '';
    for (let g = 0; g < 200; g++) {
      const j = cpGet_(CP_V() + '/ordersheets', { createdAtFrom: from, createdAtTo: to, status: st, maxPerPage: 50, nextToken: token });
      (j.data || []).forEach(o => { out[o.shipmentBoxId || (o.orderId + '_' + st)] = Object.assign({ _st: st }, o); });
      token = j.nextToken || ''; if (!token) break;
    } });
  return Object.values(out);
}
/** 취소·반품 요청 목록 */
function cpReturns_(from, to, cancelType, status) {
  const out = []; let token = '';
  for (let g = 0; g < 200; g++) {
    const j = cpGet_(CP_V() + '/returnRequests', { createdAtFrom: from, createdAtTo: to, cancelType, status: status || '', maxPerPage: 50, nextToken: token });
    out.push(...(j.data || [])); token = j.nextToken || ''; if (!token) break;
  }
  return out;
}

/** 연결 확인·응답 형식 확인용: 로그 한 줄로 */
function coupangTest() {
  const L = []; const cut = (o, n) => JSON.stringify(o).slice(0, n || 1500);
  if (!prop_('CP_VENDOR') || !prop_('CP_ACCESS') || !prop_('CP_SECRET')) { console.log('쿠팡 키 미설정: 프로젝트 설정 > 스크립트 속성에 CP_VENDOR, CP_ACCESS, CP_SECRET'); return; }
  try {
    const d = '2026-10-01'; const sheets = cpOrderSheets_(d, d);
    const sum = {}; sheets.forEach(o => (o.orderItems || []).forEach(it => ['orderPrice', 'salesPrice', 'discountPrice', 'instantCouponDiscount', 'downloadableCouponDiscount', 'coupangDiscount', 'shippingCount'].forEach(k => sum[k] = (sum[k] || 0) + Number(it[k] || 0))));
    L.push('ORDERS ' + d + ' sheets=' + sheets.length + ' orders=' + new Set(sheets.map(o => o.orderId)).size + ' st=' + cut(sheets.reduce((m, o) => (m[o._st] = (m[o._st] || 0) + 1, m), {})) + ' sum=' + cut(sum));
    if (sheets[0]) L.push('SAMPLE ' + cut(Object.assign({}, sheets[0], { receiver: null, orderer: null, overseaShippingInfoDto: null }), 2500));
  } catch (e) { L.push('ORDERS ERR ' + e.message); }
  [['CANCEL', ''], ['RETURN', 'UC'], ['RETURN', 'CC']].forEach(([t, st]) => {
    try { const r = cpReturns_('2026-10-01', '2026-10-27', t, st); L.push(t + st + ' n=' + r.length + (r[0] ? ' SAMPLE ' + cut(r[0], 1800) : '')); }
    catch (e) { L.push(t + st + ' ERR ' + e.message); } });
  console.log(L.join('\n#### '));
}

/* ============ 쿠팡: 서버(고정 IP)가 보낸 원본 → 원본 저장 + 원장·제품원장 기록 ============ */
const CP_RAW_HEAD = ['시작', '끝', '수신시각', '조각', '원본(JSON)'];
function coupangIngest_(raw) {
  if (!raw.d1 || !raw.d2) throw new Error('coupang: d1, d2 필요');
  cpStoreRaw_(raw);
  return cpParse_(raw, true);
}
/** 원본은 '쿠팡원본' 탭에 보관 (계산 방식을 고치면 서버 재수집 없이 cpReparse로 다시 집계) */
function cpStoreRaw_(raw) {
  const lock = LockService.getScriptLock(); lock.waitLock(120000);
  try {
    const sh = ensureSheet_(getSS_(), '쿠팡원본', CP_RAW_HEAD); sh.getRange('A:B').setNumberFormat('@');
    const last = sh.getLastRow(); const v = last > 1 ? sh.getRange(2, 1, last - 1, 5).getValues() : [];
    const keep = v.filter(r => !(normDate_(r[0]) === raw.d1 && normDate_(r[1]) === raw.d2)).map(r => [normDate_(r[0]), normDate_(r[1]), r[2], r[3], r[4]]);
    const txt = JSON.stringify(raw); const now = Utilities.formatDate(new Date(), TZ, 'yyyy-MM-dd HH:mm'); const add = [];
    for (let i = 0, k = 1; i < txt.length; i += 45000, k++) add.push([raw.d1, raw.d2, now, k, txt.slice(i, i + 45000)]);
    const all = keep.concat(add).sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : a[3] - b[3]);
    if (all.length) sh.getRange(2, 1, all.length, 5).setValues(all);
    if (last - 1 > all.length) sh.getRange(2 + all.length, 1, last - 1 - all.length, 5).clearContent();
  } finally { lock.releaseLock(); }
}
function cpLoadRaw_(from, to) {
  const sh = getSS_().getSheetByName('쿠팡원본'); if (!sh || sh.getLastRow() < 2) return [];
  const g = {}; sh.getRange(2, 1, sh.getLastRow() - 1, 5).getValues().forEach(r => { const d1 = normDate_(r[0]), d2 = normDate_(r[1]);
    if (d2 < from || d1 > to) return; const k = d1 + '|' + d2; (g[k] = g[k] || []).push([r[3], r[4]]); });
  return Object.values(g).map(parts => JSON.parse(parts.sort((a, b) => a[0] - b[0]).map(x => x[1]).join('')));
}
/** 편집기에서 실행: 보관된 원본으로 다시 집계 (예: cpReparse('2025-01-01','2026-10-27')) */
function cpReparse(from, to) { from = from || '2025-01-01'; to = to || ymd_(addDays_(new Date(), -1));
  const raws = cpLoadRaw_(from, to); raws.forEach(r => cpParse_(r, true)); console.log('다시 집계: ' + raws.length + '개 묶음'); }

const cpDay_ = s => { if (!s) return null; const t = String(s); return /^\d{4}-\d{2}-\d{2}/.test(t) && !/Z$|[+-]\d\d:?\d\d$/.test(t) ? t.slice(0, 10) : ymd_(new Date(t)); };
const cpN_ = v => Number(String(v == null ? 0 : (typeof v === 'object' && v.units != null ? v.units : v)).replace(/[^0-9.\-]/g, '')) || 0;
/** 결제금액 = 판매가×수량(orderPrice) − 판매자 부담 할인(discountPrice). 쿠팡 부담 할인은 판매자 매출에서 빼지 않음 */
const cpItemAmt_ = it => { const q = cpN_(it.shippingCount) + cpN_(it.cancelCount); const gross = cpN_(it.orderPrice) || cpN_(it.salesPrice) * q; return Math.max(0, gross - cpN_(it.discountPrice)); };

/** 12/23 운영자 지시: 쿠팡 12/3~12/22는 담당자 수기 값으로 확정 — 자동 수집·재점검·재집계 어느 것도 이 기간 원장을 바꾸지 않는다. 12/23부터 자동 */
const CP_LOCK = ['2026-12-03', '2026-12-22'];
function cpLocked_(d) { return d >= CP_LOCK[0] && d <= CP_LOCK[1]; }
/** [d1,d2]에서 잠긴 기간을 뺀 구간들 */
function cpOpenRanges_(d1, d2) {
  const out = []; if (d1 < CP_LOCK[0]) out.push([d1, d2 < CP_LOCK[0] ? d2 : '2026-12-02']); if (d2 > CP_LOCK[1]) out.push([d1 > CP_LOCK[1] ? d1 : '2026-12-23', d2]); return out;
}
function cpParse_(raw, write) {
  const days = {}; for (let d = raw.d1; d <= raw.d2; d = ymd_(addDays_(new Date(d + 'T12:00:00+09:00'), 1)))
    days[d] = { date: d, ch: '쿠팡', pay: 0, orders: new Set(), qty: 0, cancel: 0, cancelCnt: 0, refund: 0, refundCnt: 0, note: '쿠팡API(서버)' };
  const P = {}; const prod = (d, code, name) => { const k = d + '|' + code; return P[k] || (P[k] = { date: d, code, name: name || code, qty: 0, amt: 0, cancelQty: 0, cancelAmt: 0, retQty: 0, retAmt: 0, exQty: 0 }); };
  const unit = {}, pname = {}, seen = new Set();
  (raw.sheets || []).concat(raw.details || []).forEach(o => (o.orderItems || []).forEach(it => {
    const q = cpN_(it.shippingCount) + cpN_(it.cancelCount); const amt = cpItemAmt_(it); const code = String(it.sellerProductId || it.productId || it.vendorItemId);
    const name = it.sellerProductName || it.vendorItemName || code;
    unit[o.orderId + '|' + it.vendorItemId] = { p: q ? amt / q : amt, code, name }; pname[it.vendorItemId] = { code, name };
    const key = o.orderId + '|' + it.vendorItemId + '|' + (o.shipmentBoxId || ''); if (seen.has(key)) return; seen.add(key);
    const d = cpDay_(o.paidAt || o.orderedAt); if (!days[d]) return;
    days[d].pay += amt; days[d].qty += q; days[d].orders.add(String(o.orderId)); const p = prod(d, code, name); p.qty += q; p.amt += amt; }));
  // 로켓그로스(쿠팡 창고 배송) 주문: 결제일(paidAt, ms) 기준, 금액 = 판매단가 × 수량. 판매자배송 발주서와 주문번호가 겹치면 건너뜀
  const rgOrders = new Set();
  (raw.rg || []).forEach(o => { const oid = String(o.orderId); if (seen.has('RG|' + oid)) return; seen.add('RG|' + oid);
    const d = cpDay_(typeof o.paidAt === 'number' ? new Date(o.paidAt).toISOString() : o.paidAt); if (!days[d]) return; rgOrders.add(oid);
    (o.orderItems || []).forEach(it => { const q = cpN_(it.salesQuantity); const amt = cpN_(it.unitSalesPrice) * q; const code = String(it.vendorItemId); const name = it.productName || code;
      pname[it.vendorItemId] = pname[it.vendorItemId] || { code, name }; unit[oid + '|' + it.vendorItemId] = { p: q ? amt / q : amt, code, name };
      days[d].pay += amt; days[d].qty += q; days[d].orders.add(oid); const p = prod(d, code, name); p.qty += q; p.amt += amt; }); });
  // 매출내역 REFUND 행 → 로켓그로스 반품(판매자배송 주문은 반품요청 API로 이미 잡히므로 제외). 날짜 = 매출인식일
  const sellerOrders = new Set((raw.sheets || []).concat(raw.details || []).map(o => String(o.orderId)));
  (raw.revenue || []).forEach(r => { if (String(r.saleType).toUpperCase() !== 'REFUND') return; const oid = String(r.orderId); if (!oid || oid === '0' || sellerOrders.has(oid)) return;
    const d = cpDay_(r.recognitionDate); if (!days[d]) return; let any = false;
    (r.items || []).forEach(it => { const q = Math.abs(cpN_(it.quantity)) || 1; const a = Math.abs(cpN_(it.saleAmount)) || Math.abs(cpN_(it.salePrice)) * q; const code = String(it.vendorItemId || it.productId); const name = it.vendorItemName || it.productName || code;
      const p = prod(d, code, name); p.retQty += q; p.retAmt += a; days[d].refund += a; any = true; });
    if (any) days[d].refundCnt++; });
  const claimItems = r => r.returnItems || r.returnItemDtos || r.items || [];
  const claim = (r, kind) => { const d = cpDay_(kind === 'cancel' ? (r.completeConfirmDate || r.cancelCompletedAt || r.createdAt) : (r.completeConfirmDate || r.returnCompletedAt)); if (!days[d]) return;
    let any = false;
    claimItems(r).forEach(it => { const q = cpN_(it.cancelCount) || cpN_(it.purchaseCount) || 1; const u = unit[r.orderId + '|' + it.vendorItemId] || {}; const nm = u.code ? u : (pname[it.vendorItemId] || { code: String(it.sellerProductId || it.vendorItemId), name: it.sellerProductName || it.vendorItemName });
      const a = (u.p || 0) * q; const p = prod(d, nm.code, nm.name); any = true;
      if (kind === 'cancel') { p.cancelQty += q; p.cancelAmt += a; days[d].cancel += a; } else { p.retQty += q; p.retAmt += a; days[d].refund += a; } });
    if (any) { if (kind === 'cancel') days[d].cancelCnt++; else days[d].refundCnt++; } };
  (raw.cancels || []).forEach(r => claim(r, 'cancel'));
  (raw.returns || []).forEach(r => { const st = String(r.receiptStatus || r.status || ''); const done = r.completeConfirmDate || /COMPLETED|CC/.test(st);
    if (!done) return; claim(r, String(r.receiptType || '').toUpperCase() === 'CANCEL' || /RELEASE_STOP/.test(st) ? 'cancel' : 'return'); });
  (raw.exchanges || []).forEach(x => { const d = cpDay_(x.createdAt); if (!days[d]) return;
    (x.exchangeItemDtoV1s || x.exchangeItems || [{}]).forEach(it => { const nm = pname[it.vendorItemId] || { code: String(it.sellerProductId || it.vendorItemId || x.orderId), name: it.vendorItemName || it.sellerProductName };
      prod(d, nm.code, nm.name).exQty += cpN_(it.quantity || it.targetItemQuantity) || 1; }); });
  const rows = Object.values(days).map(r => Object.assign({}, r, { orders: r.orders.size, pay: Math.round(r.pay), cancel: Math.round(r.cancel), refund: Math.round(r.refund) }));
  if (write) { const open = rows.filter(r => !cpLocked_(r.date)); if (open.length) mergeLedger_(open.map(r => buildRow_(r, 'API(서버)')));
    cpOpenRanges_(raw.d1, raw.d2).forEach(([x, y]) => replaceProducts_('쿠팡', x, y, Object.values(P).filter(q => q.date >= x && q.date <= y), 'API(서버)')); }
  const tot = rows.reduce((a, r) => { a.pay += r.pay; a.cancel += r.cancel; a.refund += r.refund; a.orders += r.orders; return a; }, { pay: 0, cancel: 0, refund: 0, orders: 0 });
  return { d1: raw.d1, d2: raw.d2, days: rows.length, products: Object.keys(P).length, rg: rgOrders.size, tot, errors: (raw.errors || []).length };
}
/** 편집기에서 실행: 보관 원본의 응답 형식·일별 결과 확인 (시트에 쓰지 않음) */
function cpInspect(from, to) { from = from || '2026-10-01'; to = to || '2026-10-15';
  const raws = cpLoadRaw_(from, to); const L = [];
  raws.forEach(r => { const res = cpParse_(r, false); L.push(JSON.stringify(res)); });
  const r0 = raws[0] || {}; const strip = o => JSON.stringify(o || null).slice(0, 2500);
  L.push('SHEET ' + strip((r0.sheets || [])[0])); L.push('CANCEL ' + strip((r0.cancels || [])[0])); L.push('RETURN ' + strip((r0.returns || [])[0])); L.push('DETAIL ' + strip((r0.details || [])[0])); L.push('RG ' + strip((r0.rg || [])[0])); L.push('REVENUE ' + strip((r0.revenue || [])[0])); L.push('ERR ' + strip(r0.errors));
  console.log(L.join('\n#### ')); }

/* ============ bcrypt (네이버 서명용, bcryptjs 2.4.3 · Apache-2.0) ============ */
/*
 bcrypt.js (c) 2013 Daniel Wirtz <dcode@dcode.io>
 Released under the Apache License, Version 2.0
 see: https://github.com/dcodeIO/bcrypt.js for details
*/
(function(u,r){"function"===typeof define&&define.amd?define([],r):"function"===typeof require&&"object"===typeof module&&module&&module.exports?module.exports=r():(u.dcodeIO=u.dcodeIO||{}).bcrypt=r()})(globalThis,function(){function u(e){if("undefined"!==typeof module&&module&&module.exports)try{return require("crypto").randomBytes(e)}catch(d){}try{var c;(self.crypto||self.msCrypto).getRandomValues(c=new Uint32Array(e));return Array.prototype.slice.call(c)}catch(b){}if(!w)throw Error("Neither WebCryptoAPI nor a crypto module is available. Use bcrypt.setRandomFallback to set an alternative");
return w(e)}function r(e,d){for(var c=0,b=0,a=0,f=e.length;a<f;++a)e.charCodeAt(a)===d.charCodeAt(a)?++c:++b;return 0>c?!1:0===b}function H(e){var d=[],c=0;I.encodeUTF16toUTF8(function(){return c>=e.length?null:e.charCodeAt(c++)},function(b){d.push(b)});return d}function x(e,d){var c=0,b=[],a,f;if(0>=d||d>e.length)throw Error("Illegal len: "+d);for(;c<d;){a=e[c++]&255;b.push(s[a>>2&63]);a=(a&3)<<4;if(c>=d){b.push(s[a&63]);break}f=e[c++]&255;a|=f>>4&15;b.push(s[a&63]);a=(f&15)<<2;if(c>=d){b.push(s[a&
63]);break}f=e[c++]&255;a|=f>>6&3;b.push(s[a&63]);b.push(s[f&63])}return b.join("")}function B(e,d){var c=0,b=e.length,a=0,f=[],g,m,h;if(0>=d)throw Error("Illegal len: "+d);for(;c<b-1&&a<d;){h=e.charCodeAt(c++);g=h<q.length?q[h]:-1;h=e.charCodeAt(c++);m=h<q.length?q[h]:-1;if(-1==g||-1==m)break;h=g<<2>>>0;h|=(m&48)>>4;f.push(z(h));if(++a>=d||c>=b)break;h=e.charCodeAt(c++);g=h<q.length?q[h]:-1;if(-1==g)break;h=(m&15)<<4>>>0;h|=(g&60)>>2;f.push(z(h));if(++a>=d||c>=b)break;h=e.charCodeAt(c++);m=h<q.length?
q[h]:-1;h=(g&3)<<6>>>0;h|=m;f.push(z(h));++a}b=[];for(c=0;c<a;c++)b.push(f[c].charCodeAt(0));return b}function v(e,d,c,b){var a,f=e[d],g=e[d+1],f=f^c[0];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^c[1];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[2];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^c[3];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[4];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|
f>>8&255];a+=b[768|f&255];g=g^a^c[5];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[6];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^c[7];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[8];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^c[9];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[10];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^
c[11];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[12];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^c[13];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[14];a=b[f>>>24];a+=b[256|f>>16&255];a^=b[512|f>>8&255];a+=b[768|f&255];g=g^a^c[15];a=b[g>>>24];a+=b[256|g>>16&255];a^=b[512|g>>8&255];a+=b[768|g&255];f=f^a^c[16];e[d]=g^c[17];e[d+1]=f;return e}function t(e,d){for(var c=0,b=0;4>c;++c)b=b<<8|e[d]&255,d=(d+1)%e.length;
return{key:b,offp:d}}function C(e,d,c){for(var b=0,a=[0,0],f=d.length,g=c.length,m,h=0;h<f;h++)m=t(e,b),b=m.offp,d[h]^=m.key;for(h=0;h<f;h+=2)a=v(a,0,d,c),d[h]=a[0],d[h+1]=a[1];for(h=0;h<g;h+=2)a=v(a,0,d,c),c[h]=a[0],c[h+1]=a[1]}function J(e,d,c,b){for(var a=0,f=[0,0],g=c.length,m=b.length,h,l=0;l<g;l++)h=t(d,a),a=h.offp,c[l]^=h.key;for(l=a=0;l<g;l+=2)h=t(e,a),a=h.offp,f[0]^=h.key,h=t(e,a),a=h.offp,f[1]^=h.key,f=v(f,0,c,b),c[l]=f[0],c[l+1]=f[1];for(l=0;l<m;l+=2)h=t(e,a),a=h.offp,f[0]^=h.key,h=t(e,
a),a=h.offp,f[1]^=h.key,f=v(f,0,c,b),b[l]=f[0],b[l+1]=f[1]}function D(e,d,c,b,a){function f(){a&&a(n/c);if(n<c)for(var h=Date.now();n<c&&!(n+=1,C(e,l,k),C(d,l,k),100<Date.now()-h););else{for(n=0;64>n;n++)for(y=0;y<m>>1;y++)v(g,y<<1,l,k);h=[];for(n=0;n<m;n++)h.push((g[n]>>24&255)>>>0),h.push((g[n]>>16&255)>>>0),h.push((g[n]>>8&255)>>>0),h.push((g[n]&255)>>>0);if(b){b(null,h);return}return h}b&&p(f)}var g=E.slice(),m=g.length,h;if(4>c||31<c){h=Error("Illegal number of rounds (4-31): "+c);if(b){p(b.bind(this,
h));return}throw h;}if(16!==d.length){h=Error("Illegal salt length: "+d.length+" != 16");if(b){p(b.bind(this,h));return}throw h;}c=1<<c>>>0;var l,k,n=0,y;Int32Array?(l=new Int32Array(F),k=new Int32Array(G)):(l=F.slice(),k=G.slice());J(d,e,l,k);if("undefined"!==typeof b)f();else for(;;)if("undefined"!==typeof(h=f()))return h||[]}function A(e,d,c,b){function a(a){var b=[];b.push("$2");"a"<=f&&b.push(f);b.push("$");10>l&&b.push("0");b.push(l.toString());b.push("$");b.push(x(k,k.length));b.push(x(a,4*
E.length-1));return b.join("")}if("string"!==typeof e||"string"!==typeof d){b=Error("Invalid string / salt: Not a string");if(c){p(c.bind(this,b));return}throw b;}var f,g;if("$"!==d.charAt(0)||"2"!==d.charAt(1)){b=Error("Invalid salt version: "+d.substring(0,2));if(c){p(c.bind(this,b));return}throw b;}if("$"===d.charAt(2))f=String.fromCharCode(0),g=3;else{f=d.charAt(2);if("a"!==f&&"b"!==f&&"y"!==f||"$"!==d.charAt(3)){b=Error("Invalid salt revision: "+d.substring(2,4));if(c){p(c.bind(this,b));return}throw b;
}g=4}if("$"<d.charAt(g+2)){b=Error("Missing salt rounds");if(c){p(c.bind(this,b));return}throw b;}var m=10*parseInt(d.substring(g,g+1),10),h=parseInt(d.substring(g+1,g+2),10),l=m+h;d=d.substring(g+3,g+25);e=H(e+("a"<=f?"\x00":""));var k=B(d,16);if("undefined"==typeof c)return a(D(e,k,l));D(e,k,l,function(b,d){b?c(b,null):c(null,a(d))},b)}var k={},w=null;try{u(1)}catch(K){}w=null;k.setRandomFallback=function(e){w=e};k.genSaltSync=function(e,d){e=e||10;if("number"!==typeof e)throw Error("Illegal arguments: "+
typeof e+", "+typeof d);4>e?e=4:31<e&&(e=31);var c=[];c.push("$2a$");10>e&&c.push("0");c.push(e.toString());c.push("$");c.push(x(u(16),16));return c.join("")};k.genSalt=function(e,d,c){function b(a){p(function(){try{a(null,k.genSaltSync(e))}catch(b){a(b)}})}"function"===typeof d&&(c=d,d=void 0);"function"===typeof e&&(c=e,e=void 0);if("undefined"===typeof e)e=10;else if("number"!==typeof e)throw Error("illegal arguments: "+typeof e);if(c){if("function"!==typeof c)throw Error("Illegal callback: "+
typeof c);b(c)}else return new Promise(function(a,c){b(function(b,d){b?c(b):a(d)})})};k.hashSync=function(e,d){"undefined"===typeof d&&(d=10);"number"===typeof d&&(d=k.genSaltSync(d));if("string"!==typeof e||"string"!==typeof d)throw Error("Illegal arguments: "+typeof e+", "+typeof d);return A(e,d)};k.hash=function(e,d,c,b){function a(a){"string"===typeof e&&"number"===typeof d?k.genSalt(d,function(c,d){A(e,d,a,b)}):"string"===typeof e&&"string"===typeof d?A(e,d,a,b):p(a.bind(this,Error("Illegal arguments: "+
typeof e+", "+typeof d)))}if(c){if("function"!==typeof c)throw Error("Illegal callback: "+typeof c);a(c)}else return new Promise(function(b,c){a(function(a,d){a?c(a):b(d)})})};k.compareSync=function(e,d){if("string"!==typeof e||"string"!==typeof d)throw Error("Illegal arguments: "+typeof e+", "+typeof d);return 60!==d.length?!1:r(k.hashSync(e,d.substr(0,d.length-31)),d)};k.compare=function(e,d,c,b){function a(a){"string"!==typeof e||"string"!==typeof d?p(a.bind(this,Error("Illegal arguments: "+typeof e+
", "+typeof d))):60!==d.length?p(a.bind(this,null,!1)):k.hash(e,d.substr(0,29),function(b,c){b?a(b):a(null,r(c,d))},b)}if(c){if("function"!==typeof c)throw Error("Illegal callback: "+typeof c);a(c)}else return new Promise(function(b,c){a(function(a,d){a?c(a):b(d)})})};k.getRounds=function(e){if("string"!==typeof e)throw Error("Illegal arguments: "+typeof e);return parseInt(e.split("$")[2],10)};k.getSalt=function(e){if("string"!==typeof e)throw Error("Illegal arguments: "+typeof e);if(60!==e.length)throw Error("Illegal hash length: "+
e.length+" != 60");return e.substring(0,29)};var p="undefined"!==typeof process&&process&&"function"===typeof process.nextTick?"function"===typeof setImmediate?setImmediate:process.nextTick:("undefined"!==typeof setTimeout?setTimeout:function(f){f()}),s="./ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789".split(""),q=[-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,-1,0,1,54,55,56,57,58,59,60,61,62,63,-1,-1,-1,-1,-1,-1,-1,2,3,4,5,6,7,8,9,10,11,12,
13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,-1,-1,-1,-1,-1,-1,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,-1,-1,-1,-1,-1],z=String.fromCharCode,I=function(){var e={MAX_CODEPOINT:1114111,encodeUTF8:function(d,c){var b=null;"number"===typeof d&&(b=d,d=function(){return null});for(;null!==b||null!==(b=d());)128>b?c(b&127):(2048>b?c(b>>6&31|192):(65536>b?c(b>>12&15|224):(c(b>>18&7|240),c(b>>12&63|128)),c(b>>6&63|128)),c(b&63|128)),b=null},decodeUTF8:function(d,c){for(var b,
a,f,e,k=function(a){a=a.slice(0,a.indexOf(null));var b=Error(a.toString());b.name="TruncatedError";b.bytes=a;throw b;};null!==(b=d());)if(0===(b&128))c(b);else if(192===(b&224))null===(a=d())&&k([b,a]),c((b&31)<<6|a&63);else if(224===(b&240))null!==(a=d())&&null!==(f=d())||k([b,a,f]),c((b&15)<<12|(a&63)<<6|f&63);else if(240===(b&248))null!==(a=d())&&null!==(f=d())&&null!==(e=d())||k([b,a,f,e]),c((b&7)<<18|(a&63)<<12|(f&63)<<6|e&63);else throw RangeError("Illegal starting byte: "+b);},UTF16toUTF8:function(d,
c){for(var b,a=null;null!==(b=null!==a?a:d());)55296<=b&&57343>=b&&null!==(a=d())&&56320<=a&&57343>=a?(c(1024*(b-55296)+a-56320+65536),a=null):c(b);null!==a&&c(a)},UTF8toUTF16:function(d,c){var b=null;"number"===typeof d&&(b=d,d=function(){return null});for(;null!==b||null!==(b=d());)65535>=b?c(b):(b-=65536,c((b>>10)+55296),c(b%1024+56320)),b=null},encodeUTF16toUTF8:function(d,c){e.UTF16toUTF8(d,function(b){e.encodeUTF8(b,c)})},decodeUTF8toUTF16:function(d,c){e.decodeUTF8(d,function(b){e.UTF8toUTF16(b,
c)})},calculateCodePoint:function(d){return 128>d?1:2048>d?2:65536>d?3:4},calculateUTF8:function(d){for(var c,b=0;null!==(c=d());)b+=e.calculateCodePoint(c);return b},calculateUTF16asUTF8:function(d){var c=0,b=0;e.UTF16toUTF8(d,function(a){++c;b+=e.calculateCodePoint(a)});return[c,b]}};return e}();Date.now=Date.now||function(){return+new Date};var F=[608135816,2242054355,320440878,57701188,2752067618,698298832,137296536,3964562569,1160258022,953160567,3193202383,887688300,3232508343,3380367581,1065670069,
3041331479,2450970073,2306472731],G=[3509652390,2564797868,805139163,3491422135,3101798381,1780907670,3128725573,4046225305,614570311,3012652279,134345442,2240740374,1667834072,1901547113,2757295779,4103290238,227898511,1921955416,1904987480,2182433518,2069144605,3260701109,2620446009,720527379,3318853667,677414384,3393288472,3101374703,2390351024,1614419982,1822297739,2954791486,3608508353,3174124327,2024746970,1432378464,3864339955,2857741204,1464375394,1676153920,1439316330,715854006,3033291828,
289532110,2706671279,2087905683,3018724369,1668267050,732546397,1947742710,3462151702,2609353502,2950085171,1814351708,2050118529,680887927,999245976,1800124847,3300911131,1713906067,1641548236,4213287313,1216130144,1575780402,4018429277,3917837745,3693486850,3949271944,596196993,3549867205,258830323,2213823033,772490370,2760122372,1774776394,2652871518,566650946,4142492826,1728879713,2882767088,1783734482,3629395816,2517608232,2874225571,1861159788,326777828,3124490320,2130389656,2716951837,967770486,
1724537150,2185432712,2364442137,1164943284,2105845187,998989502,3765401048,2244026483,1075463327,1455516326,1322494562,910128902,469688178,1117454909,936433444,3490320968,3675253459,1240580251,122909385,2157517691,634681816,4142456567,3825094682,3061402683,2540495037,79693498,3249098678,1084186820,1583128258,426386531,1761308591,1047286709,322548459,995290223,1845252383,2603652396,3431023940,2942221577,3202600964,3727903485,1712269319,422464435,3234572375,1170764815,3523960633,3117677531,1434042557,
442511882,3600875718,1076654713,1738483198,4213154764,2393238008,3677496056,1014306527,4251020053,793779912,2902807211,842905082,4246964064,1395751752,1040244610,2656851899,3396308128,445077038,3742853595,3577915638,679411651,2892444358,2354009459,1767581616,3150600392,3791627101,3102740896,284835224,4246832056,1258075500,768725851,2589189241,3069724005,3532540348,1274779536,3789419226,2764799539,1660621633,3471099624,4011903706,913787905,3497959166,737222580,2514213453,2928710040,3937242737,1804850592,
3499020752,2949064160,2386320175,2390070455,2415321851,4061277028,2290661394,2416832540,1336762016,1754252060,3520065937,3014181293,791618072,3188594551,3933548030,2332172193,3852520463,3043980520,413987798,3465142937,3030929376,4245938359,2093235073,3534596313,375366246,2157278981,2479649556,555357303,3870105701,2008414854,3344188149,4221384143,3956125452,2067696032,3594591187,2921233993,2428461,544322398,577241275,1471733935,610547355,4027169054,1432588573,1507829418,2025931657,3646575487,545086370,
48609733,2200306550,1653985193,298326376,1316178497,3007786442,2064951626,458293330,2589141269,3591329599,3164325604,727753846,2179363840,146436021,1461446943,4069977195,705550613,3059967265,3887724982,4281599278,3313849956,1404054877,2845806497,146425753,1854211946,1266315497,3048417604,3681880366,3289982499,290971E4,1235738493,2632868024,2414719590,3970600049,1771706367,1449415276,3266420449,422970021,1963543593,2690192192,3826793022,1062508698,1531092325,1804592342,2583117782,2714934279,4024971509,
1294809318,4028980673,1289560198,2221992742,1669523910,35572830,157838143,1052438473,1016535060,1802137761,1753167236,1386275462,3080475397,2857371447,1040679964,2145300060,2390574316,1461121720,2956646967,4031777805,4028374788,33600511,2920084762,1018524850,629373528,3691585981,3515945977,2091462646,2486323059,586499841,988145025,935516892,3367335476,2599673255,2839830854,265290510,3972581182,2759138881,3795373465,1005194799,847297441,406762289,1314163512,1332590856,1866599683,4127851711,750260880,
613907577,1450815602,3165620655,3734664991,3650291728,3012275730,3704569646,1427272223,778793252,1343938022,2676280711,2052605720,1946737175,3164576444,3914038668,3967478842,3682934266,1661551462,3294938066,4011595847,840292616,3712170807,616741398,312560963,711312465,1351876610,322626781,1910503582,271666773,2175563734,1594956187,70604529,3617834859,1007753275,1495573769,4069517037,2549218298,2663038764,504708206,2263041392,3941167025,2249088522,1514023603,1998579484,1312622330,694541497,2582060303,
2151582166,1382467621,776784248,2618340202,3323268794,2497899128,2784771155,503983604,4076293799,907881277,423175695,432175456,1378068232,4145222326,3954048622,3938656102,3820766613,2793130115,2977904593,26017576,3274890735,3194772133,1700274565,1756076034,4006520079,3677328699,720338349,1533947780,354530856,688349552,3973924725,1637815568,332179504,3949051286,53804574,2852348879,3044236432,1282449977,3583942155,3416972820,4006381244,1617046695,2628476075,3002303598,1686838959,431878346,2686675385,
1700445008,1080580658,1009431731,832498133,3223435511,2605976345,2271191193,2516031870,1648197032,4164389018,2548247927,300782431,375919233,238389289,3353747414,2531188641,2019080857,1475708069,455242339,2609103871,448939670,3451063019,1395535956,2413381860,1841049896,1491858159,885456874,4264095073,4001119347,1565136089,3898914787,1108368660,540939232,1173283510,2745871338,3681308437,4207628240,3343053890,4016749493,1699691293,1103962373,3625875870,2256883143,3830138730,1031889488,3479347698,1535977030,
4236805024,3251091107,2132092099,1774941330,1199868427,1452454533,157007616,2904115357,342012276,595725824,1480756522,206960106,497939518,591360097,863170706,2375253569,3596610801,1814182875,2094937945,3421402208,1082520231,3463918190,2785509508,435703966,3908032597,1641649973,2842273706,3305899714,1510255612,2148256476,2655287854,3276092548,4258621189,236887753,3681803219,274041037,1734335097,3815195456,3317970021,1899903192,1026095262,4050517792,356393447,2410691914,3873677099,3682840055,3913112168,
2491498743,4132185628,2489919796,1091903735,1979897079,3170134830,3567386728,3557303409,857797738,1136121015,1342202287,507115054,2535736646,337727348,3213592640,1301675037,2528481711,1895095763,1721773893,3216771564,62756741,2142006736,835421444,2531993523,1442658625,3659876326,2882144922,676362277,1392781812,170690266,3921047035,1759253602,3611846912,1745797284,664899054,1329594018,3901205900,3045908486,2062866102,2865634940,3543621612,3464012697,1080764994,553557557,3656615353,3996768171,991055499,
499776247,1265440854,648242737,3940784050,980351604,3713745714,1749149687,3396870395,4211799374,3640570775,1161844396,3125318951,1431517754,545492359,4268468663,3499529547,1437099964,2702547544,3433638243,2581715763,2787789398,1060185593,1593081372,2418618748,4260947970,69676912,2159744348,86519011,2512459080,3838209314,1220612927,3339683548,133810670,1090789135,1078426020,1569222167,845107691,3583754449,4072456591,1091646820,628848692,1613405280,3757631651,526609435,236106946,48312990,2942717905,
3402727701,1797494240,859738849,992217954,4005476642,2243076622,3870952857,3732016268,765654824,3490871365,2511836413,1685915746,3888969200,1414112111,2273134842,3281911079,4080962846,172450625,2569994100,980381355,4109958455,2819808352,2716589560,2568741196,3681446669,3329971472,1835478071,660984891,3704678404,4045999559,3422617507,3040415634,1762651403,1719377915,3470491036,2693910283,3642056355,3138596744,1364962596,2073328063,1983633131,926494387,3423689081,2150032023,4096667949,1749200295,3328846651,
309677260,2016342300,1779581495,3079819751,111262694,1274766160,443224088,298511866,1025883608,3806446537,1145181785,168956806,3641502830,3584813610,1689216846,3666258015,3200248200,1692713982,2646376535,4042768518,1618508792,1610833997,3523052358,4130873264,2001055236,3610705100,2202168115,4028541809,2961195399,1006657119,2006996926,3186142756,1430667929,3210227297,1314452623,4074634658,4101304120,2273951170,1399257539,3367210612,3027628629,1190975929,2062231137,2333990788,2221543033,2438960610,
1181637006,548689776,2362791313,3372408396,3104550113,3145860560,296247880,1970579870,3078560182,3769228297,1714227617,3291629107,3898220290,166772364,1251581989,493813264,448347421,195405023,2709975567,677966185,3703036547,1463355134,2715995803,1338867538,1343315457,2802222074,2684532164,233230375,2599980071,2000651841,3277868038,1638401717,4028070440,3237316320,6314154,819756386,300326615,590932579,1405279636,3267499572,3150704214,2428286686,3959192993,3461946742,1862657033,1266418056,963775037,
2089974820,2263052895,1917689273,448879540,3550394620,3981727096,150775221,3627908307,1303187396,508620638,2975983352,2726630617,1817252668,1876281319,1457606340,908771278,3720792119,3617206836,2455994898,1729034894,1080033504,976866871,3556439503,2881648439,1522871579,1555064734,1336096578,3548522304,2579274686,3574697629,3205460757,3593280638,3338716283,3079412587,564236357,2993598910,1781952180,1464380207,3163844217,3332601554,1699332808,1393555694,1183702653,3581086237,1288719814,691649499,2847557200,
2895455976,3193889540,2717570544,1781354906,1676643554,2592534050,3230253752,1126444790,2770207658,2633158820,2210423226,2615765581,2414155088,3127139286,673620729,2805611233,1269405062,4015350505,3341807571,4149409754,1057255273,2012875353,2162469141,2276492801,2601117357,993977747,3918593370,2654263191,753973209,36408145,2530585658,25011837,3520020182,2088578344,530523599,2918365339,1524020338,1518925132,3760827505,3759777254,1202760957,3985898139,3906192525,674977740,4174734889,2031300136,2019492241,
3983892565,4153806404,3822280332,352677332,2297720250,60907813,90501309,3286998549,1016092578,2535922412,2839152426,457141659,509813237,4120667899,652014361,1966332200,2975202805,55981186,2327461051,676427537,3255491064,2882294119,3433927263,1307055953,942726286,933058658,2468411793,3933900994,4215176142,1361170020,2001714738,2830558078,3274259782,1222529897,1679025792,2729314320,3714953764,1770335741,151462246,3013232138,1682292957,1483529935,471910574,1539241949,458788160,3436315007,1807016891,
3718408830,978976581,1043663428,3165965781,1927990952,4200891579,2372276910,3208408903,3533431907,1412390302,2931980059,4132332400,1947078029,3881505623,4168226417,2941484381,1077988104,1320477388,886195818,18198404,3786409E3,2509781533,112762804,3463356488,1866414978,891333506,18488651,661792760,1628790961,3885187036,3141171499,876946877,2693282273,1372485963,791857591,2686433993,3759982718,3167212022,3472953795,2716379847,445679433,3561995674,3504004811,3574258232,54117162,3331405415,2381918588,
3769707343,4154350007,1140177722,4074052095,668550556,3214352940,367459370,261225585,2610173221,4209349473,3468074219,3265815641,314222801,3066103646,3808782860,282218597,3406013506,3773591054,379116347,1285071038,846784868,2669647154,3771962079,3550491691,2305946142,453669953,1268987020,3317592352,3279303384,3744833421,2610507566,3859509063,266596637,3847019092,517658769,3462560207,3443424879,370717030,4247526661,2224018117,4143653529,4112773975,2788324899,2477274417,1456262402,2901442914,1517677493,
1846949527,2295493580,3734397586,2176403920,1280348187,1908823572,3871786941,846861322,1172426758,3287448474,3383383037,1655181056,3139813346,901632758,1897031941,2986607138,3066810236,3447102507,1393639104,373351379,950779232,625454576,3124240540,4148612726,2007998917,544563296,2244738638,2330496472,2058025392,1291430526,424198748,50039436,29584100,3605783033,2429876329,2791104160,1057563949,3255363231,3075367218,3463963227,1469046755,985887462],E=[1332899944,1700884034,1701343084,1684370003,1668446532,
1869963892];k.encodeBase64=x;k.decodeBase64=B;return k});


function _check(){ ['2026-10-01','2026-10-05','2026-10-14'].forEach(d => console.log(JSON.stringify(cafe24Daily_(d)))); }

/** 점검용(웹앱 action:'cafe24Probe'): 상점별 결제 주문 수·통화·금액 필드(개인정보 제외) */
function cafe24Probe_(start, end) {
  cafe24Token_(); const out = {};
  [1, 2, 3, 4].forEach(shop => { try {
    const j = cafe24Get_(`/admin/orders?shop_no=${shop}&start_date=${start}&end_date=${end}&date_type=pay_date&limit=100&embed=items`); const l = j.orders || [];
    const o = l[0] || {}; out[shop] = { count: l.length, currencies: [...new Set(l.map(x => x.currency))], sample: o.order_id ? { currency: o.currency, exchange_rate: o.exchange_rate, payment_amount: o.payment_amount, initial_order_amount: o.initial_order_amount, payment_date: o.payment_date, items: (o.items || []).map(it => ({ product_no: it.product_no, name: it.product_name, q: it.quantity, price: it.product_price })) } : null,
      keys: o.order_id ? Object.keys(o).filter(k => /curr|rate|amount|price/i.test(k)).join(',') : '' };
  } catch (e) { out[shop] = { error: e.message.slice(0, 200) }; } });
  return out;
}
