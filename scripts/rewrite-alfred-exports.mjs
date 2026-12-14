import { existsSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) {
  console.error("Usage: node scripts/rewrite-alfred-exports.mjs <deploy-dir>");
  process.exit(1);
}

const scope = join(root, "node_modules", "@alfred");
if (!existsSync(scope)) process.exit(0);

for (const name of readdirSync(scope)) {
  const pkgPath = join(scope, name, "package.json");
  if (!existsSync(pkgPath) || !existsSync(join(scope, name, "dist", "index.js"))) continue;
  const pkg = JSON.parse(readFileSync(pkgPath, "utf8"));
  pkg.main = "./dist/index.js";
  pkg.exports = {
    ".": {
      import: "./dist/index.js",
      default: "./dist/index.js",
    },
  };
  writeFileSync(pkgPath, `${JSON.stringify(pkg, null, 2)}\n`);
}
