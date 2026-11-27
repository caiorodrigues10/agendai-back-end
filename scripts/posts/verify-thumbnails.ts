/**
 * Verifica (sem abrir as imagens) que catálogo, manifesto e arquivos de
 * miniaturas estão em acordo, e lista os órfãos encontrados.
 *
 * Uso: npx tsx scripts/posts/verify-thumbnails.ts
 */
import { verifyDesignThumbnailIntegrity } from "../../src/modules/posts/services/designThumbnailIntegrity";

const report = verifyDesignThumbnailIntegrity();

console.log(`Designs no catálogo: ${report.designs}`);
console.log(`Designs referenciados: ${report.referenced}`);
console.log(`Entradas acumuladas no manifesto: ${report.manifestEntries}`);
console.log(`Entradas históricas fora do catálogo atual: ${report.manifestOnly.length}`);
console.log(`Designs sem miniatura: ${report.missingThumbnail.length}`);
console.log(`Arquivos ausentes: ${report.missingFiles.length}`);
console.log(`Hash divergente: ${report.hashMismatches.length}`);
console.log(`Somente no catálogo: ${report.catalogOnly.length}`);
console.log(`Órfãos no diretório: ${report.orphanFiles.length}`);
console.log(`Identidades duplicadas: ${report.duplicateEntries.length}`);
console.log(`Filenames conflitantes: ${report.conflictingFiles.length}`);
console.log(`Identidades duplicadas no catálogo: ${report.catalogDuplicates.length}`);

if (report.orphanFiles.length) {
  console.log("Órfãos (não apagados):");
  for (const file of report.orphanFiles) console.log(`  - ${file}`);
}
if (report.missingFiles.length) {
  console.log("Arquivos ausentes:");
  for (const item of report.missingFiles) {
    console.log(`  - ${item.designKey}@${item.version} → ${item.file}`);
  }
}
if (report.hashMismatches.length) {
  console.log("Hash divergente:");
  for (const item of report.hashMismatches) {
    console.log(`  - ${item.designKey}@${item.version} → ${item.file}`);
  }
}
if (report.duplicateEntries.length) {
  console.log("Identidades duplicadas:");
  for (const item of report.duplicateEntries) {
    console.log(`  - ${item.designKey}@${item.version} → ${item.files.join(", ")}`);
  }
}
if (report.conflictingFiles.length) {
  console.log("Filenames conflitantes:");
  for (const item of report.conflictingFiles) {
    console.log(`  - ${item.file} → ${item.identities.join(", ")}`);
  }
}

if (!report.ok) {
  console.error("Divergência encontrada entre catálogo, manifesto e miniaturas.");
  process.exitCode = 1;
} else {
  console.log("OK: catálogo, manifesto e miniaturas consistentes.");
}
