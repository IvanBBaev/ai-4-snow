// The passphrase reader (B-913; OD-53 I4-U9, OD-77 E17-Q8): the controlling terminal only, /dev/tty opened for one
// prompt with echo off; never argv, the environment or stdin. bin.ts wires it as CliDeps.readSecret, loaded on first
// use; tests replace that seam and never reach a terminal. Windows' console (CONIN$) is B-992's: story-v1 refuses there.
import { openSync, writeSync } from "node:fs";
import { ReadStream } from "node:tty";
import { InputError, UsageError } from "../errors.js";
import { WINDOWS_REFUSAL } from "./terminal.js";

export interface ReadOptions {
  /**
   * The prompt shows a secret (a generated passphrase): it goes on the terminal's alternate screen, which is cleared and
   * left however the prompt ends, so neither the main screen nor its scrollback keeps it.
   */
  alternateScreen?: boolean;
}

export interface PassphraseApi {
  /** Reads a passphrase from the person's terminal without echo; refuses when there is no terminal. */
  readPassphrase(prompt: string, options?: ReadOptions): Promise<string>;
}

/** The most a passphrase holds, in bytes. */
export const MAX_BYTES = 1024;

/** Enters the alternate screen (the cursor saved) and clears it; clears it and leaves it (the cursor restored). */
export const ENTER_ALTERNATE = "\x1b[?1049h\x1b[H\x1b[2J";
export const LEAVE_ALTERNATE = "\x1b[H\x1b[2J\x1b[?1049l";

export type LineState = "done" | "cancel" | "too-long" | null;

/**
 * Where the editor is in an escape sequence: none; after ESC; inside a CSI or SS3 sequence, until its final byte; inside
 * a string (OSC, DCS, APC, PM, SOS: a terminal's reply to a query), until BEL or ESC \; after ESC inside such a string.
 */
type EscapeState = "none" | "escape" | "sequence" | "string" | "string-escape";

/** The bytes after ESC that open a string: ] (OSC), P (DCS), _ (APC), ^ (PM), X (SOS). */
const STRING_STARTS = new Set([0x5d, 0x50, 0x5f, 0x5e, 0x58]);

/** What follows ESC: a CSI or SS3 sequence, a string, ESC again, or (a two-byte escape such as Alt and a key) no more. */
const escapeAfter = (byte: number): EscapeState =>
  byte === 0x5b || byte === 0x4f ? "sequence" : STRING_STARTS.has(byte) ? "string" : byte === 0x1b ? "escape" : "none";

/**
 * One line typed with echo off, edited as a terminal's own line editing would: Enter ends it, Backspace erases a
 * character (all its UTF-8 bytes), Ctrl-U the line, Ctrl-C (anywhere) or Ctrl-D on an empty line cancels; other control
 * keys, escape sequences (the arrows) and strings (a reply to a colour or clipboard query) are skipped. The line must be
 * UTF-8: invalid bytes are refused, never read as U+FFFD. Its one buffer is zeroed when taken or dropped.
 */
export class LineEditor {
  private readonly bytes = Buffer.alloc(MAX_BYTES);
  private length = 0;
  private escape: EscapeState = "none";

  feed(chunk: Uint8Array): LineState {
    for (const byte of chunk) {
      if (byte === 0x03) return "cancel";
      if (this.escape === "string") {
        if (byte === 0x1b) this.escape = "string-escape";
        else if (byte === 0x07 || byte === 0x18 || byte === 0x1a) this.escape = "none";
        continue;
      }
      if (this.escape === "string-escape") {
        this.escape = byte === 0x5c ? "none" : escapeAfter(byte);
        continue;
      }
      if (this.escape !== "none") {
        if (byte >= 0x20) {
          this.escape = this.escape === "escape" ? escapeAfter(byte) : byte >= 0x40 && byte <= 0x7e ? "none" : "sequence";
          continue;
        }
        // A control key ends an unfinished escape or sequence, and counts as typed.
        this.escape = "none";
      }
      if (byte === 0x1b) this.escape = "escape";
      else if (byte === 0x0d || byte === 0x0a) return "done";
      else if (byte === 0x04 && this.length === 0) return "cancel";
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

  /** The line, and the buffer zeroed; throws for bytes that are not UTF-8. */
  take(): string {
    try {
      return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(this.bytes.subarray(0, this.length));
    } catch {
      throw new InputError("the passphrase is not valid UTF-8: set the terminal to UTF-8 and type it again");
    } finally {
      this.wipe();
    }
  }

  wipe(): void {
    this.bytes.fill(0);
    this.length = 0;
    this.escape = "none";
  }
}

export const readPassphrase: PassphraseApi["readPassphrase"] = (prompt, options = {}) => {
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
    let alternate = false;
    const finish = (error: Error | null): void => {
      if (settled) return;
      settled = true;
      input.off("data", onData);
      input.off("error", onError);
      try {
        input.setRawMode(false);
        writeSync(fd, alternate ? LEAVE_ALTERNATE : "\n");
      } catch {
        /* the terminal is gone: nothing to restore */
      }
      // The stream owns the descriptor and closes it.
      input.destroy();
      if (error) {
        editor.wipe();
        reject(error);
        return;
      }
      try {
        resolve(editor.take());
      } catch (refused) {
        reject(refused as Error);
      }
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
      alternate = options.alternateScreen === true;
      writeSync(fd, alternate ? `${ENTER_ALTERNATE}${prompt}` : prompt);
    } catch (error) {
      finish(new UsageError(`the terminal could not be set up (${(error as Error).message})`));
      return;
    }
    input.on("data", onData);
    input.on("error", onError);
  });
};
