import { describe, it, expect } from "vitest";
import { recentTurns } from "../lib/recentTurns.js";

const chat = (n, content = "x") =>
  Array.from({ length: n }, (_, i) => ({ role: i % 2 ? "assistant" : "user", content: `${i} ${content}` }));

describe("recentTurns", () => {
  it("leaves a chat within the limits alone", () => {
    const turns = chat(100);
    expect(recentTurns(turns)).toBe(turns);
  });

  it("drops the oldest turns and starts with a user turn", () => {
    const turns = chat(103);
    const kept = recentTurns(turns);
    expect(kept.length).toBeLessThanOrEqual(100);
    expect(kept[0].role).toBe("user");
    expect(kept.at(-1)).toBe(turns.at(-1));
  });

  it("counts bytes, not characters", () => {
    const kept = recentTurns(chat(60, "\u00e9".repeat(3000)));
    const bytes = new TextEncoder().encode(kept.map((t) => t.content).join("")).length;
    expect(bytes).toBeLessThanOrEqual(200 * 1024);
    expect(bytes).toBeGreaterThan(180 * 1024);
  });

  it("sends nothing when the last turn alone is too large", () => {
    expect(recentTurns(chat(2, "x".repeat(300 * 1024)))).toEqual([]);
  });
});
