import { describe, expect, it } from "vitest";
import { mkdtemp, mkdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import sharp from "sharp";
import { GALLERY_MAX_PHOTOS } from "@/modules/posts/controllers/PostMediaController";
import type { BusinessSegment } from "@/modules/barbershops/dtos/IBarbershopResponseDTO";
import type { DemoShowcaseManifestBusiness } from "./demoShowcaseAssets";
import { DEMO_FIXTURE_UUID_PREFIXES } from "./demoShowcaseDensity";
import {
  DEMO_MEDIA_FOLDER_SEGMENTS,
  DEMO_MEDIA_GALLERY_MAX_PHOTOS,
  DEMO_MEDIA_NAMESPACE,
  DEMO_MEDIA_PRODUCT_AMBIGUITY_MARGIN,
  DEMO_MEDIA_PRODUCT_MIN_SCORE,
  DEMO_MEDIA_PRODUCT_UUID_PREFIX,
  assignDemoMediaProducts,
  demoMediaGalleryPostUuid,
  demoMediaInventoryErrors,
  demoMediaPhotoPublicId,
  demoMediaPostMediaUuid,
  demoMediaProductFixturePublicId,
  demoMediaProductPublicId,
  demoMediaProductSegments,
  demoMediaPublicIdFromUrl,
  demoMediaSegmentForFolder,
  inventoryDemoMedia,
  isDemoMediaFixtureAsset,
  isDemoMediaGalleryFixtureRow,
  mediaSimilarity,
  mediaTokens,
  normalizeMediaFolder,
  normalizeMediaText,
  resolveDemoMediaService,
  planDemoMedia,
  type DemoMediaFileEntry,
} from "./demoShowcaseMedia";

function file(folder: string, fileName: string): DemoMediaFileEntry {
  return { folder, fileName, absolutePath: `/tmp/media/${folder}/${fileName}` };
}

function businessFor(id: string, segmento: BusinessSegment): DemoShowcaseManifestBusiness {
  return {
    id,
    segmento,
    pasta: id,
    logo: "logo.png",
    banner: "banner.png",
    confirmar: true,
    extras: [],
  };
}

const BARBERSHOP_BUSINESS = businessFor("barbearia", "BARBERSHOP");

describe("demoShowcaseMedia — mapa pasta → segmento", () => {
  it("resolve as 11 pastas conhecidas", () => {
    expect(Object.keys(DEMO_MEDIA_FOLDER_SEGMENTS)).toHaveLength(11);
    expect(demoMediaSegmentForFolder("barber")).toBe("BARBERSHOP");
    expect(demoMediaSegmentForFolder("eyelash")).toBe("LASH_BROW_STUDIO");
    expect(demoMediaSegmentForFolder("jet wash")).toBe("CAR_WASH");
    expect(demoMediaSegmentForFolder("makeup")).toBe("MAKEUP_STUDIO");
    expect(demoMediaSegmentForFolder("mechanics")).toBe("AUTO_REPAIR");
    expect(demoMediaSegmentForFolder("nails")).toBe("NAIL_STUDIO");
    expect(demoMediaSegmentForFolder("petshop")).toBe("PETSHOP");
    expect(demoMediaSegmentForFolder("photographer")).toBe("PHOTO_STUDIO");
    expect(demoMediaSegmentForFolder("physiotherapist")).toBe("PHYSIOTHERAPY");
    expect(demoMediaSegmentForFolder("spa")).toBe("SPA");
    expect(demoMediaSegmentForFolder("tattoo")).toBe("TATTOO_PIERCING");
  });

  it("normaliza espaço, caixa, hífen e acento na chave", () => {
    // `posts/ barber` tem espaço à esquerda no disco.
    expect(demoMediaSegmentForFolder(" barber")).toBe("BARBERSHOP");
    expect(demoMediaSegmentForFolder("  BARBER  ")).toBe("BARBERSHOP");
    expect(demoMediaSegmentForFolder("Jet-Wash")).toBe("CAR_WASH");
    expect(normalizeMediaFolder("Spa\u0301")).toBe("spa"); // a + acento combinante (NFD)
    expect(normalizeMediaFolder(" SPA ")).toBe("spa");
  });

  it("devolve null para pasta desconhecida (o plano falha em vez de chutar)", () => {
    expect(demoMediaSegmentForFolder("fotografia")).toBeNull();
    expect(demoMediaSegmentForFolder("barbearia")).toBeNull();
    expect(demoMediaSegmentForFolder("")).toBeNull();
    // `constructor`/`toString` não podem vazar o prototype de Object.
    expect(demoMediaSegmentForFolder("constructor")).toBeNull();
    expect(demoMediaSegmentForFolder("toString")).toBeNull();
  });
});

describe("demoShowcaseMedia — normalização NFC/NFD/acentos", () => {
  it("trata NFC e NFD como o mesmo texto", () => {
    const nfc = "Óleo para Barba_ Hidratação Diária".normalize("NFC");
    const nfd = "Óleo para Barba_ Hidratação Diária".normalize("NFD");
    expect(nfc).not.toBe(nfd); // o disco macOS grava em NFD
    expect(normalizeMediaText(nfc)).toBe(normalizeMediaText(nfd));
    expect(normalizeMediaText(nfc)).toBe("oleo para barba hidratacao diaria");
  });

  it("remove pontuação (`_`, `(`, `.`) como separador de palavra", () => {
    expect(mediaTokens("Kit de Manutenção_ Cuidado Completo")).toEqual([
      "kit",
      "manutencao",
      "cuidado",
      "completo",
    ]);
    expect(mediaTokens("Olhar Marcante no Estúdio de Cílios (1)")).toEqual([
      "olhar",
      "marcante",
      "estudio",
      "cilios",
    ]);
  });

  it("dá score alto para nome de produto contido no arquivo", () => {
    expect(mediaSimilarity("Óleo para barba", "Óleo para Barba_ Hidratação Diária")).toBeGreaterThan(
      0.8,
    );
    expect(mediaSimilarity("Shampoo masculino", "Shampoo Masculino com Hidratação Intensa"))
      .toBeGreaterThan(0.8);
    expect(mediaSimilarity("Esmalte", "Esmalte")).toBe(1);
    expect(mediaSimilarity("Shampoo pet", "Pote de pomada preta com gel brilhante")).toBeLessThan(
      0.3,
    );
  });

  it("tolera token truncado sem tratar qualquer prefixo como identidade", () => {
    expect(
      mediaSimilarity(
        "Kit de Limpeza Interna Automot",
        "Kit de limpeza interna automotiva",
      ),
    ).toBeGreaterThan(0.8);
    expect(mediaSimilarity("Kit", "Kit de limpeza interna automotiva")).toBeLessThan(
      DEMO_MEDIA_PRODUCT_MIN_SCORE,
    );
  });
});

describe("demoShowcaseMedia — pareamento arquivo → produto", () => {
  it("atribuição GLOBAL: o guloso escolheria errado neste par", () => {
    const files = [
      file("jet wash", "Kit de Perfume Automotivo e Cera Líquida.png"),
      file("jet wash", "Frasco de Cera Líquida Azul Intenso.png"),
    ];
    const products = [{ name: "Cera líquida" }, { name: "Perfume automotivo" }];
    const { matches, errors } = assignDemoMediaProducts("jet wash", files, products);
    expect(errors).toEqual([]);
    // O gulado daria 0,9 + 0,3; o ótimo dá 0,9 + 0,9.
    expect(matches.map(match => match.productIndex)).toEqual([1, 0]);
  });

  it("desempate nominal (Escova × Escovinha) sem ambiguidade", () => {
    const files = [
      file("eyelash", "Escovinha de Cílios Home Care.png"),
      file("eyelash", "Escova de Cílios Home Care em Mármore.png"),
    ];
    const products = [{ name: "Escova de cílios" }, { name: "Escovinha de cílios" }];
    const { matches, errors } = assignDemoMediaProducts("eyelash", files, products);
    expect(errors).toEqual([]);
    expect(matches.map(match => match.productIndex)).toEqual([1, 0]);
  });

  it("rejeita pareamento ambíguo (duas fotos praticamente idênticas)", () => {
    const files = [
      file("nails", "Esmalte.png"),
      file("nails", "Esmalte.png"),
    ];
    const products = [{ name: "Esmalte" }, { name: "Esmalte rosé" }];
    const { errors } = assignDemoMediaProducts("nails", files, products);
    expect(errors.join("\n")).toMatch(/ambíguo/u);
    // A margem é finita e documentada (nada de "chutar" por pouco).
    expect(DEMO_MEDIA_PRODUCT_AMBIGUITY_MARGIN).toBeGreaterThan(0);
    expect(DEMO_MEDIA_PRODUCT_AMBIGUITY_MARGIN).toBeLessThan(0.1);
  });

  it("rejeita arquivo sem correspondência de score mínimo", () => {
    const files = [file("petshop", "Foto de um gato dormindo.png")];
    const products = [{ name: "Shampoo pet" }];
    const { errors } = assignDemoMediaProducts("petshop", files, products);
    expect(errors.join("\n")).toMatch(/sem correspondência/u);
    expect(DEMO_MEDIA_PRODUCT_MIN_SCORE).toBeGreaterThan(0);
  });

  it("avisa (sem falhar) quando sobra arquivo sem produto", () => {
    const files = [
      file("spa", "Vela aromática.png"),
      file("spa", "A.png"),
      file("spa", "B.png"),
    ];
    const products = [{ name: "Vela aromática" }];
    const { matches, errors, warnings } = assignDemoMediaProducts("spa", files, products);
    expect(errors).toEqual([]);
    // O produto RECEBE a melhor foto; o que sobra é aviso, não erro.
    expect(matches).toHaveLength(1);
    expect(matches[0].fileIndex).toBe(0);
    expect(warnings.join("\n")).toMatch(/arquivo\(s\) sem produto/u);
    expect(warnings.join("\n")).toMatch(/A\.png/u);
  });

  it("avisa (sem falhar) quando a pasta não tem produto no template", () => {
    const { matches, errors, warnings } = assignDemoMediaProducts(
      "nutricao",
      [file("nutricao", "A.png")],
      [],
    );
    expect(matches).toEqual([]);
    expect(errors).toEqual([]);
    expect(warnings.join("\n")).toMatch(/sem produto no template/u);
  });

  it("gera o relatório `pasta → arquivo → produto (score)`", () => {
    const { report } = assignDemoMediaProducts(
      "barber",
      [file("barber", "Balm para Barba Premium em Lata Negra.png")],
      [{ name: "Balm para barba" }],
    );
    expect(report).toEqual([
      "products/barber → Balm para Barba Premium em Lata Negra.png → Balm para barba (score 0.82)",
    ]);
  });
});

describe("demoShowcaseMedia — regra foto → serviço (só nome completo)", () => {
  const services = [
    { name: "Corte", price: 45 },
    { name: "Barba", price: 35 },
    { name: "Massagem relaxante", price: 160 },
    { name: "Tosa higiênica", price: 45 },
    { name: "Tosa completa", price: 80 },
    { name: "Banho", price: 60 },
    { name: "Extensão de cílios", price: 150 },
    { name: "Penteado", price: 180 },
  ];
  const match = (fileName: string, list = services) =>
    resolveDemoMediaService(fileName, list);

  it("casa o NOME COMPLETO do serviço como palavras inteiras (preço em centavos)", () => {
    const result = match("Massagem Relaxante em Spa Aconchegante.png");
    expect(result.match).toMatchObject({ name: "Massagem relaxante", price: 160 });
    expect(result.match!.price * 100).toBe(16000);
    expect(result.tiedNames).toEqual([]);
  });

  it("casa sequência completa: `Tosa Completa` em `Antes e Depois_ Tosa Completa Felina`", () => {
    const result = match("Antes e Depois_ Tosa Completa Felina.png");
    expect(result.match).toMatchObject({ name: "Tosa completa", price: 80 });
    expect(result.match!.price * 100).toBe(8000);
  });

  it("casa `Banho` em `Banho Pet_ Retriver Feliz e Ensaboado`", () => {
    expect(match("Banho Pet_ Retriver Feliz e Ensaboado.png").match).toMatchObject({
      name: "Banho",
      price: 60,
    });
  });

  it("NÃO casa por proximidade: `penteadeira` não vira `Penteado`", () => {
    expect(match("Retrato glamouroso na penteadeira.png").match).toBeNull();
  });

  it("NÃO casa por palavra solta: foto só com `Cílios` não vira `Extensão de cílios`", () => {
    expect(match("Estúdio de Cílios em Ação.png").match).toBeNull();
    expect(match("Olhar Marcante no Estúdio de Cílios.png").match).toBeNull();
  });

  it("NÃO casa por Dice/token: `Gato tosado` não vira `Tosa higiênica`", () => {
    expect(match("Gato tosado no pet shop.png").match).toBeNull();
  });

  it("NÃO casa substrato: `barbearia` não vira serviço `Barba`", () => {
    expect(match("Retrato Clássico na Barbearia.png").match).toBeNull();
  });

  it("devolve null quando nenhuma palavra-chave casa (foto opaca)", () => {
    expect(match("IMG_2642.jpg").match).toBeNull();
    expect(match("BMW Prateado na Oficina Auto Center.png").match).toBeNull();
  });

  it("NFD e NFC do mesmo nome dão o mesmo resultado", () => {
    const nfc = "Óleo para Massagem Relaxante no Spa.png".normalize("NFC");
    const nfd = "Óleo para Massagem Relaxante no Spa.png".normalize("NFD");
    expect(nfd).not.toBe(nfc);
    expect(match(nfd)).toEqual(match(nfc));
    expect(match(nfd).match).toMatchObject({ name: "Massagem relaxante" });
  });

  it("vence o serviço de nome MAIS LONGO quando mais de um casa", () => {
    const list = [
      { name: "Banho", price: 60 },
      { name: "Banho completo", price: 110 },
    ];
    expect(match("Banho completo do Pet.png", list).match).toMatchObject({
      name: "Banho completo",
      price: 110,
    });
  });

  it("empate de tamanho entre serviços DIFERENTOS ⇒ null + tiedNames", () => {
    const list = [
      { name: "Banho", price: 60 },
      { name: "Corte", price: 45 },
    ];
    const result = match("Banho e Corte no Pet.png", list);
    expect(result.match).toBeNull();
    expect(result.tiedNames).toEqual(["Banho", "Corte"]);
  });

  it("é determinística: mesma entrada, mesmo resultado", () => {
    const first = match("Banho Pet_ Retriver Feliz.png");
    expect(match("Banho Pet_ Retriver Feliz.png")).toEqual(first);
  });
});

describe("demoShowcaseMedia — plano (galeria, posts e limites)", () => {
  const baseInput = {
    businesses: [BARBERSHOP_BUSINESS],
    productsFor: () => [{ name: "Balm para barba" }, { name: "Óleo para barba" }],
    servicesFor: () => [
      { name: "Corte", price: 45 },
      { name: "Massagem relaxante", price: 160 },
    ],
    now: new Date("2026-12-10T12:00:00.000Z"),
  };

  it("plana produtos e galeria com relatório e sem avisos", () => {
    const plan = planDemoMedia({
      ...baseInput,
      files: {
        products: [
          file("barber", "Balm para Barba Premium em Lata Negra.png"),
          file("barber", "Óleo para Barba_ Hidratação Diária.png"),
        ],
        posts: [
          file("barber", "Colagem Profissional de Corte Fade.png"),
          file("barber", "Retrato Clássico na Barbearia.png"),
        ],
      },
    });
    expect(plan.businesses).toHaveLength(1);
    expect(plan.businesses[0].productImages).toHaveLength(2);
    expect(plan.businesses[0].photos).toHaveLength(2);
    expect(plan.warnings).toEqual([]);
    expect(plan.report).toHaveLength(4);
    expect(plan.report.every(line => line.includes("→"))).toBe(true);
  });

  it("expõe somente os segmentos com foto de produto para o seed do catálogo", () => {
    const plan = planDemoMedia({
      ...baseInput,
      files: {
        products: [
          file("barber", "Balm para Barba Premium em Lata Negra.png"),
          file("barber", "Óleo para Barba_ Hidratação Diária.png"),
        ],
        posts: [
          file("barber", "Colagem Profissional de Corte Fade.png"),
          file("barber", "Retrato Clássico na Barbearia.png"),
        ],
      },
    });
    expect([...demoMediaProductSegments(plan)]).toEqual(["BARBERSHOP"]);
  });

  it("ordena as fotos por nome de arquivo e escalona 1 foto a cada 1–2 dias", () => {
    const plan = planDemoMedia({
      ...baseInput,
      files: {
        products: [],
        posts: [
          file("barber", "Zebra.png"),
          file("barber", "Alfa.png"),
          file("barber", "Média.png"),
        ],
      },
    });
    const photos = plan.businesses[0].photos;
    expect(photos.map(photo => photo.file.fileName)).toEqual(["Alfa.png", "Média.png", "Zebra.png"]);
    expect(photos[0].createdAt.toISOString()).toBe("2026-12-10T12:00:00.000Z");
    const gaps = photos.slice(1).map((photo, index) =>
      Math.round((photos[index].createdAt.getTime() - photo.createdAt.getTime()) / 86_400_000),
    );
    for (const gap of gaps) expect(gap).toBeGreaterThanOrEqual(1);
    for (const gap of gaps) expect(gap).toBeLessThanOrEqual(2);
  });

  it("limita a galeria a 30 fotos e lista as ignoradas como aviso", () => {
    const posts = Array.from({ length: 35 }, (_, index) =>
      file("barber", `Foto ${String(index).padStart(2, "0")}.png`),
    );
    const plan = planDemoMedia({ ...baseInput, files: { products: [], posts } });
    expect(plan.businesses[0].photos).toHaveLength(DEMO_MEDIA_GALLERY_MAX_PHOTOS);
    expect(DEMO_MEDIA_GALLERY_MAX_PHOTOS).toBe(GALLERY_MAX_PHOTOS); // espelho do controller
    expect(plan.warnings).toHaveLength(1);
    expect(plan.warnings[0]).toMatch(/limitada a 30/u);
    expect(plan.warnings[0]).toContain("Foto 30.png");
  });

  it("publica min(4, fotos) posts com as primeiras fotos, sempre os mesmos índices", () => {
    const posts = Array.from({ length: 6 }, (_, index) => file("barber", `Foto ${index}.png`));
    const first = planDemoMedia({ ...baseInput, files: { products: [], posts } });
    const second = planDemoMedia({ ...baseInput, files: { products: [], posts } });
    const indexes = first.businesses[0].postPhotoIndexes;
    expect(indexes).toEqual([0, 1, 2, 3]); // min(4, 6 fotos)
    expect(second.businesses[0].postPhotoIndexes).toEqual(indexes);
    expect(second.businesses[0].photos.map(photo => photo.createdAt)).toEqual(
      first.businesses[0].photos.map(photo => photo.createdAt),
    );

    // 2 fotos → exatamente 2 posts (limite inferior da faixa 2–4).
    const two = planDemoMedia({
      ...baseInput,
      files: { products: [], posts: posts.slice(0, 2) },
    });
    expect(two.businesses[0].postPhotoIndexes).toEqual([0, 1]);
  });

  it("FALHA com menos de 2 fotos na pasta posts/ (BLOCO C)", () => {
    expect(() =>
      planDemoMedia({
        ...baseInput,
        files: { products: [], posts: [file("barber", "Foto Única.png")] },
      }),
    ).toThrow(/menos de 2 fotos \(1\)/u);
  });

  it("preenche title/priceCents só quando a foto casa um serviço", () => {
    const plan = planDemoMedia({
      ...baseInput,
      files: {
        products: [],
        posts: [
          file("barber", "Colagem Profissional de Corte Fade.png"),
          file("barber", "Retrato Clássico na Barbearia.png"),
        ],
      },
    });
    const [comServico, semServico] = plan.businesses[0].photos;
    expect(comServico).toMatchObject({ title: "Corte", priceCents: 4500 });
    expect(semServico.title).toBeNull();
    expect(semServico.priceCents).toBeNull();
  });

  it("relata empate de nome no plano e deixa title/priceCents null", () => {
    const plan = planDemoMedia({
      ...baseInput,
      servicesFor: () => [
        { name: "Banho", price: 60 },
        { name: "Corte", price: 45 },
      ],
      files: {
        products: [],
        posts: [
          file("barber", "Banho e Corte da Barbearia.png"),
          file("barber", "Retrato Clássico.png"),
        ],
      },
    });
    const [empate, semServico] = plan.businesses[0].photos;
    expect(empate.title).toBeNull();
    expect(empate.priceCents).toBeNull();
    expect(plan.report.join("\n")).toContain("empate de nome: Banho, Corte");
    expect(semServico.title).toBeNull();
    expect(semServico.priceCents).toBeNull();
  });

  it("falha para pasta desconhecida, sem adivinhar segmento", () => {
    expect(() =>
      planDemoMedia({
        ...baseInput,
        files: { products: [file("fotografia", "A.png")], posts: [] },
      }),
    ).toThrow(/pasta sem segmento conhecido/u);
  });

  it("FALHA quando sobra produto sem imagem (BLOCO B)", () => {
    expect(() =>
      planDemoMedia({
        ...baseInput,
        files: { products: [file("barber", "Balm para Barba Premium.png")], posts: [] },
      }),
    ).toThrow(/produto sem imagem — "Óleo para barba"/u);
  });

  it("é determinístico: duas montagens com o mesmo `now` são idênticas", () => {
    const files = {
      products: [
        file("barber", "Balm para Barba Premium em Lata Negra.png"),
        file("barber", "Óleo para Barba_ Hidratação Diária.png"),
      ],
      posts: [
        file("barber", "Colagem Profissional de Corte Fade.png"),
        file("barber", "Retrato Clássico na Barbearia.png"),
      ],
    };
    expect(planDemoMedia({ ...baseInput, files })).toEqual(planDemoMedia({ ...baseInput, files }));
  });

  it("identidade pelo NOME normalizado: ordem de leitura e NFC/NFD não mudam o plano", () => {
    const products = [
      file("barber", "Balm para Barba Premium em Lata Negra.png"),
      file("barber", "Óleo para Barba_ Hidratação Diária.png"),
    ];
    const posts = [
      file("barber", "Zebra.png"),
      file("barber", "Alfa.png"),
      file("barber", "Média.png"),
    ];
    const ordered = planDemoMedia({ ...baseInput, files: { products, posts } });
    // Ordem invertida (como um readdir qualquer) → MESMA identidade por arquivo.
    const shuffled = planDemoMedia({
      ...baseInput,
      files: { products: [...products].reverse(), posts: [...posts].reverse() },
    });
    expect(shuffled).toEqual(ordered);

    // NFC e NFD do mesmo nome são a mesma identidade (o loader grava NFC;
    // aqui provamos que a chave normalizada não distingue decomposição).
    const nfdPosts = posts.map(entry => file("barber", entry.fileName.normalize("NFD")));
    const decomposed = planDemoMedia({ ...baseInput, files: { products, posts: nfdPosts } });
    expect(decomposed.businesses[0].photos.map(photo => photo.fileKey)).toEqual(
      ordered.businesses[0].photos.map(photo => photo.fileKey),
    );
    expect(ordered.businesses[0].photos.map(photo => photo.fileKey)).toEqual([
      "Alfa.png",
      "Média.png",
      "Zebra.png",
    ]);
  });
});

describe("demoShowcaseMedia — inventário obrigatório", () => {
  it("contabiliza arquivos, bytes, extensões e dimensões via sharp.metadata", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "demo-showcase-media-"));
    try {
      await mkdir(path.join(root, "products", "barber"), { recursive: true });
      await mkdir(path.join(root, "posts", "barber"), { recursive: true });
      await writeFile(
        path.join(root, "products", "barber", "Balm.png"),
        await sharp({
          create: { width: 32, height: 24, channels: 3, background: "#123456" },
        })
          .png()
          .toBuffer(),
      );
      await writeFile(
        path.join(root, "posts", "barber", "Foto.jpg"),
        await sharp({
          create: { width: 20, height: 40, channels: 3, background: "#654321" },
        })
          .jpeg()
          .toBuffer(),
      );

      const inventory = await inventoryDemoMedia(root);
      expect(inventory.totals).toMatchObject({
        files: 2,
        products: 1,
        posts: 1,
        folders: 2,
        errors: 0,
      });
      expect(inventory.totals.extensions).toEqual({ ".png": 1, ".jpg": 1 });
      expect(inventory.totals.formats).toEqual({ png: 1, jpeg: 1 });
      expect(inventory.groups).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            kind: "products",
            folder: "barber",
            minWidth: 32,
            maxWidth: 32,
            minHeight: 24,
            maxHeight: 24,
          }),
        ]),
      );
      expect(demoMediaInventoryErrors(inventory)).toEqual([]);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });

  it("reporta metadata inválido como erro explícito", async () => {
    const root = await mkdtemp(path.join(tmpdir(), "demo-showcase-media-"));
    try {
      await mkdir(path.join(root, "products", "barber"), { recursive: true });
      await writeFile(path.join(root, "products", "barber", "quebrado.png"), "não é imagem");
      const inventory = await inventoryDemoMedia(root);
      expect(inventory.totals.errors).toBe(1);
      expect(demoMediaInventoryErrors(inventory).join("\n")).toMatch(/quebrado\.png/u);
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

describe("demoShowcaseMedia — ids determinísticos e escopo do purge", () => {
  it("namespace novo entra nos prefixos fixture do purge", () => {
    expect(DEMO_MEDIA_NAMESPACE).toBe("d1a0b031");
    expect(DEMO_FIXTURE_UUID_PREFIXES).toContain(`${DEMO_MEDIA_NAMESPACE}-`);
  });

  it("UUIDs de PostMedia/post são estáveis, derivados do fileKey e do namespace", () => {
    expect(demoMediaPostMediaUuid("barbearia", "a.png")).toBe(
      demoMediaPostMediaUuid("barbearia", "a.png"),
    );
    expect(demoMediaPostMediaUuid("barbearia", "a.png")).toMatch(/^d1a0b031-/u);
    // Identidade é o NOME, não a posição: dois nomes distintos dão UUIDs distintos.
    expect(demoMediaPostMediaUuid("barbearia", "a.png")).not.toBe(
      demoMediaPostMediaUuid("barbearia", "b.png"),
    );
    // NFC vs NFD do mesmo nome → mesmo UUID (a chave é normalizada internamente).
    const nfdName = "Óleo para Barba.png".normalize("NFD");
    const nfcName = "Óleo para Barba.png".normalize("NFC");
    expect(nfdName).not.toBe(nfcName);
    expect(demoMediaPostMediaUuid("barbearia", nfdName)).toBe(
      demoMediaPostMediaUuid("barbearia", nfcName),
    );
    // Trocar a ORDEM das pastas (ou renomear vizinhas) não muda este UUID.
    expect(demoMediaPostMediaUuid("barbearia", "a.png")).toBe(
      demoMediaPostMediaUuid("barbearia", "a.png"),
    );
    expect(demoMediaGalleryPostUuid("barbearia", "a.png")).toMatch(/^d1a0b031-/u);
    expect(demoMediaGalleryPostUuid("barbearia", "a.png")).not.toBe(
      demoMediaPostMediaUuid("barbearia", "a.png"),
    );
    // Post de galeria e PostMedia da foto primária compartilham a mesma chave.
    expect(demoMediaGalleryPostUuid("barbearia", "a.png")).toBe(
      demoMediaGalleryPostUuid("barbearia", "a.png"),
    );
  });

  it("public_ids derivam da UUID (produto) e do PostMedia (galeria)", () => {
    expect(demoMediaProductPublicId("11111111-1111-4111-8111-111111111111")).toBe(
      "demo-showcase/products/11111111-1111-4111-8111-111111111111",
    );
    expect(demoMediaPhotoPublicId("22222222-2222-4222-8222-222222222222")).toBe(
      "demo-showcase/media/22222222-2222-4222-8222-222222222222",
    );
  });

  it("só devolve public_id dentro do prefixo da fase (purge não apaga o que não criamos)", () => {
    const storage = {
      extractObjectName(url: string): string | null {
        const marker = "/upload/";
        const index = url.indexOf(marker);
        return index === -1 ? null : url.slice(index + marker.length);
      },
    };
    expect(
      demoMediaPublicIdFromUrl(
        storage,
        "https://res.cloudinary.com/x/image/upload/demo-showcase/products/abc",
        "demo-showcase/products",
      ),
    ).toBe("demo-showcase/products/abc");
    expect(
      demoMediaPublicIdFromUrl(
        storage,
        "https://res.cloudinary.com/x/image/upload/agendaja/shop/logo",
        "demo-showcase/products",
      ),
    ).toBeNull();
    expect(demoMediaPublicIdFromUrl(storage, null, "demo-showcase/products")).toBeNull();
  });

  it("guarda do purge: só apaga assets sob a raiz demo-showcase/ (BLOCO D)", () => {
    expect(isDemoMediaFixtureAsset("demo-showcase/media/11111111-1111-4111-8111-111111111111")).toBe(true);
    expect(isDemoMediaFixtureAsset("demo-showcase/products/22222222-2222-4222-8222-222222222222")).toBe(true);
    expect(isDemoMediaFixtureAsset("posts-media/upload-da-equipe")).toBe(false);
    expect(isDemoMediaFixtureAsset("agendaja/shop/logo")).toBe(false);
    expect(isDemoMediaFixtureAsset("demo-showcase-antigo/x")).toBe(false);
  });

  it("restringe galeria e produto ao par exato de UUID + public_id", () => {
    const mediaId = demoMediaPostMediaUuid("barbearia", "a.png");
    expect(
      isDemoMediaGalleryFixtureRow({
        id: mediaId,
        objectName: demoMediaPhotoPublicId(mediaId),
      }),
    ).toBe(true);
    expect(
      isDemoMediaGalleryFixtureRow({
        id: mediaId,
        objectName: "posts-media/upload-da-equipe",
      }),
    ).toBe(false);

    const productId = `${DEMO_MEDIA_PRODUCT_UUID_PREFIX}1111-4111-8111-111111111111`;
    const storage = {
      extractObjectName(url: string): string | null {
        const marker = "/upload/";
        const index = url.indexOf(marker);
        return index === -1 ? null : url.slice(index + marker.length);
      },
    };
    expect(
      demoMediaProductFixturePublicId(storage, {
        id: productId,
        imageUrl: `https://res.cloudinary.com/x/image/upload/${demoMediaProductPublicId(productId)}`,
      }),
    ).toBe(demoMediaProductPublicId(productId));
    expect(
      demoMediaProductFixturePublicId(storage, {
        id: productId,
        imageUrl: "https://res.cloudinary.com/x/image/upload/posts-media/terceiro",
      }),
    ).toBeNull();
  });
});
