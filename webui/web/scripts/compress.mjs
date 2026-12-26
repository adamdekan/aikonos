// Writes a .br and .gz copy beside every text file of the build, so the server
// (../server.mjs) sends compressed files without compressing per request. Only
// these public build files are ever compressed, never an API response, so no
// secret can be guessed from a compressed length (BREACH).
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";

const TEXT = /\.(js|css|html|svg|json|txt|map)$/;
const MIN_BYTES = 1024;

export function compressDir(dir) {
  for (const name of readdirSync(dir, { recursive: true })) {
    if (!TEXT.test(name)) continue;
    const file = join(dir, name);
    const body = readFileSync(file);
    if (body.length < MIN_BYTES) continue;
    writeFileSync(`${file}.gz`, gzipSync(body, { level: 9 }));
    writeFileSync(`${file}.br`, brotliCompressSync(body, {
      params: { [constants.BROTLI_PARAM_QUALITY]: 10, [constants.BROTLI_PARAM_SIZE_HINT]: body.length },
    }));
  }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  compressDir(fileURLToPath(new URL("../dist", import.meta.url)));
}
