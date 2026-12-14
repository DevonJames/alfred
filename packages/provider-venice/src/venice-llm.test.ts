import { describe, expect, it } from "vitest";
import {
  VENICE_DAILY_DIEM_SPEND_LIMIT,
  VENICE_DAILY_USD_SPEND_LIMIT,
  VENICE_INSUFFICIENT_BALANCE,
  classifyVeniceFailure,
  isVeniceOutOfDailyTokens,
} from "./venice-llm.js";

describe("Venice daily token cap", () => {
  it("recognizes the exact USD and DIEM epoch spend-limit messages", () => {
    expect(isVeniceOutOfDailyTokens(VENICE_DAILY_USD_SPEND_LIMIT, 402)).toBe(true);
    expect(isVeniceOutOfDailyTokens(VENICE_DAILY_DIEM_SPEND_LIMIT, 402)).toBe(true);
    expect(isVeniceOutOfDailyTokens(`402 ${VENICE_DAILY_USD_SPEND_LIMIT}`)).toBe(true);
  });

  it("recognizes an empty account balance", () => {
    expect(isVeniceOutOfDailyTokens(VENICE_INSUFFICIENT_BALANCE, 402)).toBe(true);
  });

  it("leaves a payment-required authentication failure on Venice", () => {
    expect(isVeniceOutOfDailyTokens("Authentication required", 402)).toBe(false);
    expect(classifyVeniceFailure("Authentication required", 402)).not.toBe("unavailable");
  });

  it("classifies the daily cap as unavailable so failover can leave Venice", () => {
    expect(classifyVeniceFailure(VENICE_DAILY_USD_SPEND_LIMIT, 402)).toBe("unavailable");
    expect(classifyVeniceFailure(VENICE_DAILY_DIEM_SPEND_LIMIT, 402)).toBe("unavailable");
    expect(classifyVeniceFailure("Rate limit exceeded", 429)).toBe("rate_limit");
    expect(classifyVeniceFailure("Authentication failed", 401)).toBe("auth");
  });
});
