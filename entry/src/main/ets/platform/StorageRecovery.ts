export type CredentialFile = 'catalog.enc' | 'cloud.enc';
export type StorageFailureKind = 'unavailable' | 'reset-required';

export class StorageAccessError extends Error {
  readonly file: CredentialFile;
  readonly kind: StorageFailureKind;

  constructor(file: CredentialFile, kind: StorageFailureKind) {
    super('Saved credentials could not be opened');
    this.file = file;
    this.kind = kind;
  }
}
