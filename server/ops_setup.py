#!/usr/bin/env python3
"""운영 알림방 연결: 봇(@bogobio_sales_bot)과의 1:1 대화를 찾아 수집·오류 알림을 그쪽으로 보내게 한다.
먼저 텔레그램에서 봇을 검색 → 시작(Start) → 아무 말이나 1번 보낸 뒤 실행."""
import json, os, urllib.request
HERE = os.path.dirname(os.path.abspath(__file__)); P = os.path.join(HERE, "config.json")
c = json.load(open(P, encoding="utf-8"))
def tg(m, **kw):
    r = urllib.request.urlopen(urllib.request.Request(f"https://api.telegram.org/bot{c['tg_token']}/{m}", data=json.dumps(kw).encode(), headers={"Content-Type": "application/json"}), timeout=30)
    return json.loads(r.read().decode())
ups = tg("getUpdates", timeout=0).get("result", [])
priv = [u["message"]["chat"] for u in ups if (u.get("message") or {}).get("chat", {}).get("type") == "private"]
if not priv:
    print("NO PRIVATE CHAT - Telegram: search @bogobio_sales_bot -> Start -> send 'hi', then run again"); raise SystemExit(1)
ch = priv[-1]; c["tg_ops_chat"] = ch["id"]
json.dump(c, open(P, "w", encoding="utf-8"), ensure_ascii=False, indent=1)
body = json.dumps({"action": "setOps", "key": c["key"], "chat": str(ch["id"])}).encode()
r = urllib.request.urlopen(urllib.request.Request(c["api_url"], data=body, headers={"Content-Type": "text/plain;charset=utf-8"}, method="POST"), timeout=120).read().decode()
print("OPS CHAT SET:", ch.get("first_name", ""), "->", r[:80])
tg("sendMessage", chat_id=ch["id"], text="🔧 운영 알림방 연결 완료\n앞으로 수집 오류·재점검 결과·인증번호 요청은 이 대화로만 옵니다. (매출 보고방에는 데일리·주간·월간 보고만)")
