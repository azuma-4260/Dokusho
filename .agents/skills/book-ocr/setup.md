# Apple Silicon Macで環境を復元する

モデル取得時だけネットワークを使う。書籍画像を渡さない。下記は初回用。既存環境は不足した部分だけを補う。作業先は原稿を含まない専用ディレクトリにする。

```sh
export HOME_OCR="$HOME/Library/Caches/Dokusho/ocr-v1"
mkdir -p "$HOME_OCR"
(
set -e
cd "$HOME_OCR"
git clone https://github.com/ndl-lab/ndlocr-lite.git doku-ndl25
git -C doku-ndl25 checkout --detach 339d8e458774f8f63b833135df16ccae500eb04a
uv venv --python 3.12 doku-n25
uv pip install --python doku-n25/bin/python -r doku-ndl25/requirements.txt
uv venv --python 3.12 doku-y25
uv pip install --python doku-y25/bin/python yomitoku==0.16.3
mkdir -p doku-local25/KotaroKinoshita
export HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_XET=1
for name in text-detector-dbnet-v2_1 text-recognizer-parseq-tiny-dynw-v5 layout-parser-rtdtrv2-v2 table-structure-recognizer-rtdtrv2-open-beta
do
  repo="KotaroKinoshita/yomitoku-$name"
  doku-y25/bin/python -c 'import sys; from huggingface_hub import hf_hub_download; hf_hub_download(sys.argv[1],"model.safetensors",local_dir="doku-local25/"+sys.argv[1])' "$repo"
done
)
```

本番前に架空のPNGで両方の出力を確認する。YomiTokuはモデルをローカルディレクトリから直接読む。取得に失敗したら当該モデルを確認し、オンラインのまま原稿を処理しない。
