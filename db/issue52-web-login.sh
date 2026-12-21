#!/bin/zsh
# #52: run from the repository root on the user's Mac.
set -o pipefail
if [[ ! -f db/issue52-web-login.mjs ]]; then
  print -u2 'リポジトリのルートで実行してください。'
  exit 1
fi
unset DOKUSHO_ADMIN_DATABASE_URL DOKUSHO_GOOGLE_SUBJECT
read -rs 'DOKUSHO_ADMIN_DATABASE_URL?Neon管理用の直接接続URL（dokusho-issue51-test）: ' || exit 1
echo
read -r 'DOKUSHO_GOOGLE_SUBJECT?本人のGoogle sub（数字。未取得なら空のままEnter）: ' || exit 1
export DOKUSHO_ADMIN_DATABASE_URL DOKUSHO_GOOGLE_SUBJECT
trap 'unset DOKUSHO_ADMIN_DATABASE_URL DOKUSHO_GOOGLE_SUBJECT' EXIT
node db/issue52-web-login.mjs
