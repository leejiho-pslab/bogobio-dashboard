#!/usr/bin/env bash
# 수집·오류 알림을 매출 보고방에서 빼고 1:1 운영 알림방으로 보냄
cd ~/bogobio || exit 1
B=https://raw.githubusercontent.com/leejiho-pslab/bogobio-dashboard/$1/server
for f in eternal_collect.py ops_setup.py; do curl -sfO $B/$f || { echo "DOWNLOAD FAIL $f"; exit 1; }; done
python3 -c "import ast;[ast.parse(open(f).read()) for f in ['eternal_collect.py','ops_setup.py']];print('UPDATE OK')" || exit 1
python3 ops_setup.py
