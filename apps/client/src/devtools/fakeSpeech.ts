// Test helper: a fake SpeechRecognition that records instances and lets a test fire results, ends and errors.
type Handler = ((ev: any) => void) | null;

export class FakeRecognition {
  static instances: FakeRecognition[] = [];
  /** When set, start() throws, like a browser that refuses to start. */
  static failStart = false;
  continuous = false;
  interimResults = false;
  lang = '';
  onresult: Handler = null;
  onend: Handler = null;
  onerror: Handler = null;
  onstart: Handler = null;
  starts = 0;
  stops = 0;
  constructor() {
    FakeRecognition.instances.push(this);
  }
  start() {
    if (FakeRecognition.failStart) throw new Error('refused');
    this.starts++;
  }
  stop() {
    this.stops++;
    queueMicrotask(() => this.onend?.({}));
  }
  abort() {
    this.stop();
  }
  /** Fire a result event; each entry is [transcript, isFinal]. */
  say(...parts: [string, boolean][]) {
    const results = parts.map(([t, f]) => Object.assign([{ transcript: t, confidence: 1 }], { isFinal: f }));
    this.onresult?.({ resultIndex: 0, results });
  }
  end() {
    this.onend?.({});
  }
  fail(error: string) {
    this.onerror?.({ error });
  }
  static reset() {
    FakeRecognition.instances = [];
    FakeRecognition.failStart = false;
  }
  static get last() {
    return FakeRecognition.instances[FakeRecognition.instances.length - 1]!;
  }
}
