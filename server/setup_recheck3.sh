#!/usr/bin/env bash
# 12/1 개편: 재점검 실패 채널 자동 재시도(13:40·18:40) + 빈 날짜 점검, G마켓 텔레그램 알림 끔(Claude 예약 작업이 처리),
#           수집 알림은 운영 알림방(봇 1:1)으로만
cd ~/bogobio || exit 1
B=https://raw.githubusercontent.com/leejiho-pslab/bogobio-dashboard/$1/server
for f in recheck.py eternal_collect.py ops_setup.py; do curl -sfO $B/$f || { echo "DOWNLOAD FAIL $f"; exit 1; }; done
python3 -c "import ast;[ast.parse(open(f).read()) for f in ['recheck.py','eternal_collect.py','ops_setup.py']];print('UPDATE OK')" || exit 1
(crontab -l 2>/dev/null | grep -v gm_remind | grep -v 'recheck.py --retry'; \
 echo "40 4 1,15 * * cd $HOME/bogobio && python3 recheck.py --retry >> recheck.log 2>&1"; \
 echo "40 9 1,15 * * cd $HOME/bogobio && python3 recheck.py --retry >> recheck.log 2>&1") | crontab -
echo "CRON:"; crontab -l | grep -E "recheck|gm_remind" | sed 's/^/  /'
python3 ops_setup.py || echo "(ops chat not set yet - do Telegram step, then: cd ~/bogobio && python3 ops_setup.py)"
