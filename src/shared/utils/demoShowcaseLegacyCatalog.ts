import type { BusinessSegment } from "@prisma/client";
import type { CatalogTemplate } from "@/modules/products/catalogTemplates";

/**
 * Golden snapshot do catálogo EFETIVO de produtos do showcase em `HEAD`.
 *
 * Este arquivo não é uma segunda fonte do catálogo geral: ele existe apenas
 * para preservar o comportamento legado no showcase. A fonte pública dos
 * produtos continua sendo `CATALOG_TEMPLATES` em `catalogTemplates.ts`.
 *
 * A lista reproduz `buildDemoProducts` em `HEAD`: produtos do template mais os
 * reforços que eram efetivamente aplicados (LASH_BROW_STUDIO e SPA). Nomes,
 * preços, unidades, tipos, categorias e ordem são parte do contrato legado.
 */
export interface DemoShowcaseLegacyProduct {
  name: string;
  description: string;
  categoryName: string;
  salePrice: number;
  unitLabel: string;
  type: "RETAIL" | "CONSUMABLE" | "BOTH";
  /**
   * Rótulos alternativos apenas para parear a foto ao MESMO índice legado.
   * Não alteram o produto/categoria persistido.
   */
  mediaMatchNames?: readonly string[];
}

export const DEMO_SHOWCASE_LEGACY_PRODUCTS: Readonly<
  Partial<Record<BusinessSegment, readonly DemoShowcaseLegacyProduct[]>>
> = {
  BARBERSHOP: [
    {
      name: "Pomada modeladora",
      description: "Fixação média para cabelo",
      categoryName: "Finalizadores",
      salePrice: 42,
      unitLabel: "unidade",
      type: "RETAIL",
      mediaMatchNames: ["Pomada preta em gel"],
    },
    {
      name: "Shampoo masculino",
      description: "",
      categoryName: "Higiene",
      salePrice: 38,
      unitLabel: "frasco",
      type: "BOTH",
    },
    {
      name: "Balm para barba",
      description: "",
      categoryName: "Finalizadores",
      salePrice: 36,
      unitLabel: "unidade",
      type: "RETAIL",
    },
    {
      name: "Óleo para barba",
      description: "",
      categoryName: "Finalizadores",
      salePrice: 34,
      unitLabel: "frasco",
      type: "RETAIL",
    },
  ],
  HAIR_SALON: [
    {
      name: "Shampoo profissional",
      description: "",
      categoryName: "Home care",
      salePrice: 68,
      unitLabel: "frasco",
      type: "BOTH",
    },
    {
      name: "Máscara de tratamento",
      description: "",
      categoryName: "Tratamento",
      salePrice: 79,
      unitLabel: "pote",
      type: "RETAIL",
    },
    {
      name: "Leave-in",
      description: "",
      categoryName: "Home care",
      salePrice: 54,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Tonalizante",
      description: "",
      categoryName: "Tratamento",
      salePrice: 49,
      unitLabel: "unidade",
      type: "RETAIL",
    },
  ],
  BEAUTY_STUDIO: [
    {
      name: "Sérum hidratante",
      description: "",
      categoryName: "Home care",
      salePrice: 89,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Protetor solar",
      description: "",
      categoryName: "Home care",
      salePrice: 72,
      unitLabel: "frasco",
      type: "RETAIL",
    },
  ],
  NAIL_STUDIO: [
    {
      name: "Esmalte",
      description: "",
      categoryName: "Esmaltes",
      salePrice: 18,
      unitLabel: "unidade",
      type: "RETAIL",
    },
    {
      name: "Kit de manutenção",
      description: "",
      categoryName: "Cuidados",
      salePrice: 32,
      unitLabel: "kit",
      type: "RETAIL",
    },
    {
      name: "Óleo para cutículas",
      description: "",
      categoryName: "Cuidados",
      salePrice: 24,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Lixa e palito",
      description: "",
      categoryName: "Cuidados",
      salePrice: 12,
      unitLabel: "kit",
      type: "RETAIL",
      mediaMatchNames: ["Kit de manicure"],
    },
  ],
  LASH_BROW_STUDIO: [
    {
      name: "Sérum para cílios",
      description: "",
      categoryName: "Home care",
      salePrice: 79,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Escovinha de cílios",
      description: "",
      categoryName: "Home care",
      salePrice: 15,
      unitLabel: "unidade",
      type: "RETAIL",
    },
    {
      name: "Removedor de cílios",
      description: "Removedor à base de gel",
      categoryName: "Home care",
      salePrice: 34,
      unitLabel: "frasco",
      type: "CONSUMABLE",
    },
    {
      name: "Escova de cílios",
      description: "Escova para separação dos fios",
      categoryName: "Home care",
      salePrice: 18,
      unitLabel: "unidade",
      type: "RETAIL",
    },
  ],
  AESTHETICS: [
    {
      name: "Protetor solar",
      description: "",
      categoryName: "Home care",
      salePrice: 86,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Sérum antioxidante",
      description: "",
      categoryName: "Home care",
      salePrice: 120,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Hidratante home care",
      description: "",
      categoryName: "Home care",
      salePrice: 95,
      unitLabel: "pote",
      type: "RETAIL",
    },
  ],
  SPA: [
    {
      name: "Óleo corporal",
      description: "",
      categoryName: "Autocuidado",
      salePrice: 64,
      unitLabel: "frasco",
      type: "BOTH",
      mediaMatchNames: ["Óleo dourado"],
    },
    {
      name: "Kit de relaxamento",
      description: "",
      categoryName: "Autocuidado",
      salePrice: 98,
      unitLabel: "kit",
      type: "RETAIL",
    },
    {
      name: "Vela aromática",
      description: "",
      categoryName: "Autocuidado",
      salePrice: 45,
      unitLabel: "unidade",
      type: "RETAIL",
    },
    {
      name: "Óleo essencial de lavanda",
      description: "Aromaterapia para banho",
      categoryName: "Autocuidado",
      salePrice: 49,
      unitLabel: "frasco",
      type: "RETAIL",
    },
  ],
  PETSHOP: [
    {
      name: "Shampoo pet",
      description: "",
      categoryName: "Higiene pet",
      salePrice: 42,
      unitLabel: "frasco",
      type: "BOTH",
    },
    {
      name: "Condicionador pet",
      description: "",
      categoryName: "Higiene pet",
      salePrice: 38,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Antipulgas",
      description: "",
      categoryName: "Higiene pet",
      salePrice: 69,
      unitLabel: "unidade",
      type: "RETAIL",
    },
    {
      name: "Perfume pet",
      description: "",
      categoryName: "Higiene pet",
      salePrice: 29,
      unitLabel: "frasco",
      type: "RETAIL",
    },
    {
      name: "Escova desembaraçadora",
      description: "",
      categoryName: "Tosa e cuidados",
      salePrice: 45,
      unitLabel: "unidade",
      type: "RETAIL",
    },
    {
      name: "Cortador de unhas",
      description: "",
      categoryName: "Tosa e cuidados",
      salePrice: 34,
      unitLabel: "unidade",
      type: "RETAIL",
    },
  ],
  OTHER: [
    {
      name: "Produto de varejo",
      description: "",
      categoryName: "Varejo",
      salePrice: 40,
      unitLabel: "unidade",
      type: "RETAIL",
    },
  ],
};

/** Segmentos que já tinham produtos/categorias no template efetivo de `HEAD`. */
export const DEMO_SHOWCASE_LEGACY_PRODUCT_SEGMENTS: ReadonlySet<BusinessSegment> = new Set(
  Object.keys(DEMO_SHOWCASE_LEGACY_PRODUCTS) as BusinessSegment[],
);

/**
 * Snapshot das categorias de produto legado. As corespertem ao template de
 * `HEAD`; são usadas somente nos segmentos que precisam preservar esse
 * contrato sem passar pelo catálogo geral já migrado para a fase de mídia.
 */
export const DEMO_SHOWCASE_LEGACY_PRODUCT_CATEGORIES: Readonly<
  Partial<Record<BusinessSegment, readonly CatalogTemplate["productCategories"][number][]>>
> = {
  BARBERSHOP: [
    { name: "Finalizadores", icon: "droplet", color: "#0F766E" },
    { name: "Higiene", icon: "sparkles", color: "#1D4ED8" },
  ],
  HAIR_SALON: [
    { name: "Home care", icon: "heart", color: "#BE185D" },
    { name: "Tratamento", icon: "droplet", color: "#7C3AED" },
  ],
  BEAUTY_STUDIO: [{ name: "Home care", icon: "sparkles", color: "#C026D3" }],
  NAIL_STUDIO: [
    { name: "Esmaltes", icon: "palette", color: "#DB2777" },
    { name: "Cuidados", icon: "heart", color: "#EA580C" },
  ],
  LASH_BROW_STUDIO: [{ name: "Home care", icon: "heart", color: "#4F46E5" }],
  AESTHETICS: [{ name: "Home care", icon: "sparkles", color: "#0D9488" }],
  SPA: [{ name: "Autocuidado", icon: "flower", color: "#047857" }],
  PETSHOP: [
    { name: "Higiene pet", icon: "sparkles", color: "#0F766E" },
    { name: "Tosa e cuidados", icon: "scissors", color: "#7C3AED" },
    { name: "Acessórios", icon: "package", color: "#1D4ED8" },
  ],
  OTHER: [{ name: "Varejo", icon: "package", color: "#6B7280" }],
};
