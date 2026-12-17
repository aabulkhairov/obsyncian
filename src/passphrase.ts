// Remembers a passphrase the vault turned down, so the timer and the change
// signal stop retrying it (and reporting it) every cycle. Typing a different
// passphrase, or pressing "Sync now", tries again.
export class PassphraseGate {
  private rejected: string | null = null;

  // True while automatic syncs should not even try.
  blocks(passphrase: string): boolean {
    return this.rejected !== null && this.rejected === passphrase;
  }

  reject(passphrase: string): void {
    this.rejected = passphrase;
  }

  reset(): void {
    this.rejected = null;
  }

  get active(): boolean {
    return this.rejected !== null;
  }
}
