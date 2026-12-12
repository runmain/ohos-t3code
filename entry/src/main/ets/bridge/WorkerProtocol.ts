import type { RuntimeCommand, RuntimeEvent, DeveloperEvent } from './BridgeMessages';
import type { Connections } from '../workers/t3-runtime';

export interface CommandCancellation {
  readonly aborted: boolean;
  addEventListener(type: string, listener: () => void, options?: Object): void;
  removeEventListener(type: string, listener: () => void): void;
  abort(): void;
}

export async function dispatchRuntimeCommand(connection: Connections, command: RuntimeCommand,
  post: (event: RuntimeEvent) => void, controllers: Map<number, CommandCancellation>,
  cancellation: () => CommandCancellation): Promise<void> {
  const result: RuntimeEvent = { type: 'DONE', id: command.id };
  const value = command.value ?? '';
  try {
    switch (command.type) {
      case 'NETWORK': connection.network(command.network ?? 'unknown', value); break;
      case 'ACTIVITY': connection.activity(command.enabled === true, command.time ?? 0); break;
      case 'PAIR': result.value = await connection.pair(value, command.extra ?? ''); break;
      case 'RETRY': await connection.retry(value); break;
      case 'REMOVE': await connection.remove(value); break;
      case 'ENABLE': await connection.setEnabled(value, command.enabled === true); break;
      case 'REFRESH': await connection.refresh(); break;
      case 'MEASURE': result.latency = await connection.measure(value); break;
      case 'AUTH_BEGIN': result.value = await connection.beginAuth(value); break;
      case 'AUTH_CALLBACK': await connection.finishAuth(value, command.extra ?? '', command.ticket ?? ''); break;
      case 'AUTH_CANCEL': await connection.cancelAuth(); break;
      case 'SIGN_OUT': await connection.signOut(); break;
      case 'CHAT':
        if (command.chat === undefined) throw new Error('Missing chat command');
        result.value = await connection.chat(command.chat, (snapshot: string): void => post({ type: 'THREAD', value: snapshot }));
        break;
      case 'DEVELOPER': {
        if (command.developer === undefined || command.id === undefined) throw new Error('Missing developer command');
        const controller = cancellation();
        controllers.set(command.id, controller);
        try {
          result.value = await connection.developer(command.developer, (event: DeveloperEvent): void =>
            post({ type: 'DEVELOPER_EVENT', id: command.id, developerEvent: event }), controller);
        } finally { controllers.delete(command.id); }
        break;
      }
      case 'DEVELOPER_CANCEL':
        if (command.developerId === undefined) throw new Error('Missing cancellation ID');
        controllers.get(command.developerId)?.abort();
        break;
      default: throw new Error('Unsupported runtime command');
    }
  } catch (error) {
    result.type = 'ERROR';
    // Native/provider errors may include URLs or credentials. Only publish this fixed message.
    result.message = 'Connection operation failed. Try again.';
  }
  if (command.id !== undefined) post(result);
}
