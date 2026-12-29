/** Uma rodada do robô de contatos, chamada pelo GitHub Actions. */
import "reflect-metadata";
import { container } from "tsyringe";

async function register(): Promise<void> {
  const { OutreachLeadRepository } =
    await import("@/modules/outreach/infra/repositories/OutreachLeadRepository");
  container.registerSingleton("OutreachLeadRepository", OutreachLeadRepository);
}

/** Usado pelo serviço: trabalha sem parar. */
export async function runContactRobotForever(): Promise<void> {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL não configurada no serviço do robô");
  await register();
  const { runRobotForever } = await import("@/modules/outreach/services/externalRobot");
  await runRobotForever();
}

export async function runContactRobot(): Promise<number> {
  if (!process.env.DATABASE_URL) {
    console.log("::warning::Falta o segredo ROBOT_DATABASE_URL. O robô não rodou aqui.");
    return 0;
  }
  await register();
  const { runExternalRobot } = await import("@/modules/outreach/services/externalRobot");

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
