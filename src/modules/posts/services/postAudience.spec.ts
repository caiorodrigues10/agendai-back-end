import { describe, it, expect } from 'vitest';
import { postAudience } from './postAudience';
import { listPostTemplates } from './postTemplates';
import { buildPostSvg } from './postImageService';
import { POST_PALETTES } from './postPalettes';

describe('coleções por segmento', () => {
  it.each([['BARBERSHOP', 'barbearia', 'barber'], ['HAIR_SALON', 'salao', 'salon'], ['NAIL_STUDIO', 'beleza', 'beauty'], ['LASH_BROW_STUDIO', 'beleza', 'beauty']])('resolve %s sem deduzir gênero', (businessSegment, category, stock) => {
    expect(postAudience({ businessSegment, targetAudience: 'UNISSEX' })).toMatchObject({ category, stock, audience: 'UNISSEX' });
  });
  it('não usa foto de beleza para veterinária ou categoria desconhecida', () => {
    expect(postAudience({ businessSegment: 'VETERINARY' }).stock).toBeUndefined();
    expect(postAudience({}).stock).toBeUndefined();
  });
  it.each(['barbearia', 'salao', 'beleza'])('entrega dez composições editoriais de %s em todos os formatos', category => {
    const templates = listPostTemplates().filter(template => template.businessCategory === category);
    expect(templates).toHaveLength(10);
    for (const template of templates) for (const format of ['square', 'portrait', 'story'] as const) {
      const input = { shopName: 'Espaço de cuidado', title: template.sampleTitle!, ctaText: 'Agendar horário', postMode: 'appointments' as const, todaySchedule: null, services: [], templateKey: template.key, format };
      const svg = buildPostSvg(input);
      expect(svg).toContain(`data-business-category="${category}"`);
      expect(svg).toContain(`data-collection-variant="${template.layoutVariant}"`);
      expect(svg).toContain(`data-template-key="${template.key}"`);
      expect(svg).not.toContain('undefined');
    }
  });
  it('mantém contraste de texto de pelo menos 4.5:1 nas superfícies das coleções', () => {
    const luminance = (hex: string) => {
      const rgb = hex.replace('#', '').match(/../g)!.map(channel => parseInt(channel, 16) / 255).map(value => value <= .04045 ? value / 12.92 : ((value + .055) / 1.055) ** 2.4);
      return rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
    };
    for (const palette of POST_PALETTES) for (const color of [palette.foreground, palette.muted]) {
      const a = luminance(color), b = luminance(palette.surface);
      expect((Math.max(a, b) + .05) / (Math.min(a, b) + .05), palette.key).toBeGreaterThanOrEqual(4.5);
    }
  });
});
