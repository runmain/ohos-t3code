import { TestRunner, abilityDelegatorRegistry } from '@kit.TestKit';
import { runSecurityContracts } from '../SecurityContracts';

export default class OpenHarmonyTestRunner implements TestRunner {
  onPrepare(): void {}
  onRun(): void {
    const delegator = abilityDelegatorRegistry.getAbilityDelegator();
    runSecurityContracts().then((): void => {
      void delegator.finishTest('C1, M2 and M5 adapter contracts passed', 0);
    }).catch((): void => {
      void delegator.finishTest('HarmonyOS adapter contracts failed', -1);
    });
  }
}
