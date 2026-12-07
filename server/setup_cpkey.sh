#!/usr/bin/env bash
# 쿠팡 새 키 저장(윙에서 재발급된 Access/Secret) → 연결 시험 → 12/3~어제 재수집
# 실행: bash <(curl -fsSL <raw>/server/setup_cpkey.sh) <SHA> <AccessKey> <SecretKey>
cd ~/bogobio || exit 1
curl -sfO https://raw.githubusercontent.com/leejiho-pslab/bogobio-dashboard/$1/server/coupang_collect.py || { echo "DOWNLOAD FAIL"; exit 1; }
AK="$2" SK="$3" python3 - <<'PY'
import json,os
c=json.load(open('config.json',encoding='utf-8'))
ks=[k for k in c if 'coupang' in k.lower() or k.lower().startswith('cp')]
print('coupang config keys:',ks)
ak=[k for k in ks if 'access' in k.lower()]; sk=[k for k in ks if 'secret' in k.lower()]
if not ak or not sk: raise SystemExit('KEY NAMES NOT FOUND - send this screen')
c[ak[0]]=os.environ['AK'].strip(); c[sk[0]]=os.environ['SK'].strip()
c.pop('coupang_source',None)
json.dump(c,open('config.json','w',encoding='utf-8'),ensure_ascii=False,indent=1); print('SAVED',ak[0],sk[0])
PY
python3 coupang_collect.py --test || { echo "TEST FAIL - send this screen"; exit 1; }
python3 coupang_collect.py 2026-12-01 "$(TZ=Asia/Seoul date -d yesterday +%F)" | tail -4
