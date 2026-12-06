#!/usr/bin/env python3
"""매월 1일·15일 재점검: 전전월 1일 ~ 어제를 전 채널 다시 수집해 원장을 바로잡고, 바뀐 내용을 텔레그램으로 보고.
  cron: 40 0 1,15 * *  (한국시간 09:40, 매일 수집·08시 보고가 끝난 뒤)
  python3 recheck.py            # 정기 실행
  python3 recheck.py 2026-09-01 2026-11-08   # 기간 지정"""
import json, os, subprocess, sys, time, urllib.request
from datetime import datetime, timedelta, timezone
KST = timezone(timedelta(hours=9)); HERE = os.path.dirname(os.path.abspath(__file__))
CFG = json.load(open(os.path.join(HERE, "config.json"), encoding="utf-8"))

def sheet(action, timeout=330, **kw):
    body = json.dumps({"action": action, "key": CFG["key"], **kw}, ensure_ascii=False).encode()
    for i in range(3):
        try:
            r = urllib.request.urlopen(urllib.request.Request(CFG["api_url"], data=body, headers={"Content-Type": "text/plain;charset=utf-8"}, method="POST"), timeout=timeout)
            return json.loads(r.read().decode() or "{}")
        except Exception as e:
            if i == 2: return {"ok": False, "error": str(e)[:200]}
            time.sleep(10)

DAYS = {}  # 채널별로 원장에 행이 있는 날짜 (빈 날짜 점검용)

def snapshot(d1, d2):
    j = sheet("data"); S = {}; DAYS.clear()
    for r in j.get("daily") or []:
        if d1 <= r["date"] <= d2:
            k = (r["ch"], r["date"][:7]); x = S.setdefault(k, [0, 0]); x[0] += r.get("net") or 0; x[1] += r.get("orders") or 0
            DAYS.setdefault(r["ch"], set()).add(r["date"])
    return S

AUTO = ["스마트스토어", "쿠팡", "자사몰", "영문몰", "11번가", "롯데온", "SSG", "아난티/무케렌시아", "G마켓/옥션"]  # 매일 자동 수집되는 채널(빈 날짜가 있으면 안 됨)

def gaps(d1, d2):
    days, cur = [], datetime.strptime(d1, "%Y-%m-%d")
    while cur.strftime("%Y-%m-%d") <= d2:
        days.append(cur.strftime("%Y-%m-%d")); cur += timedelta(days=1)
    out = {}
    for ch in AUTO:
        miss = [d for d in days if d not in DAYS.get(ch, set()) and not (ch == "G마켓/옥션" and d < "2026-10-30")]
        if miss: out[ch] = miss
    return out

STATE = os.path.join(HERE, "recheck_state.json")

def months(d1, d2):
    out, cur = [], datetime.strptime(d1[:7] + "-01", "%Y-%m-%d")
    while cur.strftime("%Y-%m-%d") <= d2:
        nxt = (cur + timedelta(days=32)).replace(day=1)
        out.append((max(d1, cur.strftime("%Y-%m-%d")), min(d2, (nxt - timedelta(days=1)).strftime("%Y-%m-%d")))); cur = nxt
    return out

def main(argv):
    retry = "--retry" in argv; argv = [a for a in argv if not a.startswith("--")]
    now = datetime.now(KST); yday = (now - timedelta(days=1)).strftime("%Y-%m-%d")
    m = now.month - 2; y = now.year + (m - 1) // 12; m = (m - 1) % 12 + 1
    d1 = argv[0] if argv else f"{y}-{m:02d}-01"; d2 = argv[1] if len(argv) > 1 else yday
    only = None
    if retry:  # 같은 날 오전 재점검에서 실패한 채널만 다시 (13:40, 18:40)
        try:
            st = json.load(open(STATE, encoding="utf-8"))
        except Exception:
            print("no state - skip"); return 0
        if st.get("day") != now.strftime("%Y-%m-%d") or not st.get("failed"):
            print("nothing to retry"); return 0
        d1, d2, only = st["d1"], st["d2"], set(st["failed"])
    print(now.strftime("%F %T"), "RECHECK", "RETRY" if retry else "", d1, "~", d2, only or "", flush=True)
    before = snapshot(d1, d2); fails = []; status = {}
    jobs = [("스마트스토어", ["naver_collect.py", d1, d2]), ("11번가", ["elevenst_collect.py", d1, d2]),
            ("롯데ON", ["lotteon_collect.py", d1, d2]), ("SSG", ["ssg_collect.py", d1, d2])]
    if os.path.exists(os.path.join(HERE, "poomgo_collect.py")) and CFG.get("poomgo_key"):
        jobs.append(("쿠팡·G마켓/옥션(품고)", ["poomgo_collect.py", d1, d2]))  # 품고 출고분(쿠팡 12/3~, G마켓 10/30~)
    if CFG.get("coupang_source") != "poomgo":
        jobs.insert(1, ("쿠팡", ["coupang_collect.py", d1, d2]))
    if os.path.exists(os.path.join(HERE, "eternal_collect.py")) and CFG.get("ej_id"):
        jobs.append(("아난티", ["eternal_collect.py", d1, d2]))  # 로그인 끊겨 있으면 조용히 건너뜀
    if only is not None:
        jobs = [j for j in jobs if j[0] in only]
    for name, cmd in jobs:
        t0 = time.time()
        try:
            p = subprocess.run([sys.executable] + cmd, cwd=HERE, capture_output=True, text=True, timeout=3000)
            tail = (p.stdout + p.stderr).strip().splitlines()[-1:] or [""]
            print(f"[{name}] rc={p.returncode} {int(time.time()-t0)}s {tail[0][:160]}", flush=True)
            status[name] = p.returncode == 0
            if p.returncode != 0: fails.append(f"{name}: {tail[0][:120]}")
        except Exception as e:
            status[name] = False; fails.append(f"{name}: {e}"); print("ERROR", name, e, flush=True)
    for a, b in (months(d1, d2) if only is None or "자사몰·영문몰" in only else []):  # 자사몰·영문몰(카페24)은 시트가 한 달씩 다시 수집
        r = sheet("cafe24Range", start=a, end=b, timeout=400); print(f"[카페24] {a}~{b} {str(r)[:120]}", flush=True)
        status["자사몰·영문몰"] = status.get("자사몰·영문몰", True) and bool(r.get("ok"))
        if not r.get("ok"): fails.append(f"카페24 {a[:7]}: {str(r)[:120]}")
    after = snapshot(d1, d2)
    diffs = []
    for k in sorted(set(before) | set(after)):
        b0, a0 = before.get(k, [0, 0]), after.get(k, [0, 0])
        if round(a0[0]) != round(b0[0]) or a0[1] != b0[1]:
            diffs.append(f"· {k[0]} {int(k[1][5:])}월: {b0[0]/1e4:,.1f}만 → <b>{a0[0]/1e4:,.1f}만</b> ({(a0[0]-b0[0])/1e4:+,.1f}만, 주문 {b0[1]}→{a0[1]})")
    gp = gaps(d1, d2)
    json.dump({"day": now.strftime("%Y-%m-%d"), "d1": d1, "d2": d2, "failed": [n for n, ok in status.items() if not ok]}, open(STATE, "w", encoding="utf-8"), ensure_ascii=False)
    head = f"🔁 <b>정기 재점검{' (실패 채널 재시도)' if retry else ''}</b> {d1} ~ {d2}\n"
    alias = {"롯데ON": "롯데온", "아난티": "아난티/무케렌시아", "자사몰·영문몰": "자사몰"}
    lines = []  # 채널마다 다시 수집 성공 여부 + 바뀐 월 수
    for name, ok in status.items():
        chs = [alias.get(name, name)] + (["영문몰"] if name == "자사몰·영문몰" else [])
        n = sum(1 for dd in diffs if any(dd.startswith(f"· {c} ") for c in chs))
        lines.append(f"{'✅' if ok else '❌'} {name}: " + ("다시 수집 실패" if not ok else (f"{n}개월 수정" if n else "변경 없음")))
    body = "<b>채널별 결과</b> (전 채널 다시 수집)\n" + "\n".join(lines)
    body += ("\n\n원장이 채널 원본과 모두 일치합니다." if not diffs else "\n\n<b>바로잡은 항목</b>\n" + "\n".join(diffs[:25]) + (f"\n…외 {len(diffs)-25}건" if len(diffs) > 25 else ""))
    if gp:
        body += "\n\n<b>빈 날짜(자동 수집 채널)</b>\n" + "\n".join(f"· {c}: {len(v)}일 ({v[0][5:]}~{v[-1][5:]})" for c, v in gp.items())
    else:
        body += "\n\n자동 수집 채널 빈 날짜 없음 ✅"
    if any(not ok for ok in status.values()) and not retry:
        body += "\n\n↻ 실패한 채널은 오늘 13:40·18:40에 자동으로 다시 시도합니다."
    body += "\n\n※ 쿠팡(12/3~)·G마켓/옥션(10/30~)은 품고 출고분 기준 / 수기 채널(국군복지몰·공구·오프라인)은 제외"
    if fails: print("실패 상세:", " / ".join(fails)[:600])  # 텔레그램에는 오류 상세를 보내지 않음(12/6)
    print(head + body, flush=True); sheet("alert", text=head + body)
    return 1 if fails else 0

if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
