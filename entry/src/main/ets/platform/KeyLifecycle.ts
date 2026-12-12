interface KeyFailure { code?: number }

export async function keyExists(lookup: () => Promise<boolean>): Promise<boolean> {
  try { return await lookup(); }
  catch (error) {
    if ((error as KeyFailure).code === 12000011) return false;
    throw new Error('Secure key lookup is unavailable');
  }
}

export class KeyLifecycle {
  private pending: Map<string, Promise<void>> = new Map();

  ensure(alias: string, lookup: () => Promise<boolean>, generate: () => Promise<void>): Promise<void> {
    const pending = this.pending.get(alias);
    if (pending !== undefined) return pending;
    const operation = (async (): Promise<void> => {
      if (await keyExists(lookup)) return;
      await generate();
    })().finally((): void => { this.pending.delete(alias); });
    this.pending.set(alias, operation);
    return operation;
  }
}

export const secureKeys: KeyLifecycle = new KeyLifecycle();
