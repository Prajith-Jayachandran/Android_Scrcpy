// Each callback belongs to just one decoder instance. Revoke before closing it.
export class DecoderLease {
  private generation = 0;
  private retry?: ReturnType<typeof setTimeout>;
  invalidate() {
    this.generation++;
    clearTimeout(this.retry);
    this.retry = undefined;
  }
  acquire() {
    this.invalidate();
    const id = this.generation;
    const current = () => this.generation === id;
    return {
      current,
      retry: (action: () => void) => {
        if (!current() || this.retry !== undefined) return;
        this.retry = setTimeout(() => {
          this.retry = undefined;
          if (current()) action();
        }, 0);
      }
    };
  }
}
