#!/usr/bin/env tsx
/**
 * VERIFICAÇÃO REAL das imagens de referência (backend).
 *
 * O que este script exercita (sem abrir nenhuma imagem — as imagens são
 * geradas programaticamente pelo `sharp`):
 *
 *  1. Gera 2 imagens pequenas (JPEG) em memória;
 *  2. Sobe o app Fastify real contra o Postgres local de teste;
 *  3. Upload **multipart público** (2 imagens) → cria agendamento **com**
 *     imagens → agenda **sem** imagens;
 *  4. Dono lista a galeria (URLs assinadas) e **baixa** uma delas;
 *  5. Dono **cancela** o agendamento → confirma que a imagem sumiu do
 *     storage e do banco (retenção/LGPD);
 *  6. Limpa TODOS os dados de teste (banco + storage).
 *
 * Storage: por padrão usa o **Cloudinary REAL** (credenciais de `.env`).
 * Se as credenciais não existirem, cai no **adaptador simulado** e avisa
 * no stdout que o Cloudinary real NÃO foi exercitado.
 *
 * Uso:
 *   npx tsx --env-file=.env scripts/verify-reference-images.ts
 *   npx tsx --env-file=.env scripts/verify-reference-images.ts --mock-storage
 */
import "reflect-metadata";
import { randomUUID } from "node:crypto";
import sharp from "sharp";
import { container } from "tsyringe";
import "@/shared/container";
import { prisma } from "@/libs/prismaClient";
import { buildApp } from "@/shared/infra/http/app";
import { sign } from "jsonwebtoken";
import type { Secret } from "jsonwebtoken";
import auth from "@/config/auth";
import type { FastifyInstance } from "fastify";
import type { IPrivateImageStorage } from "@/shared/container/providers/StorageProvider/IPrivateImageStorage";

const MOCK = process.argv.includes("--mock-storage");

const steps: string[] = [];
function ok(message: string): void {
  steps.push(`  ✓ ${message}`);
  console.log(`  ✓ ${message}`);
}
function fail(message: string): void {
  console.error(`  ✗ ${message}`);
  process.exitCode = 1;
  throw new Error(message);
}

/** Adapter simulado (usado só quando não há credencial real). */
class MockPrivateImageStorage implements IPrivateImageStorage {
  public uploaded: string[] = [];
  public deleted: string[] = [];
  async uploadPrivateBuffer(input: {
    folder: string;
    publicId: string;
    buffer: Buffer;
    mimeType: string;
  }): Promise<{ publicId: string; bytes: number }> {
    this.uploaded.push(input.publicId);
    return { publicId: input.publicId, bytes: input.buffer.byteLength };
  }
  async createSignedImageUrl(publicId: string, expiresInSeconds: number): Promise<string> {
    return `https://signed.mock/${encodeURIComponent(publicId)}?expires=${expiresInSeconds}`;
  }
  async deletePrivateObject(publicId: string): Promise<void> {
    this.deleted.push(publicId);
  }
}

/** Imagem pequena gerada em memória (nunca é aberta por humano). */
async function tinyJpeg(seed: number): Promise<Buffer> {
  return sharp({
    create: {
      width: 64,
      height: 48,
      channels: 3,
      background: { r: seed * 20, g: 60, b: 120 },
    },
  })
    .jpeg({ quality: 70 })
    .toBuffer();
}

function multipart(
  fileName: string,
  content: Buffer,
  fields: Record<string, string>
): { body: Buffer; contentType: string } {
  const boundary = `----agendai${randomUUID().replace(/-/g, "")}`;
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`
      )
    );
  }
  parts.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${fileName}"\r\nContent-Type: image/jpeg\r\n\r\n`
    ),
    content,
    Buffer.from(`\r\n--${boundary}--\r\n`)
  );
  return {
    body: Buffer.concat(parts),
    contentType: `multipart/form-data; boundary=${boundary}`,
  };
}

async function main(): Promise<void> {
  console.log("\n=== VERIFICAÇÃO REAL — imagens de referência ===\n");

  // ─── Storage ──────────────────────────────────────────────────────────────
  const hasCreds = Boolean(
    process.env.CLOUDINARY_CLOUD_NAME &&
      process.env.CLOUDINARY_API_KEY &&
      process.env.CLOUDINARY_API_SECRET
  );
  const mock = new MockPrivateImageStorage();
  if (MOCK || !hasCreds) {
    container.registerInstance<IPrivateImageStorage>("ReferenceImageStorage", mock);
    console.log(
      "[storage] ADAPTADOR SIMULADO — o Cloudinary REAL NÃO foi exercitado.\n"
    );
  } else {
    console.log(
      `[storage] Cloudinary REAL (cloud=${process.env.CLOUDINARY_CLOUD_NAME}).\n`
    );
  }

  // ─── Fixtures ─────────────────────────────────────────────────────────────
  const shopId = randomUUID();
  const ownerId = randomUUID();
  const serviceId = randomUUID();
  const date = new Date(Date.now() + 3 * 86_400_000).toISOString().slice(0, 10);

  await prisma.barbershop.create({
    data: {
      id: shopId,
      name: `QA RefImg ${shopId.slice(0, 8)}`,
      whatsapp: "11990000999",
      timezone: "America/Sao_Paulo",
      active: true,
      operationMode: "HYBRID",
      businessSegment: "NAIL_STUDIO",
      referenceImagesEnabled: null,
    },
  });
  await prisma.schedule.createMany({
    data: Array.from({ length: 7 }, (_, dayOfWeek) => ({
      barbershopId: shopId,
      dayOfWeek,
      isOpen: true,
      openTime: "09:00",
      closeTime: "18:00",
    })),
  });
  await prisma.user.create({
    data: {
      id: ownerId,
      name: "Dono QA RefImg",
      email: `qa-refimg-${ownerId.slice(0, 8)}@qa.local`,
      password: "x",
      role: "OWNER",
      barbershopId: shopId,
      permissions: [],
      active: true,
    },
  });
  await prisma.service.create({
    data: {
      id: serviceId,
      barbershopId: shopId,
      name: "Manicure QA",
      price: 60,
      avgTimeMinutes: 30,
      icon: "scissors",
      active: true,
      publicBookable: true,
    },
  });
  ok("fixtures criadas (salão NAIL_STUDIO, dono, serviço, agenda)");

  const token = sign({ role: "OWNER", barbershopId: shopId }, auth.secret as Secret, {
    subject: ownerId,
    expiresIn: "1h",
  });
  const ownerHeaders = { authorization: `Bearer ${token}` };

  const app: FastifyInstance = await buildApp();
  await app.ready();

  try {
    // ─── 1. Config pública ────────────────────────────────────────────────
    const configRes = await app.inject({
      method: "GET",
      url: `/api/barbershops/${shopId}/reference-images/config`,
    });
    const config = configRes.json().data as {
      enabled: boolean;
      segmentAvailable: boolean;
      label: string;
      maxImages: number;
      maxBytes: number;
      heicSupported: boolean;
    };
    if (!config.enabled || !config.segmentAvailable) {
      fail(`config deveria vir ligada (enabled=${config.enabled})`);
    }
    if (config.label !== "Referências de unha") {
      fail(`rótulo por segmento incorreto: ${config.label}`);
    }
    ok(`config pública OK (label="${config.label}", max=${config.maxImages})`);

    // ─── 2. Upload multipart público (2 imagens) ──────────────────────────
    const uploads: Array<{
      id: string;
      uploadSessionId: string;
      uploadToken: string;
    }> = [];
    for (let i = 0; i < 2; i++) {
      const { body, contentType } = multipart(
        `referencia-${i + 1}.jpg`,
        await tinyJpeg(i + 1),
        { phone: "11990000777" }
      );
      const res = await app.inject({
        method: "POST",
        url: `/api/barbershops/${shopId}/reference-images/upload`,
        headers: { "content-type": contentType },
        payload: body,
      });
      if (res.statusCode !== 201) {
        fail(`upload ${i + 1} falhou: ${res.statusCode} ${res.body}`);
      }
      uploads.push(res.json().data);
    }
    ok(`2 uploads multipart públicos aceitos (sessão ${uploads[0].uploadSessionId})`);

    // ─── 3. Agendamento COM imagens ───────────────────────────────────────
    const withImages = await app.inject({
      method: "POST",
      url: "/api/appointments/public",
      payload: {
        barbershopId: shopId,
        serviceId,
        staffId: ownerId,
        customerName: "Cliente Com Imagens",
        whatsapp: "11990000777",
        date,
        time: "10:00",
        referenceImageIds: uploads.map(u => u.id),
        referenceImageUploadSessionId: uploads[0].uploadSessionId,
      },
    });
    if (withImages.statusCode !== 201) {
      fail(`agendamento com imagens falhou: ${withImages.statusCode} ${withImages.body}`);
    }
    const appointmentId = withImages.json().data.id as string;
    const attached = await prisma.appointmentReferenceImage.count({
      where: { appointmentId, status: "ATTACHED" },
    });
    if (attached !== 2) {
      fail(`esperava 2 imagens ATTACHED, veio ${attached}`);
    }
    ok(`agendamento COM imagens criado (${appointmentId}) — 2 imagens ATTACHED`);

    // ─── 4. Agendamento SEM imagens ───────────────────────────────────────
    const withoutImages = await app.inject({
      method: "POST",
      url: "/api/appointments/public",
      payload: {
        barbershopId: shopId,
        serviceId,
        staffId: ownerId,
        customerName: "Cliente Sem Imagens",
        whatsapp: "11990000778",
        date,
        time: "11:00",
      },
    });
    if (withoutImages.statusCode !== 201) {
      fail(`agendamento sem imagens falhou: ${withoutImages.statusCode} ${withoutImages.body}`);
    }
    const plainId = withoutImages.json().data.id as string;
    ok(`agendamento SEM imagens criado (${plainId}) — recurso é opcional`);

    // ─── 5. Listagem no painel (dono) + URL assinada ─────────────────────
    const listRes = await app.inject({
      method: "GET",
      url: `/api/appointments/${appointmentId}/reference-images`,
      headers: ownerHeaders,
    });
    if (listRes.statusCode !== 200) {
      fail(`listagem do dono falhou: ${listRes.statusCode} ${listRes.body}`);
    }
    const gallery = listRes.json().data as Array<{
      id: string;
      url: string;
      urlExpiresAt: string;
      caption: string | null;
    }>;
    if (gallery.length !== 2) {
      fail(`galeria deveria ter 2 imagens, veio ${gallery.length}`);
    }
    ok(`galeria do dono OK (${gallery.length} imagens com URL assinada)`);

    // ─── 6. Baixa da URL assinada (só no storage REAL) ────────────────────
    if (!MOCK && hasCreds) {
      const url = gallery[0].url;
      if (!url.includes("signature=") && !url.includes("sig=")) {
        fail("URL assinada sem assinatura");
      }
      const download = await fetch(url);
      if (!download.ok) {
        fail(`download da URL assinada falhou: ${download.status}`);
      }
      const bytes = Buffer.from(await download.arrayBuffer());
      const meta = await sharp(bytes).metadata();
      if (!meta.format) {
        fail("arquivo baixado não é uma imagem válida");
      }
      ok(`URL assinada baixou uma imagem válida (${meta.format}, ${meta.width}x${meta.height})`);
    }

    // ─── 7. Cancelamento → remoção (LGPD) ────────────────────────────────
    const cancelRes = await app.inject({
      method: "DELETE",
      url: `/api/appointments/${appointmentId}`,
      headers: ownerHeaders,
    });
    if (cancelRes.statusCode < 200 || cancelRes.statusCode >= 300) {
      fail(`cancelamento falhou: ${cancelRes.statusCode} ${cancelRes.body}`);
    }
    const stillThere = await prisma.appointmentReferenceImage.count({
      where: { appointmentId, status: { not: "DELETED" } },
    });
    if (stillThere !== 0) {
      fail(`após cancelar, ainda restavam ${stillThere} imagens não removidas`);
    }
    ok("cancelamento removeu as imagens do banco (status DELETED)");

    if (MOCK || !hasCreds) {
      if (mock.deleted.length !== 2) {
        fail(`storage simulado deveria ter 2 remoções, veio ${mock.deleted.length}`);
      }
      ok("storage simulado registrou as 2 remoções");
    } else {
      // O asset real tem de ter sumido do Cloudinary.
      const publicIds = await prisma.appointmentReferenceImage.findMany({
        where: { appointmentId },
        select: { publicId: true },
      });
      const { v2 } = await import("cloudinary");
      v2.config({
        cloud_name: process.env.CLOUDINARY_CLOUD_NAME,
        api_key: process.env.CLOUDINARY_API_KEY,
        api_secret: process.env.CLOUDINARY_API_SECRET,
        secure: true,
      });
      let alive = 0;
      for (const row of publicIds) {
        try {
          const check = await v2.api.resource(row.publicId, { type: "authenticated" });
          if (check) alive++;
        } catch (err) {
          // 404 = o asset SUMIU do Cloudinary → é o resultado esperado.
          const code = (err as { error?: { http_code?: number } })?.error?.http_code;
          if (code !== 404) {
            fail(`falha inesperada ao consultar o asset: ${String(err)}`);
          }
        }
      }
      if (alive !== 0) {
        fail(`${alive} asset(s) ainda existem no Cloudinary após o cancelamento`);
      }
      ok("assets removidos do Cloudinary real (nenhum asset vivo)");
    }

    // ─── 8. Limpeza ────────────────────────────────────────────────────────
    await prisma.appointmentReferenceImage.deleteMany({ where: { barbershopId: shopId } });
    await prisma.appointment.deleteMany({ where: { barbershopId: shopId } });
    await prisma.service.deleteMany({ where: { barbershopId: shopId } });
    await prisma.schedule.deleteMany({ where: { barbershopId: shopId } });
    await prisma.barbershop.deleteMany({ where: { id: shopId } });
    await prisma.user.deleteMany({ where: { id: ownerId } });
    ok("dados de teste removidos do banco");

    console.log("\n=== VERIFICAÇÃO REAL CONCLUÍDA — tudo passou ===\n");
  } finally {
    await app.close();
    // Limpeza best-effort (inclusive em caso de falha).
    try {
      await prisma.appointmentReferenceImage.deleteMany({ where: { barbershopId: shopId } });
      await prisma.appointment.deleteMany({ where: { barbershopId: shopId } });
      await prisma.service.deleteMany({ where: { barbershopId: shopId } });
      await prisma.schedule.deleteMany({ where: { barbershopId: shopId } });
      await prisma.barbershop.deleteMany({ where: { id: shopId } });
      await prisma.user.deleteMany({ where: { id: ownerId } });
    } catch {
      /* best-effort */
    }
    await prisma.$disconnect();
    // Redis/pub-sub e timers do app deixam handles abertos: sem este exit o
    // processo não termina. `process.exit` é seguro aqui — o `finally` acima
    // já limpou o banco.
    process.exit(process.exitCode ?? 0);
  }
}

main().catch(err => {
  console.error("\n=== VERIFICAÇÃO REAL FALHOU ===\n", err);
  process.exit(1);
});
