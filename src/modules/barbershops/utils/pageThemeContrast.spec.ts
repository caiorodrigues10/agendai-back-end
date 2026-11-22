import { describe, expect, it } from "vitest";
import { contrastRatio, deriveButtonFg } from "./pageThemeContrast";

describe("pageThemeContrast — foreground do destaque", () => {
  it.each(["#080808", "#757575", "#767676", "#F2F5F3"])(
    "mantem >=4.5:1 com o foreground escolhido para %s",
    accentColor => {
      const foreground = deriveButtonFg(accentColor);
      expect(contrastRatio(foreground, accentColor)).toBeGreaterThanOrEqual(4.5);
    }
  );
});
