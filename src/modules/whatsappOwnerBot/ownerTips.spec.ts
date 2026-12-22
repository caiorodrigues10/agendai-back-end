/// <reference types="vitest/globals" />
import { buildTipMessage, isTipTime, nextTip, OWNER_TIPS } from "./ownerTips";

const all = () => true;

describe("dicas para o dono", () => {
  it("passa por todas, uma de cada vez, e recomeça", () => {
    let last: string | null = null;
    const seen: string[] = [];
    for (let i = 0; i < OWNER_TIPS.length + 1; i++) {
      last = nextTip(last, all)!.id;
      seen.push(last);
    }
    expect(new Set(seen).size).toBe(OWNER_TIPS.length);
    expect(seen.at(-1)).toBe(seen[0]);
  });

  it("pula o que o salão não tem", () => {
    expect(nextTip("today", (tip) => tip.id !== "frequent-clients")!.id).toBe("finance");
  });

  it("só envia terça e sexta, das 10h às 18h, uma vez por dia", () => {
    const zone = "America/Sao_Paulo";
    const tuesday = new Date("2026-12-22T13:00:00Z");
    expect(isTipTime(tuesday, zone)).toBe(true);
    expect(isTipTime(tuesday, zone, tuesday)).toBe(false);
    expect(isTipTime(new Date("2026-12-23T13:00:00Z"), zone)).toBe(false);
    expect(isTipTime(new Date("2026-12-22T12:00:00Z"), zone)).toBe(false);
  });

  it("personaliza e explica como desligar", () => {
    const text = buildTipMessage({ ownerName: "Ana Lima", shopName: "Studio", tip: OWNER_TIPS[0] });
    expect(text).toContain("Oi, Ana!");
    expect(text).toContain("desligar dicas");
  });
});
