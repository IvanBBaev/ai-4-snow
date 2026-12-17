// The passphrase reader (B-913; OD-53 I4-U9, OD-77 E17-Q8): the controlling terminal only, /dev/tty opened for one
// prompt with echo off; never argv, the environment or stdin. bin.ts wires it as CliDeps.readSecret, loaded on first
// use; tests replace that seam and never reach a terminal. Windows' console (CONIN$) is B-992's: story-v1 refuses there.
import { openSync, writeSync } from "node:fs";
import { ReadStream } from "node:tty";
import { InputError, UsageError } from "../errors.js";
import { WINDOWS_REFUSAL } from "./terminal.js";

export interface PassphraseApi {
  /** Reads a passphrase from the person's terminal without echo; refuses when there is no terminal. */
  readPassphrase(prompt: string): Promise<string>;
}

/** The most a passphrase holds, in bytes. */
export const MAX_BYTES = 1024;

export type LineState = "done" | "cancel" | "too-long" | null;

/**
 * One line typed with echo off, edited as a terminal's own line editing would: Enter ends it, Backspace erases a
 * character (all its UTF-8 bytes), Ctrl-U the line, Ctrl-C (or Ctrl-D on an empty line) cancels; other control keys
 * and escape sequences (the arrows) are skipped. Its one buffer is zeroed when taken or dropped.
 */
export class LineEditor {
  private readonly bytes = Buffer.alloc(MAX_BYTES);
  private length = 0;
  /** 1 after ESC; 2 inside a CSI or SS3 sequence, until its final byte. */
  private escape: 0 | 1 | 2 = 0;

  feed(chunk: Uint8Array): LineState {
    for (const byte of chunk) {
      if (this.escape === 1) {
        this.escape = byte === 0x5b || byte === 0x4f ? 2 : 0;
        continue;
      }
      if (this.escape === 2) {
        if (byte >= 0x40 && byte <= 0x7e) this.escape = 0;
        continue;
      }
      if (byte === 0x1b) this.escape = 1;
      else if (byte === 0x0d || byte === 0x0a) return "done";
      else if (byte === 0x03 || (byte === 0x04 && this.length === 0)) return "cancel";
      else if (byte === 0x7f || byte === 0x08) {
        while (this.length > 0) {
          this.length -= 1;
          const erased = this.bytes[this.length]!;
          this.bytes[this.length] = 0;
          if ((erased & 0xc0) !== 0x80) break;
        }
      } else if (byte === 0x15) this.wipe();
      else if (byte >= 0x20) {
        if (this.length >= MAX_BYTES) return "too-long";
        this.bytes[this.length++] = byte;
      }
    }
    return null;
  }

  /** The line, and the buffer zeroed. */
  take(): string {
    const text = this.bytes.subarray(0, this.length).toString("utf8");
    this.wipe();
    return text;
  }

  wipe(): void {
    this.bytes.fill(0);
    this.length = 0;
  }
}

export const readPassphrase: PassphraseApi["readPassphrase"] = (prompt) => {
  if (process.platform === "win32") return Promise.reject(new UsageError(WINDOWS_REFUSAL));
  let fd: number;
  try {
    fd = openSync("/dev/tty", "r+");
  } catch {
    return Promise.reject(new UsageError("no controlling terminal: the passphrase is read only from the person's own terminal"));
  }
  return new Promise<string>((resolve, reject) => {
    const input = new ReadStream(fd);
    const editor = new LineEditor();
    let settled = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      input.off("data", onData);
      input.off("error", onError);
      try {
        input.setRawMode(false);
        writeSync(fd, "\n");
      } catch {
        /* the terminal is gone: nothing to restore */
      }
      // The stream owns the descriptor and closes it.
      input.destroy();
      if (error) {
        editor.wipe();
        reject(error);
      } else resolve(editor.take());
    };
    const onData = (chunk: Buffer): void => {
      const state = editor.feed(chunk);
      chunk.fill(0);
      if (state === "done") finish(null);
      else if (state === "cancel") finish(new UsageError("the passphrase prompt was cancelled: nothing was done"));
      else if (state === "too-long") finish(new InputError(`the passphrase is longer than ${MAX_BYTES} bytes`));
    };
    const onError = (error: Error): void => finish(new UsageError(`the terminal could not be read (${error.message})`));
    try {
      input.setRawMode(true);
      writeSync(fd, prompt);
    } catch (error) {
      finish(new UsageError(`the terminal could not be set up (${(error as Error).message})`));
      return;
    }
    input.on("data", onData);
    input.on("error", onError);
  });
};
