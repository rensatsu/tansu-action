import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { detectArch, findNested, listZip, parseBadging, parseCerts, safeName } from "./lib.mjs";

test("listZip reads real archives", async () => {
  const dir = mkdtempSync(join(tmpdir(), "tansu-"));
  try {
    const zip = join(dir, "a.zip");
    execFileSync("python3", [
      "-c",
      "import sys,zipfile\nz=zipfile.ZipFile(sys.argv[1],'w')\nz.writestr('app/','')\nz.writestr('app/Setup 1.exe','x'*9000)\nz.writestr('readme.txt','hi')\nz.comment=b'note'\nz.close()",
      zip,
    ]);
    assert.deepEqual(await listZip(zip), ["app/Setup 1.exe", "readme.txt"]);
    await assert.rejects(listZip(import.meta.filename), /not a zip/);
  } finally {
    rmSync(dir, { recursive: true });
  }
});

test("findNested wants exactly one candidate", () => {
  assert.equal(findNested(["readme.txt", "x\\setup.exe"], "inno"), "x/setup.exe");
  assert.equal(findNested(["a.exe", "b.exe"], "portable", "B.exe"), "b.exe");
  assert.throws(() => findNested(["a.exe", "b.exe"], "inno"), /found 2 \(a.exe, b.exe\)/);
  assert.throws(() => findNested(["a.exe"], "msi"), /found 0/);
  assert.throws(() => findNested(["a.exe"], "inno", "c.exe"), /not in the zip/);
});

test("detectArch", () => {
  const cases = {
    "app-x86_64.zip": "x64",
    "app-win64.exe": "x64",
    "app-x86.exe": "x86",
    "app-arm64-v8a.zip": "arm64",
    "app-armeabi-v7a.zip": "arm",
    "app.zip": "x64",
  };
  for (const [name, arch] of Object.entries(cases)) assert.equal(detectArch(name, "windows"), arch, name);
  assert.equal(detectArch("app-release.apk", "android"), "universal");
  assert.equal(detectArch("plugin-1.0.zip", "other"), "universal");
});

test("safeName", () => {
  assert.equal(safeName("dist/My App (1.0).zip"), "My-App-1.0-.zip");
  assert.equal(safeName("_x.exe"), "x.exe");
});

test("Android tool output", () => {
  assert.deepEqual(
    parseBadging("package: name='com.example.app' versionCode='42' versionName='1.4 beta' platformBuildVersionName='15'\nsdkVersion:'26'"),
    { packageName: "com.example.app", versionCode: 42, versionName: "1.4 beta" },
  );
  assert.throws(() => parseBadging("ERROR"), /Could not read/);
  const digest = "ab".repeat(32);
  assert.equal(parseCerts(`Signer #1 certificate DN: CN=x\nSigner #1 certificate SHA-256 digest: ${digest}\n`), digest);
  assert.throws(() => parseCerts("DOES NOT VERIFY"), /found 0/);
});
