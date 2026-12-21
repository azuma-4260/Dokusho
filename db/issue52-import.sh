#!/bin/zsh
# #52: run from the repository root on the user's Mac.
set -o pipefail
if [[ ! -f db/issue52-import.mjs ]]; then
  print -u2 'リポジトリのルートで実行してください。'
  exit 1
fi
unset DOKUSHO_ADMIN_DATABASE_URL
read -rs 'DOKUSHO_ADMIN_DATABASE_URL?Neon管理用の直接接続URL（dokusho-issue51-test）: ' || exit 1
echo
export DOKUSHO_ADMIN_DATABASE_URL
trap 'unset DOKUSHO_ADMIN_DATABASE_URL' EXIT
node db/issue52-import.mjs "$@"
