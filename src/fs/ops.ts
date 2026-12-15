import * as nodeFsModule from "node:fs";

/** The synchronous file-system calls this module makes: node:fs, or a test's stand-in that injects faults. */
export interface FsOps {
  openSync(path: string, flags: number, mode?: number): number;
  writeSync(fd: number, buffer: Uint8Array, offset: number, length: number): number;
  fsyncSync(fd: number): void;
  closeSync(fd: number): void;
  fstatSync(fd: number): { isFile(): boolean };
  renameSync(from: string, to: string): void;
  unlinkSync(path: string): void;
  mkdirSync(path: string, options: { mode: number }): unknown;
  lstatSync(path: string): { isFile(): boolean; isDirectory(): boolean; isSymbolicLink(): boolean };
}

export const nodeFs: FsOps = nodeFsModule;

/** Where a file ends up when an operation is not told its root: only the base name is ever reported. */
export interface PathContext {
  /** The data or config folder: failures name a path relative to it. */
  root?: string;
  fs?: FsOps;
}

/** O_NOFOLLOW where the platform has it (not on Windows); O_EXCL alone also refuses a link at creation. */
export const NOFOLLOW: number = nodeFsModule.constants.O_NOFOLLOW ?? 0;

/** O_NONBLOCK where the platform has it: the open of a FIFO that nobody reads fails (ENXIO) instead of waiting. */
export const NONBLOCK: number = nodeFsModule.constants.O_NONBLOCK ?? 0;
