/// <reference types="vitest/globals" />
import { defaultPostFormat, listPostTemplates } from "./postTemplates";

describe("catálogo legado compatível", () => {
  it("mantém os modelos legados ainda consumidos pelo frontend", () => {
    const keys = listPostTemplates().map((template) => template.key);

    expect(keys).toContain("agenda-aberta");
    expect(keys).toContain("editorial-foto");
    expect(keys).toContain("antes-depois");
  });

  it("não expõe mais o modelo especial price-split", () => {
    expect(listPostTemplates().some((template) => template.key === "price-split")).toBe(false);
  });

  it("usa square como default legado; format explícito continua prevalecendo", () => {
    expect(defaultPostFormat("agenda-aberta")).toBe("square");
    expect(listPostTemplates().every((template) => template.defaultFormat === "square")).toBe(true);
  });
});
