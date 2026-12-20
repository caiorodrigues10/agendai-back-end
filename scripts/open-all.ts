import { PrismaClient } from '@prisma/client';

const prisma = new PrismaClient();

async function main() {
  const res = await prisma.barbershop.updateMany({
    data: { manualStatus: 'OPEN', manualStatusSetAt: new Date() },
  });
  console.log(`Negócios abertos: ${res.count}`);
}

main()
  .catch(err => {
    console.error(err);
    process.exit(1);
  })
  .finally(() => prisma.$disconnect());
