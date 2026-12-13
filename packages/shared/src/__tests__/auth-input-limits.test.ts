import { describe, expect, it } from "vitest";
import {
  connectTokenExchangeSchema,
  connectTokenResponseSchema,
  loginResponseSchema,
  loginSchema,
  refreshTokenSchema,
} from "../schemas/auth.js";

describe("auth input limits", () => {
  it("keeps documented username and password limits", () => {
    expect(loginSchema.safeParse({ username: "a".repeat(100), password: "b".repeat(200) }).success).toBe(true);
    expect(loginSchema.safeParse({ username: "a".repeat(101), password: "secret" }).success).toBe(false);
    expect(loginSchema.safeParse({ username: "user", password: "b".repeat(201) }).success).toBe(false);
  });

  it("bounds refresh and connect tokens without rejecting valid lengths", () => {
    expect(refreshTokenSchema.safeParse({ refreshToken: "t".repeat(16 * 1024) }).success).toBe(true);
    expect(refreshTokenSchema.safeParse({ refreshToken: "t".repeat(16 * 1024 + 1) }).success).toBe(false);
    expect(connectTokenExchangeSchema.safeParse({ token: "t".repeat(4096) }).success).toBe(true);
    expect(connectTokenExchangeSchema.safeParse({ token: "t".repeat(4097) }).success).toBe(false);
  });

  it("bounds connect bootstrap response strings", () => {
    const response = {
      token: "connect-token",
      expiresIn: 600,
      command: "first-tree login connect-token",
      bootstrapCommand: "first-tree login connect-token",
      installerUrl: null,
      binName: "first-tree",
    };
    expect(connectTokenResponseSchema.safeParse(response).success).toBe(true);
    expect(connectTokenResponseSchema.safeParse({ ...response, token: "t".repeat(4097) }).success).toBe(false);
    expect(connectTokenResponseSchema.safeParse({ ...response, command: "c".repeat(4097) }).success).toBe(false);
    expect(
      connectTokenResponseSchema.safeParse({ ...response, bootstrapCommand: "b".repeat(16 * 1024 + 1) }).success,
    ).toBe(false);
  });

  it("bounds token response strings", () => {
    const response = { accessToken: "access", refreshToken: "refresh" };
    expect(loginResponseSchema.safeParse(response).success).toBe(true);
    expect(loginResponseSchema.safeParse({ ...response, accessToken: "t".repeat(16 * 1024 + 1) }).success).toBe(false);
    expect(loginResponseSchema.safeParse({ ...response, refreshToken: "t".repeat(16 * 1024 + 1) }).success).toBe(false);
  });
});
