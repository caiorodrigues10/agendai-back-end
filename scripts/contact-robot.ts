/** Uma rodada do robô de contatos, chamada pelo GitHub Actions. */
import "reflect-metadata";
import { container } from "tsyringe";

export async function runContactRobot(): Promise<number> {
  if (!process.env.DATABASE_URL) {
    console.log("::warning::Falta o segredo ROBOT_DATABASE_URL. O robô não rodou aqui.");
    return 0;
  }
  const { OutreachLeadRepository } =
    await import("@/modules/outreach/infra/repositories/OutreachLeadRepository");
  const { runExternalRobot } = await import("@/modules/outreach/services/externalRobot");
  container.registerSingleton("OutreachLeadRepository", OutreachLeadRepository);

  const failures = await runExternalRobot(Number(process.env.ROBOT_MINUTES || 15) * 60_000);
  for (const failure of failures) console.log(`::error::${failure}`);
  // Falha marca a rodada em vermelho, e o GitHub avisa por e-mail.
  return failures.length ? 1 : 0;
}

if (require.main === module) {
  runContactRobot().then(
    (code) => process.exit(code),
    (error: unknown) => {
      console.error(error);
      process.exit(1);
    }
  );
}
