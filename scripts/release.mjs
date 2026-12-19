// Build the ready-to-upload zip for a release, from the committed files (git
// archive), so the zip is exactly that commit. It holds two folders, side
// by side:
//
//   royal-tasks/          what a web server needs (the install guide's
//                         "What to copy" list) plus the licence notices;
//                         its contents go in the folder the app is served from.
//   royal-tasks-backup/   the S3 backup script, its settings template and a
//                         read-me; it goes OUTSIDE the web root. A sibling,
//                         not a subfolder of the app, so that putting the app
//                         in place never puts the script (or the settings
//                         file with the S3 keys made from its template) where
//                         the server serves files. A deny .htaccess guards it
//                         in case it is unpacked there anyway.
//
//   npm run release:zip            -> version from package.json, from HEAD
//   npm run release:zip -- v1.2.0  -> from that tag instead
import { execFileSync } from "node:child_process";
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const ref = process.argv[2] || "HEAD";
const version = ref === "HEAD" ? pkg.version : ref.replace(/^v/, "");
const out = `royal-tasks-${version}.zip`;

// The runtime: the app shell, the API, the code, the assets (with the
// vendored libraries and their licences), the installer and the upgrader.
const paths = [
  "index.html", "manifest.json", "sw.js",
  "api", "assets", "src",
  "install.php", "upgrade.php", "config.example.php",
  "LICENSE", "NOTICE", "CREDITS.md",
];

const readme = [
  `Royal Tasks ${version}: backups to S3`,
  "",
  "Put this folder OUTSIDE the web root (for example /home/you/royal-tasks-backup),",
  "never in the folder the app is served from.",
  "",
  "1. Copy configs3.example.php to configs3.php and fill it in: app_root is the",
  "   app's folder, then the S3 endpoint, region, bucket and keys.",
  "   chmod 600 configs3.php: it holds the S3 secret key.",
  "2. php backups3.php --dry-run    see what a backup would do",
  "   php backups3.php              back up the database and the files",
  "   php backups3.php list         the backups in the bucket",
  "   php backups3.php restore      restore (asks first; test it on a copy)",
  "3. Run it from cron, e.g. once a night.",
  "",
  "Updating: replace backups3.php with the new one; configs3.php stays.",
  "config.php (with the master key) is not in the backup: keep it separately,",
  "never in the same bucket.",
  "",
  "Licence: see LICENSE and NOTICE in the royal-tasks folder.",
  "More: docs/install.md, \"Backups to S3\", at https://github.com/RealRules/royal-tasks",
  "",
].join("\n");
// The backup folder is not meant to be served at all; if it is unpacked in
// the web root anyway, Apache answers nothing from it.
const deny = "# Not to be served: move this folder outside the web root.\nRequire all denied\n";

// git archive gives tracked files a single prefix, so the backup folder's
// files are written out (from the same ref) and added with a prefix of their own.
const tmp = mkdtempSync(join(tmpdir(), "rk-release-"));
try {
  for (const f of ["backups3.php", "configs3.example.php"]) {
    writeFileSync(join(tmp, f), execFileSync("git", ["show", `${ref}:${f}`]));
  }
  writeFileSync(join(tmp, "README.txt"), readme);
  writeFileSync(join(tmp, ".htaccess"), deny);
  execFileSync("git", [
    "archive", "--format=zip", "-o", out,
    "--prefix=royal-tasks-backup/",
    ...["backups3.php", "configs3.example.php", "README.txt", ".htaccess"].map((f) => `--add-file=${join(tmp, f)}`),
    "--prefix=royal-tasks/",
    ref, "--", ...paths,
  ], { stdio: "inherit" });
} finally {
  rmSync(tmp, { recursive: true, force: true });
}
console.log(`${out}: royal-tasks/ goes in the folder the app is served from (then open install.php);`);
console.log(`  royal-tasks-backup/ is the S3 backup script: put it outside the web root (see its README.txt).`);
