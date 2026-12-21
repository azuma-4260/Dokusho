#!/bin/zsh
# #52: check the Set-Cookie headers of the real OIDC callback on the test deployment.
# curl starts the login (and keeps the login cookie); only the Google step runs in the browser.
# The browser's callback lacks the login cookie, so the server returns 401 without using the code.
# Cookie values, the code and the CSRF value are never printed.
set -o pipefail
origin=https://dokusho-issue52-test.vercel.app
dir=$(mktemp -d) || exit 1
trap 'rm -rf "$dir"' EXIT
jar=$dir/jar

start=$(curl -s -D - -o /dev/null -c "$jar" -X POST -H "Origin: $origin" "$origin/auth/login") || exit 1
location=$(print -r -- "$start" | tr -d '\r' | sed -n 's/^location: //Ip')
[[ $location == https://accounts.google.com/* ]] || { print -u2 'ログインを開始できません'; exit 1; }
print 'ブラウザーでGoogleのログインを開きます。本人のアカウントで進めてください。'
print '「ログインし直してください」または白い画面（401）になったら、アドレスバーのURLをコピーしてください。'
open "$location"
read -rs 'callback?コピーしたURL（表示されません）: ' || exit 1
echo
[[ $callback == $origin/auth/callback\?* ]] || { print -u2 'コールバックのURLではありません'; exit 1; }

headers=$(curl -s -D - -o /dev/null -b "$jar" -c "$jar" "$callback" | tr -d '\r')
unset callback
print -r -- "$headers" | sed -n '1p'
print -r -- "$headers" | grep -i '^cache-control:'
cookies=$(print -r -- "$headers" | grep -i '^set-cookie:')
print "Set-Cookie: $(print -r -- "$cookies" | grep -c .) 本"
print -r -- "$cookies" | sed -E 's/^([^:]*: [^=]*)=[^;]*/\1=…/'

session=$(curl -s -w '\n%{http_code}' -b "$jar" "$origin/api/session")
print "ログイン後の /api/session: ${session##*$'\n'}"
csrf=$(print -r -- "${session%$'\n'*}" | node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{process.stdout.write(JSON.parse(s).csrf??"")}catch{}})')
if [[ -n $csrf ]]; then
  code=$(curl -s -o /dev/null -w '%{http_code}' -b "$jar" -X POST -H "Origin: $origin" -H "x-csrf-token: $csrf" "$origin/api/logout")
  print "試験用セッションのログアウト: $code"
fi
print "ログアウト後の /api/session: $(curl -s -o /dev/null -w '%{http_code}' -b "$jar" "$origin/api/session")"
