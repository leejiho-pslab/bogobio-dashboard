#!/usr/bin/env python3
"""보고바이오 — 품고(3PL) Open API 수집기

품고가 출고한 주문 원장(POST https://api.poomgo.com/open-api/oms/orders, 헤더 Authorization: 키)을 받아
 ① G마켓/옥션(10/30~)·쿠팡(12/3~, 품고 출고 전환): 원장에 기록. 그 전 기간은 기존 수집분 유지.
 ② 나머지 채널: 원장과 월별 대조만 (쓰지 않음, --check 때 보고)
개인정보(수취인·구매자 이름·연락처·주소)는 읽자마자 버리고 저장·출력하지 않는다.
날짜 = 결제일(originalData.PaymentDate, 한국시간), 금액 = settlementPrice(G마켓/옥션은 할인 전 판매가, 12/23 확인), 출고 전 취소(송장 없음+취소 송장)는 취소로.
사용법
  python3 poomgo_collect.py                        # 최근 14일 G마켓/옥션 기록 (매일 cron)
  python3 poomgo_collect.py 2026-10-30 2026-12-03  # 기간 지정
  python3 poomgo_collect.py --check [d1 d2]        # 기록 없이 채널별 품고 vs 원장 대조
config.json: poomgo_key, api_url, key
"""
import json, os, sys, time, urllib.request, urllib.error
from datetime import datetime, timedelta, timezone

KST = timezone(timedelta(hours=9))
HERE = os.path.dirname(os.path.abspath(__file__))
CFG = json.load(open(os.path.join(HERE, "config.json"), encoding="utf-8"))
URL = "https://api.poomgo.com/open-api/oms/orders"
GM_FROM = "2026-10-30"  # 이 날부터 G마켓/옥션은 품고가 정본
# 품고 자료로 원장에 기록하는 채널과 시작일. 쿠팡은 12/3부터 품고 출고로 전환(운영자 결정 12/5, 로켓그로스 직접 수집 중단)
WRITE = {"G마켓/옥션": GM_FROM}
if CFG.get("coupang_source") == "poomgo":  # 쿠팡 전량이 품고 출고일 때만(12/7 점검: 12/3~6 품고 쿠팡 주문 0건 → 아직 로켓그로스 판매 중으로 보여 기본은 끔)
    WRITE["쿠팡"] = CFG.get("coupang_poomgo_from", "2026-12-03")
CH = {"스마트스토어(물류사)": "스마트스토어", "카페24": "자사몰", "신세계닷컴": "SSG", "롯데온": "롯데온", "11번가": "11번가",
      "지마켓": "G마켓/옥션", "옥션": "G마켓/옥션", "쿠팡": "쿠팡", "수기주문서": "수기"}


def kst_day(s):
    if not s:
        return None
    try:
        return datetime.fromisoformat(str(s).replace("Z", "+00:00")).astimezone(KST).strftime("%Y-%m-%d")
    except Exception:
        return str(s)[:10]


def fetch(d1, d2):
    """주문 원장 생성일 기준으로 넉넉히(앞 3일) 받아 결제일로 거른다. 개인정보 필드는 버림"""
    a = (datetime.strptime(d1, "%Y-%m-%d") - timedelta(days=3)).strftime("%Y-%m-%d")
    b = min((datetime.strptime(d2, "%Y-%m-%d") + timedelta(days=3)).strftime("%Y-%m-%d"), datetime.now(KST).strftime("%Y-%m-%d"))
    out, page = [], 1
    while True:
        body = json.dumps({"page": page, "pageSize": 500, "createdAtFrom": a, "createdAtTo": b}).encode()
        req = urllib.request.Request(URL, data=body, method="POST", headers={"Content-Type": "application/json", "accept": "application/json", "Authorization": CFG["poomgo_key"].strip()})
        for attempt in range(4):
            try:
                with urllib.request.urlopen(req, timeout=90) as r:
                    j = json.loads(r.read().decode("utf-8", "replace") or "{}"); break
            except urllib.error.HTTPError as e:
                if e.code in (429, 500, 502, 503, 504) and attempt < 3:
                    time.sleep(3 * (attempt + 1)); continue
                raise RuntimeError(f"품고 HTTP {e.code} {e.read().decode('utf-8', 'replace')[:200]}")
        rows = j.get("rows") or []
        for o in rows:
            od = o.get("originalData") or {}
            out.append({"ch": CH.get(o.get("channelName"), o.get("channelName")), "day": kst_day(od.get("PaymentDate") or o.get("orderAt")),
                        "order": str(o.get("orderCode")), "line": str(o.get("code") or o.get("id")), "amt": float(o.get("settlementPrice") or 0),
                        "name": o.get("dealName") or "", "code": "P" + str(((o.get("items") or [{}])[0]).get("resource_code") or o.get("id")),
                        "qty": int(od.get("Quantity") or sum(int(i.get("quantity") or 0) for i in (o.get("items") or [])[:1]) or 1),
                        "cancel": bool(o.get("canceledInvoices")) and not o.get("invoices")})
        if not rows or len(out) >= int(j.get("total") or 0) or page > 60:
            break
        page += 1; time.sleep(0.3)
    return [x for x in out if x["day"] and d1 <= x["day"] <= d2]


def sheet(action, **kw):
    body = json.dumps({"action": action, "key": CFG["key"], **kw}, ensure_ascii=False).encode()
    req = urllib.request.Request(CFG["api_url"], data=body, headers={"Content-Type": "text/plain;charset=utf-8"}, method="POST")
    with urllib.request.urlopen(req, timeout=300) as r:
        return json.loads(r.read().decode() or "{}")


def ch_rows(ch, items, d1, d2):
    days, prods, cur = {}, {}, datetime.strptime(d1, "%Y-%m-%d")
    while cur.strftime("%Y-%m-%d") <= d2:
        d = cur.strftime("%Y-%m-%d"); cur += timedelta(days=1)
        days[d] = {"date": d, "ch": ch, "pay": 0, "orders": set(), "qty": 0, "cancel": 0, "cancelCnt": 0, "refund": 0, "refundCnt": 0, "note": "품고 API(서버)"}
    seen = set()
    for x in items:
        if x["ch"] != ch or x["day"] not in days or x["line"] in seen:
            continue
        seen.add(x["line"]); r = days[x["day"]]
        p = prods.setdefault(x["day"] + x["code"], {"date": x["day"], "code": x["code"], "name": x["name"], "qty": 0, "amt": 0, "cancelQty": 0, "cancelAmt": 0, "retQty": 0, "retAmt": 0, "exQty": 0})
        r["pay"] += x["amt"]; r["qty"] += x["qty"]; r["orders"].add(x["order"]); p["qty"] += x["qty"]; p["amt"] += x["amt"]
        if x["cancel"]:
            r["cancel"] += x["amt"]; r["cancelCnt"] += 1; p["cancelQty"] += x["qty"]; p["cancelAmt"] += x["amt"]
    # 12/23 대조: 10/21·25·27 같은 주문이 ESM 실결제 318,000·308,000·318,000원인데 품고는 모두 465,000원 → 품고 금액은 할인 전 판매가
    for r in days.values():
        if ch == "G마켓/옥션":
            r["note"] = "품고 자료(할인 전 금액 — 실결제액 확인 필요)" if r["pay"] else "품고 자료"
    return [dict(r, orders=len(r["orders"]), pay=round(r["pay"]), cancel=round(r["cancel"])) for r in days.values()], list(prods.values())


def check(items, d1, d2):
    led = {}
    for r in sheet("data").get("daily") or []:
        if d1 <= r["date"] <= d2:
            c = "자사몰" if r["ch"] == "영문몰" else r["ch"]; k = (c, r["date"][:7])
            led[k] = led.get(k, 0) + (r.get("pay") or 0) - (r.get("cancel") or 0)
    pg = {}
    for x in items:
        if not x["cancel"]:
            k = (x["ch"], x["day"][:7]); pg[k] = pg.get(k, 0) + x["amt"]
    lines = []
    for k in sorted(set(pg) | set(led)):
        if k[0] in ("수기",) or k[0] not in CH.values():
            continue
        a, b = pg.get(k, 0), led.get(k, 0)
        mark = "✅" if abs(a - b) <= max(30000, b * 0.03) else "⚠️"
        lines.append(f"{mark} {k[0]} {k[1]}: 품고 {a:,.0f} / 원장 {b:,.0f}")
    return lines


def main(argv):
    chk = "--check" in argv; args = [a for a in argv if not a.startswith("--")]
    now = datetime.now(KST); yday = (now - timedelta(days=1)).strftime("%Y-%m-%d")
    d1 = args[0] if args else (now - timedelta(days=14)).strftime("%Y-%m-%d")
    d2 = args[1] if len(args) > 1 else yday
    items = fetch(d1, d2)
    print(f"POOMGO {d1}~{d2}: {len(items)} lines", {c: sum(1 for x in items if x['ch'] == c) for c in sorted(set(x['ch'] for x in items))}, flush=True)
    if chk:
        print("\n".join(check(items, d1, d2))); return 0
    for ch, start in WRITE.items():
        g1 = max(d1, start)
        if g1 > d2:
            print(ch, ": 기간 없음"); continue
        days, prods = ch_rows(ch, items, g1, d2)
        r1 = sheet("submit", rows=days, method="품고 API(서버)", merge=True)
        r2 = sheet("products", ch=ch, d1=g1, d2=d2, rows=prods, method="품고 API(서버)")
        print(g1, "~", d2, ch, "orders", sum(r["orders"] for r in days), "pay", sum(r["pay"] for r in days), "->", str(r1)[:80], str(r2)[:60])
    print("DONE"); return 0


if __name__ == "__main__":
    try:
        sys.exit(main(sys.argv[1:]))
    except Exception as ex:
        print("ERROR", ex)
        try:
            print("[오류 알림 미발송 — 운영자 요청 12/6]", "⚠️ <b>품고(쿠팡·G마켓/옥션) 수집 오류</b>\n" + str(ex)[:500])
        except Exception:
            pass
        sys.exit(1)
