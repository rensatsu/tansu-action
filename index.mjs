import { execFileSync } from "node:child_process";
import { appendFileSync, createReadStream, existsSync, globSync, readFileSync, statSync } from "node:fs";
import { basename } from "node:path";
import { Readable } from "node:stream";
import { buildTool, detectArch, findNested, listZip, parseBadging, parseCerts, safeName, sha256 } from "./lib.mjs";

const input = (name) => (process.env[`INPUT_${name.toUpperCase()}`] ?? "").trim();
const required = (name) => input(name) || fail(`Input "${name}" is required`);
const fail = (message) => {
  throw new Error(message);
};
const ARCHES = ["x64", "x86", "arm64", "arm", "universal"];

function resolveFiles(platform) {
  const files = required("files")
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean)
    .flatMap((line) => {
      const [, arch, pattern] = line.match(/^(\w+)=(.+)$/) ?? [undefined, undefined, line];
      if (arch && !ARCHES.includes(arch)) fail(`Unknown architecture "${arch}". Use one of: ${ARCHES.join(", ")}`);
      const paths = existsSync(pattern) ? [pattern] : globSync(pattern);
      const found = paths.filter((p) => statSync(p).isFile()).sort();
      if (found.length === 0) fail(`No files match ${pattern}`);
      return found.map((path) => ({ path, arch: arch ?? detectArch(basename(path), platform) }));
    });
  return [...new Map(files.map((f) => [f.path, f])).values()];
}

function readApk(path) {
  const run = (tool, args) =>
    execFileSync(tool, args, { encoding: "utf8", maxBuffer: 64 << 20, shell: tool.endsWith(".bat") });
  return {
    ...parseBadging(run(buildTool(["aapt2", "aapt2.exe"]), ["dump", "badging", path])),
    certSha256: parseCerts(run(buildTool(["apksigner", "apksigner.bat"]), ["verify", "--print-certs", path])),
  };
}

async function readInstaller(path, type) {
  const name = path.toLowerCase();
  if (/\.(tar|tgz|7z)$|\.tar\.\w+$/.test(name))
    fail(`winget can't install ${basename(path)}. Pack it as .zip, or set installer: none to skip winget.`);
  return {
    type,
    ...(input("product-code") && { productCode: input("product-code") }),
    ...(input("command") && { commandAlias: input("command") }),
    ...(name.endsWith(".zip") && { nestedPath: findNested(await listZip(path), type, input("nested-file")) }),
  };
}

function defaultChangelog() {
  try {
    return JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, "utf8")).head_commit?.message ?? "";
  } catch {
    return "";
  }
}

async function withRetries(what, attempt) {
  for (let i = 1; ; i++) {
    let problem;
    try {
      const res = await attempt();
      if (res.ok) return res;
      const text = await res.text();
      let message = text.slice(0, 500);
      try {
        message = JSON.parse(text).error ?? message;
      } catch {}
      problem = new Error(`${what} failed (${res.status}): ${message}`);
      if (res.status < 500 && res.status !== 429) throw Object.assign(problem, { final: true });
    } catch (e) {
      if (e.final) throw e;
      problem ??= new Error(`${what} failed: ${e.cause?.message ?? e.message}`);
    }
    if (i === 4) throw problem;
    console.log(`${problem.message}. Retrying.`);
    await new Promise((r) => setTimeout(r, 1000 * 2 ** i));
  }
}

async function main() {
  const server = new URL(required("server")).origin;
  const platform = required("platform").toLowerCase();
  const files = resolveFiles(platform);
  let version = input("version").replace(/^v(?=\d)/i, "");
  let android;

  if (platform === "android") {
    const apks = files.map((f) => readApk(f.path));
    const { versionName, ...identity } = apks[0];
    for (const key of ["packageName", "versionCode", "certSha256"])
      if (apks.some((a) => a[key] !== identity[key])) fail(`The APKs have different values for ${key}`);
    android = identity;
    version ||= versionName ?? "";
  }
  if (!version) fail('Input "version" is required');

  let installer;
  if (platform === "windows") {
    installer = input("installer").toLowerCase();
    if (!installer) fail("Set installer to inno, nsis, msi, wix, burn, portable, or none to leave the build out of winget");
  }

  const manifest = {
    platform,
    version,
    changelog: (input("changelog") || defaultChangelog()).slice(0, 20_000),
    commit: process.env.GITHUB_SHA ?? "",
    android,
    files: await Promise.all(
      files.map(async ({ path, arch }) => ({
        name: safeName(path),
        size: statSync(path).size,
        sha256: await sha256(path),
        arch,
        ...(installer && installer !== "none" && { installer: await readInstaller(path, installer) }),
      })),
    ),
  };

  const tokenUrl = process.env.ACTIONS_ID_TOKEN_REQUEST_URL;
  if (!tokenUrl) fail("This job needs `permissions: id-token: write` to sign in to Tansu");
  // Tokens live for a few minutes, so each API call gets a fresh one.
  const call = async (what, path, body) => {
    const res = await withRetries(what, async () => {
      const token = await withRetries("Getting an OIDC token", () =>
        fetch(`${tokenUrl}&audience=${encodeURIComponent(server)}`, {
          headers: { Authorization: `Bearer ${process.env.ACTIONS_ID_TOKEN_REQUEST_TOKEN}` },
        }),
      );
      const { value } = await token.json();
      console.log(`::add-mask::${value}`);
      return fetch(`${server}/api/v1/apps/${encodeURIComponent(required("app"))}/uploads${path}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${value}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      });
    });
    return res.json();
  };

  const upload = await call("Starting the upload", "", manifest);
  for (const target of upload.files) {
    const index = manifest.files.findIndex((f) => f.name === target.name);
    const { size } = manifest.files[index];
    console.log(`Uploading ${target.name} (${(size / 1e6).toFixed(1)} MB)`);
    await withRetries(`Uploading ${target.name}`, () =>
      fetch(target.url, {
        method: target.method,
        headers: { ...target.headers, "Content-Length": String(size) },
        body: Readable.toWeb(createReadStream(files[index].path)),
        duplex: "half",
      }),
    );
  }
  const result = await call("Publishing", `/${upload.id}/finalize`, {});

  console.log(`Published ${result.version}: ${result.url}`);
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `version=${result.version}\nurl=${result.url}\n`);
}

main().catch((e) => {
  console.log(`::error::${String(e.message).replaceAll("%", "%25").replaceAll("\r", "").replaceAll("\n", "%0A")}`);
  process.exitCode = 1;
});
