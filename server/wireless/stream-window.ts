// A matching metadata message is the ordered boundary between two streams
// on the same socket. Version 1 phones only provide an ordered meta marker.
export class StreamWindow {
  private id = 0;
  private active = false;
  private ready = false;
  constructor(private readonly versioned: boolean) {}
  start() {
    this.active = true;
    this.ready = false;
    return ++this.id;
  }
  owns(id: unknown) { return this.active && (!this.versioned || this.id === id); }
  acceptMeta(id: unknown) {
    if (!this.owns(id)) return false;
    this.ready = true;
    return true;
  }
  canForward() { return this.active && this.ready; }
  stop() { this.active = this.ready = false; }
}
