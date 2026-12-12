#!/usr/bin/env bash
set -euo pipefail

die() { printf '错误：%s\n' "$*" >&2; exit 1; }

usage() {
  cat <<'HELP'
用法: build.sh [--deploy]
  无参数      构建 default/debug HAP，不访问设备。
  --deploy    验签后覆盖安装到唯一在线的 USB 手机，启动并检查前台状态。

可选路径: DEVECO_HOME（安装目录或 macOS .app）、DEVECO_SDK_HOME、
NODE_HOME、JAVA_HOME、HVIGORW、HDC、HAP_SIGN_TOOL（jar）。部署需要 jq 和 unzip。
HELP
}

deploy=false
(( $# <= 1 )) || { usage >&2; exit 2; }
case "${1-}" in
  '') ;;
  --deploy) deploy=true ;;
  -h|--help) usage; exit 0 ;;
  *) usage >&2; exit 2 ;;
esac

cd -- "$(dirname -- "$0")"
[[ -f build-profile.json5 ]] || die '请先按 apps/ohos/README.md 创建本地 build-profile.json5。'

studio=${DEVECO_HOME:-}
if [[ -z $studio ]]; then
  for root in /Applications/DevEco-Studio.app "$HOME/Applications/DevEco-Studio.app" \
              /opt/deveco-studio /opt/DevEco-Studio "$HOME/deveco-studio"; do
    if [[ -d $root ]]; then studio=$root; break; fi
  done
fi
[[ ! -d $studio/Contents ]] || studio=$studio/Contents

# Explicit overrides take precedence over bundled tools and PATH.
tool() {
  local path=$1
  if [[ -z $path ]]; then
    path=$2
    if [[ ! -x $path ]]; then path=$(command -v "$3" || :); fi
  fi
  [[ -f $path && -x $path ]] || die "找不到 $3，请设置 $4。"
  printf '%s\n' "$path"
}

export DEVECO_SDK_HOME=${DEVECO_SDK_HOME:-"$studio/sdk"}
[[ -d $DEVECO_SDK_HOME ]] || die '找不到 SDK，请设置 DEVECO_SDK_HOME。'
hvigor=$(tool "${HVIGORW:-}" "$studio/tools/hvigor/bin/hvigorw" hvigorw HVIGORW)
node=$(tool "${NODE_HOME:+$NODE_HOME/bin/node}" "$studio/tools/node/bin/node" node NODE_HOME)
jbr=$studio/jbr
[[ ! -d $jbr/Contents/Home ]] || jbr=$jbr/Contents/Home
java=$(tool "${JAVA_HOME:+$JAVA_HOME/bin/java}" "$jbr/bin/java" java JAVA_HOME)
export NODE_HOME=${node%/bin/node} JAVA_HOME=${java%/bin/java}

umask 077
tmp=$(mktemp "${TMPDIR:-/tmp}/t3-ohos.XXXXXXXXXXXX")
trap 'rm -f -- "$tmp" "$tmp.hap" "$tmp.cer" "$tmp.p7b" "$tmp.json"' EXIT
trap 'exit 130' INT TERM HUP

echo '构建 entry@default (debug)…'
# Never echo raw signing diagnostics. Keep only task status and numeric error codes.
status=$("$hvigor" --mode module -p module=entry@default -p product=default -p buildMode=debug \
  assembleHap --no-daemon --no-incremental 2>&1 | awk '
    /Finished :entry:default@SignHap/ { print "signed" }
    /ERROR/ && match($0, /[0-9]{8} [[:alpha:]]+ Error/) { print "Hvigor: " substr($0, RSTART, 8) > "/dev/stderr" }
    /00303074/ { print "签名 Profile 与应用包名不匹配。" > "/dev/stderr" }
    /Cannot find module|Cannot find package/ { print "请检查仓库依赖是否已安装。" > "/dev/stderr" }
  ') || die 'Hvigor 构建失败，请检查 .hvigor/outputs/build-logs/build.log。'

# A previous signed HAP may still exist when this build skips signing.
prefix=$PWD/entry/build/default/outputs/default/entry-default
hap=$prefix-${status:-unsigned}.hap
[[ -s $hap && ! -L $hap && -n $(find "$hap" -newer "$tmp" -print) ]] ||
  die '未找到本轮构建的新 HAP，拒绝使用旧产物。'
if [[ $status == signed ]]; then
  echo "已签名 HAP：$hap"
else
  echo "未签名 HAP：$hap"
  if $deploy; then die '请在 DevEco 中为 default 产品绑定调试签名。'; fi
fi
$deploy || exit 0

# Verify and install a private snapshot even if the IDE rebuilds concurrently.
cp "$hap" "$tmp.hap" || die '无法暂存本轮签名 HAP。'
bundle=com.liuliu.t3code
tools=$DEVECO_SDK_HOME/default/openharmony/toolchains
hdc=$(tool "${HDC:-}" "$tools/hdc" hdc HDC)
signer=${HAP_SIGN_TOOL:-"$tools/lib/hap-sign-tool.jar"}
[[ -r $signer ]] || die '找不到 hap-sign-tool.jar，请设置 HAP_SIGN_TOOL。'
for cmd in jq unzip; do command -v "$cmd" >/dev/null || die "部署需要 $cmd。"; done

usb_target() {
  "$hdc" list targets -v 2>/dev/null | awk '
    $2 == "USB" && $3 == "Connected" { id=$1; n++ }
    END { if (n != 1) exit 1; print id }
  '
}

target=$(usb_target) || die '请连接并授权一台 USB 手机，确保只有一台 USB 设备在线。'
device() { "$hdc" -t "$target" "$@" 2>/dev/null; }
kind=$(device shell param get const.product.devicetype | tr -d '[:space:]') || die '无法确认 USB 设备类型。'
[[ $kind == phone ]] || die 'USB 目标不是手机。'

"$java" -jar "$signer" verify-app -inFile "$tmp.hap" -outCertChain "$tmp.cer" \
  -outProfile "$tmp.p7b" >/dev/null 2>&1 || die 'HAP 验签失败。'
[[ -s $tmp.cer && -s $tmp.p7b ]] || die '签名证书或 Profile 缺失。'
unzip -p "$tmp.hap" module.json 2>/dev/null | jq -e --arg bundle "$bundle" '
  .app.bundleName == $bundle and .app.debug == true and
  .module.name == "entry" and .module.mainElement == "EntryAbility"
' >/dev/null 2>&1 || die 'HAP 不是预期的调试应用或入口。'

"$java" -jar "$signer" verify-profile -inFile "$tmp.p7b" -outFile "$tmp.json" \
  >/dev/null 2>&1 || die 'Profile 验签失败。'
udid=$(device shell bm get -u | tr -d '\r' | awk 'NF==1 && length($1)==64 && $1 ~ /^[[:xdigit:]]+$/ {print $1}') ||
  die '无法读取设备授权信息。'
[[ ${#udid} == 64 ]] || die '无法确认设备 UDID，请检查 USB 调试授权。'
jq -eR --slurpfile profile "$tmp.json" --arg bundle "$bundle" '
  ascii_downcase as $id | $profile[0] |
  .verifiedPassed == true and (.content |
    .type == "debug" and .["bundle-info"]["bundle-name"] == $bundle and
    (.validity | (.["not-before"] | type) == "number" and (.["not-after"] | type) == "number" and
      .["not-before"] <= now and now < .["not-after"]) and
    (.["debug-info"] | .["device-id-type"] == "udid" and
      any(.["device-ids"][]; ascii_downcase == $id)))
' <<<"$udid" >/dev/null 2>&1 || die '请检查调试 Profile 的包名、有效期和手机授权。'
echo '签名、应用和设备授权检查通过。'

current=$(usb_target) || die '无法复核唯一的 USB 目标，已取消安装。'
[[ $current == "$target" ]] || die 'USB 目标已改变，已取消安装。'
receipt=$(device install -r "$tmp.hap") && [[ $receipt == *'install bundle successfully.'* ]] ||
  die '覆盖安装失败，请检查手机提示和调试签名。'
device shell bm dump -n "$bundle" | sed -n '/^{/,$p' | jq -e --arg bundle "$bundle" '
  .name == $bundle and any(.hapModuleInfos[]; .moduleName == "entry" and .mainAbility == "EntryAbility")
' >/dev/null 2>&1 || die '安装命令已返回成功，但未查到对应的应用入口。'
echo "安装成功：$bundle"

receipt=$(device shell aa start -b "$bundle" -m entry -a EntryAbility) &&
  [[ $receipt == *'start ability successfully.'* ]] || die '启动 EntryAbility 失败。'
foreground() {
  device shell aa dump -a | awk -v name="#[#$bundle:entry:EntryAbility]" '
    $1 == "Mission" && $2 == "ID" { ours=index($0, name) }
    ours && $1 == "state" && $2 == "#FOREGROUND" { found=1 }
    END { exit !found }
  '
}
# aa start acknowledges the request before the foreground transition completes.
deadline=$((SECONDS + 6))
while (( SECONDS < deadline )); do
  if pid=$(device shell pidof "$bundle" | tr -d '\r') && [[ $pid =~ ^[0-9]+$ ]] && foreground; then
    echo '部署成功：EntryAbility 已在前台运行。'
    exit 0
  fi
  sleep 0.25
done
die '启动后未确认进程和前台状态，请检查屏幕锁定状态及应用日志。'
