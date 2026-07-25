// scripts/fetch-winsw.js
// Downloads WinSW — the service wrapper that lets Windows run the manager as a
// real service — into resources/service/psm-service.exe.
//
// Fetched at build time rather than committed: the repo carries no binaries, and
// a pinned SHA-256 gives us the same integrity guarantee as vendoring without the
// 640 KB in git history. A hash mismatch FAILS the build. It is never "download
// it anyway" — a moved, re-tagged or tampered asset must be looked at by a human.
//
// WinSW requires the config file to be named after the executable, which is why
// the download is renamed to psm-service.exe alongside psm-service.xml.
const fs = require("fs");
const path = require("path");
const https = require("https");
const crypto = require("crypto");

// WinSW.NET461 is the .NET Framework build (640 KB). The alternative asset,
// WinSW-x64.exe, is a self-contained .NET Core build that needs no framework but
// weighs 18 MB and unpacks itself into %TEMP% on every start. .NET Framework
// 4.6.1+ ships in-box on Windows 10 1607+ and Server 2016+ — every version this
// app supports — and Install-Service.ps1 checks for it explicitly, so the small
// build is the better trade. Verified against the v2.12.0 release on 2026-07-25.
const WINSW = {
  version: "v2.12.0",
  asset: "WinSW.NET461.exe",
  url: "https://github.com/winsw/winsw/releases/download/v2.12.0/WinSW.NET461.exe",
  sha256: "b5066b7bbdfba1293e5d15cda3caaea88fbeab35bd5b38c41c913d492aadfc4f",
};

const DEST = path.join(__dirname, "..", "resources", "service", "psm-service.exe");

function sha256(buf) { return crypto.createHash("sha256").update(buf).digest("hex"); }

// GitHub release assets 302 to a CDN host, same as lib/appversion.js has to handle.
function download(url, redirects = 5) {
  return new Promise((resolve, reject) => {
    if (redirects < 0) return reject(new Error("too many redirects"));
    https.get(url, { headers: { "user-agent": "palworld-server-manager-build" } }, (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        return resolve(download(new URL(res.headers.location, url).toString(), redirects - 1));
      }
      if (res.statusCode !== 200) {
        res.resume();
        return reject(new Error(`HTTP ${res.statusCode} for ${url}`));
      }
      const chunks = [];
      res.on("data", (c) => chunks.push(c));
      res.on("end", () => resolve(Buffer.concat(chunks)));
      res.on("error", reject);
    }).on("error", reject);
  });
}

async function main() {
  // Whether to fetch depends on the build TARGET, not the host OS: `npm run dist`
  // is `electron-builder -wl`, which cross-builds the Windows installer from Linux
  // or macOS. Keying off process.platform there would silently ship a Windows
  // installer with no service wrapper in it.
  //
  // Only a Linux/macOS-only build (dist:linux) skips the fetch, since nothing in
  // those artifacts uses WinSW. PSM_SKIP_WINSW forces the skip for an offline
  // build that doesn't need the service kit.
  if (process.env.PSM_SKIP_WINSW) {
    console.log("fetch-winsw: PSM_SKIP_WINSW set — skipping (the Windows build will have no service wrapper)");
    return;
  }

  // Idempotent: a correct file already on disk means repeat local builds are offline.
  if (fs.existsSync(DEST)) {
    const have = sha256(fs.readFileSync(DEST));
    if (have === WINSW.sha256) {
      console.log(`fetch-winsw: ${WINSW.asset} ${WINSW.version} already present and verified`);
      return;
    }
    console.log("fetch-winsw: existing psm-service.exe has an unexpected hash — refetching");
  }

  console.log(`fetch-winsw: downloading WinSW ${WINSW.version} (${WINSW.asset})`);
  const buf = await download(WINSW.url);
  const got = sha256(buf);
  if (got !== WINSW.sha256) {
    console.error(
      `\nfetch-winsw: CHECKSUM MISMATCH — refusing to use this download.\n` +
      `  url:      ${WINSW.url}\n  expected: ${WINSW.sha256}\n  actual:   ${got}\n\n` +
      `The release asset changed, or the download was tampered with. Verify the\n` +
      `release at https://github.com/winsw/winsw/releases and update the pin in\n` +
      `scripts/fetch-winsw.js deliberately — do not just paste the new hash in.\n`
    );
    process.exit(1);
  }

  fs.mkdirSync(path.dirname(DEST), { recursive: true });
  fs.writeFileSync(DEST, buf);
  console.log(`fetch-winsw: verified and written to ${DEST} (${buf.length} bytes)`);
}

main().catch((e) => {
  console.error(`fetch-winsw: ${e.message}`);
  process.exit(1);
});
