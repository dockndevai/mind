import { constants } from 'node:fs';
import { mkdir, open } from 'node:fs/promises';
import { dirname } from 'node:path';

/**
 * Appends one line to a log with a single O_APPEND write. The kernel places each such write
 * at the end of the file, so lines from concurrent processes never interleave.
 * This file imports nothing from the package so a test can load it in a child process.
 */
export async function appendLine(file: string, line: string): Promise<void> {
  if (line.includes('\n')) throw new Error('appendLine takes a single line');
  await mkdir(dirname(file), { recursive: true });
  const bytes = Buffer.from(`${line}\n`);
  const fh = await open(file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT, 0o644);
  try {
    const { bytesWritten } = await fh.write(bytes, 0, bytes.length);
    if (bytesWritten !== bytes.length) throw new Error(`short write to ${file}: ${bytesWritten} of ${bytes.length} bytes`);
  } finally {
    await fh.close();
  }
}
