import { Want } from '@kit.AbilityKit';
import { ConnectionLink, routeWant } from './ConnectionLinks';

export function readConnectionWant(want: Want): ConnectionLink | undefined {
  return want.uri === undefined ? undefined : routeWant(want.uri);
}
