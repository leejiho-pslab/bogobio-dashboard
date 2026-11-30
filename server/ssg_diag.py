# SSG 응답 확인용 (시트에 쓰지 않음): cd ~/bogobio && curl -fsSL <raw>/server/ssg_diag.py | python3 -
import gzip, json, urllib.request, urllib.error
c = json.load(open("config.json", encoding="utf-8"))
for d in ("20261130", "20261022"):
    req = urllib.request.Request("https://eapi.ssgadm.com/api/settle/v1/ven/sales/list.ssg?critnDt=" + d + "&page=1&pageSize=1000",
                                 headers={"Authorization": c["ssg_key"].strip(), "Accept": "application/json"})
    try:
        r = urllib.request.urlopen(req, timeout=60); st, h, b = r.status, r.headers, r.read()
    except urllib.error.HTTPError as e:
        st, h, b = e.code, e.headers, e.read()
    except Exception as e:
        print(d, "NETWORK", e); continue
    if b[:2] == b"\x1f\x8b": b = gzip.decompress(b); print("(gzip)")
    print(d, "STATUS", st, "TYPE", h.get("Content-Type"), "LEN", len(b))
    print("  BODY", b[:400].decode("utf-8", "replace").replace("\n", " "))
