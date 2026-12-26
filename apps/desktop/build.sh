#!/bin/bash
# 只从固定清单构造可移动的应用，不打包本机配置、Git 目录、开发依赖或测试工作区。
set -euo pipefail
cd "$(dirname "$0")/../.."
[[ $(uname -sm) == 'Darwin arm64' ]] || { echo '需要 Apple Silicon macOS 和 Xcode 命令行工具' >&2; exit 1; }
version=$(node -p 'require("./package.json").version')
node_version=24.24.0
archive="node-v$node_version-darwin-arm64.tar.gz"
sha=a729e07b7a04780eaf657544ab0a6d6c25a64a06f835cbc4caf50d9fe4126e14
work=$(mktemp -d "${TMPDIR:-/tmp}/pi-workbench-build.XXXXXXXX")
# 清理范围只限本次 mktemp 的构建目录；失败时不覆盖已验收的安装包。
trap 'rm -rf -- "$work"' EXIT
if [[ -n ${PW_NODE_ARCHIVE:-} ]]; then
  cp "$PW_NODE_ARCHIVE" "$work/$archive"
else
  curl --proto '=https' --fail --show-error --silent --max-time 180 "https://nodejs.org/dist/v$node_version/$archive" -o "$work/$archive"
fi
(cd "$work" && printf '%s  %s\n' "$sha" "$archive" | shasum -a 256 -c -)
app="$work/Pi Workbench.app"
res="$app/Contents/Resources"
site="$res/runtime"
mkdir -p "$app/Contents/MacOS" "$res/bin" "$site/apps/web" "$site/packages"
tar -xzf "$work/$archive" -C "$res" --strip-components=1 "node-v$node_version-darwin-arm64/bin/node" "node-v$node_version-darwin-arm64/LICENSE"
mv "$res/LICENSE" "$res/Node-LICENSE.txt"
cp package.json pnpm-lock.yaml pnpm-workspace.yaml LICENSE "$site/"
# 在包内重新铺设冻结的生产依赖，不复制有绝对路径的 pnpm 开发链接，也不运行第三方安装脚本。
(cd "$site" && corepack pnpm install --prod --frozen-lockfile --ignore-scripts --config.node-linker=hoisted --config.package-import-method=copy)
rm -f "$site/node_modules/.modules.yaml" "$site/node_modules/.pnpm-workspace-state-v1.json" "$site/pnpm-lock.yaml" "$site/pnpm-workspace.yaml"
mkdir -p "$site/apps/server" "$site/packages/protocol"
cp apps/server/*.ts "$site/apps/server/"
cp packages/protocol/index.ts packages/protocol/feedback.ts "$site/packages/protocol/"
cp -R apps/web/dist "$site/apps/web/"
cp apps/desktop/Info.plist "$app/Contents/Info.plist"
plutil -replace CFBundleShortVersionString -string "$version" "$app/Contents/Info.plist"
plutil -replace CFBundleVersion -string "$version" "$app/Contents/Info.plist"
swift apps/desktop/Icon.swift "$work/Workbench.iconset"
iconutil -c icns "$work/Workbench.iconset" -o "$res/Workbench.icns"
xcrun swiftc -swift-version 5 -parse-as-library -O -target arm64-apple-macos14.5 apps/desktop/Workbench.swift -o "$app/Contents/MacOS/Workbench"
# 本地 ad-hoc 签名只供完整性校验，不等同于 Developer ID 签名或 Apple 公证。
codesign --force --sign - "$app"
codesign --verify --strict --deep "$app"
mkdir -p dist
out=$(mktemp -d "dist/mac-$version-XXXXXXXX")
zip="Pi-Workbench-$version-macOS-arm64.zip"
ditto -c -k --keepParent --norsrc "$app" "$out/$zip"
(cd "$out" && shasum -a 256 "$zip" > "$zip.sha256")
mv "$app" "$out/"
printf 'macOS: %s/%s\n' "$PWD" "$out"
