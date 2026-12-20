import { Prisma, PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();
const ACTIVE = ['waiting', 'called', 'in_chair', 'in_service', 'in_progress'];

async function main() {
  const model = Prisma.dmmf.datamodel.models.find(m =>
    m.fields.some(f => f.name === 'joinedAt')
  );
  if (!model) {
    console.error('Nenhum model com o campo joinedAt. Models:', Prisma.dmmf.datamodel.models.map(m => m.name).join(', '));
    process.exit(1);
  }
  const delegate = (prisma as any)[model.name.charAt(0).toLowerCase() + model.name.slice(1)];
  console.log(`Model da fila: ${model.name}`);

  const rows: { id: string; status: unknown }[] = await delegate.findMany({
    orderBy: { joinedAt: 'asc' },
    select: { id: true, status: true },
  });
  const active = rows.filter(r => ACTIVE.includes(String(r.status).toLowerCase()));

  const minutes = active
    .map(() => 3 + Math.floor(Math.random() * 87))
    .sort((a, b) => b - a);

  for (let i = 0; i < active.length; i++) {
    const joinedAt = new Date(Date.now() - minutes[i] * 60_000);
    await delegate.update({ where: { id: active[i].id }, data: { joinedAt } });
  }
  console.log(`Horários atualizados: ${active.length}`);
}

main()
  .catch(err => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
