#!/bin/bash
# 仅由 accept:mac 在 Web 构建、隔离测试和依赖审计通过后调用。以本次打包回执选择产物，
# 不按目录时间猜测版本；从 ZIP 重新解压，确保开发机上的链接和残留文件不能掩盖漏打包。
set -euo pipefail
cd "$(dirname "$0")/.."
qa=$(mktemp -d "${TMPDIR:-/tmp}/pw-accept.XXXXXXXX")
trap 'rm -rf -- "$qa"' EXIT
bash apps/desktop/build.sh | tee "$qa/build.log"
out=$(awk '/^macOS: / {sub(/^macOS: /, ""); print}' "$qa/build.log")
[[ $out == "$PWD"/dist/mac-* && -d $out ]] || { echo '无法确定本次构建目录' >&2; exit 1; }
(cd "$out" && shasum -a 256 -c ./*.zip.sha256)
ditto -xk "$out"/*.zip "$qa"
node tests/desktop.mjs "$qa/Pi Workbench.app"
