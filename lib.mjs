import { createHash } from "node:crypto";
import { createReadStream, existsSync, readdirSync } from "node:fs";
import { open } from "node:fs/promises";
import { basename, join } from "node:path";

export async function sha256(path) {
  const hash = createHash("sha256");
  for await (const chunk of createReadStream(path)) hash.update(chunk);
  return hash.digest("hex");
}

/** Lists the file paths in a zip from its central directory. */
export async function listZip(path) {
  const file = await open(path);
  try {
    const { size } = await file.stat();
    const read = async (position, length) => {
      const buffer = Buffer.alloc(length);
      const { bytesRead } = await file.read(buffer, 0, length, position);
      return buffer.subarray(0, bytesRead);
    };
    const tailLength = Math.min(size, 65_557);
    const tail = await read(size - tailLength, tailLength);
    const end = tail.lastIndexOf(Buffer.from("PK\x05\x06", "latin1"));
    if (end < 0) throw new Error(`${path} is not a zip file`);
    let [length, offset] = [tail.readUInt32LE(end + 12), tail.readUInt32LE(end + 16)];
    if (offset === 0xffffffff || length === 0xffffffff) {
      const locator = end - 20;
      if (locator < 0 || tail.readUInt32LE(locator) !== 0x07064b50) throw new Error(`${path} is a damaged zip file`);
      const zip64 = await read(Number(tail.readBigUInt64LE(locator + 8)), 56);
      [length, offset] = [Number(zip64.readBigUInt64LE(40)), Number(zip64.readBigUInt64LE(48))];
    }
    const directory = await read(offset, length);
    const names = [];
    for (let i = 0; i + 46 <= directory.length && directory.readUInt32LE(i) === 0x02014b50; ) {
      const nameLength = directory.readUInt16LE(i + 28);
      names.push(directory.toString("utf8", i + 46, i + 46 + nameLength));
      i += 46 + nameLength + directory.readUInt16LE(i + 30) + directory.readUInt16LE(i + 32);
    }
    return names.filter((n) => !/[\\/]$/.test(n));
  } finally {
    await file.close();
  }
}

/** Picks the installer or program inside a zip. */
export function findNested(names, type, wanted) {
  const normalize = (n) => n.replaceAll("\\", "/").replace(/^\.\//, "");
  if (wanted) {
    const match = names.find((n) => normalize(n).toLowerCase() === normalize(wanted).toLowerCase());
    if (!match) throw new Error(`nested-file "${wanted}" is not in the zip. It contains: ${names.join(", ")}`);
    return normalize(match);
  }
  const extension = type === "msi" || type === "wix" ? ".msi" : ".exe";
  const found = names.map(normalize).filter((n) => n.toLowerCase().endsWith(extension));
  if (found.length !== 1)
    throw new Error(
      `Expected one ${extension} in the zip, found ${found.length}${found.length ? ` (${found.join(", ")})` : ""}. Set nested-file.`,
    );
  return found[0];
}

export function detectArch(name, platform) {
  if (/(arm64|aarch64)/i.test(name)) return "arm64";
  if (/(x86[_-]64|x64|amd64|win64)/i.test(name)) return "x64";
  if (/(armeabi|armv7|armhf|arm32)/i.test(name)) return "arm";
  if (/(x86|i[36]86|win32|ia32)/i.test(name)) return "x86";
  return ["android", "macos", "other"].includes(platform) ? "universal" : "x64";
}

export const safeName = (path) =>
  basename(path)
    .replace(/[^A-Za-z0-9._+-]+/g, "-")
    .replace(/^[^A-Za-z0-9]+/, "")
    .slice(-128);

export function parseBadging(output) {
  const line = output.match(/^package: (.*)$/m)?.[1] ?? "";
  const get = (key) => line.match(new RegExp(`(?:^| )${key}='([^']*)'`))?.[1];
  const [packageName, versionCode] = [get("name"), Number(get("versionCode"))];
  if (!packageName || !versionCode) throw new Error("Could not read the package name and versionCode from the APK");
  return { packageName, versionCode, versionName: get("versionName") };
}

export function parseCerts(output) {
  const digests = [...output.matchAll(/certificate SHA-256 digest: ([0-9a-f]{64})/gi)].map((m) => m[1].toLowerCase());
  const unique = [...new Set(digests)];
  if (unique.length !== 1) throw new Error(`Expected one APK signing certificate, found ${unique.length}. Is the APK signed?`);
  return unique[0];
}

/** Path of a tool from the newest installed Android build-tools. */
export function buildTool(names) {
  const sdk = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const root = sdk && join(sdk, "build-tools");
  if (!root || !existsSync(root)) throw new Error("Android SDK build-tools not found. Set ANDROID_HOME.");
  const versions = readdirSync(root).sort((a, b) => b.localeCompare(a, "en", { numeric: true }));
  for (const version of versions)
    for (const name of names) if (existsSync(join(root, version, name))) return join(root, version, name);
  throw new Error(`${names[0]} not found in ${root}`);
}
