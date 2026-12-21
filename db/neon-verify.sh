#!/bin/zsh
# Execute from the repository root on the user's network-enabled Mac.
set -o pipefail
if ! command -v pg_dump >/dev/null || ! pg_dump --version | grep -q '18\.'; then
  export PATH="$(brew --prefix postgresql@18)/bin:$PATH"
fi
if [[ ! -f db/neon-verify.mjs ]]; then
  print -u2 'リポジトリのルートで実行してください。'
  exit 1
fi
mkdir -p work/issue51 || exit 1
unset DOKUSHO_ADMIN_DATABASE_URL
read -rs 'DOKUSHO_ADMIN_DATABASE_URL?Neon管理用の直接接続URL: ' || exit 1
echo
export DOKUSHO_ADMIN_DATABASE_URL
trap 'unset DOKUSHO_ADMIN_DATABASE_URL' EXIT
node db/neon-verify.mjs 2>&1 | tee work/issue51/neon-verify.log
