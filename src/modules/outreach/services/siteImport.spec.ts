import { expect, it } from "vitest";
import { pickSite } from "./overtureImport";
import { allowed, siteUrl, whatsappNumbers } from "./siteImport";

it("lê só celular publicado em link de WhatsApp", () => {
  const html = `<a href="https://wa.me/5511988887777">a</a> <a href="https://api.whatsapp.com/send?text=oi&amp;phone=+5521977776666">b</a>
    <a href="https://wa.me/551133334444">fixo</a> tel: 11 96666-5555`;
  expect(whatsappNumbers(html)).toEqual(["5511988887777", "5521977776666"]);
});

it("respeita o robots.txt e recusa rede social e endereço interno", () => {
  expect(allowed("User-agent: *\nDisallow: /", "/")).toBe(false);
  expect(allowed("User-agent: outro\nDisallow: /\n\nUser-agent: *\nDisallow: /admin", "/contato")).toBe(true);
  expect(siteUrl("www.studio.com.br")).toBe("https://www.studio.com.br/");
  expect(siteUrl("https://instagram.com/studio")).toBeNull();
  expect(siteUrl("http://127.0.0.1/")).toBeNull();
});

it("manda para a leitura só quem tem site e não tem celular", () => {
  const place = { names: { primary: "Studio" }, phones: ["+551133334444"], websites: ["studio.com.br"], taxonomy: { primary: "nail_salon" }, addresses: [{ country: "BR" }] };
  expect(pickSite(place)).toEqual([{ url: "https://studio.com.br/", name: "Studio", category: "cat-nailstudio" }]);
  expect(pickSite({ ...place, phones: ["+5511988887777"] })).toEqual([]);
});
