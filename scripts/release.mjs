// Build the ready-to-upload zips for a release, from the committed files (git
// archive), so each zip is exactly that commit:
//
//   royal-tasks-<version>.zip         what a web server needs (the install
//                                     guide's "What to copy" list) plus the
//                                     licence notices; unzipped into the
//                                     folder the app is served from.
//   royal-tasks-backup-<version>.zip  the S3 backup script and its settings
//                                     template; unzipped OUTSIDE the web
//                                     root, next to nothing that is served.
//
//   npm run release:zip            -> both, version from package.json
//   npm run release:zip -- v1.2.0  -> from that tag instead of HEAD
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8"));
const ref = process.argv[2] || "HEAD";
const version = ref === "HEAD" ? pkg.version : ref.replace(/^v/, "");

// The runtime: the app shell, the API, the code, the assets (with the
// vendored libraries and their licences), the installer and the upgrader.
const out = `royal-tasks-${version}.zip`;
const paths = [
  "index.html", "manifest.json", "sw.js",
  "api", "assets", "src",
  "install.php", "upgrade.php", "config.example.php",
  "LICENSE", "NOTICE", "CREDITS.md",
];
execFileSync("git", ["archive", "--format=zip", `--prefix=royal-tasks/`, "-o", out, ref, "--", ...paths], { stdio: "inherit" });
console.log(`${out}: unzip it into the folder the app should be served from, then open install.php.`);

// The backup script, in a zip of its own so that unzipping the app never puts
// it (or the settings file with the S3 keys made from its template) in the
// web root. The read-me is written here, not kept in the repository.
const backupOut = `royal-tasks-backup-${version}.zip`;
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
  "More: docs/install.md, \"Backups to S3\", at https://github.com/RealRules/royal-tasks",
  "",
].join("\n");
execFileSync("git", ["archive", "--format=zip", `--prefix=royal-tasks-backup/`,
  `--add-virtual-file=royal-tasks-backup/README.txt:${readme}`,
  "-o", backupOut, ref, "--", "backups3.php", "configs3.example.php", "LICENSE", "NOTICE"], { stdio: "inherit" });
console.log(`${backupOut}: the S3 backup script; unzip it outside the web root (see README.txt inside).`);
