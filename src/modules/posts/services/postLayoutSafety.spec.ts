import { buildPostSvg, postLayoutMetrics, type PostSvgInput } from './postImageService';
import { listPostTemplates } from './postTemplates';
const PHOTO = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

it.each(listPostTemplates().map(template => [template.key]))('%s reserva espaço para CTA mesmo com logo e título longo', key => {
  for (const format of ['square', 'portrait', 'story'] as const) {
    const input: PostSvgInput = {
      shopName: 'Studio Aurora', logoUrl: PHOTO, templateKey: key, format,
      services: [{ name: 'Coloração Premium Completa', price: 189.9 }, { name: 'Corte Editorial Masculino', price: 95 }],
      todaySchedule: { isOpen: false, openTime: '', closeTime: '' }, postMode: 'appointments',
      ctaText: 'Agendar', title: 'Seu próximo momento de cuidado começa aqui',
      primaryImageUrl: PHOTO, secondaryImageUrl: PHOTO, designOptions: { focalX: 0, focalY: 100 },
    };
    const metrics = postLayoutMetrics(input);
    const svg = buildPostSvg(input);
    for (const match of svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)) {
      if (match[2].includes('agendai.app') || match[2] === 'Agendar') continue;
      const y = Number(match[1].match(/\by="([\d.]+)"/)?.[1]);
      expect(y, `${key}/${format}: ${match[2]}`).toBeLessThanOrEqual(metrics.ctaY - 24);
    }
  }
});


// A produção ativa illustrativeBackground para bases promo-*. Esse caminho
// precisa ser verificado com logo, paletas e títulos longos, como no modal real.
it.each(listPostTemplates().filter(template => template.stockImageKey?.startsWith('promo-')).map(template => [template.key]))('%s mantém identidade e conteúdo legíveis nas bases promocionais', key => {
  for (const format of ['square', 'portrait', 'story'] as const) {
    for (const paletteKey of ['brand', 'rose', 'clara']) {
      const input: PostSvgInput = {
        shopName: 'Studio Aurora', logoUrl: PHOTO, templateKey: key, format, paletteKey,
        services: [{ name: 'Corte degradê estiloso', price: 89.9 }, { name: 'Barba', price: 45 }],
        todaySchedule: { isOpen: true, openTime: '09:00', closeTime: '19:00' },
        postMode: 'appointments', ctaText: 'Agendar',
        title: 'Seu próximo momento de cuidado começa aqui',
        primaryImageUrl: PHOTO, illustrativeBackground: true,
      };
      const svg = buildPostSvg(input);
      const metrics = postLayoutMetrics(input);
      if (["promocao-relampago", "oferta-clean", "promocao-cobre"].includes(key)) {
        expect(svg).toContain(`data-template-key="${key}"`);
        expect(svg).toContain("STUDIO AURORA");
        expect(svg).toContain("Corte degrad");
        expect(svg).toContain("89,90");
        expect(svg).toContain("Agendar");
        expect(svg).not.toContain('<rect x="88"');
        expect(svg).not.toContain('<rect x="170"');
        const rows = [...svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map(match => ({
          y: Number(match[1].match(/\by="([\d.]+)"/)?.[1]),
          size: Number(match[1].match(/font-size="([\d.]+)"/)?.[1]),
          text: match[2],
        }));
        const kicker = rows.find(row => row.text === (key === "oferta-clean" ? "OFERTA ESPECIAL" : key === "promocao-cobre" ? "CONDIÇÃO ESPECIAL" : "PROMOÇÃO"))!;
        const headlines = rows.filter(row => row.text.includes("Seu próximo momento") || row.text.includes("cuidado começa aqui"));
        const service = rows.find(row => row.text.includes("Corte degrad"))!;
        const price = rows.find(row => row.text.includes("89,90"))!;
        const cta = rows.find(row => row.text === "Agendar")!;
        const lastHeadline = headlines.reduce((last, row) => row.y > last.y ? row : last);
        expect(headlines.length).toBeGreaterThan(0);
        if (key === "promocao-cobre") {
          const height = format === "portrait" ? 1350 : format === "story" ? 1920 : 1080;
          const photoHeight = Math.round(height * 0.4);
          expect(kicker.y - kicker.size).toBeGreaterThan(photoHeight + 30);
        }
        expect(headlines[0].y - headlines[0].size * 0.8).toBeGreaterThan(kicker.y + kicker.size * 0.2);
        expect(service.y - service.size * 0.8).toBeGreaterThan(lastHeadline.y + lastHeadline.size * 0.2);
        expect(price.y - price.size * 0.8).toBeGreaterThan(service.y + service.size * 0.2);
        expect(cta.y - cta.size * 0.8).toBeGreaterThan(price.y + price.size * 0.2);
        continue;
      }
      const background = svg.indexOf('id="promoBackground"');
      const logo = svg.lastIndexOf('width="72"');
      const identity = svg.indexOf('STUDIO AURORA');
      expect(background).toBeGreaterThan(0);
      expect(logo).toBeGreaterThan(background);
      expect(identity).toBeGreaterThan(background);
      const textNodes = [...svg.matchAll(/<text\b([^>]*)>([\s\S]*?)<\/text>/g)].map(match => ({
        y: Number(match[1].match(/\by="([\d.]+)"/)?.[1]),
        size: Number(match[1].match(/font-size="([\d.]+)"/)?.[1]),
        text: match[2],
      }));
      for (const text of textNodes) {
        if (text.text.includes('agendai.app') || text.text === 'Agendar' || text.text === 'STUDIO AURORA') continue;
        expect(text.y + text.size * 0.25, `${key}/${format}/${paletteKey}: ${text.text}`).toBeLessThan(metrics.ctaY - 20);
        expect(text.y - text.size).toBeGreaterThan(metrics.shopY + 20);
      }
      const ordered = textNodes.filter(text => !text.text.includes('agendai.app') && text.text !== 'STUDIO AURORA').sort((a,b) => a.y-b.y);
      for (let index = 1; index < ordered.length; index++) {
        if (Math.abs(ordered[index].y - ordered[index-1].y) < 1) continue; // menu: preço e nome na mesma linha
        expect(ordered[index].y - ordered[index].size, `${key}/${format}: ${ordered[index-1].text} / ${ordered[index].text}`).toBeGreaterThanOrEqual(ordered[index-1].y + ordered[index-1].size * 0.15);
      }
    }
  }
});
