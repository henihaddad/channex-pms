import { beforeEach, describe, expect, it, vi } from "vitest";

const kicks = vi.hoisted(() => ({ n: 0 }));
vi.mock("./outbox-kick", () => ({ kickOutbox: () => Promise.resolve(void kicks.n++) }));
vi.mock("./with-permission", () => ({
  problemResponse: () => new Response(null, { status: 500 }),
}));
const { publicAction } = await import("./public");

describe("an action open to everybody", () => {
  beforeEach(() => void (kicks.n = 0));

  it("wakes the outbox when it is done", async () => {
    expect(await publicAction("guest_portal", () => Promise.resolve("sent"))()).toBe("sent");
    expect(kicks.n).toBe(1);
  });

  it("wakes it as well when it ends in a redirect, which is thrown", async () => {
    // so a booking on the host's own site reaches the channels at once, not at the next tick
    const redirect = new Error("NEXT_REDIRECT");
    await expect(publicAction("booking_engine", () => Promise.reject(redirect))()).rejects.toBe(
      redirect,
    );
    expect(kicks.n).toBe(1);
  });
});
