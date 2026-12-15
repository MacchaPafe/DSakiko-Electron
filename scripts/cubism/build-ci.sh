#!/usr/bin/env bash
# 在 Linux x64 上链接一份供两端使用的核心。只缓存公开的编译工具链。
set -euo pipefail
cd "$(dirname "$0")/../.."

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
cache="${RUNNER_TEMP:?}/wasi-sdk-35.tar.gz"

download() {
  curl --fail --location --silent --show-error --retry 3 --max-time 300 "$1" -o "$2"
}

verify() {
  echo "$1  $2" | sha256sum --check -
}

if [[ ! -f "$cache" ]]; then
  download https://github.com/WebAssembly/wasi-sdk/releases/download/wasi-sdk-35/wasi-sdk-35.0-x86_64-linux.tar.gz "$cache"
fi
verify 92848e3c1e3ba924d88489232ab916af7e7ff143ae9dd5f0e437ee0ba4e88d72 "$cache"
tar -xzf "$cache" --strip-components=1 -C "$work"

download https://cubism.live2d.com/sdk-unity/bin/CubismSdkForUnity-5-r.4.2.unitypackage "$work/core.unitypackage"
verify 65af0aa2745ffb93f4f846621acfce1df6f27735f4f6dac5ee9bbff12a4d4e8c "$work/core.unitypackage"
PATH="$work/bin:$PATH" python3 scripts/cubism/build.py "$work/core.unitypackage" \
  "$work/share/wasi-sysroot" \
  "$work/lib/clang/23/lib/wasm32-unknown-wasip1/libclang_rt.builtins.a"
