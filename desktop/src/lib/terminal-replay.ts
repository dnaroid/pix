import {
  appendTerminalOutput, decodeBase64Bytes,
  type PackageTerminalExitEvent, type PackageTerminalOutputEvent,
  type PackageTerminalSnapshot, type PackageTerminalView,
} from "./package-scripts";

type TerminalEvent = PackageTerminalOutputEvent | PackageTerminalExitEvent;

/** The native snapshot and live events use the same end-exclusive byte clock. */
export class TerminalReplay {
  private decoder = new TextDecoder();
  private position: number | undefined;
  private ended = false;

  restore(snapshot: PackageTerminalSnapshot, events: readonly TerminalEvent[]): PackageTerminalView {
    this.position = snapshot.outputPosition;
    this.ended = snapshot.status !== "running";
    let view = {
      ...snapshot,
      outputBase64: "",
      output: this.decoder.decode(decodeBase64Bytes(snapshot.outputBase64), { stream: !this.ended }),
    };
    for (const event of events) {
      if (event.terminalId !== snapshot.id || this.ended) continue;
      if ("dataBase64" in event) {
        if (event.outputPosition === undefined || this.position === undefined) continue;
        view.output = appendTerminalOutput(view.output, this.append(event));
      } else {
        view = { ...view, ...event, output: appendTerminalOutput(view.output, this.finish()) };
      }
    }
    return view;
  }

  append(event: PackageTerminalOutputEvent): string {
    if (this.ended) return "";
    const end = event.outputPosition;
    if (end !== undefined && this.position !== undefined && end <= this.position) return "";
    const bytes = decodeBase64Bytes(event.dataBase64);
    const skip = end === undefined || this.position === undefined ? 0 : this.position + bytes.length - end;
    if (skip < 0) throw new Error("Missing terminal output. Refresh the terminal list.");
    this.position = end;
    return this.decoder.decode(bytes.subarray(skip), { stream: true });
  }

  finish(): string {
    if (this.ended) return "";
    this.ended = true;
    return this.decoder.decode();
  }
}

/** Only buffer across the IPC round trip. Never let a slow listing grow an unbounded queue. */
export class TerminalSnapshotInbox {
  private events: TerminalEvent[] = [];
  private remaining = 1024 * 1024;

  accept(event: TerminalEvent): void {
    this.remaining -= 64 + ("dataBase64" in event ? event.dataBase64.length : 0);
    if (this.remaining >= 0) this.events.push(event);
  }

  restore(snapshot: PackageTerminalSnapshot, streams: Map<string, TerminalReplay>): PackageTerminalView {
    if (this.remaining < 0) throw new Error("Terminal output exceeded the replay buffer. Refresh the terminal list.");
    const stream = new TerminalReplay();
    const view = stream.restore(snapshot, this.events);
    streams.set(snapshot.id, stream);
    return view;
  }
}
