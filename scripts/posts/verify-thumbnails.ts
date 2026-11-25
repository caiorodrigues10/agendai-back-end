/**
 * Verifica (sem abrir as imagens) que catálogo, manifesto e arquivos de
 * miniaturas estão em acordo, e lista os órfãos encontrados.
 *
 * Uso: npx tsx scripts/posts/verify-thumbnails.ts
 */
import { verifyDesignThumbnailIntegrity } from "../../src/modules/posts/services/designThumbnailIntegrity";

const report = verifyDesignThumbnailIntegrity();

console.log(`Designs no catálogo: ${report.designs}`);
console.log(`Miniaturas referenciadas: ${report.referenced}`);
console.log(`Designs sem miniatura: ${report.missingThumbnail.length}`);
console.log(`Arquivos ausentes: ${report.missingFiles.length}`);
console.log(`Hash divergente: ${report.hashMismatches.length}`);
console.log(`Somente no manifesto: ${report.manifestOnly.length}`);
console.log(`Somente no catálogo: ${report.catalogOnly.length}`);
console.log(`Órfãos no diretório: ${report.orphanFiles.length}`);

if (report.orphanFiles.length) {
  console.log("Órfãos (não apagados):");
  for (const file of report.orphanFiles) console.log(`  - ${file}`);
}
if (report.missingFiles.length) {
  console.log("Arquivos ausentes:");
  for (const item of report.missingFiles) console.log(`  - ${item.designKey} → ${item.file}`);
}
if (report.hashMismatches.length) {
  console.log("Hash divergente:");
  for (const item of report.hashMismatches) console.log(`  - ${item.designKey} → ${item.file}`);
}

if (!report.ok) {
  console.error("Divergência encontrada entre catálogo, manifesto e miniaturas.");
  process.exitCode = 1;
} else {
  console.log("OK: catálogo, manifesto e miniaturas consistentes.");
}
