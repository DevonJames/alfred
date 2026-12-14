import { config as loadEnv } from "dotenv";
import { resolve } from "node:path";
import { issueFriendCode, revokeFriendCode } from "./codes.js";

loadEnv({ path: resolve(process.cwd(), "../../.env") });
loadEnv();

const command = process.argv[2];
const value = process.argv.slice(3).join(" ").replace(/^--\s*/, "").trim();

if (command === "issue") {
  if (!value) {
    console.error("Usage: pnpm friend-code -- Maya");
    process.exit(1);
  }
  const code = await issueFriendCode(value);
  console.log(`${value}: ${code}`);
  console.log("Send this code with the zip. It is not an API key. Revoke it to cut off this friend.");
} else if (command === "revoke") {
  if (!value) {
    console.error("Usage: pnpm friend-revoke -- ABCD-EFGH-JKLM");
    process.exit(1);
  }
  const revoked = await revokeFriendCode(value);
  if (!revoked) {
    console.error("No active code matched.");
    process.exit(1);
  }
  console.log("Revoked. Existing sessions expire within a day, and the next launch will fail.");
} else {
  console.error("Usage: pnpm friend-code -- Maya | pnpm friend-revoke -- CODE");
  process.exit(1);
}
