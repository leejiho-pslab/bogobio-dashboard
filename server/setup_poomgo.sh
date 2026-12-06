#!/usr/bin/env bash
# 품고 수집기 설치(쿠팡 12/3~·G마켓 10/30~ 품고 기준, 쿠팡 직접 수집 중단): 키 저장 → 연결 확인 → G마켓/옥션 10/30~어제 기록 → 채널별 대조 → 매일 07:35 예약
# 실행: bash <(curl -fsSL <raw>/server/setup_poomgo.sh) <SHA> <품고키>
cd ~/bogobio || exit 1
B=https://raw.githubusercontent.com/leejiho-pslab/bogobio-dashboard/$1/server
for f in poomgo_collect.py recheck.py coupang_collect.py elevenst_collect.py eternal_collect.py lotteon_collect.py naver_collect.py ssg_collect.py; do curl -sfO $B/$f || { echo "DOWNLOAD FAIL $f"; exit 1; }; done
python3 -c "import ast;[ast.parse(open(f).read()) for f in ['poomgo_collect.py','recheck.py','coupang_collect.py','elevenst_collect.py','eternal_collect.py','lotteon_collect.py','naver_collect.py','ssg_collect.py']];print('UPDATE OK')" || exit 1
PK="$2" python3 -c "import json,os;c=json.load(open('config.json',encoding='utf-8'));c['poomgo_key']=os.environ['PK'].strip();c['coupang_source']='poomgo';json.dump(c,open('config.json','w',encoding='utf-8'),ensure_ascii=False,indent=1);print('KEY SAVED len',len(c['poomgo_key']))"
Y=$(TZ=Asia/Seoul date -d yesterday +%F)
python3 poomgo_collect.py 2026-10-30 "$Y" || exit 1
echo "---- 품고 vs 원장 (10/1~어제) ----"
python3 poomgo_collect.py --check 2026-10-01 "$Y"
(crontab -l 2>/dev/null | grep -v poomgo_collect | grep -v coupang_collect; echo "35 22 * * * cd $HOME/bogobio && python3 poomgo_collect.py >> poomgo.log 2>&1") | crontab -
echo "CRON:"; crontab -l | grep -E 'poomgo|coupang' ; echo '(coupang_collect line removed = OK)'
