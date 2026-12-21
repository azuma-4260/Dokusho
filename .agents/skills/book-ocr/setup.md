# Apple Silicon Macで環境を復元する

プログラムとモデルの取得時にネットワークを使う。実行先は原稿を含まない専用ディレクトリにする。最初にリポジトリ直下で環境を確認する。実行ファイルの欠落やモデルの読み込み失敗はここで分かる。

```sh
python3 .agents/skills/book-ocr/scripts/ocr.py --check-environment
```

以下は初回用。実行ファイルやモデルだけが欠けた場合は該当する手順を実行する。一時フォルダの中身が部分的に消えていた場合は、既定の保存先に環境を作る。YomiToku 0.16.3は、Apple SiliconのCPUで架空の画像を処理できたPyTorch 2.15.0とtorchvision 0.29.2の組み合わせを使う。PyTorch 2.16.0では `bad err=11 in Xbyak::Error` で停止した。

```sh
export HOME_OCR="$HOME/Library/Application Support/Dokusho/ocr-v1"
mkdir -p "$HOME_OCR"
(
set -e
cd "$HOME_OCR"
git clone https://github.com/ndl-lab/ndlocr-lite.git doku-ndl25
git -C doku-ndl25 checkout --detach 339d8e458774f8f63b833135df16ccae500eb04a
uv venv --python 3.12 doku-n25
uv pip install --python doku-n25/bin/python -r doku-ndl25/requirements.txt
uv venv --python 3.12 doku-y25
uv pip install --python doku-y25/bin/python yomitoku==0.16.3 torch==2.15.0 torchvision==0.29.2
mkdir -p doku-local25/KotaroKinoshita
export HF_HUB_DISABLE_TELEMETRY=1 HF_HUB_DISABLE_XET=1
for name in text-detector-dbnet-v2_1 text-recognizer-parseq-tiny-dynw-v5 layout-parser-rtdtrv2-v2 table-structure-recognizer-rtdtrv2-open-beta
do
  repo="KotaroKinoshita/yomitoku-$name"
  doku-y25/bin/python -c 'import sys; from huggingface_hub import hf_hub_download; hf_hub_download(sys.argv[1],"model.safetensors",local_dir="doku-local25/"+sys.argv[1])' "$repo"
done
)
```

取得後は `--check-environment` を再実行する。YomiTokuはモデルをローカルディレクトリから直接読む。事前確認が失敗したときは表示されたログを調べる。既存のYomiToku環境がPyTorch 2.16.0なら、上の版指定付きの `uv pip install` を同じ仮想環境に対して実行してから再確認する。
