import { expect, it } from "vitest";
import { CsvSheetTarget, PdfSheetTarget } from "./sheetHelpers";

it("descarrega CSV por blocos sem alterar BOM, escapes e linhas", () => {
  const chunks: string[] = [];
  const target = new CsvSheetTarget((chunk) => chunks.push(chunk));
  const value = "x".repeat(1024);
  for (let i = 0; i < 32; i++) target.addRow([value]);
  expect(chunks).toHaveLength(1);
  target.addRow(["João; A", "=B2"]);
  target.flush();
  expect(chunks.join("")).toBe("\uFEFF" + (value + "\r\n").repeat(32) + '"João; A";\'=B2\r\n');
  expect(target.rowCount).toBe(33);
});

it("interrompe o PDF antes de reter a linha excedente", () => {
  const target = new PdfSheetTarget(1);
  target.addRow(["cabeçalho"]);
  expect(() => target.addRow(["linha"])).toThrow("XLSX");
  expect(target.rows).toHaveLength(1);
});
