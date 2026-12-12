import type { NativeSocket, SocketEvents } from '../bridge/HostTypes';
export function createRuntimeSocket(
  connect: (url: string, headers: Object, events: SocketEvents) => NativeSocket,
): (url: string, options?: Object) => Object;
