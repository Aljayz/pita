import { describe, expect, it } from "vitest";
import {
  createExpoLocalMutationSession,
  onLocalOutboxWrite,
} from "../src/db/mutations";

function fakeDatabase() {
  const db = {
    async runAsync() {},
    async getFirstAsync() {
      return null;
    },
    async withTransactionAsync(task: () => Promise<void>) {
      await task();
    },
  };
  return db as unknown as Parameters<typeof createExpoLocalMutationSession>[0];
}

describe("local outbox write trigger", () => {
  it("fires listeners once after an outer transaction commits", async () => {
    let calls = 0;
    const unsubscribe = onLocalOutboxWrite(() => {
      calls += 1;
    });
    const session = createExpoLocalMutationSession(fakeDatabase());
    await session.transaction(async () => {
      await session.transaction(async () => {
        await session.run("INSERT INTO hlc_changes VALUES (1)");
      });
    });
    unsubscribe();
    expect(calls).toBe(1);
  });

  it("does not fire when a transaction fails", async () => {
    let calls = 0;
    const unsubscribe = onLocalOutboxWrite(() => {
      calls += 1;
    });
    const session = createExpoLocalMutationSession(fakeDatabase());
    await expect(
      session.transaction(async () => {
        throw new Error("write failed");
      }),
    ).rejects.toThrow("write failed");
    unsubscribe();
    expect(calls).toBe(0);
  });

  it("can be disabled for bootstrap seeding", async () => {
    let calls = 0;
    const unsubscribe = onLocalOutboxWrite(() => {
      calls += 1;
    });
    const session = createExpoLocalMutationSession(fakeDatabase(), {
      notifyOutbox: false,
    });
    await session.transaction(async () => {
      await session.run("INSERT INTO hlc_changes VALUES (1)");
    });
    unsubscribe();
    expect(calls).toBe(0);
  });
});
