import { describe, expect, it } from "vitest";
import { codesMatch, generateFriendCode, hashFriendCode, normalizeCode } from "./codes.js";

describe("friend codes", () => {
  it("normalizes spacing and case before hashing", () => {
    expect(normalizeCode(" abcd-efgh-jkmn ")).toBe("ABCDEFGHJKMN");
    expect(hashFriendCode("abcd-efgh-jkmn")).toBe(hashFriendCode("ABCD EFGH JKMN"));
  });

  it("matches only the issued code", () => {
    const code = generateFriendCode();
    const hash = hashFriendCode(code);
    expect(codesMatch(hash, code)).toBe(true);
    expect(codesMatch(hash, "ZZZZ-ZZZZ-ZZZZ")).toBe(false);
  });
});
