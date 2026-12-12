import { hvigor, type HvigorPlugin } from '@ohos/hvigor';
import { hapTasks, OhosPluginId, type OhosAppContext, type OhosHapContext } from '@ohos/hvigor-ohos-plugin';
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';

const runtimeBundle: HvigorPlugin = {
  pluginId: 't3-ohos-runtime-bundle',
  apply(node) {
    node.afterNodeEvaluate(() => {
      const module = node.getContext(OhosPluginId.OHOS_HAP_PLUGIN) as OhosHapContext;
      const compilation: string[] = [];
      module.targets((target) => {
        const name = target.getTargetName();
        compilation.push(`${name}@${name === 'ohosTest' ? 'OhosTestCompileArkTS' : 'CompileArkTS'}`);
      });
      node.registerTask({
        name: 't3RuntimeBundle',
        run() {
          execFileSync(process.execPath, [resolve(node.getNodePath(), '../runtime-bundle/build.ts')], { stdio: 'inherit' });
        },
        postDependencies: compilation,
      });
    });
  },
};

const unsignedHap: HvigorPlugin = {
  pluginId: 't3-ohos-unsigned-hap',
  apply(node) {
    hvigor.taskGraphResolved(() => {
      const app = hvigor.getRootNode().getContext(OhosPluginId.OHOS_APP_PLUGIN) as OhosAppContext;
      if (!hvigor.isCommandEntryTask('assembleHap')) return;
      const product = app.getBuildProfileOpt().app.products?.find((item) =>
        item.name === app.getCurrentProduct().getProductName());
      if (!product || product.signingConfig || app.getOverrides()?.signingConfig) return;
      // Hvigor's buildAppSkipSignHap option only applies to assembleApp.
      const module = node.getContext(OhosPluginId.OHOS_HAP_PLUGIN) as OhosHapContext;
      module.targets((target) => node.getTaskByName(`${target.getTargetName()}@SignHap`)?.setEnable(false));
    });
  },
};

export default { system: hapTasks, plugins: [runtimeBundle, unsignedHap] };
