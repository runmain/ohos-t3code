# T3 Code for HarmonyOS (`ohos-t3code`)

A native HarmonyOS client for **T3 Code**, built with ArkUI (ArkTS). Connect to your remote T3 Code servers and drive coding agents (Codex, Claude Code, Cursor, OpenCode, Antigravity, and more) directly from HarmonyOS devices.

## Key Features

- **Native HarmonyOS Architecture**: Native ArkUI interface backed by a dedicated Worker running the bundled `@t3tools/client-runtime`, keeping UI interactions smooth while reusing T3 Code's full protocol and state engine.
- **Flexible Remote Connections**: Connect via direct network, Relay, or pairing links, with multi-environment support.
- **End-to-End Mobile Workflow**:
  - **Threads & Composer** (`thread` / `composer`): Follow live agent turns, send prompts, and attach files.
  - **Files, Diffs & PRs** (`files` / `review` / `pullrequests`): Browse workspace files, review code changes, and inspect pull requests.
  - **Remote Terminal** (`terminal`): Interact with remote terminal sessions on the go.
  - **Usage & Settings** (`usage` / `settings`): Track usage, switch locales (i18n), and customize client preferences.

## Project Structure

- `entry/`: Main ArkUI application module (`features/`, `pages/`, `bridge/`, `workers/`, `platform/`).
- `runtime-bundle/`: Bundles `t3code`'s `client-runtime` for the ArkTS Worker and syncs i18n translations.
- `AppScope/`: App-level configuration and resources.

## Getting Started

### 1. Place Inside `t3code/apps/ohos`

This repository directly references `@t3tools/client-runtime`, `@t3tools/contracts`, `@t3tools/shared`, and `apps/mobile/src/i18n/translations` from the parent `t3code` monorepo. **Clone this repository into `apps/ohos` inside your `t3code` checkout.**

From the `t3code` repository root:

```sh
git clone https://github.com/runmain/ohos-t3code.git apps/ohos
```

### 2. Prerequisites

1. Install dependencies in the `t3code` root directory following its development guide.
2. Install DevEco Studio with **HarmonyOS SDK `26.0.0`** (used by the `default`, `preview`, and `release` products).
3. Create the local DevEco build profile inside `apps/ohos`:

```sh
cd apps/ohos
cp build-profile.template.json5 build-profile.json5
```

## Build & Package

### DevEco Studio

Open `t3code/apps/ohos` in DevEco Studio. Hvigor automatically builds the runtime bundle and syncs i18n resources before compiling ArkTS.

### Command Line (macOS)

```sh
d=/Applications/DevEco-Studio.app/Contents
DEVECO_SDK_HOME="$d/sdk" NODE_HOME="$d/tools/node" \
JAVA_HOME="$d/jbr/Contents/Home" \
"$d/tools/node/bin/node" "$d/tools/hvigor/bin/hvigorw.js" \
  --mode module -p module=entry@default -p product=default assembleHap
```

### Signing

- The template builds unsigned HAPs by default. To install on a device, configure signing in DevEco Studio and bind it to the target product (see `signing-template.json5` for required fields).
- Local `build-profile.json5`, signing files, DevEco state directories, and generated bundles are ignored by Git.
- The Node binary running Hvigor must match the architecture of the installed `esbuild` binary (use native ARM64 DevEco Node on Apple Silicon Macs).

## Runtime Checks

From `apps/ohos`, using a Node version supported by `t3code`:

```sh
# Sync i18n and build the runtime bundle
npm run build

# Run runtime unit tests
npm test

# Run TypeScript typecheck
npm run typecheck
```
