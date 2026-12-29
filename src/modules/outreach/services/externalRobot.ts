/**
 * Robô de contatos fora do servidor (GitHub Actions): memória própria, e uma
 * queda dele não interrompe os envios. Depois da primeira rodada que der certo,
 * o servidor para de rodar o robô.
 */
import { findContactsStep } from "./contactFinder";
import { importOvertureStep } from "./overtureImport";
import { importReceitaStep } from "./receitaImport";
import { readSitesStep } from "./siteImport";

const HEARTBEAT_ID = "finder-externo";

const table = async () => (await import("@/libs/prismaClient")).prisma.outreachSetting;

export async function robotRunsOutside(): Promise<boolean> {
  return Boolean(await (await table()).findUnique({ where: { id: HEARTBEAT_ID } }));
}

/** O Overture lê alguns minutos por chamada: repete enquanto avançar. */
async function overtureUntil(deadline: number): Promise<void> {
  const position = async () => {
    const data = (await (await table()).findUnique({ where: { id: "overture" } }))?.data as
      | { file?: number; group?: number; row?: number }
      | undefined;
    return `${data?.file}/${data?.group}/${data?.row}`;
  };
  let before = "";
  let after = await position();
  while (before !== after && Date.now() < deadline) {
    before = after;
    await importOvertureStep();
    after = await position();
  }
}

/**
 * Roda as três fontes até `budgetMs`. O que ficar pela metade continua na
 * próxima rodada. Devolve as mensagens das fontes que falharam.
 */
export async function runExternalRobot(budgetMs: number): Promise<string[]> {
  const failures: string[] = [];
  let succeeded = 0;
  const run = (name: string, step: Promise<void>) =>
    step.then(
      () => void succeeded++,
      (error: unknown) => void failures.push(`${name}: ${(error as Error).message}`)
    );
  let timer: NodeJS.Timeout | undefined;
  const timeUp = new Promise<void>((resolve) => {
    timer = setTimeout(resolve, budgetMs);
  });
  const work = Promise.all([
    run("Mapa", findContactsStep()),
    run("Receita", importReceitaStep()),
    run("Overture", overtureUntil(Date.now() + budgetMs)),
  ]);
  await Promise.race([work, timeUp]);
  clearTimeout(timer);

  // Só assume o lugar do servidor se alguma fonte funcionou daqui.
  if (succeeded > 0) {
    const data = { at: Date.now() };
    await (await table()).upsert({ where: { id: HEARTBEAT_ID }, create: { id: HEARTBEAT_ID, data }, update: { data } });
  }
  return failures;
}

/**
 * Modo contínuo: cada fonte roda no próprio ciclo, sem nunca sobrepor duas
 * execuções dela. O ritmo de consulta continua sendo o de cada fonte.
 */
export async function runRobotForever(
  pauseMs = 60_000,
  keepGoing: () => boolean = () => true,
  report: (message: string) => void = (message) => console.log(message)
): Promise<void> {
  const loop = async (name: string, step: () => Promise<void>) => {
    while (keepGoing()) {
      try {
        await step();
        const data = { at: Date.now() };
        await (await table()).upsert({ where: { id: HEARTBEAT_ID }, create: { id: HEARTBEAT_ID, data }, update: { data } });
      } catch (error) {
        report(`${name}: ${(error as Error).message}`);
      }
      await new Promise((resolve) => setTimeout(resolve, pauseMs));
    }
  };
  await Promise.all([
    loop("Mapa", () => findContactsStep()),
    loop("Receita", () => importReceitaStep()),
    loop("Overture", () => importOvertureStep()),
    loop("Sites", () => readSitesStep()),
  ]);
}
